import { AppState, AppStateStatus } from 'react-native';
import * as FileSystem from 'expo-file-system';
import { create } from 'zustand';
import {
  NativeIncomingStreamRequest,
  NativeInstalledApp,
  NativeSaveLocation,
  NativeSharedFileItem,
  NativeTransferProgressPayload,
  NativeTransferRequestPayload,
} from 'localdrop-native';
import {
  checkRequiredAndroidPermissions,
  requestRequiredAndroidPermissions,
  RequiredPermissionsState,
} from '../services/permissions';
import {
  AutoReceiveMode,
  classifyFileCategory,
  DeviceInfo,
  DeviceNameSchema,
  FileDescriptor,
  FolderDescriptor,
  groupTransferFilesIntoRows,
  inferMediaMimeType,
  isTextTransferFile,
  ManualIpInputSchema,
  MAX_FILES_PER_REQUEST,
  MAX_TEXT_MESSAGE_BYTES,
  PROGRESS_MIN_INTERVAL_MS,
  PROTOCOL_PORT,
  PROTOCOL_VERSION,
  sanitizeFileName,
  TEXT_MESSAGE_FILE_NAME,
  TextMessageItem,
  TextMessageItemSchema,
  TRANSFER_TOKEN_EXPIRY_MS,
  TransferRecord,
  TrustedDeviceEntry,
  utf8ByteLength,
} from '../shared/protocol';
import {
  applyProgressBatchToTransfers,
  buildChunkedSendPlan,
  createBatchedProgressController,
  mergeNativeTransfersSnapshot,
  nextUniqueId,
  sanitizeTransferRecord,
} from '../utils/transferOptimization';
import {
  announcePeerNow,
  cancelNativeSession,
  fetchPeerInfoByIp,
  getActiveNativeTransfers,
  getNativeAutoReceiveMode,
  getNativeIdentityAndStorage,
  getNativeDiscoveryStatus,
  getPendingSharedIntent,
  getNativeLocalIps,
  getNativeSaveLocation,
  getNativeTrustedDevices,
  getRemoteUploadStatus,
  installNativePackage,
  openStreamInExternalPlayer,
  prepareAppArchive,
  recordNativeUiError,
  removeNativeTrustedDevice,
  requestTransferToPeer,
  resetNativeSaveFolder,
  respondToIncomingRequest,
  respondToIncomingStreamRequest,
  restartPeerDiscovery,
  sendHelloToPeer,
  setNativeAutoReceiveMode,
  setNativeCustomSaveFolder,
  setNativeSaveFolder,
  setTransferForegroundState,
  startLocalServer,
  startNativeStream,
  startPeerDiscovery,
  stopLocalServer,
  stopNativeStream,
  stopPeerDiscovery,
  subscribeToNativeEvents,
  subscribeToSharedIntents,
  updateServerDeviceName,
  uploadFilesForSession,
  uploadTextForSession,
} from '../services/transport';

const resumingTransferIds = new Set<string>();
const lastResumeAttemptMs = new Map<string, number>();

function syncForegroundTransferNotice(transfers: TransferRecord[]): void {
  const hasActive = transfers.some(
    (t) => t.status === 'sending' || t.status === 'receiving' || t.status === 'queued'
  );
  if (hasActive) {
    void setTransferForegroundState(
      true,
      'LocalDrop transfer',
      'Transferring files on local network'
    );
    return;
  }
  const hasPaused = transfers.some((t) => t.status === 'paused');
  if (hasPaused) {
    void setTransferForegroundState(true, 'LocalDrop transfer', 'Waiting for connection');
    return;
  }
  void setTransferForegroundState(false, 'LocalDrop transfer', 'Idle');
}

async function runUploadBatch(
  recordId: string,
  peer: DeviceInfo,
  sessionId: string,
  token: string,
  resumeOffsets?: Record<string, number>,
  sessionFilesOverride?: FileDescriptor[]
): Promise<void> {
  const state = useLocalDropStore.getState();
  const isTargetRecord = (t: TransferRecord) =>
    sessionFilesOverride ? t.sessionId === sessionId : t.id === recordId;
  const matchingRecords = state.transfers.filter(isTargetRecord);
  if (matchingRecords.length === 0) return;

  const statusMap = state.fileStatusBySession[sessionId] ?? {};
  const sourceFiles =
    sessionFilesOverride ?? matchingRecords.flatMap((t) => t.files);
  const activeFileIds = new Set(
    matchingRecords
      .filter((t) => t.status !== 'cancelled' && t.status !== 'completed')
      .flatMap((t) => t.files.map((f) => f.id))
  );
  // Completed or cancelled files are never resent.
  const pendingFiles = sourceFiles.filter(
    (f) => activeFileIds.has(f.id) && statusMap[f.id] !== 'completed'
  );
  if (pendingFiles.length === 0) {
    useLocalDropStore.setState((prev) => {
      const nextTransfers = prev.transfers.map((t) =>
        isTargetRecord(t) && t.status !== 'cancelled'
          ? {
              ...t,
              status: 'completed' as const,
              transferredBytes: t.totalBytes,
              completedFileCount: t.files.length,
              speedBytesPerSec: 0,
              etaSeconds: 0,
              errorMessage: undefined,
              disconnectedAtMs: undefined,
            }
          : t
      );
      syncForegroundTransferNotice(nextTransfers);
      return { transfers: nextTransfers };
    });
    return;
  }

  try {
    const result = await uploadFilesForSession(
      { peer, files: pendingFiles, resumeOffsets },
      { accepted: true, sessionId, token }
    );

    useLocalDropStore.setState((prev) => {
      const nextTransfers = prev.transfers.map((t) => {
        if (!isTargetRecord(t)) return t;
        if (t.status === 'cancelled' || t.status === 'completed') return t;
        if (result.status === 'paused') {
          return {
            ...t,
            status: 'paused' as const,
            speedBytesPerSec: 0,
            etaSeconds: null,
            disconnectedAtMs: t.disconnectedAtMs ?? Date.now(),
            errorMessage: result.reason ?? 'Waiting for connection',
          };
        }
        if (result.status === 'failed') {
          return {
            ...t,
            status: 'failed' as const,
            speedBytesPerSec: 0,
            etaSeconds: null,
            errorMessage: result.reason ?? 'Transfer failed',
          };
        }
        if (result.status === 'cancelled') {
          return {
            ...t,
            status: 'cancelled' as const,
            speedBytesPerSec: 0,
            etaSeconds: null,
          };
        }
        return {
          ...t,
          status: 'completed' as const,
          transferredBytes: t.totalBytes,
          completedFileCount: t.files.length,
          speedBytesPerSec: 0,
          etaSeconds: 0,
          errorMessage: undefined,
          disconnectedAtMs: undefined,
        };
      });
      syncForegroundTransferNotice(nextTransfers);
      return { transfers: nextTransfers };
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Waiting for connection';
    useLocalDropStore.setState((prev) => {
      const nextTransfers = prev.transfers.map((t) =>
        isTargetRecord(t) && t.status !== 'cancelled' && t.status !== 'completed'
          ? {
              ...t,
              status: 'paused' as const,
              speedBytesPerSec: 0,
              etaSeconds: null,
              disconnectedAtMs: t.disconnectedAtMs ?? Date.now(),
              errorMessage: msg,
            }
          : t
      );
      syncForegroundTransferNotice(nextTransfers);
      return { transfers: nextTransfers };
    });
  }
}

async function resumePausedTransfer(recordId: string, discoveredPeer: DeviceInfo): Promise<void> {
  if (resumingTransferIds.has(recordId)) return;
  const now = Date.now();
  if (now - (lastResumeAttemptMs.get(recordId) ?? 0) < 2_500) return;

  const initialState = useLocalDropStore.getState();
  const record = initialState.transfers.find((t) => t.id === recordId);
  if (!record || record.direction !== 'sent' || record.status !== 'paused' || !record.token) {
    return;
  }

  const disconnectedAt = record.disconnectedAtMs ?? now;
  if (now - disconnectedAt >= TRANSFER_TOKEN_EXPIRY_MS) {
    useLocalDropStore.setState((prev) => {
      const nextTransfers = prev.transfers.map((t) =>
        t.id === recordId
          ? {
              ...t,
              status: 'failed' as const,
              speedBytesPerSec: 0,
              etaSeconds: null,
              errorMessage: 'Connection timed out after 10 minutes',
            }
          : t
      );
      syncForegroundTransferNotice(nextTransfers);
      return { transfers: nextTransfers };
    });
    return;
  }

  resumingTransferIds.add(recordId);
  lastResumeAttemptMs.set(recordId, now);

  try {
    const sessionId = record.sessionId;
    const token = record.token;
    const statusMap = { ...(useLocalDropStore.getState().fileStatusBySession[sessionId] ?? {}) };
    const progressMap = { ...(useLocalDropStore.getState().fileProgressBySession[sessionId] ?? {}) };
    const resumeOffsets: Record<string, number> = {};

    for (const file of record.files) {
      if (statusMap[file.id] === 'completed') {
        progressMap[file.id] = file.size;
        continue;
      }

      const probe = await getRemoteUploadStatus(
        discoveredPeer.ip,
        discoveredPeer.port,
        token,
        file.id
      );

      if (probe.expired) {
        useLocalDropStore.setState((prev) => {
          const nextTransfers = prev.transfers.map((t) =>
            t.id === recordId
              ? {
                  ...t,
                  peer: discoveredPeer,
                  status: 'failed' as const,
                  speedBytesPerSec: 0,
                  etaSeconds: null,
                  errorMessage: probe.reason ?? 'Transfer expired',
                }
              : t
          );
          syncForegroundTransferNotice(nextTransfers);
          return { transfers: nextTransfers };
        });
        return;
      }

      if (!probe.reachable) {
        return;
      }

      if (probe.completed || (file.size > 0 && probe.received >= file.size)) {
        statusMap[file.id] = 'completed';
        progressMap[file.id] = file.size;
      } else {
        const safeOffset = Math.min(file.size, Math.max(0, Math.floor(probe.received)));
        resumeOffsets[file.id] = safeOffset;
        progressMap[file.id] = safeOffset;
        statusMap[file.id] = 'sending';
      }
    }

    const totalTransferred = Object.values(progressMap).reduce((sum, v) => sum + v, 0);
    const remainingFiles = record.files.filter((f) => statusMap[f.id] !== 'completed');

    useLocalDropStore.setState((prev) => {
      const nextTransfers = prev.transfers.map((t) => {
        if (t.id !== recordId || t.status === 'cancelled') return t;
        if (remainingFiles.length === 0) {
          return {
            ...t,
            peer: discoveredPeer,
            status: 'completed' as const,
            transferredBytes: t.totalBytes,
            speedBytesPerSec: 0,
            etaSeconds: 0,
            errorMessage: undefined,
            disconnectedAtMs: undefined,
          };
        }
        return {
          ...t,
          peer: discoveredPeer,
          status: 'sending' as const,
          transferredBytes: Math.min(t.totalBytes, totalTransferred),
          errorMessage: undefined,
          disconnectedAtMs: undefined,
        };
      });
      syncForegroundTransferNotice(nextTransfers);
      return {
        transfers: nextTransfers,
        fileProgressBySession: {
          ...prev.fileProgressBySession,
          [sessionId]: progressMap,
        },
        fileStatusBySession: {
          ...prev.fileStatusBySession,
          [sessionId]: statusMap,
        },
      };
    });

    if (remainingFiles.length > 0) {
      await runUploadBatch(recordId, discoveredPeer, sessionId, token, resumeOffsets);
    }
  } finally {
    resumingTransferIds.delete(recordId);
  }
}

export type TimelineFilter =
  | 'all'
  | 'sending'
  | 'received'
  | 'video'
  | 'images'
  | 'documents'
  | 'other';

export const DEFAULT_SAVE_LOCATION: NativeSaveLocation = {
  mode: 'default',
  label: 'Downloads / LocalDrop',
  displayPath: 'Download/LocalDrop',
  treeUri: null,
  fellBack: false,
  fallbackMessage: null,
};

export const SAVE_FOLDER_OPTIONS = [
  { id: 'downloads', label: 'Downloads / LocalDrop' },
];

function nowTimeLabel(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

const THEME_PREF_FILE = FileSystem.documentDirectory
  ? `${FileSystem.documentDirectory}localdrop-theme.json`
  : null;

async function readSavedDarkMode(): Promise<boolean> {
  if (!THEME_PREF_FILE) return false;
  try {
    const info = await FileSystem.getInfoAsync(THEME_PREF_FILE);
    if (!info.exists) return false;
    const raw = await FileSystem.readAsStringAsync(THEME_PREF_FILE);
    const parsed = JSON.parse(raw) as { darkMode?: unknown };
    return parsed.darkMode === true;
  } catch {
    return false;
  }
}

async function writeSavedDarkMode(darkMode: boolean): Promise<void> {
  if (!THEME_PREF_FILE) return;
  try {
    await FileSystem.writeAsStringAsync(THEME_PREF_FILE, JSON.stringify({ darkMode }));
  } catch {
    // Ignore storage errors so the toggle still responds immediately in memory.
  }
}

const TEXT_HISTORY_FILE = FileSystem.documentDirectory
  ? `${FileSystem.documentDirectory}localdrop-text-history.json`
  : null;
const LAST_UI_ERROR_FILE = FileSystem.documentDirectory
  ? `${FileSystem.documentDirectory}localdrop-last-ui-error.json`
  : null;
const MAX_TEXT_HISTORY_ITEMS = 200;

export interface CapturedUiError {
  source: string;
  message: string;
  stack: string;
  componentStack?: string;
  timestampMs: number;
}

async function persistLastUiError(err: CapturedUiError | null): Promise<void> {
  if (!LAST_UI_ERROR_FILE) return;
  try {
    if (!err) {
      await FileSystem.deleteAsync(LAST_UI_ERROR_FILE, { idempotent: true });
      return;
    }
    await FileSystem.writeAsStringAsync(LAST_UI_ERROR_FILE, JSON.stringify(err));
  } catch {
    // Ignore storage error during emergency error capture.
  }
}

const pendingIncomingTextBySession = new Map<
  string,
  Map<string, { peerId: string; peerName: string; peerIp: string }>
>();

const completedFileMetaBySession = new Map<
  string,
  Map<string, { savedPath?: string; savedUri?: string; sha256?: boolean; errorMessage?: string }>
>();

function buildIncomingTransferState(
  payload: NativeTransferRequestPayload,
  senderIp: string,
  trusted: boolean
): {
  sessionId: string;
  peer: DeviceInfo;
  textItems: FileDescriptor[];
  records: TransferRecord[];
  isTextOnly: boolean;
} {
  const sessionId = payload.sessionId ?? payload.requestId;
  const peer: DeviceInfo = {
    ...payload.sender,
    ip: senderIp,
    online: true,
    trusted,
    lastSeenMs: Date.now(),
    platform: 'Sender',
  };
  const rawFiles = Array.isArray(payload.files) ? payload.files : [];
  const cleanedIncomingFiles: FileDescriptor[] = rawFiles.map((f) => ({
    ...f,
    kind: f.kind ?? undefined,
    folderId: f.folderId ?? undefined,
    relativePath: f.relativePath ?? undefined,
  }));
  const textItems = cleanedIncomingFiles.filter((f) => isTextTransferFile(f));
  const fileItems = cleanedIncomingFiles.filter((f) => !isTextTransferFile(f));

  if (textItems.length > 0) {
    const map = pendingIncomingTextBySession.get(sessionId) ?? new Map();
    for (const item of textItems) {
      map.set(item.id, {
        peerId: peer.id,
        peerName: peer.name,
        peerIp: peer.ip,
      });
    }
    pendingIncomingTextBySession.set(sessionId, map);
  }

  const rowGroups = groupTransferFilesIntoRows(fileItems, payload.folders);
  const records: TransferRecord[] = rowGroups.map((group, idx) =>
    sanitizeTransferRecord({
      id: nextUniqueId(`in-${sessionId}-${idx}`),
      sessionId,
      fileId: group.kind === 'file' ? group.files[0]?.id : undefined,
      direction: 'received',
      status: 'receiving',
      peer,
      files: group.files,
      folder: group.folder,
      completedFileCount: 0,
      totalBytes: group.totalBytes,
      transferredBytes: 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
      dateGroup: 'Session',
      timestampLabel: nowTimeLabel(),
      speedHistory: [{ label: '0s', mbps: 0 }],
      resumable: true,
      verifiedSha256: false,
    })
  );

  return {
    sessionId,
    peer,
    textItems,
    records,
    isTextOnly: textItems.length > 0 && fileItems.length === 0,
  };
}

async function readSavedTextHistory(): Promise<TextMessageItem[]> {
  if (!TEXT_HISTORY_FILE) return [];
  try {
    const info = await FileSystem.getInfoAsync(TEXT_HISTORY_FILE);
    if (!info.exists) return [];
    const raw = await FileSystem.readAsStringAsync(TEXT_HISTORY_FILE);
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const valid: TextMessageItem[] = [];
    for (const item of parsed) {
      const check = TextMessageItemSchema.safeParse(item);
      if (check.success) valid.push(check.data);
    }
    return valid.slice(-MAX_TEXT_HISTORY_ITEMS);
  } catch {
    return [];
  }
}

async function writeSavedTextHistory(items: TextMessageItem[]): Promise<void> {
  if (!TEXT_HISTORY_FILE) return;
  try {
    await FileSystem.writeAsStringAsync(
      TEXT_HISTORY_FILE,
      JSON.stringify(items.slice(-MAX_TEXT_HISTORY_ITEMS))
    );
  } catch {
    // Ignore storage errors so in-memory thread stays responsive.
  }
}

interface IncomingSheetState {
  requestId: string;
  senderIp: string;
  payload: NativeTransferRequestPayload;
}

export interface StreamMediaSelection {
  uri: string;
  name: string;
  size: number;
  mime: string;
}

export interface ActiveStreamState {
  streamId: string;
  direction: 'outgoing' | 'incoming';
  status: 'waiting' | 'active';
  fileName: string;
  size: number;
  mime: string;
  url: string;
  peerIp: string;
  peerPort: number;
  peerName: string;
  noPlayerMessage?: string | null;
}

interface LocalDropStore {
  localDeviceId: string;
  localDeviceName: string;
  localIp: string;
  localIps: string[];
  localPort: number;
  freeStorageBytes: number | null;
  serverRunning: boolean;
  discovering: boolean;
  multicastLockHeld: boolean;
  permissionsState: RequiredPermissionsState;
  permissionsPromptOpen: boolean;
  hasShownPermissionsPrompt: boolean;
  saveFolderId: string;
  saveLocation: NativeSaveLocation;
  saveLocationNotice: string | null;
  autoReceiveMode: AutoReceiveMode;
  autoAcceptTrusted: boolean;
  trustedDevices: TrustedDeviceEntry[];
  wifiOnly: boolean;
  darkMode: boolean;
  filter: TimelineFilter;
  peers: DeviceInfo[];
  transfers: TransferRecord[];
  textMessages: TextMessageItem[];
  selectedFiles: FileDescriptor[];
  selectedFolders: FolderDescriptor[];
  selectedApps: NativeInstalledApp[];
  selectedPeerId: string | null;
  incoming: IncomingSheetState | null;
  incomingStream: NativeIncomingStreamRequest | null;
  selectedStreamMedia: StreamMediaSelection | null;
  activeOutgoingStream: ActiveStreamState | null;
  activeIncomingStream: ActiveStreamState | null;
  streamNotice: string | null;
  statusBanner: string | null;
  statusBannerTone: 'info' | 'warning';
  sharedIntentSeq: number;
  sharedIntentPickerPending: boolean;
  lastUiError: CapturedUiError | null;
  fileProgressBySession: Record<string, Record<string, number>>;
  fileStatusBySession: Record<string, Record<string, NativeTransferProgressPayload['status']>>;

  initNative: () => Promise<() => void>;
  shutdownNative: () => Promise<void>;
  restoreActiveTransfers: () => Promise<number>;
  captureUiError: (details: CapturedUiError) => void;
  clearCapturedUiError: () => void;
  refreshDiscovery: () => Promise<void>;
  restartDiscoveryOnResume: () => Promise<void>;
  refreshLocalIps: () => Promise<string[]>;
  setPermissionsPromptOpen: (open: boolean) => void;
  refreshPermissions: (openPromptIfMissing?: boolean) => Promise<RequiredPermissionsState>;
  requestAndroidPermissions: () => Promise<RequiredPermissionsState>;
  refreshSaveLocation: () => Promise<void>;
  chooseCustomSaveFolder: () => Promise<{ ok: boolean; canceled?: boolean; error?: string }>;
  resetSaveLocation: () => Promise<void>;
  clearSaveLocationNotice: () => void;
  setFilter: (filter: TimelineFilter) => void;
  setStatusBanner: (msg: string | null, tone?: 'info' | 'warning') => void;
  consumeSharedIntentPicker: () => void;
  connectByManualIp: (ip: string, port?: number) => Promise<{ ok: boolean; error?: string }>;
  connectByQrIps: (ips: string[], port?: number) => Promise<{ ok: boolean; error?: string }>;
  togglePeerTrusted: (peerId: string) => void;
  removeTrustedPeer: (peerId: string) => void;
  addSelectedFiles: (files: FileDescriptor[]) => void;
  toggleSelectedFile: (file: FileDescriptor) => void;
  addSelectedFolder: (folder: FolderDescriptor, files: FileDescriptor[]) => void;
  removeSelectedFolder: (folderId: string) => void;
  toggleSelectedApp: (app: NativeInstalledApp) => void;
  removeSelectedApp: (packageName: string) => void;
  removeSelectedFile: (fileId: string) => void;
  clearSelectedFiles: () => void;
  setSelectedPeerId: (peerId: string | null) => void;
  setSelectedStreamMedia: (media: StreamMediaSelection | null) => void;
  startStreamToPeer: (peerId: string) => Promise<{ ok: boolean; error?: string }>;
  stopOutgoingStream: () => Promise<void>;
  stopIncomingStream: () => Promise<void>;
  acceptIncomingStream: () => Promise<void>;
  declineIncomingStream: (reason?: string) => Promise<void>;
  reopenIncomingStreamPlayer: () => Promise<void>;
  clearStreamNotice: () => void;
  sendSelectedFiles: () => Promise<{ ok: boolean; error?: string }>;
  sendTextMessage: (text: string, peerId?: string) => Promise<{ ok: boolean; error?: string }>;
  clearTextHistory: () => void;
  installReceivedFile: (params: {
    savedUri?: string;
    savedPath?: string;
    fileName: string;
  }) => Promise<{ ok: boolean; message: string; permissionRequired?: boolean }>;
  acceptIncoming: (options?: { alwaysAccept?: boolean }) => Promise<void>;
  declineIncoming: () => Promise<void>;
  cancelTransfer: (transferId: string) => Promise<void>;
  retryTransfer: (transferId: string) => Promise<void>;
  clearCompleted: () => void;
  updateDeviceName: (name: string) => Promise<{ ok: boolean; error?: string }>;
  setSaveFolderId: (id: string) => Promise<void>;
  refreshTrustedDevices: () => Promise<void>;
  setAutoReceiveMode: (mode: AutoReceiveMode) => Promise<void>;
  setAutoAcceptTrusted: (val: boolean) => void;
  setWifiOnly: (val: boolean) => void;
  setDarkMode: (enabled: boolean) => void;
}

/**
 * Real event-driven store for Android builds.
 * Contains zero hard-coded sample devices, IPs, files, history, or speeds.
 */
export const useLocalDropStore = create<LocalDropStore>((set, get) => ({
  localDeviceId: '',
  localDeviceName: 'Android Phone',
  localIp: '',
  localIps: [],
  localPort: PROTOCOL_PORT,
  freeStorageBytes: null,
  serverRunning: false,
  discovering: false,
  multicastLockHeld: false,
  permissionsState: { allGranted: true, anyBlockedPermanently: false, items: [] },
  permissionsPromptOpen: false,
  hasShownPermissionsPrompt: false,
  saveFolderId: 'downloads',
  saveLocation: DEFAULT_SAVE_LOCATION,
  saveLocationNotice: null,
  autoReceiveMode: 'off',
  autoAcceptTrusted: false,
  trustedDevices: [],
  wifiOnly: true,
  darkMode: false,
  filter: 'all',
  peers: [],
  transfers: [],
  textMessages: [],
  selectedFiles: [],
  selectedFolders: [],
  selectedApps: [],
  selectedPeerId: null,
  incoming: null,
  incomingStream: null,
  selectedStreamMedia: null,
  activeOutgoingStream: null,
  activeIncomingStream: null,
  streamNotice: null,
  statusBanner: null,
  statusBannerTone: 'info',
  sharedIntentSeq: 0,
  sharedIntentPickerPending: false,
  lastUiError: null,
  fileProgressBySession: {},
  fileStatusBySession: {},

  initNative: async () => {
    void readSavedDarkMode().then((enabled) => {
      set({ darkMode: enabled });
    });
    void readSavedTextHistory().then((history) => {
      if (history.length > 0) {
        set((state) => (state.textMessages.length === 0 ? { textMessages: history } : state));
      }
    });

    const applySharedItems = (items: NativeSharedFileItem[]) => {
      if (!items || items.length === 0) return;
      const files: FileDescriptor[] = items.map((item, i) => {
        const id = nextUniqueId('shared');
        const name = sanitizeFileName(item.fileName || `shared_${i}`);
        const mimeType = item.mimeType || 'application/octet-stream';
        return {
          id,
          name,
          size: Math.max(0, Math.round(item.size)),
          mimeType,
          category: classifyFileCategory(name, mimeType),
          uri: item.uriString,
        };
      });
      get().addSelectedFiles(files);
      set((state) => ({
        sharedIntentSeq: state.sharedIntentSeq + 1,
        sharedIntentPickerPending: true,
      }));
    };
    const unsubscribeShared = subscribeToSharedIntents(applySharedItems);
    void getPendingSharedIntent().then(applySharedItems).catch(() => undefined);

    const progressController = createBatchedProgressController({
      minIntervalMs: PROGRESS_MIN_INTERVAL_MS,
      onFlush: (batch) => {
        set((state) => {
          const result = applyProgressBatchToTransfers(state, batch, nowTimeLabel());
          for (const [sessId, metaEntries] of result.earlyMetaBySession.entries()) {
            const existingMap = completedFileMetaBySession.get(sessId) ?? new Map();
            for (const [fId, meta] of metaEntries.entries()) {
              const prevMeta = existingMap.get(fId);
              existingMap.set(fId, {
                savedPath: meta.savedPath ?? prevMeta?.savedPath,
                savedUri: meta.savedUri ?? prevMeta?.savedUri,
                sha256: meta.sha256 ? true : prevMeta?.sha256,
                errorMessage: meta.errorMessage ?? prevMeta?.errorMessage,
              });
            }
            completedFileMetaBySession.set(sessId, existingMap);
          }
          if (result.statusChanged) {
            syncForegroundTransferNotice(result.nextTransfers);
          }
          return {
            ...(result.transfersChanged ? { transfers: result.nextTransfers } : {}),
            fileProgressBySession: result.nextFileProgressBySession,
            fileStatusBySession: result.nextFileStatusBySession,
          };
        });
      },
    });

    const unsubscribe = subscribeToNativeEvents({
      onServerState: (running, localIp, localIps, port) => {
        set({ serverRunning: running, localIp, localIps, localPort: port });
      },
      onPeerDiscovered: (peer) => {
        // Ignore self safeguard even if native already filters
        if (peer.id && peer.id === get().localDeviceId) return;
        set((state) => {
          const existing = state.peers.find((p) => p.id === peer.id);
          const isTrusted = state.trustedDevices.some((t) => t.id === peer.id);
          const merged: DeviceInfo = existing
            ? { ...existing, ...peer, trusted: isTrusted, online: true }
            : { ...peer, trusted: isTrusted };
          const rest = state.peers.filter((p) => p.id !== peer.id);
          return {
            peers: [merged, ...rest],
            selectedPeerId: state.selectedPeerId ?? merged.id,
          };
        });

        // Match paused outgoing transfers by device ID (IP may have changed) and auto-resume.
        const pausedMatches = get().transfers.filter(
          (t) =>
            t.direction === 'sent' &&
            t.status === 'paused' &&
            t.peer.id === peer.id &&
            Boolean(t.token)
        );
        for (const match of pausedMatches) {
          void resumePausedTransfer(match.id, peer);
        }
      },
      onPeerLost: ({ id }) => {
        set((state) => {
          const remaining = state.peers.filter((p) => p.id !== id);
          return {
            peers: remaining,
            selectedPeerId:
              state.selectedPeerId === id ? remaining[0]?.id ?? null : state.selectedPeerId,
          };
        });
      },
      onIncomingRequest: (payload) => {
        if (payload.autoAccepted === true) {
          const { sessionId, peer, records, isTextOnly } = buildIncomingTransferState(
            payload,
            payload.senderIp,
            payload.trustedVerified === true
          );
          set((state) => {
            const earlyProgress = state.fileProgressBySession[sessionId] ?? {};
            const earlyStatuses = state.fileStatusBySession[sessionId] ?? {};
            const earlyMeta = completedFileMetaBySession.get(sessionId);
            const reconciledRecords = records.map((row) => {
              const rowStatuses = row.files
                .map((f) => earlyStatuses[f.id])
                .filter((s): s is NativeTransferProgressPayload['status'] => Boolean(s));
              if (rowStatuses.length === 0) return row;
              const completedCount = rowStatuses.filter((s) => s === 'completed').length;
              const rowTransferred = row.files.reduce(
                (sum, f) => sum + (earlyProgress[f.id] ?? 0),
                0
              );
              const firstMeta = row.files
                .map((f) => earlyMeta?.get(f.id))
                .find((m) => m && (m.savedUri || m.savedPath || m.sha256 || m.errorMessage));
              const allCompleted = completedCount >= Math.max(1, row.files.length);
              const anyFailed = rowStatuses.includes('failed');
              const anyCancelled = rowStatuses.includes('cancelled');
              const status: TransferRecord['status'] = allCompleted
                ? 'completed'
                : anyFailed
                ? 'failed'
                : anyCancelled
                ? 'cancelled'
                : 'receiving';
              return {
                ...row,
                status,
                completedFileCount: completedCount,
                transferredBytes: Math.min(row.totalBytes, rowTransferred),
                savedPath: firstMeta?.savedPath ?? row.savedPath,
                savedUri: firstMeta?.savedUri ?? row.savedUri,
                verifiedSha256: firstMeta?.sha256 ? true : row.verifiedSha256,
                errorMessage: firstMeta?.errorMessage ?? row.errorMessage,
              };
            });
            return {
              transfers:
                reconciledRecords.length > 0
                  ? [...reconciledRecords, ...state.transfers]
                  : state.transfers,
              statusBanner: isTextOnly
                ? `Auto-received message from ${peer.name}`
                : `Auto-received from ${peer.name}`,
              statusBannerTone: 'info' as const,
            };
          });
          return;
        }
        set({
          incoming: {
            requestId: payload.requestId,
            senderIp: payload.senderIp,
            payload,
          },
        });
      },
      onSaveLocationChanged: (location) => {
        const notice =
          location.fellBack && location.fallbackMessage ? location.fallbackMessage : null;
        set((state) => ({
          saveLocation: location,
          saveLocationNotice: notice ?? (location.fellBack ? state.saveLocationNotice : null),
          ...(notice ? { statusBanner: notice, statusBannerTone: 'warning' as const } : {}),
        }));
      },
      onIncomingStreamRequest: (payload) => {
        set({ incomingStream: payload });
      },
      onStreamState: (streamState) => {
        if (streamState.status === 'stopped') {
          set((state) => {
            if (state.activeOutgoingStream?.streamId !== streamState.streamId) return state;
            return {
              activeOutgoingStream: null,
              streamNotice: streamState.reason ?? 'Stream stopped',
            };
          });
          return;
        }
        set({
          activeOutgoingStream: {
            streamId: streamState.streamId,
            direction: 'outgoing',
            status: streamState.status,
            fileName: streamState.fileName ?? 'Media',
            size: streamState.size ?? 0,
            mime: streamState.mime ?? 'video/mp4',
            url: streamState.url ?? '',
            peerIp: streamState.peerIp ?? '',
            peerPort: streamState.peerPort ?? PROTOCOL_PORT,
            peerName: streamState.peerName ?? 'Nearby device',
          },
          streamNotice: null,
        });
      },
      onStreamStopped: ({ streamId, reason }) => {
        set((state) => {
          const clearedPrompt = state.incomingStream?.streamId === streamId;
          const clearedOut = state.activeOutgoingStream?.streamId === streamId;
          const clearedIn = state.activeIncomingStream?.streamId === streamId;
          if (!clearedPrompt && !clearedOut && !clearedIn) return state;
          const msg = reason || 'Stream stopped';
          return {
            incomingStream: clearedPrompt ? null : state.incomingStream,
            activeOutgoingStream: clearedOut ? null : state.activeOutgoingStream,
            activeIncomingStream: clearedIn ? null : state.activeIncomingStream,
            streamNotice: msg,
            statusBanner: msg,
            statusBannerTone: 'info' as const,
          };
        });
      },
      onInstallStatus: ({ success, message }) => {
        if (!message) return;
        set({
          statusBanner: message,
          statusBannerTone: success === false ? 'warning' : 'info',
        });
      },
      onProgress: (event: NativeTransferProgressPayload) => {
        if (event.kind === 'text') {
          if (event.status === 'completed' && typeof event.textContent === 'string') {
            const sessionPending = pendingIncomingTextBySession.get(event.sessionId);
            const meta = sessionPending?.get(event.fileId);
            if (sessionPending) {
              sessionPending.delete(event.fileId);
              if (sessionPending.size === 0) {
                pendingIncomingTextBySession.delete(event.sessionId);
              }
            }
            const safeText = event.textContent.slice(0, MAX_TEXT_MESSAGE_BYTES);
            const now = Date.now();
            const msgItem: TextMessageItem = {
              id: `in-txt-${event.sessionId}-${event.fileId}`,
              direction: 'received',
              peerId: meta?.peerId ?? event.senderId ?? 'peer',
              peerName: meta?.peerName ?? event.senderName ?? 'Nearby device',
              peerIp: meta?.peerIp ?? event.senderIp ?? undefined,
              text: safeText,
              timestampMs: now,
              timestampLabel: nowTimeLabel(),
              status: 'received',
            };
            set((state) => {
              if (state.textMessages.some((m) => m.id === msgItem.id)) return state;
              const next = [...state.textMessages, msgItem].slice(-MAX_TEXT_HISTORY_ITEMS);
              void writeSavedTextHistory(next);
              return {
                textMessages: next,
                statusBanner: `Message from ${msgItem.peerName}`,
                statusBannerTone: 'info' as const,
              };
            });
          } else if (event.status === 'failed' || event.status === 'cancelled') {
            const sessionPending = pendingIncomingTextBySession.get(event.sessionId);
            sessionPending?.delete(event.fileId);
            if (sessionPending && sessionPending.size === 0) {
              pendingIncomingTextBySession.delete(event.sessionId);
            }
          }
          return;
        }
        progressController.push({
          sessionId: event.sessionId,
          fileId: event.fileId,
          status: event.status,
          transferredBytes: event.transferredBytes,
          speedBytesPerSec: event.speedBytesPerSec,
          etaSeconds: event.etaSeconds,
          errorMessage: event.errorMessage ?? undefined,
          savedPath: event.savedPath ?? undefined,
          savedUri: event.savedUri ?? undefined,
          sha256: event.sha256 ?? undefined,
        });
      },
    });

    // Hydrate any native transfers already in flight (e.g. after Activity/UI recreation).
    void get().restoreActiveTransfers();

    const expiryTimer = setInterval(() => {
      const now = Date.now();
      let changed = false;
      set((state) => {
        const nextTransfers = state.transfers.map((t) => {
          if (t.status !== 'paused') return t;
          const disconnectedAt = t.disconnectedAtMs ?? now;
          if (now - disconnectedAt < TRANSFER_TOKEN_EXPIRY_MS) return t;
          changed = true;
          return {
            ...t,
            status: 'failed' as const,
            speedBytesPerSec: 0,
            etaSeconds: null,
            errorMessage: 'Connection timed out after 10 minutes',
          };
        });
        if (!changed) return state;
        syncForegroundTransferNotice(nextTransfers);
        return { transfers: nextTransfers };
      });
    }, 15_000);

    try {
      const [{ deviceId, deviceName, freeStorageBytes, localIps, saveLocation }, mode, trusted] =
        await Promise.all([
          getNativeIdentityAndStorage(),
          getNativeAutoReceiveMode().catch(() => 'off' as AutoReceiveMode),
          getNativeTrustedDevices().catch(() => [] as TrustedDeviceEntry[]),
        ]);
      const normalizedMode: AutoReceiveMode =
        mode === 'trusted' || mode === 'everyone' ? mode : 'off';
      const activeName =
        deviceName && deviceName.trim().length > 0 ? deviceName.trim().slice(0, 32) : get().localDeviceName;
      const nextSaveLocation = saveLocation ?? DEFAULT_SAVE_LOCATION;
      const fallbackMsg =
        nextSaveLocation.fellBack && nextSaveLocation.fallbackMessage
          ? nextSaveLocation.fallbackMessage
          : null;
      set({
        localDeviceId: deviceId,
        localDeviceName: activeName,
        freeStorageBytes,
        localIps,
        localIp: localIps[0] ?? '',
        saveLocation: nextSaveLocation,
        autoReceiveMode: normalizedMode,
        autoAcceptTrusted: normalizedMode === 'trusted',
        trustedDevices: trusted,
        ...(fallbackMsg
          ? {
              saveLocationNotice: fallbackMsg,
              statusBanner: fallbackMsg,
              statusBannerTone: 'warning' as const,
            }
          : {}),
      });

      const state = await startLocalServer(get().localPort, activeName);
      const nextIps = state.localIps && state.localIps.length > 0
        ? state.localIps
        : state.localIp && state.localIp !== '0.0.0.0'
        ? [state.localIp]
        : localIps;
      set({
        serverRunning: state.running,
        localIp: state.localIp,
        localIps: nextIps,
        localPort: state.port,
      });

      const discOk = await startPeerDiscovery(get().localPort, activeName);
      const discStatus = await getNativeDiscoveryStatus().catch(() => null);
      set({
        discovering: discOk,
        multicastLockHeld: discStatus?.multicastLockHeld ?? discOk,
      });
    } catch (e) {
      set({
        serverRunning: false,
        discovering: false,
        multicastLockHeld: false,
        statusBanner: e instanceof Error ? e.message : 'Failed to start local services',
        statusBannerTone: 'warning',
      });
    }

    void get().refreshPermissions(true);

    let lastAppState: AppStateStatus = AppState.currentState;
    const appStateSub = AppState.addEventListener('change', (nextState) => {
      const wasBackground = lastAppState === 'background' || lastAppState === 'inactive';
      lastAppState = nextState;
      if (nextState === 'active' && wasBackground) {
        void get().restoreActiveTransfers();
        void get().restartDiscoveryOnResume();
        void get().refreshPermissions(false);
      }
    });

    return () => {
      clearInterval(expiryTimer);
      appStateSub.remove();
      progressController.dispose();
      unsubscribe();
      unsubscribeShared();
    };
  },

  shutdownNative: async () => {
    await stopPeerDiscovery().catch(() => undefined);
    await stopLocalServer().catch(() => undefined);
    set({ serverRunning: false, discovering: false, multicastLockHeld: false });
  },

  restoreActiveTransfers: async () => {
    try {
      const snapshots = await getActiveNativeTransfers();
      if (!snapshots || snapshots.length === 0) return 0;
      let restoredCount = 0;
      set((state) => {
        const merged = mergeNativeTransfersSnapshot(state, snapshots, nowTimeLabel());
        if (!merged.changed) return state;
        restoredCount = merged.nextTransfers.length;
        syncForegroundTransferNotice(merged.nextTransfers);
        return {
          transfers: merged.nextTransfers,
          fileProgressBySession: merged.nextFileProgressBySession,
          fileStatusBySession: merged.nextFileStatusBySession,
        };
      });
      return restoredCount;
    } catch {
      return 0;
    }
  },

  captureUiError: (details) => {
    set({ lastUiError: details });
    void persistLastUiError(details);
    const fullStack = [details.stack, details.componentStack].filter(Boolean).join('\n');
    void recordNativeUiError(details.source, details.message, fullStack || null);
  },

  clearCapturedUiError: () => {
    set({ lastUiError: null });
    void persistLastUiError(null);
  },

  refreshDiscovery: async () => {
    try {
      const status = await restartPeerDiscovery();
      const nextIps =
        status.localIps && status.localIps.length > 0
          ? status.localIps
          : status.localIp && status.localIp !== '0.0.0.0'
          ? [status.localIp]
          : [];
      set((state) => ({
        discovering: status.discovering,
        multicastLockHeld: status.multicastLockHeld,
        localIps: nextIps.length > 0 ? nextIps : state.localIps,
        localIp: nextIps[0] ?? state.localIp,
      }));
      await announcePeerNow().catch(() => undefined);
    } catch {
      const ips = await getNativeLocalIps();
      if (ips.length > 0) {
        set({ localIps: ips, localIp: ips[0] });
      }
      await announcePeerNow().catch(() => undefined);
    }
  },

  restartDiscoveryOnResume: async () => {
    try {
      const status = await restartPeerDiscovery();
      const nextIps =
        status.localIps && status.localIps.length > 0
          ? status.localIps
          : status.localIp && status.localIp !== '0.0.0.0'
          ? [status.localIp]
          : [];
      set((state) => ({
        discovering: status.discovering,
        multicastLockHeld: status.multicastLockHeld,
        localIps: nextIps.length > 0 ? nextIps : state.localIps,
        localIp: nextIps[0] ?? state.localIp,
      }));
    } catch {
      await get().refreshLocalIps();
    }
  },

  refreshLocalIps: async () => {
    const ips = await getNativeLocalIps();
    if (ips.length > 0) {
      set({ localIps: ips, localIp: ips[0] });
      return ips;
    }
    const fallback = get().localIp;
    return fallback && fallback !== '0.0.0.0' ? [fallback] : [];
  },

  setPermissionsPromptOpen: (open) => set({ permissionsPromptOpen: open }),

  refreshPermissions: async (openPromptIfMissing = false) => {
    const nextState = await checkRequiredAndroidPermissions();
    const shouldPrompt =
      openPromptIfMissing && !nextState.allGranted && !get().hasShownPermissionsPrompt;
    set((state) => ({
      permissionsState: nextState,
      ...(shouldPrompt
        ? { permissionsPromptOpen: true, hasShownPermissionsPrompt: true }
        : {}),
      ...(nextState.allGranted && state.permissionsPromptOpen
        ? { permissionsPromptOpen: false }
        : {}),
    }));
    return nextState;
  },

  requestAndroidPermissions: async () => {
    const nextState = await requestRequiredAndroidPermissions();
    set({
      permissionsState: nextState,
      hasShownPermissionsPrompt: true,
    });
    if (nextState.allGranted) {
      void get().restartDiscoveryOnResume();
    }
    return nextState;
  },

  refreshSaveLocation: async () => {
    try {
      const location = await getNativeSaveLocation();
      const notice =
        location.fellBack && location.fallbackMessage ? location.fallbackMessage : null;
      set((state) => ({
        saveLocation: location,
        saveLocationNotice: notice ?? state.saveLocationNotice,
        ...(notice ? { statusBanner: notice, statusBannerTone: 'warning' as const } : {}),
      }));
    } catch {
      // Keep current state if native bridge is temporarily unavailable.
    }
  },

  chooseCustomSaveFolder: async () => {
    try {
      const permission =
        await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
      if (!permission.granted || !permission.directoryUri) {
        return { ok: false, canceled: true };
      }
      const location = await setNativeCustomSaveFolder(permission.directoryUri);
      set({
        saveLocation: location,
        saveLocationNotice: null,
        statusBanner: `Saving to ${location.label}`,
        statusBannerTone: 'info',
      });
      return { ok: true };
    } catch (e) {
      const message =
        e instanceof Error ? e.message : 'Could not use that folder. Using Downloads/LocalDrop.';
      set({
        saveLocationNotice: message,
        statusBanner: message,
        statusBannerTone: 'warning',
      });
      return { ok: false, error: message };
    }
  },

  resetSaveLocation: async () => {
    try {
      const location = await resetNativeSaveFolder();
      set({
        saveLocation: location,
        saveFolderId: 'downloads',
        saveLocationNotice: null,
        statusBanner: 'Saving to Downloads / LocalDrop',
        statusBannerTone: 'info',
      });
    } catch (e) {
      set({
        statusBanner: e instanceof Error ? e.message : 'Could not reset save folder',
        statusBannerTone: 'warning',
      });
    }
  },

  clearSaveLocationNotice: () => set({ saveLocationNotice: null }),

  setFilter: (filter) => set({ filter }),
  setStatusBanner: (msg, tone = 'info') => set({ statusBanner: msg, statusBannerTone: tone }),

  connectByManualIp: async (ip, port = PROTOCOL_PORT) => {
    const parsed = ManualIpInputSchema.safeParse({ ip, port });
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid IP address' };
    }
    try {
      const peer = await fetchPeerInfoByIp(parsed.data.ip, parsed.data.port);
      // Announce ourselves directly via POST /hello so both sides list each other.
      await sendHelloToPeer(parsed.data.ip, parsed.data.port).catch(() => undefined);
      set((state) => {
        const filtered = state.peers.filter((p) => p.id !== peer.id && p.ip !== peer.ip);
        return {
          peers: [peer, ...filtered],
          selectedPeerId: peer.id,
          statusBanner: `Connected to ${peer.name}`,
        };
      });
      return { ok: true };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message : `Could not reach device on port ${PROTOCOL_PORT}`,
      };
    }
  },

  connectByQrIps: async (ips, port = PROTOCOL_PORT) => {
    let lastError = `Could not reach device on port ${port}`;
    for (const candidateIp of ips) {
      const parsed = ManualIpInputSchema.safeParse({ ip: candidateIp, port });
      if (!parsed.success) continue;
      try {
        const peer = await fetchPeerInfoByIp(parsed.data.ip, parsed.data.port);
        await sendHelloToPeer(parsed.data.ip, parsed.data.port).catch(() => undefined);
        set((state) => {
          const filtered = state.peers.filter((p) => p.id !== peer.id && p.ip !== peer.ip);
          return {
            peers: [peer, ...filtered],
            selectedPeerId: peer.id,
            statusBanner: `Connected to ${peer.name}`,
          };
        });
        return { ok: true };
      } catch (e) {
        lastError = e instanceof Error ? e.message : lastError;
      }
    }
    return { ok: false, error: lastError };
  },

  togglePeerTrusted: (peerId) => {
    const isTrusted = get().trustedDevices.some((t) => t.id === peerId);
    if (isTrusted) {
      get().removeTrustedPeer(peerId);
    }
  },

  removeTrustedPeer: (peerId) => {
    set((state) => ({
      trustedDevices: state.trustedDevices.filter((t) => t.id !== peerId),
      peers: state.peers.map((p) => (p.id === peerId ? { ...p, trusted: false } : p)),
      statusBanner: 'Removed trusted device',
      statusBannerTone: 'info',
    }));
    void removeNativeTrustedDevice(peerId).catch(() => undefined);
  },

  addSelectedFiles: (files) => {
    set((state) => {
      const existingUris = new Set(
        state.selectedFiles.map((f) => f.uri).filter((u): u is string => Boolean(u))
      );
      const existingIds = new Set(state.selectedFiles.map((f) => f.id));
      const clean: FileDescriptor[] = [];
      for (const f of files) {
        if (f.uri && !f.folderId && existingUris.has(f.uri)) continue;
        if (existingIds.has(f.id)) continue;
        const name = sanitizeFileName(f.name);
        if (f.uri && !f.folderId) existingUris.add(f.uri);
        existingIds.add(f.id);
        clean.push({
          ...f,
          name,
          category: f.category ?? classifyFileCategory(name, f.mimeType),
        });
      }
      if (clean.length === 0) return state;
      return { selectedFiles: [...state.selectedFiles, ...clean] };
    });
  },

  toggleSelectedFile: (file) => {
    set((state) => {
      const matchIndex = state.selectedFiles.findIndex(
        (f) => !f.folderId && ((file.uri && f.uri === file.uri) || f.id === file.id)
      );
      if (matchIndex >= 0) {
        return {
          selectedFiles: state.selectedFiles.filter((_, idx) => idx !== matchIndex),
        };
      }
      const name = sanitizeFileName(file.name);
      return {
        selectedFiles: [
          ...state.selectedFiles,
          {
            ...file,
            name,
            category: file.category ?? classifyFileCategory(name, file.mimeType),
          },
        ],
      };
    });
  },

  addSelectedFolder: (folder, files) => {
    set((state) => {
      const withoutOld = state.selectedFiles.filter((f) => f.folderId !== folder.id);
      const withoutMeta = state.selectedFolders.filter((fld) => fld.id !== folder.id);
      const cleanFiles = files.map((f) => {
        const name = sanitizeFileName(f.name);
        return {
          ...f,
          name,
          folderId: folder.id,
          category: f.category ?? classifyFileCategory(name, f.mimeType),
        };
      });
      return {
        selectedFolders: [...withoutMeta, folder],
        selectedFiles: [...withoutOld, ...cleanFiles],
      };
    });
  },

  removeSelectedFolder: (folderId) => {
    set((state) => ({
      selectedFolders: state.selectedFolders.filter((fld) => fld.id !== folderId),
      selectedFiles: state.selectedFiles.filter((f) => f.folderId !== folderId),
    }));
  },

  toggleSelectedApp: (app) => {
    set((state) => {
      const exists = state.selectedApps.some((a) => a.packageName === app.packageName);
      if (exists) {
        return {
          selectedApps: state.selectedApps.filter((a) => a.packageName !== app.packageName),
        };
      }
      return {
        selectedApps: [...state.selectedApps, app],
      };
    });
  },

  removeSelectedApp: (packageName) => {
    set((state) => ({
      selectedApps: state.selectedApps.filter((a) => a.packageName !== packageName),
    }));
  },

  removeSelectedFile: (fileId) => {
    set((state) => ({
      selectedFiles: state.selectedFiles.filter((f) => f.id !== fileId),
    }));
  },

  consumeSharedIntentPicker: () => set({ sharedIntentPickerPending: false }),

  clearSelectedFiles: () =>
    set({ selectedFiles: [], selectedFolders: [], selectedApps: [] }),
  setSelectedPeerId: (peerId) => set({ selectedPeerId: peerId }),

  setSelectedStreamMedia: (media) => set({ selectedStreamMedia: media, streamNotice: null }),
  clearStreamNotice: () => set({ streamNotice: null }),

  startStreamToPeer: async (peerId) => {
    const { selectedStreamMedia, peers, activeOutgoingStream } = get();
    if (!selectedStreamMedia) {
      return { ok: false, error: 'Pick a video or audio file first.' };
    }
    const peer = peers.find((p) => p.id === peerId);
    if (!peer) {
      return { ok: false, error: 'Choose a nearby device first.' };
    }
    if (activeOutgoingStream) {
      await stopNativeStream(
        activeOutgoingStream.streamId,
        activeOutgoingStream.peerIp,
        activeOutgoingStream.peerPort
      ).catch(() => undefined);
    }

    const safeName = sanitizeFileName(selectedStreamMedia.name);
    const mime = inferMediaMimeType(safeName, selectedStreamMedia.mime);
    if (!mime.startsWith('video/') && !mime.startsWith('audio/')) {
      return { ok: false, error: 'Only video or audio files can be streamed.' };
    }

    set({ streamNotice: null });
    try {
      const result = await startNativeStream({
        peer,
        uriString: selectedStreamMedia.uri,
        fileName: safeName,
        size: selectedStreamMedia.size,
        mime,
      });
      if (!result.ok || !result.accepted) {
        const msg = result.reason || 'Stream declined or expired';
        set({
          activeOutgoingStream: null,
          streamNotice: msg,
          statusBanner: msg,
          statusBannerTone: 'warning',
        });
        return { ok: false, error: msg };
      }
      set({
        activeOutgoingStream: {
          streamId: result.streamId,
          direction: 'outgoing',
          status: 'active',
          fileName: result.fileName ?? safeName,
          size: result.size ?? selectedStreamMedia.size,
          mime: result.mime ?? mime,
          url: result.url ?? '',
          peerIp: peer.ip,
          peerPort: peer.port,
          peerName: peer.name,
        },
        statusBanner: `Streaming to ${peer.name}`,
        statusBannerTone: 'info',
      });
      return { ok: true };
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Could not start stream';
      set({
        activeOutgoingStream: null,
        streamNotice: msg,
        statusBanner: msg,
        statusBannerTone: 'warning',
      });
      return { ok: false, error: msg };
    }
  },

  stopOutgoingStream: async () => {
    const active = get().activeOutgoingStream;
    if (!active) return;
    set({
      activeOutgoingStream: null,
      streamNotice: 'Stream stopped',
      statusBanner: 'Stream stopped',
      statusBannerTone: 'info',
    });
    await stopNativeStream(active.streamId, active.peerIp, active.peerPort).catch(() => undefined);
  },

  stopIncomingStream: async () => {
    const active = get().activeIncomingStream;
    if (!active) return;
    set({
      activeIncomingStream: null,
      streamNotice: 'Stream stopped',
      statusBanner: 'Stream stopped',
      statusBannerTone: 'info',
    });
    await stopNativeStream(active.streamId, active.peerIp, active.peerPort).catch(() => undefined);
  },

  acceptIncomingStream: async () => {
    const req = get().incomingStream;
    if (!req) return;
    set({ incomingStream: null });

    const accepted = await respondToIncomingStreamRequest(req.requestId, true).catch(() => false);
    if (!accepted) {
      const msg = 'Stream request expired or was stopped';
      set({ statusBanner: msg, statusBannerTone: 'warning', streamNotice: msg });
      return;
    }

    const activeState: ActiveStreamState = {
      streamId: req.streamId,
      direction: 'incoming',
      status: 'active',
      fileName: req.fileName,
      size: req.size,
      mime: req.mime,
      url: req.url,
      peerIp: req.senderIp,
      peerPort: req.senderPort || PROTOCOL_PORT,
      peerName: req.name,
      noPlayerMessage: null,
    };
    set({ activeIncomingStream: activeState });

    const openRes = await openStreamInExternalPlayer(req.url, req.mime, req.fileName);
    if (!openRes.opened) {
      const msg =
        openRes.message ||
        (openRes.noPlayer
          ? 'No media player can open this stream. Install VLC to play it.'
          : 'Could not open a media player for this stream.');
      set((state) => ({
        activeIncomingStream:
          state.activeIncomingStream?.streamId === req.streamId
            ? { ...state.activeIncomingStream, noPlayerMessage: msg }
            : state.activeIncomingStream,
        streamNotice: msg,
        statusBanner: msg,
        statusBannerTone: 'warning',
      }));
    } else {
      set({
        statusBanner: `Opening ${req.fileName} in media player`,
        statusBannerTone: 'info',
      });
    }
  },

  declineIncomingStream: async (reason = 'Declined by user') => {
    const req = get().incomingStream;
    if (!req) return;
    set({ incomingStream: null });
    await respondToIncomingStreamRequest(req.requestId, false, reason).catch(() => undefined);
    set({ statusBanner: 'Stream declined', statusBannerTone: 'info' });
  },

  reopenIncomingStreamPlayer: async () => {
    const active = get().activeIncomingStream;
    if (!active) return;
    const openRes = await openStreamInExternalPlayer(active.url, active.mime, active.fileName);
    if (!openRes.opened) {
      const msg =
        openRes.message ||
        'No media player can open this stream. Install VLC to play it.';
      set((state) => ({
        activeIncomingStream: state.activeIncomingStream
          ? { ...state.activeIncomingStream, noPlayerMessage: msg }
          : null,
        streamNotice: msg,
        statusBanner: msg,
        statusBannerTone: 'warning',
      }));
    }
  },

  sendSelectedFiles: async () => {
    const {
      selectedFiles,
      selectedFolders,
      selectedApps,
      selectedPeerId,
      peers,
      localDeviceId,
      localDeviceName,
      localPort,
    } = get();
    if (selectedFiles.length === 0 && selectedApps.length === 0) {
      return { ok: false, error: 'Pick at least one item first.' };
    }
    const peer = peers.find((p) => p.id === selectedPeerId);
    if (!peer) {
      return { ok: false, error: 'Choose or connect to a nearby device first.' };
    }

    const preparedAppFiles: FileDescriptor[] = [];
    if (selectedApps.length > 0) {
      set({
        statusBanner:
          selectedApps.length === 1
            ? `Preparing ${selectedApps[0].name}`
            : `Preparing ${selectedApps.length} apps`,
        statusBannerTone: 'info',
      });
      try {
        for (let i = 0; i < selectedApps.length; i++) {
          const app = selectedApps[i];
          const archive = await prepareAppArchive(app.packageName);
          const safeName = sanitizeFileName(archive.fileName);
          preparedAppFiles.push({
            id: nextUniqueId('app'),
            name: safeName,
            size: Math.max(0, Math.round(archive.size)),
            mimeType: archive.mimeType || 'application/octet-stream',
            category: 'other',
            uri: archive.uriString,
          });
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Could not prepare selected app';
        set({ statusBanner: msg, statusBannerTone: 'warning' });
        return { ok: false, error: msg };
      }
    }

    const allFiles: FileDescriptor[] = [...selectedFiles, ...preparedAppFiles];
    if (allFiles.length === 0) {
      return { ok: false, error: 'No files ready to send.' };
    }

    const chunkPlan = buildChunkedSendPlan(allFiles, selectedFolders, MAX_FILES_PER_REQUEST);
    const preparedBatches = chunkPlan.map((chunk) => {
      const placeholderSession = nextUniqueId('pending');
      const records: TransferRecord[] = chunk.rows.map((group) =>
        sanitizeTransferRecord({
          id: nextUniqueId('out'),
          sessionId: placeholderSession,
          fileId: group.kind === 'file' ? group.files[0]?.id : undefined,
          direction: 'sent',
          status: 'queued',
          peer,
          files: group.files,
          folder: group.folder,
          completedFileCount: 0,
          totalBytes: group.totalBytes,
          transferredBytes: 0,
          speedBytesPerSec: 0,
          etaSeconds: null,
          dateGroup: 'Session',
          timestampLabel: nowTimeLabel(),
          speedHistory: [{ label: '0s', mbps: 0 }],
          resumable: true,
          verifiedSha256: false,
        })
      );
      return {
        files: chunk.files,
        records,
        placeholderIds: new Set(records.map((r) => r.id)),
      };
    });

    const allNewRecords = preparedBatches.flatMap((b) => b.records);
    const allPlaceholderIds = new Set(allNewRecords.map((r) => r.id));

    set((state) => ({
      transfers: [...allNewRecords, ...state.transfers],
      selectedFiles: [],
      selectedFolders: [],
      selectedApps: [],
      statusBanner: `Waiting for ${peer.name} to accept`,
      statusBannerTone: 'info',
    }));

    const requestAndActivateBatch = async (
      batch: (typeof preparedBatches)[number]
    ): Promise<{ accepted: boolean; sessionId?: string; token?: string; error?: string }> => {
      const response = await requestTransferToPeer({
        peer,
        sender: {
          id: localDeviceId,
          name: localDeviceName,
          type: 'phone',
          port: localPort,
          version: PROTOCOL_VERSION,
        },
        files: batch.files,
        folders: selectedFolders,
      });

      if (!response.accepted) {
        const reason = response.reason ?? 'Transfer declined';
        set((state) => ({
          transfers: state.transfers.map((t) =>
            batch.placeholderIds.has(t.id) && t.status !== 'cancelled'
              ? { ...t, status: 'failed', errorMessage: reason }
              : t
          ),
        }));
        return { accepted: false, error: reason };
      }

      const resolvedSessionId = response.sessionId || response.token.slice(0, 24);
      const activeRows = get().transfers.filter(
        (t) => batch.placeholderIds.has(t.id) && t.status !== 'cancelled'
      );
      if (activeRows.length === 0) {
        await cancelNativeSession(peer, resolvedSessionId, response.token).catch(() => undefined);
        return { accepted: false, error: 'Transfer cancelled' };
      }

      set((state) => ({
        transfers: state.transfers.map((t) =>
          batch.placeholderIds.has(t.id)
            ? {
                ...t,
                sessionId: resolvedSessionId,
                token: response.token,
                status: t.status === 'cancelled' ? 'cancelled' : 'sending',
              }
            : t
        ),
      }));

      syncForegroundTransferNotice(get().transfers);
      return { accepted: true, sessionId: resolvedSessionId, token: response.token };
    };

    try {
      const firstBatch = preparedBatches[0];
      const firstOutcome = await requestAndActivateBatch(firstBatch);
      if (!firstOutcome.accepted || !firstOutcome.sessionId || !firstOutcome.token) {
        // Mark any remaining queued chunks as failed if the initial batch failed/declined.
        if (preparedBatches.length > 1) {
          set((state) => ({
            transfers: state.transfers.map((t) =>
              allPlaceholderIds.has(t.id) && t.status === 'queued'
                ? { ...t, status: 'failed', errorMessage: firstOutcome.error ?? 'Transfer declined' }
                : t
            ),
          }));
        }
        syncForegroundTransferNotice(get().transfers);
        return { ok: false, error: firstOutcome.error ?? 'Transfer declined' };
      }

      void (async () => {
        await runUploadBatch(
          firstBatch.records[0].id,
          peer,
          firstOutcome.sessionId!,
          firstOutcome.token!,
          undefined,
          firstBatch.files
        );

        for (let b = 1; b < preparedBatches.length; b++) {
          const nextBatch = preparedBatches[b];
          const remainingActive = get().transfers.some(
            (t) => nextBatch.placeholderIds.has(t.id) && t.status !== 'cancelled'
          );
          if (!remainingActive) continue;

          try {
            const nextOutcome = await requestAndActivateBatch(nextBatch);
            if (!nextOutcome.accepted || !nextOutcome.sessionId || !nextOutcome.token) {
              continue;
            }
            await runUploadBatch(
              nextBatch.records[0].id,
              peer,
              nextOutcome.sessionId,
              nextOutcome.token,
              undefined,
              nextBatch.files
            );
          } catch (batchErr) {
            const batchMsg = batchErr instanceof Error ? batchErr.message : 'Transfer failed';
            set((state) => ({
              transfers: state.transfers.map((t) =>
                nextBatch.placeholderIds.has(t.id) && t.status !== 'cancelled'
                  ? { ...t, status: 'failed', errorMessage: batchMsg }
                  : t
              ),
            }));
            syncForegroundTransferNotice(get().transfers);
          }
        }
      })();
      return { ok: true };
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Transfer failed';
      set((state) => ({
        transfers: state.transfers.map((t) =>
          allPlaceholderIds.has(t.id) && t.status !== 'cancelled'
            ? { ...t, status: 'failed', errorMessage: msg }
            : t
        ),
      }));
      syncForegroundTransferNotice(get().transfers);
      return { ok: false, error: msg };
    }
  },

  installReceivedFile: async ({ savedUri, savedPath, fileName }) => {
    try {
      const res = await installNativePackage({ savedUri, savedPath, fileName });
      const msg =
        res.message ||
        (res.permissionRequired
          ? 'Allow "Install unknown apps" for LocalDrop, then tap Install again.'
          : res.started
          ? 'Opening Android app installer'
          : 'Could not launch Android installer');
      set({
        statusBanner: msg,
        statusBannerTone: res.started ? 'info' : 'warning',
      });
      return {
        ok: res.started,
        message: msg,
        permissionRequired: res.permissionRequired,
      };
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Could not launch Android installer';
      set({ statusBanner: msg, statusBannerTone: 'warning' });
      return { ok: false, message: msg };
    }
  },

  sendTextMessage: async (rawText, peerIdOverride) => {
    const trimmed = rawText.trim();
    if (!trimmed) {
      return { ok: false, error: 'Type or paste a message first.' };
    }
    const byteLen = utf8ByteLength(trimmed);
    if (byteLen > MAX_TEXT_MESSAGE_BYTES) {
      return { ok: false, error: 'Text message must be 64 KB or smaller.' };
    }
    const { peers, selectedPeerId, localDeviceId, localDeviceName, localPort } = get();
    const targetPeerId = peerIdOverride ?? selectedPeerId;
    const peer = peers.find((p) => p.id === targetPeerId);
    if (!peer) {
      return { ok: false, error: 'Choose or connect to a nearby device first.' };
    }

    const fileId = nextUniqueId('txt');
    const msgId = `out-txt-${fileId}`;
    const now = Date.now();
    const optimistic: TextMessageItem = {
      id: msgId,
      direction: 'sent',
      peerId: peer.id,
      peerName: peer.name,
      peerIp: peer.ip,
      text: trimmed,
      timestampMs: now,
      timestampLabel: nowTimeLabel(),
      status: 'sending',
    };
    set((state) => {
      const next = [...state.textMessages, optimistic].slice(-MAX_TEXT_HISTORY_ITEMS);
      void writeSavedTextHistory(next);
      return {
        textMessages: next,
        selectedPeerId: peer.id,
        statusBanner: `Sending message to ${peer.name}`,
        statusBannerTone: 'info',
      };
    });

    const updateMessage = (patch: Partial<TextMessageItem>) => {
      set((state) => {
        const next = state.textMessages.map((m) => (m.id === msgId ? { ...m, ...patch } : m));
        void writeSavedTextHistory(next);
        return { textMessages: next };
      });
    };

    try {
      const descriptor: FileDescriptor = {
        id: fileId,
        name: TEXT_MESSAGE_FILE_NAME,
        size: byteLen,
        mimeType: 'text/plain; charset=utf-8',
        category: 'documents',
        kind: 'text',
      };
      const response = await requestTransferToPeer({
        peer,
        sender: {
          id: localDeviceId,
          name: localDeviceName,
          type: 'phone',
          port: localPort,
          version: PROTOCOL_VERSION,
        },
        files: [descriptor],
      });
      if (!response.accepted || !response.token) {
        const reason = response.reason ?? 'Message declined';
        updateMessage({ status: 'failed', errorMessage: reason });
        set({ statusBanner: reason, statusBannerTone: 'warning' });
        return { ok: false, error: reason };
      }

      const resolvedSessionId = response.sessionId || response.token.slice(0, 24);
      const uploadRes = await uploadTextForSession({
        peer,
        sessionId: resolvedSessionId,
        token: response.token,
        fileId,
        fileName: TEXT_MESSAGE_FILE_NAME,
        textContent: trimmed,
        totalBytes: byteLen,
      });

      if (uploadRes.status !== 'completed') {
        const reason = uploadRes.reason ?? 'Could not send message';
        updateMessage({ status: 'failed', errorMessage: reason });
        set({ statusBanner: reason, statusBannerTone: 'warning' });
        return { ok: false, error: reason };
      }

      updateMessage({ status: 'sent', errorMessage: undefined });
      set({ statusBanner: `Message sent to ${peer.name}`, statusBannerTone: 'info' });
      return { ok: true };
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Could not send message';
      updateMessage({ status: 'failed', errorMessage: msg });
      set({ statusBanner: msg, statusBannerTone: 'warning' });
      return { ok: false, error: msg };
    }
  },

  clearTextHistory: () => {
    set({ textMessages: [] });
    void writeSavedTextHistory([]);
  },

  acceptIncoming: async (options) => {
    const incoming = get().incoming;
    if (!incoming) return;
    const alwaysAccept = options?.alwaysAccept === true;
    const { sessionId, peer, records } = buildIncomingTransferState(
      incoming.payload,
      incoming.senderIp,
      alwaysAccept || incoming.payload.trustedVerified === true
    );
    const recordIds = new Set(records.map((r) => r.id));

    // Register rows before releasing the sender so fast uploads never race ahead.
    set((state) => ({
      incoming: null,
      transfers: records.length > 0 ? [...records, ...state.transfers] : state.transfers,
      statusBanner:
        records.length > 0
          ? `Receiving from ${peer.name}`
          : `Receiving message from ${peer.name}`,
      statusBannerTone: 'info',
    }));

    try {
      const resolvedId = await respondToIncomingRequest(
        incoming.requestId,
        true,
        undefined,
        alwaysAccept
      );
      if (!resolvedId) {
        pendingIncomingTextBySession.delete(sessionId);
        set((state) => ({
          transfers: state.transfers.map((t) =>
            recordIds.has(t.id)
              ? { ...t, status: 'failed', errorMessage: 'Request expired before it was accepted' }
              : t
          ),
          ...(records.length === 0
            ? { statusBanner: 'Request expired before it was accepted', statusBannerTone: 'warning' as const }
            : {}),
        }));
      } else if (alwaysAccept) {
        const updatedTrusted = await getNativeTrustedDevices().catch(() => get().trustedDevices);
        set((state) => ({
          trustedDevices: updatedTrusted,
          peers: state.peers.map((p) => (p.id === peer.id ? { ...p, trusted: true } : p)),
          statusBanner: `Trusted ${peer.name} and receiving`,
          statusBannerTone: 'info',
        }));
      }
    } catch (e) {
      pendingIncomingTextBySession.delete(sessionId);
      const msg = e instanceof Error ? e.message : 'Could not accept transfer';
      set((state) => ({
        transfers: state.transfers.map((t) =>
          recordIds.has(t.id) ? { ...t, status: 'failed', errorMessage: msg } : t
        ),
        ...(records.length === 0
          ? { statusBanner: msg, statusBannerTone: 'warning' as const }
          : {}),
      }));
    }
  },

  declineIncoming: async () => {
    const incoming = get().incoming;
    if (!incoming) return;
    await respondToIncomingRequest(incoming.requestId, false, 'Declined by user');
    set({ incoming: null, statusBanner: 'Transfer declined' });
  },

  cancelTransfer: async (transferId) => {
    const target = get().transfers.find((t) => t.id === transferId);
    if (!target) return;
    const siblingActive = get().transfers.some(
      (t) =>
        t.id !== transferId &&
        t.sessionId === target.sessionId &&
        (t.status === 'queued' || t.status === 'sending' || t.status === 'receiving' || t.status === 'paused')
    );
    set((state) => ({
      transfers: state.transfers.map((t) =>
        t.id === transferId
          ? {
              ...t,
              status: 'cancelled',
              speedBytesPerSec: 0,
              etaSeconds: null,
              disconnectedAtMs: undefined,
            }
          : t
      ),
    }));
    syncForegroundTransferNotice(get().transfers);
    if (!target.token && target.sessionId.startsWith('pending')) {
      return;
    }
    if (!siblingActive) {
      await cancelNativeSession(target.peer, target.sessionId, target.token).catch(() => undefined);
      return;
    }
    if (target.fileId) {
      await cancelNativeSession(
        target.peer,
        target.sessionId,
        target.token,
        target.fileId
      ).catch(() => undefined);
      return;
    }
    for (const file of target.files) {
      await cancelNativeSession(target.peer, target.sessionId, target.token, file.id).catch(
        () => undefined
      );
    }
  },

  retryTransfer: async (transferId) => {
    const target = get().transfers.find((t) => t.id === transferId);
    if (!target || target.direction !== 'sent') return;
    set((state) => ({
      transfers: state.transfers.map((t) =>
        t.id === transferId
          ? { ...t, status: 'queued', errorMessage: undefined, disconnectedAtMs: undefined }
          : t
      ),
    }));
    const { localDeviceId, localDeviceName, localPort, transfers } = get();
    const retryTarget = transfers.find((t) => t.id === transferId) ?? target;
    try {
      const response = await requestTransferToPeer({
        peer: retryTarget.peer,
        sender: {
          id: localDeviceId,
          name: localDeviceName,
          type: 'phone',
          port: localPort,
          version: PROTOCOL_VERSION,
        },
        files: retryTarget.files,
      });
      if (!response.accepted) {
        set((state) => ({
          transfers: state.transfers.map((t) =>
            t.id === transferId
              ? { ...t, status: 'failed', errorMessage: response.reason ?? 'Transfer declined' }
              : t
          ),
        }));
        return;
      }
      const resolvedSessionId = response.sessionId || response.token.slice(0, 24);
      set((state) => ({
        transfers: state.transfers.map((t) =>
          t.id === transferId
            ? {
                ...t,
                sessionId: resolvedSessionId,
                token: response.token,
                status: 'sending',
                transferredBytes: 0,
                errorMessage: undefined,
                disconnectedAtMs: undefined,
              }
            : t
        ),
      }));
      syncForegroundTransferNotice(get().transfers);
      void runUploadBatch(
        transferId,
        retryTarget.peer,
        resolvedSessionId,
        response.token
      );
    } catch (e) {
      set((state) => ({
        transfers: state.transfers.map((t) =>
          t.id === transferId
            ? { ...t, status: 'failed', errorMessage: e instanceof Error ? e.message : 'Retry failed' }
            : t
        ),
      }));
      syncForegroundTransferNotice(get().transfers);
    }
  },

  clearCompleted: () => {
    set((state) => ({
      transfers: state.transfers.filter(
        (t) => t.status !== 'completed' && t.status !== 'cancelled'
      ),
    }));
  },

  updateDeviceName: async (name) => {
    const parsed = DeviceNameSchema.safeParse(name);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid device name' };
    }
    try {
      const saved = (await updateServerDeviceName(parsed.data)) || parsed.data;
      set({
        localDeviceName: saved,
        statusBanner: 'Device name updated',
        statusBannerTone: 'info',
      });
      return { ok: true };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message : 'Could not update device name',
      };
    }
  },

  setSaveFolderId: async (id) => {
    set({
      saveFolderId: id,
      statusBanner: 'Save location updated',
      statusBannerTone: 'info',
    });
    await setNativeSaveFolder(id);
  },

  refreshTrustedDevices: async () => {
    try {
      const list = await getNativeTrustedDevices();
      const trustedIds = new Set(list.map((d) => d.id));
      set((state) => ({
        trustedDevices: list,
        peers: state.peers.map((p) => ({ ...p, trusted: trustedIds.has(p.id) })),
      }));
    } catch {
      // Keep current list if native bridge is temporarily unavailable.
    }
  },

  setAutoReceiveMode: async (mode) => {
    const clean: AutoReceiveMode =
      mode === 'trusted' || mode === 'everyone' ? mode : 'off';
    set({
      autoReceiveMode: clean,
      autoAcceptTrusted: clean === 'trusted',
    });
    try {
      const saved = await setNativeAutoReceiveMode(clean);
      set({
        autoReceiveMode: saved,
        autoAcceptTrusted: saved === 'trusted',
      });
    } catch {
      // Keep local choice if bridge call fails momentarily.
    }
  },

  setAutoAcceptTrusted: (val) => {
    void get().setAutoReceiveMode(val ? 'trusted' : 'off');
  },
  setWifiOnly: (val) => set({ wifiOnly: val }),
  setDarkMode: (enabled) => {
    set({ darkMode: enabled });
    void writeSavedDarkMode(enabled);
  },
}));
