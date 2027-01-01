import { EventSubscription, NativeModule, requireNativeModule } from 'expo-modules-core';

export interface NativeServerState {
  running: boolean;
  localIp: string;
  localIps?: string[];
  port: number;
}

export interface NativeDiscoveryStatus {
  discovering: boolean;
  multicastLockHeld: boolean;
  localIp: string;
  localIps: string[];
}

export interface NativeSaveLocation {
  mode: 'default' | 'saf';
  label: string;
  displayPath: string;
  treeUri: string | null;
  fellBack: boolean;
  fallbackMessage: string | null;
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
  sessionId?: string;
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

export interface NativeUploadStatusResult {
  reachable: boolean;
  expired: boolean;
  received: number;
  completed: boolean;
  size: number;
  reason?: string | null;
}

export interface NativeUploadResult {
  status: 'completed' | 'paused' | 'cancelled' | 'failed';
  bytesTransferred: number;
  reason?: string | null;
}

export interface NativeIncomingStreamRequest {
  requestId: string;
  senderIp: string;
  senderPort: number;
  id: string;
  name: string;
  streamId: string;
  fileName: string;
  size: number;
  mime: string;
  url: string;
  expiresAtMs: number;
}

export interface NativeStreamState {
  streamId: string;
  status: 'waiting' | 'active' | 'stopped';
  fileName?: string;
  size?: number;
  mime?: string;
  url?: string;
  peerIp?: string;
  peerPort?: number;
  peerName?: string;
  reason?: string | null;
}

export interface NativeStreamStoppedPayload {
  streamId: string;
  reason: string;
}

export interface NativeStartStreamResult {
  ok: boolean;
  accepted: boolean;
  streamId: string;
  fileName?: string;
  size?: number;
  mime?: string;
  url?: string;
  status?: number;
  reason?: string | null;
}

export interface NativeOpenPlayerResult {
  opened: boolean;
  noPlayer: boolean;
  message?: string | null;
}

export interface NativeSharedFileItem {
  uriString: string;
  fileName: string;
  size: number;
  mimeType: string;
}

type LocalDropEvents = {
  onIncomingRequest: (event: NativeTransferRequestPayload) => void;
  onTransferProgress: (event: NativeTransferProgressPayload) => void;
  onServerState: (event: NativeServerState) => void;
  onPeerDiscovered: (event: NativePeerInfo) => void;
  onPeerLost: (event: NativePeerLostPayload) => void;
  onSaveLocationChanged: (event: NativeSaveLocation) => void;
  onIncomingStreamRequest: (event: NativeIncomingStreamRequest) => void;
  onStreamState: (event: NativeStreamState) => void;
  onStreamStopped: (event: NativeStreamStoppedPayload) => void;
  onSharedIntent: (event: { items: NativeSharedFileItem[] }) => void;
};

declare class LocalDropNativeModule extends NativeModule<LocalDropEvents> {
  getLocalDeviceId(): Promise<string>;
  getDeviceName(): Promise<string>;
  getLocalIp(): Promise<string>;
  getLocalIps(): Promise<string[]>;
  getFreeStorageBytes(): Promise<number>;
  getSaveLocation(): Promise<NativeSaveLocation>;
  setCustomSaveFolder(treeUri: string): Promise<NativeSaveLocation>;
  resetSaveFolder(): Promise<NativeSaveLocation>;
  startServer(port: number, deviceName: string): Promise<NativeServerState>;
  stopServer(): Promise<void>;
  startDiscovery(port: number, deviceName: string): Promise<boolean>;
  stopDiscovery(): Promise<void>;
  restartDiscovery(): Promise<NativeDiscoveryStatus>;
  getDiscoveryStatus(): Promise<NativeDiscoveryStatus>;
  announceNow(): Promise<void>;
  updateDeviceName(name: string): Promise<string>;
  setSaveFolder(folder: string): Promise<NativeSaveLocation>;
  respondToIncoming(requestId: string, accepted: boolean, reason: string | null): Promise<string | null>;
  fetchPeerInfo(ip: string, port: number): Promise<NativePeerInfo>;
  sendHello(ip: string, port: number): Promise<NativePeerInfo>;
  requestTransfer(
    ip: string,
    port: number,
    sender: Record<string, unknown>,
    files: Array<Record<string, unknown>>
  ): Promise<NativeAcceptResponse>;
  getUploadStatus(
    ip: string,
    port: number,
    token: string,
    fileId: string
  ): Promise<NativeUploadStatusResult>;
  setTransferForegroundState(active: boolean, title: string, text: string): Promise<void>;
  uploadFile(params: {
    ip: string;
    port: number;
    sessionId: string;
    token: string;
    fileId: string;
    uriString: string;
    fileName: string;
    totalBytes: number;
    startOffset: number;
  }): Promise<NativeUploadResult>;
  cancelSession(ip: string, port: number, sessionId: string, token: string): Promise<void>;
  startStream(params: {
    ip: string;
    port: number;
    peerName: string;
    uriString: string;
    fileName: string;
    size: number;
    mime: string;
  }): Promise<NativeStartStreamResult>;
  stopStream(streamId: string, peerIp: string, peerPort: number): Promise<void>;
  respondToIncomingStream(requestId: string, accepted: boolean, reason: string | null): Promise<boolean>;
  openExternalPlayer(url: string, mime: string, fileName: string | null): Promise<NativeOpenPlayerResult>;
  getPendingSharedIntent(): Promise<NativeSharedFileItem[]>;
}

const LocalDropNative = requireNativeModule<LocalDropNativeModule>('LocalDropNative');

export const LocalDropNativeBridge = {
  getLocalDeviceId: (): Promise<string> => LocalDropNative.getLocalDeviceId(),
  getDeviceName: (): Promise<string> => LocalDropNative.getDeviceName(),
  getLocalIp: (): Promise<string> => LocalDropNative.getLocalIp(),
  getLocalIps: (): Promise<string[]> => LocalDropNative.getLocalIps(),
  getFreeStorageBytes: (): Promise<number> => LocalDropNative.getFreeStorageBytes(),
  getSaveLocation: (): Promise<NativeSaveLocation> => LocalDropNative.getSaveLocation(),
  setCustomSaveFolder: (treeUri: string): Promise<NativeSaveLocation> =>
    LocalDropNative.setCustomSaveFolder(treeUri),
  resetSaveFolder: (): Promise<NativeSaveLocation> => LocalDropNative.resetSaveFolder(),
  startServer: (port: number, deviceName: string): Promise<NativeServerState> =>
    LocalDropNative.startServer(port, deviceName),
  stopServer: (): Promise<void> => LocalDropNative.stopServer(),
  startDiscovery: (port: number, deviceName: string): Promise<boolean> =>
    LocalDropNative.startDiscovery(port, deviceName),
  stopDiscovery: (): Promise<void> => LocalDropNative.stopDiscovery(),
  restartDiscovery: (): Promise<NativeDiscoveryStatus> => LocalDropNative.restartDiscovery(),
  getDiscoveryStatus: (): Promise<NativeDiscoveryStatus> => LocalDropNative.getDiscoveryStatus(),
  announceNow: (): Promise<void> => LocalDropNative.announceNow(),
  updateDeviceName: (name: string): Promise<string> => LocalDropNative.updateDeviceName(name),
  setSaveFolder: (folder: string): Promise<NativeSaveLocation> =>
    LocalDropNative.setSaveFolder(folder),
  respondToIncoming: (requestId: string, accepted: boolean, reason?: string): Promise<string | null> =>
    LocalDropNative.respondToIncoming(requestId, accepted, reason ?? null),
  fetchPeerInfo: (ip: string, port = 45455): Promise<NativePeerInfo> =>
    LocalDropNative.fetchPeerInfo(ip, port),
  sendHello: (ip: string, port = 45455): Promise<NativePeerInfo> =>
    LocalDropNative.sendHello(ip, port),
  requestTransfer: (
    ip: string,
    port: number,
    sender: Record<string, unknown>,
    files: Array<Record<string, unknown>>
  ): Promise<NativeAcceptResponse> =>
    LocalDropNative.requestTransfer(ip, port, sender, files),
  getUploadStatus: (
    ip: string,
    port: number,
    token: string,
    fileId: string
  ): Promise<NativeUploadStatusResult> =>
    LocalDropNative.getUploadStatus(ip, port, token, fileId),
  setTransferForegroundState: (
    active: boolean,
    title = 'LocalDrop transfer',
    text = 'Waiting for connection'
  ): Promise<void> => LocalDropNative.setTransferForegroundState(active, title, text),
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
  }): Promise<NativeUploadResult> =>
    LocalDropNative.uploadFile({ ...params, startOffset: params.startOffset ?? 0 }),
  cancelSession: (ip: string, port: number, sessionId: string, token: string): Promise<void> =>
    LocalDropNative.cancelSession(ip, port, sessionId, token),
  startStream: (params: {
    ip: string;
    port: number;
    peerName: string;
    uriString: string;
    fileName: string;
    size: number;
    mime: string;
  }): Promise<NativeStartStreamResult> => LocalDropNative.startStream(params),
  stopStream: (streamId: string, peerIp: string, peerPort: number): Promise<void> =>
    LocalDropNative.stopStream(streamId, peerIp, peerPort),
  respondToIncomingStream: (
    requestId: string,
    accepted: boolean,
    reason?: string
  ): Promise<boolean> => LocalDropNative.respondToIncomingStream(requestId, accepted, reason ?? null),
  openExternalPlayer: (
    url: string,
    mime: string,
    fileName?: string
  ): Promise<NativeOpenPlayerResult> =>
    LocalDropNative.openExternalPlayer(url, mime, fileName ?? null),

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

  addSaveLocationChangedListener: (
    listener: (event: NativeSaveLocation) => void
  ): EventSubscription => LocalDropNative.addListener('onSaveLocationChanged', listener),

  addIncomingStreamRequestListener: (
    listener: (event: NativeIncomingStreamRequest) => void
  ): EventSubscription => LocalDropNative.addListener('onIncomingStreamRequest', listener),

  addStreamStateListener: (
    listener: (event: NativeStreamState) => void
  ): EventSubscription => LocalDropNative.addListener('onStreamState', listener),

  addStreamStoppedListener: (
    listener: (event: NativeStreamStoppedPayload) => void
  ): EventSubscription => LocalDropNative.addListener('onStreamStopped', listener),

  addSharedIntentListener: (
    listener: (event: NativeSharedFileItem[]) => void
  ): EventSubscription =>
    LocalDropNative.addListener('onSharedIntent', (event) => listener(event.items)),

  getPendingSharedIntent: (): Promise<NativeSharedFileItem[]> =>
    LocalDropNative.getPendingSharedIntent(),
};
