import { EventSubscription, NativeModule, requireNativeModule } from 'expo-modules-core';

export interface NativeServerState {
  running: boolean;
  localIp: string;
  port: number;
}

export interface NativePeerInfo {
  id: string;
  name: string;
  type: 'phone' | 'tablet' | 'desktop' | 'laptop';
  ip: string;
  port: number;
  version: number;
  lastSeenMs?: number;
}

export interface NativePeerLostPayload {
  id: string;
  ip: string;
}

export interface NativeTransferRequestPayload {
  requestId: string;
  senderIp: string;
  sender: {
    id: string;
    name: string;
    type: 'phone' | 'tablet' | 'desktop' | 'laptop';
    port: number;
    version: number;
  };
  files: Array<{
    id: string;
    name: string;
    size: number;
    mimeType: string;
    category: 'video' | 'images' | 'documents' | 'other';
    folderId?: string | null;
    relativePath?: string | null;
  }>;
  folders?: Array<{
    id: string;
    name: string;
    fileCount: number;
    totalSize: number;
  }>;
  totalSize: number;
}

export interface NativeTransferProgressPayload {
  sessionId: string;
  fileId: string;
  fileName: string;
  direction: 'sent' | 'received';
  status: 'queued' | 'sending' | 'receiving' | 'paused' | 'failed' | 'completed' | 'cancelled';
  transferredBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  errorMessage?: string | null;
  savedPath?: string | null;
  sha256?: string | null;
}

export interface NativeAcceptResponse {
  accepted: boolean;
  sessionId: string;
  token: string;
  reason?: string;
}

type LocalDropEvents = {
  onIncomingRequest: (event: NativeTransferRequestPayload) => void;
  onTransferProgress: (event: NativeTransferProgressPayload) => void;
  onServerState: (event: NativeServerState) => void;
  onPeerDiscovered: (event: NativePeerInfo) => void;
  onPeerLost: (event: NativePeerLostPayload) => void;
};

declare class LocalDropNativeModule extends NativeModule<LocalDropEvents> {
  getLocalDeviceId(): Promise<string>;
  getLocalIp(): Promise<string>;
  getFreeStorageBytes(): Promise<number>;
  startServer(port: number, deviceName: string): Promise<NativeServerState>;
  stopServer(): Promise<void>;
  startDiscovery(port: number, deviceName: string): Promise<boolean>;
  stopDiscovery(): Promise<void>;
  announceNow(): Promise<void>;
  updateDeviceName(name: string): Promise<void>;
  setSaveFolder(folder: string): Promise<void>;
  respondToIncoming(requestId: string, accepted: boolean, reason: string | null): Promise<string | null>;
  fetchPeerInfo(ip: string, port: number): Promise<NativePeerInfo>;
  requestTransfer(
    ip: string,
    port: number,
    sender: Record<string, unknown>,
    files: Array<Record<string, unknown>>
  ): Promise<NativeAcceptResponse>;
  uploadFile(
    ip: string,
    port: number,
    sessionId: string,
    token: string,
    fileId: string,
    uriString: string,
    fileName: string,
    totalBytes: number,
    startOffset: number
  ): Promise<boolean>;
  cancelSession(ip: string, port: number, sessionId: string, token: string): Promise<void>;
}

const LocalDropNative = requireNativeModule<LocalDropNativeModule>('LocalDropNative');

export const LocalDropNativeBridge = {
  getLocalDeviceId: (): Promise<string> => LocalDropNative.getLocalDeviceId(),
  getLocalIp: (): Promise<string> => LocalDropNative.getLocalIp(),
  getFreeStorageBytes: (): Promise<number> => LocalDropNative.getFreeStorageBytes(),
  startServer: (port: number, deviceName: string): Promise<NativeServerState> =>
    LocalDropNative.startServer(port, deviceName),
  stopServer: (): Promise<void> => LocalDropNative.stopServer(),
  startDiscovery: (port: number, deviceName: string): Promise<boolean> =>
    LocalDropNative.startDiscovery(port, deviceName),
  stopDiscovery: (): Promise<void> => LocalDropNative.stopDiscovery(),
  announceNow: (): Promise<void> => LocalDropNative.announceNow(),
  updateDeviceName: (name: string): Promise<void> => LocalDropNative.updateDeviceName(name),
  setSaveFolder: (folder: string): Promise<void> => LocalDropNative.setSaveFolder(folder),
  respondToIncoming: (requestId: string, accepted: boolean, reason?: string): Promise<string | null> =>
    LocalDropNative.respondToIncoming(requestId, accepted, reason ?? null),
  fetchPeerInfo: (ip: string, port = 53318): Promise<NativePeerInfo> =>
    LocalDropNative.fetchPeerInfo(ip, port),
  requestTransfer: (
    ip: string,
    port: number,
    sender: Record<string, unknown>,
    files: Array<Record<string, unknown>>
  ): Promise<NativeAcceptResponse> =>
    LocalDropNative.requestTransfer(ip, port, sender, files),
  uploadFile: (params: {
    ip: string;
    port: number;
    sessionId: string;
    token: string;
    fileId: string;
    uriString: string;
    fileName: string;
    totalBytes: number;
    startOffset?: number;
  }): Promise<boolean> =>
    LocalDropNative.uploadFile(
      params.ip,
      params.port,
      params.sessionId,
      params.token,
      params.fileId,
      params.uriString,
      params.fileName,
      params.totalBytes,
      params.startOffset ?? 0
    ),
  cancelSession: (ip: string, port: number, sessionId: string, token: string): Promise<void> =>
    LocalDropNative.cancelSession(ip, port, sessionId, token),

  addIncomingRequestListener: (
    listener: (event: NativeTransferRequestPayload) => void
  ): EventSubscription => LocalDropNative.addListener('onIncomingRequest', listener),

  addProgressListener: (
    listener: (event: NativeTransferProgressPayload) => void
  ): EventSubscription => LocalDropNative.addListener('onTransferProgress', listener),

  addServerStateListener: (
    listener: (event: NativeServerState) => void
  ): EventSubscription => LocalDropNative.addListener('onServerState', listener),

  addPeerDiscoveredListener: (
    listener: (event: NativePeerInfo) => void
  ): EventSubscription => LocalDropNative.addListener('onPeerDiscovered', listener),

  addPeerLostListener: (
    listener: (event: NativePeerLostPayload) => void
  ): EventSubscription => LocalDropNative.addListener('onPeerLost', listener),
};
