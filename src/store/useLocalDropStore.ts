import { create } from 'zustand';
import {
  classifyFileCategory,
  DeviceInfo,
  DeviceNameSchema,
  FileDescriptor,
  FolderDescriptor,
  hasEnoughFreeSpace,
  ManualIpInputSchema,
  PROTOCOL_PORT,
  PROTOCOL_VERSION,
  sanitizeFileName,
  sanitizeRelativePath,
  TransferRecord,
  TransferRequest,
} from '../shared/protocol';
import { LocalDropBridge } from '../services/localDropTransport';

export type NavTab = 'transfers' | 'devices' | 'send' | 'stream' | 'settings';
export type TimelineFilter =
  | 'all'
  | 'sending'
  | 'received'
  | 'video'
  | 'images'
  | 'documents'
  | 'other';

export type DevicesViewState = 'ready' | 'searching' | 'empty';
export type TextScaleOption = 1 | 1.15 | 1.3;

export const LOCAL_DEVICE_AVATAR = '/src/assets/images/user_device_avatar_1798657441965.jpg';

export const SAVE_FOLDER_OPTIONS = [
  { id: 'downloads', label: 'Downloads / LocalDrop', path: '/storage/emulated/0/Download/LocalDrop' },
  { id: 'documents', label: 'Documents / LocalDrop', path: '/storage/emulated/0/Documents/LocalDrop' },
  { id: 'movies', label: 'Movies / LocalDrop', path: '/storage/emulated/0/Movies/LocalDrop' },
  { id: 'pictures', label: 'Pictures / LocalDrop', path: '/storage/emulated/0/Pictures/LocalDrop' },
];

function nowTimeLabel(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

function loadPersistedSettings() {
  try {
    const raw = localStorage.getItem('localdrop-settings-v1');
    if (!raw) return null;
    return JSON.parse(raw) as {
      localDeviceName?: string;
      saveFolderId?: string;
      autoAcceptTrusted?: boolean;
      wifiOnly?: boolean;
    };
  } catch {
    return null;
  }
}

function persistSettings(data: {
  localDeviceName: string;
  saveFolderId: string;
  autoAcceptTrusted: boolean;
  wifiOnly: boolean;
}) {
  try {
    localStorage.setItem('localdrop-settings-v1', JSON.stringify(data));
  } catch {
    // ignore storage errors
  }
}

const saved = loadPersistedSettings();

interface LocalDropState {
  bridge: LocalDropBridge | null;
  activeTab: NavTab;
  filter: TimelineFilter;
  localDeviceId: string;
  localDeviceName: string;
  localIp: string;
  localPort: number;
  serverRunning: boolean;
  freeStorageBytes: number | null;
  saveFolderId: string;
  autoAcceptTrusted: boolean;
  wifiOnly: boolean;
  peers: DeviceInfo[];
  devicesViewState: DevicesViewState;
  transfers: TransferRecord[];
  incomingRequestId: string | null;
  incomingSenderIp: string | null;
  incomingRequest: TransferRequest | null;
  selectedFiles: FileDescriptor[];
  selectedPeerId: string | null;
  showQrModal: boolean;
  showScanModal: boolean;
  showManualIpModal: boolean;
  textScale: TextScaleOption;
  reducedMotion: boolean;
  statusBanner: string | null;

  // Bridge lifecycle
  attachBridge: (bridge: LocalDropBridge) => Promise<() => void>;
  announceNow: () => Promise<void>;

  // Navigation & UI
  setActiveTab: (tab: NavTab) => void;
  setFilter: (filter: TimelineFilter) => void;
  setShowQrModal: (open: boolean) => void;
  setShowScanModal: (open: boolean) => void;
  setShowManualIpModal: (open: boolean) => void;
  setTextScale: (scale: TextScaleOption) => void;
  setReducedMotion: (reduced: boolean) => void;
  setStatusBanner: (msg: string | null) => void;

  // Devices
  setDevicesViewState: (state: DevicesViewState) => void;
  addManualPeer: (ip: string, port?: number) => Promise<{ ok: boolean; error?: string }>;
  togglePeerTrusted: (peerId: string) => void;
  removeTrustedPeer: (peerId: string) => void;

  // Send builder
  addSelectedFiles: (files: FileDescriptor[]) => void;
  removeSelectedFile: (fileId: string) => void;
  clearSelectedFiles: () => void;
  setSelectedPeerId: (peerId: string | null) => void;
  startSendTransfer: () => Promise<{ ok: boolean; error?: string }>;

  // Transfers
  pauseTransfer: (id: string) => void;
  resumeTransfer: (id: string) => void;
  cancelTransfer: (id: string) => Promise<void>;
  retryTransfer: (id: string) => Promise<void>;
  clearCompleted: () => void;
  clearAllData: () => void;
  registerSimulatedTransfer: (params: {
    sessionId: string;
    peer: DeviceInfo;
    files: FileDescriptor[];
    direction: 'sent' | 'received';
    folder?: FolderDescriptor;
  }) => void;

  // Incoming request
  acceptIncomingRequest: () => Promise<void>;
  declineIncomingRequest: () => Promise<void>;

  // Settings
  updateDeviceName: (name: string) => { ok: boolean; error?: string };
  setSaveFolderId: (id: string) => void;
  setAutoAcceptTrusted: (val: boolean) => void;
  setWifiOnly: (val: boolean) => void;
}

/**
 * Pure event-driven Zustand store with ZERO hard-coded sample devices, IPs,
 * files, history, stats, or speeds. All preview mocks live solely in
 * /src/services/previewMockBridge.ts.
 */
export const useLocalDropStore = create<LocalDropState>((set, get) => ({
  bridge: null,
  activeTab: 'transfers',
  filter: 'all',
  localDeviceId: '',
  localDeviceName: saved?.localDeviceName ?? 'This device',
  localIp: '',
  localPort: PROTOCOL_PORT,
  serverRunning: false,
  freeStorageBytes: null,
  saveFolderId: saved?.saveFolderId ?? 'downloads',
  autoAcceptTrusted: saved?.autoAcceptTrusted ?? false,
  wifiOnly: saved?.wifiOnly ?? true,
  peers: [],
  devicesViewState: 'searching',
  transfers: [],
  incomingRequestId: null,
  incomingSenderIp: null,
  incomingRequest: null,
  selectedFiles: [],
  selectedPeerId: null,
  showQrModal: false,
  showScanModal: false,
  showManualIpModal: false,
  textScale: 1,
  reducedMotion: false,
  statusBanner: null,

  attachBridge: async (bridge) => {
    set({ bridge });
    const unsubscribe = bridge.subscribe({
      onServerState: (running, localIp, port) => {
        set({ serverRunning: running, localIp, localPort: port });
      },
      onFreeStorage: (bytes) => {
        set({ freeStorageBytes: bytes });
      },
      onStatusBanner: (message) => {
        set({ statusBanner: message });
      },
      onPeerDiscovered: (peer) => {
        if (peer.id && peer.id === get().localDeviceId) return;
        set((state) => {
          const existing = state.peers.find((p) => p.id === peer.id);
          const merged: DeviceInfo = existing
            ? { ...existing, ...peer, trusted: existing.trusted, online: true }
            : peer;
          const rest = state.peers.filter((p) => p.id !== peer.id);
          return {
            peers: [merged, ...rest],
            devicesViewState: 'ready',
            selectedPeerId: state.selectedPeerId ?? merged.id,
          };
        });
      },
      onPeerLost: ({ id }) => {
        set((state) => {
          const remaining = state.peers.filter((p) => p.id !== id);
          return {
            peers: remaining,
            devicesViewState: remaining.length > 0 ? 'ready' : 'empty',
            selectedPeerId:
              state.selectedPeerId === id ? remaining[0]?.id ?? null : state.selectedPeerId,
          };
        });
      },
      onIncomingRequest: ({ requestId, senderIp, request }) => {
        set({
          incomingRequestId: requestId,
          incomingSenderIp: senderIp,
          incomingRequest: request,
        });
      },
      onProgress: (event) => {
        set((state) => {
          const mbps = Number((event.speedBytesPerSec / (1024 * 1024)).toFixed(1));
          const idx = state.transfers.findIndex((t) => t.sessionId === event.sessionId);
          if (idx === -1) return state;

          const updated = [...state.transfers];
          const current = updated[idx];
          updated[idx] = {
            ...current,
            status: event.status,
            transferredBytes: Math.min(current.totalBytes, event.transferredBytes),
            speedBytesPerSec: event.speedBytesPerSec,
            etaSeconds: event.etaSeconds,
            errorMessage: event.errorMessage,
            verifiedSha256: event.status === 'completed',
            speedHistory: [
              ...current.speedHistory.slice(-11),
              { label: nowTimeLabel(), mbps },
            ],
          };
          return { transfers: updated };
        });
      },
    });

    const info = await bridge.start(get().localDeviceName, get().localPort);
    set({
      localDeviceId: info.deviceId,
      localIp: info.localIp,
      localPort: info.port,
      serverRunning: true,
    });

    return () => {
      unsubscribe();
      void bridge.stop();
    };
  },

  announceNow: async () => {
    const bridge = get().bridge;
    if (!bridge) return;
    set({ devicesViewState: 'searching' });
    await bridge.announceNow();
    window.setTimeout(() => {
      set((state) => ({
        devicesViewState: state.peers.length > 0 ? 'ready' : 'empty',
      }));
    }, 800);
  },

  setActiveTab: (tab) => set({ activeTab: tab }),
  setFilter: (filter) => set({ filter }),
  setShowQrModal: (open) => set({ showQrModal: open }),
  setShowScanModal: (open) => set({ showScanModal: open }),
  setShowManualIpModal: (open) => set({ showManualIpModal: open }),
  setTextScale: (scale) => set({ textScale: scale }),
  setReducedMotion: (reduced) => set({ reducedMotion: reduced }),
  setStatusBanner: (msg) => set({ statusBanner: msg }),
  setDevicesViewState: (state) => set({ devicesViewState: state }),

  addManualPeer: async (ip, port = PROTOCOL_PORT) => {
    const parsed = ManualIpInputSchema.safeParse({ ip, port });
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid IP address' };
    }
    const bridge = get().bridge;
    if (!bridge) {
      return { ok: false, error: 'Transport bridge not ready' };
    }
    try {
      const peer = await bridge.fetchPeerInfo(parsed.data.ip, parsed.data.port);
      set((state) => {
        const rest = state.peers.filter((p) => p.id !== peer.id && p.ip !== peer.ip);
        return {
          peers: [peer, ...rest],
          selectedPeerId: peer.id,
          devicesViewState: 'ready',
          showManualIpModal: false,
          statusBanner: `Connected to ${peer.name}`,
        };
      });
      return { ok: true };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message : 'Could not reach device',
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
      statusBanner: 'Removed from trusted devices',
    }));
  },

  addSelectedFiles: (files) => {
    set((state) => {
      const sanitized = files.map((f) => {
        const cleanName = sanitizeFileName(f.name);
        const cleanRel = f.relativePath ? sanitizeRelativePath(f.relativePath) : undefined;
        return {
          ...f,
          name: cleanName,
          relativePath: cleanRel || undefined,
          category: f.category ?? classifyFileCategory(cleanName, f.mimeType),
        };
      });
      const existingKeys = new Set(
        state.selectedFiles.map((s) => `${s.relativePath ?? s.name}-${s.size}`)
      );
      const unique = sanitized.filter(
        (s) => !existingKeys.has(`${s.relativePath ?? s.name}-${s.size}`)
      );
      return { selectedFiles: [...state.selectedFiles, ...unique] };
    });
  },

  removeSelectedFile: (fileId) => {
    set((state) => ({
      selectedFiles: state.selectedFiles.filter((f) => f.id !== fileId),
    }));
  },

  clearSelectedFiles: () => set({ selectedFiles: [] }),
  setSelectedPeerId: (peerId) => set({ selectedPeerId: peerId }),

  startSendTransfer: async () => {
    const { selectedFiles, selectedPeerId, peers, bridge, localDeviceId, localDeviceName, localPort } = get();
    if (selectedFiles.length === 0) {
      return { ok: false, error: 'Pick at least one file to send.' };
    }
    const peer = peers.find((p) => p.id === selectedPeerId);
    if (!peer) {
      return { ok: false, error: 'Choose or connect to a device first.' };
    }
    if (!bridge) {
      return { ok: false, error: 'Transport bridge not ready.' };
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
            id: selectedFiles[0].folderId ?? `fld-${Date.now()}`,
            name: Array.from(topFolders)[0],
            fileCount: selectedFiles.length,
            totalSize: totalBytes,
          }
        : undefined;

    const tempId = `pending-${Date.now()}`;
    const newTx: TransferRecord = {
      id: tempId,
      sessionId: tempId,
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
      speedHistory: [{ label: nowTimeLabel(), mbps: 0 }],
      resumable: true,
      verifiedSha256: false,
    };

    set((state) => ({
      transfers: [newTx, ...state.transfers],
      selectedFiles: [],
      activeTab: 'transfers',
      filter: 'all',
      statusBanner: derivedFolder
        ? `Sending folder ${derivedFolder.name} to ${peer.name}`
        : `Sending ${newTx.files.length} ${newTx.files.length === 1 ? 'file' : 'files'} to ${peer.name}`,
    }));

    const response = await bridge.sendFiles({
      peer,
      sender: {
        id: localDeviceId,
        name: localDeviceName,
        type: 'phone',
        port: localPort,
        version: PROTOCOL_VERSION,
      },
      files: newTx.files,
    });

    if (!response.accepted) {
      set((state) => ({
        transfers: state.transfers.map((t) =>
          t.id === tempId
            ? { ...t, status: 'failed', errorMessage: response.reason ?? 'Transfer declined' }
            : t
        ),
      }));
      return { ok: false, error: response.reason ?? 'Transfer declined' };
    }

    set((state) => ({
      transfers: state.transfers.map((t) =>
        t.id === tempId ? { ...t, sessionId: response.sessionId, status: 'sending' } : t
      ),
    }));
    return { ok: true };
  },

  pauseTransfer: (id) => {
    set((state) => ({
      transfers: state.transfers.map((t) =>
        t.id === id
          ? {
              ...t,
              status: 'paused',
              speedBytesPerSec: 0,
              etaSeconds: null,
              speedHistory: [...t.speedHistory.slice(-10), { label: 'Paused', mbps: 0 }],
            }
          : t
      ),
    }));
  },

  resumeTransfer: (id) => {
    set((state) => ({
      transfers: state.transfers.map((t) =>
        t.id === id
          ? {
              ...t,
              status: t.direction === 'sent' ? 'sending' : 'receiving',
              errorMessage: undefined,
            }
          : t
      ),
    }));
  },

  cancelTransfer: async (id) => {
    const target = get().transfers.find((t) => t.id === id);
    if (target && get().bridge) {
      await get().bridge?.cancelSession(target.sessionId);
    }
    set((state) => ({
      transfers: state.transfers.map((t) =>
        t.id === id
          ? {
              ...t,
              status: 'cancelled',
              speedBytesPerSec: 0,
              etaSeconds: null,
              errorMessage: 'Cancelled on this device',
            }
          : t
      ),
    }));
  },

  retryTransfer: async (id) => {
    const { transfers, bridge, localDeviceId, localDeviceName, localPort } = get();
    const target = transfers.find((t) => t.id === id);
    if (!target) return;
    if (target.direction === 'sent' && bridge) {
      set((state) => ({
        transfers: state.transfers.map((t) =>
          t.id === id
            ? {
                ...t,
                status: 'queued',
                transferredBytes: 0,
                speedBytesPerSec: 0,
                etaSeconds: null,
                errorMessage: undefined,
                speedHistory: [{ label: nowTimeLabel(), mbps: 0 }],
              }
            : t
        ),
      }));
      try {
        const response = await bridge.sendFiles({
          peer: target.peer,
          sender: {
            id: localDeviceId,
            name: localDeviceName,
            type: 'phone',
            port: localPort,
            version: PROTOCOL_VERSION,
          },
          files: target.files,
        });
        if (!response.accepted) {
          set((state) => ({
            transfers: state.transfers.map((t) =>
              t.id === id
                ? { ...t, status: 'failed', errorMessage: response.reason ?? 'Transfer declined' }
                : t
            ),
          }));
          return;
        }
        set((state) => ({
          transfers: state.transfers.map((t) =>
            t.id === id ? { ...t, sessionId: response.sessionId, status: 'sending' } : t
          ),
        }));
      } catch (e) {
        set((state) => ({
          transfers: state.transfers.map((t) =>
            t.id === id
              ? { ...t, status: 'failed', errorMessage: e instanceof Error ? e.message : 'Retry failed' }
              : t
          ),
        }));
      }
      return;
    }
    set((state) => ({
      transfers: state.transfers.map((t) =>
        t.id === id
          ? {
              ...t,
              status: 'receiving',
              errorMessage: undefined,
            }
          : t
      ),
    }));
  },

  clearCompleted: () => {
    set((state) => ({
      transfers: state.transfers.filter(
        (t) => t.status !== 'completed' && t.status !== 'cancelled'
      ),
    }));
  },

  clearAllData: () => {
    set({
      peers: [],
      transfers: [],
      selectedFiles: [],
      selectedPeerId: null,
      incomingRequest: null,
      incomingRequestId: null,
      incomingSenderIp: null,
      devicesViewState: 'empty',
      filter: 'all',
    });
  },

  registerSimulatedTransfer: ({ sessionId, peer, files, direction, folder }) => {
    const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
    const topFolder =
      folder ??
      (() => {
        const names = new Set(
          files
            .map((f) => (f.relativePath && f.relativePath.includes('/') ? f.relativePath.split('/')[0] : null))
            .filter((x): x is string => Boolean(x))
        );
        if (names.size !== 1) return undefined;
        return {
          id: files[0]?.folderId ?? `fld-${sessionId}`,
          name: Array.from(names)[0],
          fileCount: files.length,
          totalSize: totalBytes,
        };
      })();
    const record: TransferRecord = {
      id: sessionId,
      sessionId,
      direction,
      status: direction === 'sent' ? 'sending' : 'receiving',
      peer,
      files,
      folder: topFolder,
      totalBytes,
      transferredBytes: 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
      dateGroup: 'Session',
      timestampLabel: nowTimeLabel(),
      speedHistory: [{ label: nowTimeLabel(), mbps: 0 }],
      resumable: true,
      verifiedSha256: false,
    };
    set((state) => ({
      transfers: [record, ...state.transfers],
      activeTab: 'transfers',
      filter: 'all',
    }));
  },

  acceptIncomingRequest: async () => {
    const { incomingRequest, incomingRequestId, incomingSenderIp, freeStorageBytes, bridge } = get();
    if (!incomingRequest || !incomingRequestId || !bridge) return;

    if (freeStorageBytes !== null && !hasEnoughFreeSpace(incomingRequest.totalSize, freeStorageBytes)) {
      await bridge.respondToIncoming(incomingRequestId, false, 'Not enough free storage');
      set({
        incomingRequest: null,
        incomingRequestId: null,
        incomingSenderIp: null,
        statusBanner: 'Not enough free storage for this transfer.',
      });
      return;
    }

    const sessionId =
      (await bridge.respondToIncoming(incomingRequestId, true)) ?? incomingRequestId;

    const existingPeer = get().peers.find((p) => p.id === incomingRequest.sender.id);
    const peer: DeviceInfo = existingPeer ?? {
      ...incomingRequest.sender,
      ip: incomingSenderIp ?? '',
      online: true,
      trusted: false,
      lastSeenMs: Date.now(),
    };

    const topFolders = new Set(
      incomingRequest.files
        .map((f) => (f.relativePath && f.relativePath.includes('/') ? f.relativePath.split('/')[0] : null))
        .filter((x): x is string => Boolean(x))
    );
    const derivedFolder =
      incomingRequest.folders && incomingRequest.folders.length === 1
        ? incomingRequest.folders[0]
        : topFolders.size === 1
        ? {
            id: incomingRequest.files[0]?.folderId ?? `fld-${sessionId}`,
            name: Array.from(topFolders)[0],
            fileCount: incomingRequest.files.length,
            totalSize: incomingRequest.totalSize,
          }
        : undefined;

    const incomingTx: TransferRecord = {
      id: `in-${sessionId}`,
      sessionId,
      direction: 'received',
      status: 'receiving',
      peer,
      files: incomingRequest.files,
      folder: derivedFolder,
      totalBytes: incomingRequest.totalSize,
      transferredBytes: 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
      dateGroup: 'Session',
      timestampLabel: nowTimeLabel(),
      speedHistory: [{ label: nowTimeLabel(), mbps: 0 }],
      resumable: true,
      verifiedSha256: false,
    };

    set((state) => ({
      incomingRequest: null,
      incomingRequestId: null,
      incomingSenderIp: null,
      transfers: [incomingTx, ...state.transfers],
      activeTab: 'transfers',
      filter: 'all',
      statusBanner: `Receiving from ${peer.name}`,
    }));
  },

  declineIncomingRequest: async () => {
    const { incomingRequestId, bridge } = get();
    if (incomingRequestId && bridge) {
      await bridge.respondToIncoming(incomingRequestId, false, 'Declined');
    }
    set({
      incomingRequest: null,
      incomingRequestId: null,
      incomingSenderIp: null,
      statusBanner: 'Transfer declined',
    });
  },

  updateDeviceName: (name) => {
    const parsed = DeviceNameSchema.safeParse(name);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid device name' };
    }
    set({ localDeviceName: parsed.data, statusBanner: 'Device name updated' });
    void get().bridge?.updateDeviceName(parsed.data);
    const s = get();
    persistSettings({
      localDeviceName: parsed.data,
      saveFolderId: s.saveFolderId,
      autoAcceptTrusted: s.autoAcceptTrusted,
      wifiOnly: s.wifiOnly,
    });
    return { ok: true };
  },

  setSaveFolderId: (id) => {
    set({ saveFolderId: id, statusBanner: 'Save folder updated' });
    const s = get();
    persistSettings({
      localDeviceName: s.localDeviceName,
      saveFolderId: id,
      autoAcceptTrusted: s.autoAcceptTrusted,
      wifiOnly: s.wifiOnly,
    });
  },

  setAutoAcceptTrusted: (val) => {
    set({ autoAcceptTrusted: val });
    const s = get();
    persistSettings({
      localDeviceName: s.localDeviceName,
      saveFolderId: s.saveFolderId,
      autoAcceptTrusted: val,
      wifiOnly: s.wifiOnly,
    });
  },

  setWifiOnly: (val) => {
    set({ wifiOnly: val });
    const s = get();
    persistSettings({
      localDeviceName: s.localDeviceName,
      saveFolderId: s.saveFolderId,
      autoAcceptTrusted: s.autoAcceptTrusted,
      wifiOnly: val,
    });
  },
}));
