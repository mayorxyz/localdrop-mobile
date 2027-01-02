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

export type NativeAutoReceiveMode = 'off' | 'trusted' | 'everyone';

export interface NativeTrustedDevice {
  id: string;
  name: string;
  type: 'phone' | 'tablet' | 'desktop' | 'laptop';
  ip: string;
  pairedAtMs: number;
}

export interface NativeTransferRequestPayload {
  requestId: string;
  sessionId?: string;
  senderIp: string;
  autoAccepted?: boolean;
  trustedVerified?: boolean;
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
    kind?: 'file' | 'text' | null;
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
  kind?: 'file' | 'text' | null;
  direction: 'sent' | 'received';
  status: 'queued' | 'sending' | 'receiving' | 'paused' | 'failed' | 'completed' | 'cancelled';
  transferredBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  errorMessage?: string | null;
  savedPath?: string | null;
  savedUri?: string | null;
  sha256?: string | null;
  textContent?: string | null;
  senderId?: string | null;
  senderName?: string | null;
  senderIp?: string | null;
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

export interface NativeInstalledApp {
  packageName: string;
  name: string;
  versionName: string;
  versionCode: number;
  size: number;
  isSplit: boolean;
  splitCount: number;
  apkUri: string;
  fileName: string;
  iconUri?: string | null;
}

export interface NativePreparedAppArchive {
  packageName: string;
  fileName: string;
  uriString: string;
  size: number;
  mimeType: string;
  isSplit: boolean;
}

export interface NativeInstallResult {
  started: boolean;
  permissionRequired: boolean;
  settingsOpened?: boolean;
  split?: boolean;
  message?: string | null;
}

export interface NativeInstallStatusPayload {
  status: string;
  success?: boolean;
  message?: string | null;
}

export interface NativeMediaItem {
  id: string;
  uriString: string;
  fileName: string;
  size: number;
  mimeType: string;
  durationMs: number;
  dateModifiedMs: number;
  artist?: string | null;
  album?: string | null;
}

export interface NativeFolderFileItem {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  uriString: string;
  folderId: string;
  relativePath: string;
}

export interface NativeFolderSelection {
  folderId: string;
  folderName: string;
  treeUri: string;
  fileCount: number;
  totalSize: number;
  truncated: boolean;
  files: NativeFolderFileItem[];
}

export interface NativeActiveTransferSnapshot {
  sessionId: string;
  token?: string | null;
  direction: 'sent' | 'received';
  peer: {
    id: string;
    name: string;
    type: 'phone' | 'tablet' | 'desktop' | 'laptop';
    ip: string;
    port: number;
  };
  files: Array<{
    id: string;
    name: string;
    size: number;
    mimeType: string;
    category: 'video' | 'images' | 'documents' | 'other';
    kind?: 'file' | 'text' | null;
    folderId?: string | null;
    relativePath?: string | null;
  }>;
  folders?: Array<{
    id: string;
    name: string;
    fileCount: number;
    totalSize: number;
  }>;
  fileStates: Record<
    string,
    {
      status: 'queued' | 'sending' | 'receiving' | 'paused' | 'failed' | 'completed' | 'cancelled';
      transferredBytes: number;
      speedBytesPerSec: number;
      etaSeconds: number | null;
      savedPath?: string | null;
      savedUri?: string | null;
      sha256?: string | null;
      errorMessage?: string | null;
    }
  >;
  startedAtMs: number;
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
  onInstallStatus: (event: NativeInstallStatusPayload) => void;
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
  respondToIncoming(
    requestId: string,
    accepted: boolean,
    reason: string | null,
    alwaysAccept: boolean
  ): Promise<string | null>;
  getAutoReceiveMode(): Promise<NativeAutoReceiveMode>;
  setAutoReceiveMode(mode: NativeAutoReceiveMode): Promise<NativeAutoReceiveMode>;
  getTrustedDevices(): Promise<NativeTrustedDevice[]>;
  removeTrustedDevice(deviceId: string): Promise<boolean>;
  fetchPeerInfo(ip: string, port: number): Promise<NativePeerInfo>;
  sendHello(ip: string, port: number): Promise<NativePeerInfo>;
  requestTransfer(
    ip: string,
    port: number,
    sender: Record<string, unknown>,
    files: Array<Record<string, unknown>>,
    targetPeerId: string | null,
    targetPeerName: string | null,
    targetPeerType: string | null,
    folders: Array<Record<string, unknown>> | null
  ): Promise<NativeAcceptResponse>;
  getActiveTransfers(): Promise<NativeActiveTransferSnapshot[]>;
  recordUiError(source: string, message: string, stack: string | null): Promise<boolean>;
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
    textContent?: string | null;
  }): Promise<NativeUploadResult>;
  copyToClipboard(text: string): Promise<boolean>;
  cancelSession(
    ip: string,
    port: number,
    sessionId: string,
    token: string,
    fileId: string | null
  ): Promise<void>;
  getInstalledApps(): Promise<NativeInstalledApp[]>;
  prepareAppArchive(packageName: string): Promise<NativePreparedAppArchive>;
  canRequestPackageInstalls(): Promise<boolean>;
  installPackage(
    savedUri: string | null,
    savedPath: string | null,
    fileName: string | null
  ): Promise<NativeInstallResult>;
  queryMedia(kind: 'images' | 'videos' | 'audio', limit: number, offset: number): Promise<NativeMediaItem[]>;
  getMediaThumbnail(uriString: string, kind: 'images' | 'videos'): Promise<string | null>;
  enumerateSafFolder(treeUriString: string): Promise<NativeFolderSelection>;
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
  respondToIncoming: (
    requestId: string,
    accepted: boolean,
    reason?: string,
    alwaysAccept = false
  ): Promise<string | null> =>
    LocalDropNative.respondToIncoming(requestId, accepted, reason ?? null, alwaysAccept),
  getAutoReceiveMode: (): Promise<NativeAutoReceiveMode> => LocalDropNative.getAutoReceiveMode(),
  setAutoReceiveMode: (mode: NativeAutoReceiveMode): Promise<NativeAutoReceiveMode> =>
    LocalDropNative.setAutoReceiveMode(mode),
  getTrustedDevices: (): Promise<NativeTrustedDevice[]> => LocalDropNative.getTrustedDevices(),
  removeTrustedDevice: (deviceId: string): Promise<boolean> =>
    LocalDropNative.removeTrustedDevice(deviceId),
  fetchPeerInfo: (ip: string, port = 45455): Promise<NativePeerInfo> =>
    LocalDropNative.fetchPeerInfo(ip, port),
  sendHello: (ip: string, port = 45455): Promise<NativePeerInfo> =>
    LocalDropNative.sendHello(ip, port),
  requestTransfer: (
    ip: string,
    port: number,
    sender: Record<string, unknown>,
    files: Array<Record<string, unknown>>,
    targetPeerId?: string | null,
    targetPeerName?: string | null,
    targetPeerType?: string | null,
    folders?: Array<Record<string, unknown>> | null
  ): Promise<NativeAcceptResponse> =>
    LocalDropNative.requestTransfer(
      ip,
      port,
      sender,
      files,
      targetPeerId ?? null,
      targetPeerName ?? null,
      targetPeerType ?? null,
      folders ?? null
    ),
  getActiveTransfers: (): Promise<NativeActiveTransferSnapshot[]> =>
    LocalDropNative.getActiveTransfers(),
  recordUiError: (source: string, message: string, stack?: string | null): Promise<boolean> =>
    LocalDropNative.recordUiError(source, message, stack ?? null),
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
    textContent?: string | null;
  }): Promise<NativeUploadResult> =>
    LocalDropNative.uploadFile({
      ...params,
      startOffset: params.startOffset ?? 0,
      textContent: params.textContent ?? null,
    }),
  copyToClipboard: (text: string): Promise<boolean> => LocalDropNative.copyToClipboard(text),
  cancelSession: (
    ip: string,
    port: number,
    sessionId: string,
    token: string,
    fileId?: string | null
  ): Promise<void> =>
    LocalDropNative.cancelSession(ip, port, sessionId, token, fileId ?? null),
  getInstalledApps: (): Promise<NativeInstalledApp[]> => LocalDropNative.getInstalledApps(),
  prepareAppArchive: (packageName: string): Promise<NativePreparedAppArchive> =>
    LocalDropNative.prepareAppArchive(packageName),
  canRequestPackageInstalls: (): Promise<boolean> =>
    LocalDropNative.canRequestPackageInstalls(),
  installPackage: (
    savedUri?: string | null,
    savedPath?: string | null,
    fileName?: string | null
  ): Promise<NativeInstallResult> =>
    LocalDropNative.installPackage(savedUri ?? null, savedPath ?? null, fileName ?? null),
  queryMedia: (
    kind: 'images' | 'videos' | 'audio',
    limit = 200,
    offset = 0
  ): Promise<NativeMediaItem[]> => LocalDropNative.queryMedia(kind, limit, offset),
  getMediaThumbnail: (uriString: string, kind: 'images' | 'videos'): Promise<string | null> =>
    LocalDropNative.getMediaThumbnail(uriString, kind),
  enumerateSafFolder: (treeUriString: string): Promise<NativeFolderSelection> =>
    LocalDropNative.enumerateSafFolder(treeUriString),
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

  addInstallStatusListener: (
    listener: (event: NativeInstallStatusPayload) => void
  ): EventSubscription => LocalDropNative.addListener('onInstallStatus', listener),

  addSharedIntentListener: (
    listener: (event: NativeSharedFileItem[]) => void
  ): EventSubscription =>
    LocalDropNative.addListener('onSharedIntent', (event) => listener(event.items)),

  getPendingSharedIntent: (): Promise<NativeSharedFileItem[]> =>
    LocalDropNative.getPendingSharedIntent(),
};
