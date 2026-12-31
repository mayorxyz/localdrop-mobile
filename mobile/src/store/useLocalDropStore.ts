import { create } from 'zustand';
import {
  NativeTransferProgressPayload,
  NativeTransferRequestPayload,
} from 'localdrop-native';
import {
  classifyFileCategory,
  DeviceInfo,
  DeviceNameSchema,
  FileDescriptor,
  ManualIpInputSchema,
  PROTOCOL_PORT,
  PROTOCOL_VERSION,
  sanitizeFileName,
  TransferRecord,
} from '../shared/protocol';
import {
  announcePeerNow,
  cancelNativeSession,
  fetchPeerInfoByIp,
  getNativeIdentityAndStorage,
  requestTransferToPeer,
  respondToIncomingRequest,
  setNativeSaveFolder,
  startLocalServer,
  startPeerDiscovery,
  stopLocalServer,
  stopPeerDiscovery,
  subscribeToNativeEvents,
  updateServerDeviceName,
  uploadFilesForSession,
} from '../services/transport';

export type TimelineFilter =
  | 'all'
  | 'sending'
  | 'received'
  | 'video'
  | 'images'
  | 'documents'
  | 'other';

export const SAVE_FOLDER_OPTIONS = [
  { id: 'downloads', label: 'Downloads / LocalDrop' },
  { id: 'documents', label: 'Documents / LocalDrop' },
  { id: 'movies', label: 'Movies / LocalDrop' },
  { id: 'pictures', label: 'Pictures / LocalDrop' },
];

function nowTimeLabel(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

interface IncomingSheetState {
  requestId: string;
  senderIp: string;
  payload: NativeTransferRequestPayload;
}

interface LocalDropStore {
  localDeviceId: string;
  localDeviceName: string;
  localIp: string;
  localPort: number;
  freeStorageBytes: number | null;
  serverRunning: boolean;
  discovering: boolean;
  saveFolderId: string;
  autoAcceptTrusted: boolean;
  wifiOnly: boolean;
  filter: TimelineFilter;
  peers: DeviceInfo[];
  transfers: TransferRecord[];
  selectedFiles: FileDescriptor[];
  selectedPeerId: string | null;
  incoming: IncomingSheetState | null;
  statusBanner: string | null;
  fileProgressBySession: Record<string, Record<string, number>>;
  fileStatusBySession: Record<string, Record<string, NativeTransferProgressPayload['status']>>;

  initNative: () => Promise<() => void>;
  shutdownNative: () => Promise<void>;
  refreshDiscovery: () => Promise<void>;
  setFilter: (filter: TimelineFilter) => void;
  setStatusBanner: (msg: string | null) => void;
  connectByManualIp: (ip: string, port?: number) => Promise<{ ok: boolean; error?: string }>;
  togglePeerTrusted: (peerId: string) => void;
  removeTrustedPeer: (peerId: string) => void;
  addSelectedFiles: (files: FileDescriptor[]) => void;
  removeSelectedFile: (fileId: string) => void;
  clearSelectedFiles: () => void;
  setSelectedPeerId: (peerId: string | null) => void;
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
}

/**
 * Real event-driven store for Android builds.
 * Contains zero hard-coded sample devices, IPs, files, history, or speeds.
 */
export const useLocalDropStore = create<LocalDropStore>((set, get) => ({
  localDeviceId: '',
  localDeviceName: 'Android Phone',
  localIp: '',
  localPort: PROTOCOL_PORT,
  freeStorageBytes: null,
  serverRunning: false,
  discovering: false,
  saveFolderId: 'downloads',
  autoAcceptTrusted: false,
  wifiOnly: true,
  filter: 'all',
  peers: [],
  transfers: [],
  selectedFiles: [],
  selectedPeerId: null,
  incoming: null,
  statusBanner: null,
  fileProgressBySession: {},
  fileStatusBySession: {},

  initNative: async () => {
    const unsubscribe = subscribeToNativeEvents({
      onServerState: (running, localIp, port) => {
        set({ serverRunning: running, localIp, localPort: port });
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

          updated[existingIdx] = {
            ...current,
            status: overallStatus,
            transferredBytes: Math.min(current.totalBytes, sessionTotalTransferred),
            speedBytesPerSec: overallStatus === 'completed' ? 0 : event.speedBytesPerSec,
            etaSeconds: overallStatus === 'completed' ? 0 : event.etaSeconds,
            errorMessage: event.errorMessage ?? current.errorMessage,
            savedPath: event.savedPath ?? current.savedPath,
            verifiedSha256: event.sha256 ? true : current.verifiedSha256,
            speedHistory: [
              ...current.speedHistory.slice(-11),
              { label: nowTimeLabel(), mbps },
            ],
          };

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

    try {
      const { deviceId, freeStorageBytes } = await getNativeIdentityAndStorage();
      set({ localDeviceId: deviceId, freeStorageBytes });

      const state = await startLocalServer(get().localPort, get().localDeviceName);
      set({
        serverRunning: state.running,
        localIp: state.localIp,
        localPort: state.port,
      });

      const discOk = await startPeerDiscovery(get().localPort, get().localDeviceName);
      set({ discovering: discOk });
    } catch (e) {
      set({
        serverRunning: false,
        discovering: false,
        statusBanner: e instanceof Error ? e.message : 'Failed to start local services',
      });
    }

    return unsubscribe;
  },

  shutdownNative: async () => {
    await stopPeerDiscovery();
    await stopLocalServer();
    set({ serverRunning: false, discovering: false });
  },

  refreshDiscovery: async () => {
    await announcePeerNow();
  },

  setFilter: (filter) => set({ filter }),
  setStatusBanner: (msg) => set({ statusBanner: msg }),

  connectByManualIp: async (ip, port = PROTOCOL_PORT) => {
    const parsed = ManualIpInputSchema.safeParse({ ip, port });
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid IP address' };
    }
    try {
      const peer = await fetchPeerInfoByIp(parsed.data.ip, parsed.data.port);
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
        error: e instanceof Error ? e.message : 'Could not reach device on port 53318',
      };
    }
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

      const current = get().transfers.find((t) => t.id === placeholderSession);
      if (!current || current.status === 'cancelled') {
        await cancelNativeSession(peer, response.sessionId, response.token).catch(() => undefined);
        return { ok: false, error: 'Transfer cancelled' };
      }

      set((state) => ({
        transfers: state.transfers.map((t) =>
          t.id === placeholderSession
            ? { ...t, sessionId: response.sessionId, token: response.token, status: 'sending' }
            : t
        ),
      }));

      // Upload in the background so the user immediately sees live progress on
      // the Transfers tab instead of waiting on the Send screen.
      void uploadFilesForSession({ peer, files: selectedFiles }, response).catch((e) => {
        const msg = e instanceof Error ? e.message : 'Transfer failed';
        set((state) => ({
          transfers: state.transfers.map((t) =>
            t.id === placeholderSession && t.status !== 'cancelled' && t.status !== 'completed'
              ? { ...t, status: 'failed', errorMessage: msg }
              : t
          ),
        }));
      });
      return { ok: true };
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Transfer failed';
      set((state) => ({
        transfers: state.transfers.map((t) =>
          t.id === placeholderSession ? { ...t, status: 'failed', errorMessage: msg } : t
        ),
      }));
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
    await cancelNativeSession(target.peer, target.sessionId, target.token);
    set((state) => ({
      transfers: state.transfers.map((t) =>
        t.id === transferId
          ? { ...t, status: 'cancelled', speedBytesPerSec: 0, etaSeconds: null }
          : t
      ),
    }));
  },

  retryTransfer: async (transferId) => {
    const target = get().transfers.find((t) => t.id === transferId);
    if (!target || target.direction !== 'sent') return;
    set((state) => ({
      transfers: state.transfers.map((t) =>
        t.id === transferId
          ? { ...t, status: 'queued', errorMessage: undefined }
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
      set((state) => ({
        transfers: state.transfers.map((t) =>
          t.id === transferId
            ? {
                ...t,
                sessionId: response.sessionId,
                token: response.token,
                status: 'sending',
                transferredBytes: 0,
                errorMessage: undefined,
              }
            : t
        ),
      }));
      void uploadFilesForSession(
        { peer: retryTarget.peer, files: retryTarget.files },
        response
      ).catch((e) => {
        const msg = e instanceof Error ? e.message : 'Retry failed';
        set((state) => ({
          transfers: state.transfers.map((t) =>
            t.id === transferId && t.status !== 'cancelled' && t.status !== 'completed'
              ? { ...t, status: 'failed', errorMessage: msg }
              : t
          ),
        }));
      });
    } catch (e) {
      set((state) => ({
        transfers: state.transfers.map((t) =>
          t.id === transferId
            ? { ...t, status: 'failed', errorMessage: e instanceof Error ? e.message : 'Retry failed' }
            : t
        ),
      }));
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
    set({ localDeviceName: parsed.data, statusBanner: 'Device name updated' });
    await updateServerDeviceName(parsed.data);
    return { ok: true };
  },

  setSaveFolderId: async (id) => {
    set({ saveFolderId: id, statusBanner: 'Save folder updated' });
    await setNativeSaveFolder(id);
  },

  setAutoAcceptTrusted: (val) => set({ autoAcceptTrusted: val }),
  setWifiOnly: (val) => set({ wifiOnly: val }),
}));
