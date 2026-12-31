import { AppState, AppStateStatus } from 'react-native';
import * as FileSystem from 'expo-file-system';
import { create } from 'zustand';
import {
  NativeIncomingStreamRequest,
  NativeSaveLocation,
  NativeTransferProgressPayload,
  NativeTransferRequestPayload,
} from 'localdrop-native';
import {
  checkRequiredAndroidPermissions,
  requestRequiredAndroidPermissions,
  RequiredPermissionsState,
} from '../services/permissions';
import {
  classifyFileCategory,
  DeviceInfo,
  DeviceNameSchema,
  FileDescriptor,
  inferMediaMimeType,
  ManualIpInputSchema,
  PROTOCOL_PORT,
  PROTOCOL_VERSION,
  sanitizeFileName,
  TRANSFER_TOKEN_EXPIRY_MS,
  TransferRecord,
} from '../shared/protocol';
import {
  announcePeerNow,
  cancelNativeSession,
  fetchPeerInfoByIp,
  getNativeIdentityAndStorage,
  getNativeDiscoveryStatus,
  getNativeLocalIps,
  getNativeSaveLocation,
  getRemoteUploadStatus,
  openStreamInExternalPlayer,
  requestTransferToPeer,
  resetNativeSaveFolder,
  respondToIncomingRequest,
  respondToIncomingStreamRequest,
  restartPeerDiscovery,
  sendHelloToPeer,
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
  updateServerDeviceName,
  uploadFilesForSession,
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
  resumeOffsets?: Record<string, number>
): Promise<void> {
  const state = useLocalDropStore.getState();
  const record = state.transfers.find((t) => t.id === recordId);
  if (!record || record.status === 'cancelled') return;

  const statusMap = state.fileStatusBySession[sessionId] ?? {};
  // Completed files are never resent.
  const pendingFiles = record.files.filter((f) => statusMap[f.id] !== 'completed');
  if (pendingFiles.length === 0) {
    useLocalDropStore.setState((prev) => {
      const nextTransfers = prev.transfers.map((t) =>
        t.id === recordId
          ? {
              ...t,
              status: 'completed' as const,
              transferredBytes: t.totalBytes,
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
        if (t.id !== recordId) return t;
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
        t.id === recordId && t.status !== 'cancelled' && t.status !== 'completed'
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
  autoAcceptTrusted: boolean;
  wifiOnly: boolean;
  darkMode: boolean;
  filter: TimelineFilter;
  peers: DeviceInfo[];
  transfers: TransferRecord[];
  selectedFiles: FileDescriptor[];
  selectedPeerId: string | null;
  incoming: IncomingSheetState | null;
  incomingStream: NativeIncomingStreamRequest | null;
  selectedStreamMedia: StreamMediaSelection | null;
  activeOutgoingStream: ActiveStreamState | null;
  activeIncomingStream: ActiveStreamState | null;
  streamNotice: string | null;
  statusBanner: string | null;
  statusBannerTone: 'info' | 'warning';
  fileProgressBySession: Record<string, Record<string, number>>;
  fileStatusBySession: Record<string, Record<string, NativeTransferProgressPayload['status']>>;

  initNative: () => Promise<() => void>;
  shutdownNative: () => Promise<void>;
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
  connectByManualIp: (ip: string, port?: number) => Promise<{ ok: boolean; error?: string }>;
  connectByQrIps: (ips: string[], port?: number) => Promise<{ ok: boolean; error?: string }>;
  togglePeerTrusted: (peerId: string) => void;
  removeTrustedPeer: (peerId: string) => void;
  addSelectedFiles: (files: FileDescriptor[]) => void;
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
  acceptIncoming: () => Promise<void>;
  declineIncoming: () => Promise<void>;
  cancelTransfer: (transferId: string) => Promise<void>;
  retryTransfer: (transferId: string) => Promise<void>;
  clearCompleted: () => void;
  updateDeviceName: (name: string) => Promise<{ ok: boolean; error?: string }>;
  setSaveFolderId: (id: string) => Promise<void>;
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
  autoAcceptTrusted: false,
  wifiOnly: true,
  darkMode: false,
  filter: 'all',
  peers: [],
  transfers: [],
  selectedFiles: [],
  selectedPeerId: null,
  incoming: null,
  incomingStream: null,
  selectedStreamMedia: null,
  activeOutgoingStream: null,
  activeIncomingStream: null,
  streamNotice: null,
  statusBanner: null,
  statusBannerTone: 'info',
  fileProgressBySession: {},
  fileStatusBySession: {},

  initNative: async () => {
    void readSavedDarkMode().then((enabled) => {
      set({ darkMode: enabled });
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
          const merged: DeviceInfo = existing
            ? { ...existing, ...peer, trusted: existing.trusted, online: true }
            : peer;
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
      onProgress: (event: NativeTransferProgressPayload) => {
        set((state) => {
          const prevSessionFiles = state.fileProgressBySession[event.sessionId] ?? {};
          const nextSessionFiles = {
            ...prevSessionFiles,
            [event.fileId]: event.transferredBytes,
          };
          const prevStatuses = state.fileStatusBySession[event.sessionId] ?? {};
          const nextStatuses = {
            ...prevStatuses,
            [event.fileId]: event.status,
          };
          const sessionTotalTransferred = Object.values(nextSessionFiles).reduce(
            (sum, val) => sum + val,
            0
          );
          const mbps = Number((event.speedBytesPerSec / (1024 * 1024)).toFixed(1));

          const existingIdx = state.transfers.findIndex(
            (t) => t.sessionId === event.sessionId
          );

          if (existingIdx === -1) {
            return {
              fileProgressBySession: {
                ...state.fileProgressBySession,
                [event.sessionId]: nextSessionFiles,
              },
              fileStatusBySession: {
                ...state.fileStatusBySession,
                [event.sessionId]: nextStatuses,
              },
            };
          }

          const updated = [...state.transfers];
          const current = updated[existingIdx];
          // Preserve terminal cancelled/failed states if user cancelled or session expired.
          if (current.status === 'cancelled' && event.status !== 'completed') {
            return state;
          }

          const statuses = Object.values(nextStatuses);
          const expectedFiles = Math.max(1, current.files.length);
          const completedCount = statuses.filter((s) => s === 'completed').length;
          const anyFailed = statuses.includes('failed');
          const anyCancelled = statuses.includes('cancelled');
          const anyPaused = statuses.includes('paused');
          const anyActive = statuses.some(
            (s) => s === 'sending' || s === 'receiving' || s === 'queued'
          );
          const allCompleted = completedCount >= expectedFiles;
          const overallStatus: NativeTransferProgressPayload['status'] = allCompleted
            ? 'completed'
            : anyFailed
            ? 'failed'
            : anyCancelled && !anyActive
            ? 'cancelled'
            : anyPaused
            ? 'paused'
            : event.status === 'completed' || event.status === 'paused'
            ? current.status === 'queued'
              ? current.direction === 'sent'
                ? 'sending'
                : 'receiving'
              : current.status
            : event.status;

          const isNowPaused = overallStatus === 'paused';
          const isNowActive = overallStatus === 'sending' || overallStatus === 'receiving';
          updated[existingIdx] = {
            ...current,
            status: overallStatus,
            transferredBytes: Math.min(current.totalBytes, sessionTotalTransferred),
            speedBytesPerSec:
              overallStatus === 'completed' || isNowPaused ? 0 : event.speedBytesPerSec,
            etaSeconds:
              overallStatus === 'completed' ? 0 : isNowPaused ? null : event.etaSeconds,
            disconnectedAtMs: isNowPaused
              ? current.disconnectedAtMs ?? Date.now()
              : isNowActive || overallStatus === 'completed'
              ? undefined
              : current.disconnectedAtMs,
            errorMessage: isNowPaused
              ? event.errorMessage ?? 'Waiting for connection'
              : isNowActive || overallStatus === 'completed'
              ? undefined
              : event.errorMessage ?? current.errorMessage,
            savedPath: event.savedPath ?? current.savedPath,
            verifiedSha256: event.sha256 ? true : current.verifiedSha256,
            speedHistory: [
              ...current.speedHistory.slice(-11),
              { label: nowTimeLabel(), mbps },
            ],
          };

          if (overallStatus !== current.status) {
            syncForegroundTransferNotice(updated);
          }

          return {
            transfers: updated,
            fileProgressBySession: {
              ...state.fileProgressBySession,
              [event.sessionId]: nextSessionFiles,
            },
            fileStatusBySession: {
              ...state.fileStatusBySession,
              [event.sessionId]: nextStatuses,
            },
          };
        });
      },
    });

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
      const { deviceId, deviceName, freeStorageBytes, localIps, saveLocation } =
        await getNativeIdentityAndStorage();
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
        void get().restartDiscoveryOnResume();
        void get().refreshPermissions(false);
      }
    });

    return () => {
      clearInterval(expiryTimer);
      appStateSub.remove();
      unsubscribe();
    };
  },

  shutdownNative: async () => {
    await stopPeerDiscovery();
    await stopLocalServer();
    set({ serverRunning: false, discovering: false, multicastLockHeld: false });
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
    set((state) => ({
      peers: state.peers.map((p) => (p.id === peerId ? { ...p, trusted: !p.trusted } : p)),
    }));
  },

  removeTrustedPeer: (peerId) => {
    set((state) => ({
      peers: state.peers.map((p) => (p.id === peerId ? { ...p, trusted: false } : p)),
    }));
  },

  addSelectedFiles: (files) => {
    set((state) => {
      const clean = files.map((f) => {
        const name = sanitizeFileName(f.name);
        return { ...f, name, category: f.category ?? classifyFileCategory(name, f.mimeType) };
      });
      return { selectedFiles: [...state.selectedFiles, ...clean] };
    });
  },

  removeSelectedFile: (fileId) => {
    set((state) => ({
      selectedFiles: state.selectedFiles.filter((f) => f.id !== fileId),
    }));
  },

  clearSelectedFiles: () => set({ selectedFiles: [] }),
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
    const { selectedFiles, selectedPeerId, peers, localDeviceId, localDeviceName, localPort } =
      get();
    if (selectedFiles.length === 0) {
      return { ok: false, error: 'Pick at least one file first.' };
    }
    const peer = peers.find((p) => p.id === selectedPeerId);
    if (!peer) {
      return { ok: false, error: 'Choose or connect to a nearby device first.' };
    }

    const totalBytes = selectedFiles.reduce((acc, f) => acc + f.size, 0);
    const topFolders = new Set(
      selectedFiles
        .map((f) => (f.relativePath && f.relativePath.includes('/') ? f.relativePath.split('/')[0] : null))
        .filter((x): x is string => Boolean(x))
    );
    const derivedFolder =
      topFolders.size === 1
        ? {
            id: selectedFiles[0]?.folderId ?? `fld-${Date.now()}`,
            name: Array.from(topFolders)[0],
            fileCount: selectedFiles.length,
            totalSize: totalBytes,
          }
        : undefined;

    const placeholderSession = `pending-${Date.now()}`;
    const newRecord: TransferRecord = {
      id: placeholderSession,
      sessionId: placeholderSession,
      direction: 'sent',
      status: 'queued',
      peer,
      files: selectedFiles,
      folder: derivedFolder,
      totalBytes,
      transferredBytes: 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
      dateGroup: 'Session',
      timestampLabel: nowTimeLabel(),
      speedHistory: [{ label: '0s', mbps: 0 }],
      resumable: true,
      verifiedSha256: false,
    };

    set((state) => ({
      transfers: [newRecord, ...state.transfers],
      selectedFiles: [],
      statusBanner: `Waiting for ${peer.name} to accept`,
    }));

    try {
      const response = await requestTransferToPeer({
        peer,
        sender: {
          id: localDeviceId,
          name: localDeviceName,
          type: 'phone',
          port: localPort,
          version: PROTOCOL_VERSION,
        },
        files: selectedFiles,
      });

      if (!response.accepted) {
        set((state) => ({
          transfers: state.transfers.map((t) =>
            t.id === placeholderSession
              ? {
                  ...t,
                  status: 'failed',
                  errorMessage: response.reason ?? 'Transfer declined',
                }
              : t
          ),
        }));
        return { ok: false, error: response.reason ?? 'Transfer declined' };
      }

      const resolvedSessionId = response.sessionId || response.token.slice(0, 24);
      const current = get().transfers.find((t) => t.id === placeholderSession);
      if (!current || current.status === 'cancelled') {
        await cancelNativeSession(peer, resolvedSessionId, response.token).catch(() => undefined);
        return { ok: false, error: 'Transfer cancelled' };
      }

      set((state) => ({
        transfers: state.transfers.map((t) =>
          t.id === placeholderSession
            ? { ...t, sessionId: resolvedSessionId, token: response.token, status: 'sending' }
            : t
        ),
      }));

      // Upload in the background so the user immediately sees live progress on
      // the Transfers tab instead of waiting on the Send screen.
      syncForegroundTransferNotice(get().transfers);
      void runUploadBatch(
        placeholderSession,
        peer,
        resolvedSessionId,
        response.token
      );
      return { ok: true };
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Transfer failed';
      set((state) => ({
        transfers: state.transfers.map((t) =>
          t.id === placeholderSession ? { ...t, status: 'failed', errorMessage: msg } : t
        ),
      }));
      syncForegroundTransferNotice(get().transfers);
      return { ok: false, error: msg };
    }
  },

  acceptIncoming: async () => {
    const incoming = get().incoming;
    if (!incoming) return;
    const sessionId = incoming.payload.sessionId ?? incoming.requestId;

    const peer: DeviceInfo = {
      ...incoming.payload.sender,
      ip: incoming.senderIp,
      online: true,
      trusted: false,
      lastSeenMs: Date.now(),
      platform: 'Sender',
    };

    const topFolders = new Set(
      incoming.payload.files
        .map((f) => (f.relativePath && f.relativePath.includes('/') ? f.relativePath.split('/')[0] : null))
        .filter((x): x is string => Boolean(x))
    );
    const derivedFolder =
      incoming.payload.folders && incoming.payload.folders.length === 1
        ? incoming.payload.folders[0]
        : topFolders.size === 1
        ? {
            id: incoming.payload.files[0]?.folderId ?? `fld-${sessionId}`,
            name: Array.from(topFolders)[0],
            fileCount: incoming.payload.files.length,
            totalSize: incoming.payload.totalSize,
          }
        : undefined;

    const record: TransferRecord = {
      id: `in-${sessionId}`,
      sessionId,
      direction: 'received',
      status: 'receiving',
      peer,
      files: incoming.payload.files.map((f) => ({
        ...f,
        folderId: f.folderId ?? undefined,
        relativePath: f.relativePath ?? undefined,
      })),
      folder: derivedFolder,
      totalBytes: incoming.payload.totalSize,
      transferredBytes: 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
      dateGroup: 'Session',
      timestampLabel: nowTimeLabel(),
      speedHistory: [{ label: '0s', mbps: 0 }],
      resumable: true,
      verifiedSha256: false,
    };

    // Register the record before releasing the sender so fast uploads never race
    // ahead of the timeline entry.
    set((state) => ({
      incoming: null,
      transfers: [record, ...state.transfers],
      statusBanner: `Receiving from ${peer.name}`,
    }));

    try {
      const resolvedId = await respondToIncomingRequest(incoming.requestId, true);
      if (!resolvedId) {
        set((state) => ({
          transfers: state.transfers.map((t) =>
            t.id === record.id
              ? { ...t, status: 'failed', errorMessage: 'Request expired before it was accepted' }
              : t
          ),
        }));
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Could not accept transfer';
      set((state) => ({
        transfers: state.transfers.map((t) =>
          t.id === record.id ? { ...t, status: 'failed', errorMessage: msg } : t
        ),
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
    await cancelNativeSession(target.peer, target.sessionId, target.token).catch(() => undefined);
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

  setAutoAcceptTrusted: (val) => set({ autoAcceptTrusted: val }),
  setWifiOnly: (val) => set({ wifiOnly: val }),
  setDarkMode: (enabled) => {
    set({ darkMode: enabled });
    void writeSavedDarkMode(enabled);
  },
}));
