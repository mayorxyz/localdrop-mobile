import {
  LocalDropNativeBridge,
  NativeActiveTransferSnapshot,
  NativeAutoReceiveMode,
  NativeDiscoveryStatus,
  NativeFolderSelection,
  NativeIncomingStreamRequest,
  NativeInstalledApp,
  NativeInstallResult,
  NativeInstallStatusPayload,
  NativeMediaItem,
  NativeOpenPlayerResult,
  NativePeerInfo,
  NativePeerLostPayload,
  NativePreparedAppArchive,
  NativeSaveLocation,
  NativeSharedFileItem,
  NativeStartStreamResult,
  NativeStreamState,
  NativeStreamStoppedPayload,
  NativeTransferProgressPayload,
  NativeTransferRequestPayload,
  NativeTrustedDevice,
  NativeUploadResult,
  NativeUploadStatusResult,
} from 'localdrop-native';
import {
  buildTransferBatches,
  DeviceInfo,
  DeviceInfoSchema,
  FileDescriptor,
  FolderDescriptor,
  PeerAnnouncement,
  PROTOCOL_PORT,
  PROTOCOL_VERSION,
  StreamRequestSchema,
  TransferAcceptResponse,
  TransferAcceptResponseSchema,
  TransferRequestSchema,
} from '../shared/protocol';

/**
 * Connects React Native strictly to the Kotlin Expo Module (LocalDropNative).
 * No dummy transfers, mock peers, or simulated sockets run on device.
 */
export interface TransportListeners {
  onIncomingRequest: (payload: NativeTransferRequestPayload) => void;
  onProgress: (payload: NativeTransferProgressPayload) => void;
  onServerState: (running: boolean, localIp: string, localIps: string[], port: number) => void;
  onPeerDiscovered: (peer: DeviceInfo) => void;
  onPeerLost: (payload: NativePeerLostPayload) => void;
  onSaveLocationChanged?: (location: NativeSaveLocation) => void;
  onIncomingStreamRequest?: (payload: NativeIncomingStreamRequest) => void;
  onStreamState?: (state: NativeStreamState) => void;
  onStreamStopped?: (payload: NativeStreamStoppedPayload) => void;
  onInstallStatus?: (payload: NativeInstallStatusPayload) => void;
}

export function subscribeToNativeEvents(listeners: TransportListeners): () => void {
  const subIncoming = LocalDropNativeBridge.addIncomingRequestListener((raw) => {
    const cleanedFiles = raw.files.map((f) => ({
      ...f,
      kind: f.kind ?? undefined,
      folderId: f.folderId ?? undefined,
      relativePath: f.relativePath ?? undefined,
    }));
    const validated = TransferRequestSchema.safeParse({
      sender: raw.sender,
      files: cleanedFiles,
      folders: raw.folders,
      totalSize: raw.totalSize,
      createdAt: new Date().toISOString(),
    });
    if (!validated.success) return;
    listeners.onIncomingRequest({
      ...raw,
      sender: validated.data.sender,
      files: validated.data.files,
      folders: validated.data.folders,
      totalSize: validated.data.totalSize,
    });
  });

  const subProgress = LocalDropNativeBridge.addProgressListener((event) => {
    listeners.onProgress(event);
  });

  const subServer = LocalDropNativeBridge.addServerStateListener((state) => {
    const ips = state.localIps && state.localIps.length > 0
      ? state.localIps
      : state.localIp && state.localIp !== '0.0.0.0'
      ? [state.localIp]
      : [];
    listeners.onServerState(state.running, state.localIp, ips, state.port);
  });

  const subPeerFound = LocalDropNativeBridge.addPeerDiscoveredListener((raw: NativePeerInfo) => {
    const parsed = DeviceInfoSchema.safeParse({
      id: raw.id,
      name: raw.name,
      type: raw.type,
      ip: raw.ip,
      port: raw.port,
      version: raw.version ?? PROTOCOL_VERSION,
      online: true,
      trusted: false,
      lastSeenMs: raw.lastSeenMs ?? Date.now(),
    });
    if (parsed.success) {
      listeners.onPeerDiscovered(parsed.data);
    }
  });

  const subPeerLost = LocalDropNativeBridge.addPeerLostListener((payload) => {
    listeners.onPeerLost(payload);
  });

  const subSaveLocation = LocalDropNativeBridge.addSaveLocationChangedListener((location) => {
    listeners.onSaveLocationChanged?.(location);
  });

  const subIncomingStream = LocalDropNativeBridge.addIncomingStreamRequestListener((raw) => {
    const parsed = StreamRequestSchema.safeParse({
      id: raw.id,
      name: raw.name,
      streamId: raw.streamId,
      fileName: raw.fileName,
      size: raw.size,
      mime: raw.mime,
      url: raw.url,
    });
    if (!parsed.success) return;
    listeners.onIncomingStreamRequest?.({
      ...raw,
      ...parsed.data,
    });
  });

  const subStreamState = LocalDropNativeBridge.addStreamStateListener((state) => {
    listeners.onStreamState?.(state);
  });

  const subStreamStopped = LocalDropNativeBridge.addStreamStoppedListener((payload) => {
    listeners.onStreamStopped?.(payload);
  });

  const subInstallStatus = LocalDropNativeBridge.addInstallStatusListener((payload) => {
    listeners.onInstallStatus?.(payload);
  });

  return () => {
    subIncoming.remove();
    subProgress.remove();
    subServer.remove();
    subPeerFound.remove();
    subPeerLost.remove();
    subSaveLocation.remove();
    subIncomingStream.remove();
    subStreamState.remove();
    subStreamStopped.remove();
    subInstallStatus.remove();
  };
}

export async function getNativeIdentityAndStorage() {
  const [deviceId, deviceName, freeStorageBytes, localIps, saveLocation] = await Promise.all([
    LocalDropNativeBridge.getLocalDeviceId(),
    LocalDropNativeBridge.getDeviceName().catch(() => ''),
    LocalDropNativeBridge.getFreeStorageBytes(),
    LocalDropNativeBridge.getLocalIps().catch(() => [] as string[]),
    LocalDropNativeBridge.getSaveLocation().catch(() => null),
  ]);
  return { deviceId, deviceName, freeStorageBytes, localIps, saveLocation };
}

export async function getNativeLocalIps(): Promise<string[]> {
  return LocalDropNativeBridge.getLocalIps().catch(() => []);
}

export async function startLocalServer(port = PROTOCOL_PORT, deviceName: string) {
  return LocalDropNativeBridge.startServer(port, deviceName);
}

export async function stopLocalServer() {
  return LocalDropNativeBridge.stopServer();
}

export async function startPeerDiscovery(port = PROTOCOL_PORT, deviceName: string) {
  return LocalDropNativeBridge.startDiscovery(port, deviceName);
}

export async function stopPeerDiscovery() {
  return LocalDropNativeBridge.stopDiscovery();
}

export async function restartPeerDiscovery(): Promise<NativeDiscoveryStatus> {
  return LocalDropNativeBridge.restartDiscovery();
}

export async function getNativeDiscoveryStatus(): Promise<NativeDiscoveryStatus> {
  return LocalDropNativeBridge.getDiscoveryStatus();
}

export async function announcePeerNow() {
  return LocalDropNativeBridge.announceNow();
}

export async function updateServerDeviceName(name: string): Promise<string> {
  return LocalDropNativeBridge.updateDeviceName(name);
}

export async function getNativeSaveLocation(): Promise<NativeSaveLocation> {
  return LocalDropNativeBridge.getSaveLocation();
}

export async function setNativeCustomSaveFolder(treeUri: string): Promise<NativeSaveLocation> {
  return LocalDropNativeBridge.setCustomSaveFolder(treeUri);
}

export async function resetNativeSaveFolder(): Promise<NativeSaveLocation> {
  return LocalDropNativeBridge.resetSaveFolder();
}

export async function setNativeSaveFolder(folderId: string) {
  return LocalDropNativeBridge.setSaveFolder(folderId);
}

export async function fetchPeerInfoByIp(ip: string, port = PROTOCOL_PORT): Promise<DeviceInfo> {
  const raw = await LocalDropNativeBridge.fetchPeerInfo(ip.trim(), port);
  return DeviceInfoSchema.parse({
    id: raw.id,
    name: raw.name,
    type: raw.type,
    ip: raw.ip,
    port: raw.port,
    version: raw.version ?? PROTOCOL_VERSION,
    online: true,
    trusted: false,
    lastSeenMs: Date.now(),
  });
}

export async function sendHelloToPeer(ip: string, port = PROTOCOL_PORT): Promise<DeviceInfo> {
  const raw = await LocalDropNativeBridge.sendHello(ip.trim(), port);
  return DeviceInfoSchema.parse({
    id: raw.id,
    name: raw.name,
    type: raw.type,
    ip: raw.ip,
    port: raw.port,
    version: raw.version ?? PROTOCOL_VERSION,
    online: true,
    trusted: false,
    lastSeenMs: Date.now(),
  });
}

export async function respondToIncomingRequest(
  requestId: string,
  accepted: boolean,
  reason?: string,
  alwaysAccept = false
): Promise<string | null> {
  return LocalDropNativeBridge.respondToIncoming(requestId, accepted, reason, alwaysAccept);
}

export async function getNativeAutoReceiveMode(): Promise<NativeAutoReceiveMode> {
  return LocalDropNativeBridge.getAutoReceiveMode();
}

export async function setNativeAutoReceiveMode(
  mode: NativeAutoReceiveMode
): Promise<NativeAutoReceiveMode> {
  return LocalDropNativeBridge.setAutoReceiveMode(mode);
}

export async function getNativeTrustedDevices(): Promise<NativeTrustedDevice[]> {
  return LocalDropNativeBridge.getTrustedDevices();
}

export async function removeNativeTrustedDevice(deviceId: string): Promise<boolean> {
  return LocalDropNativeBridge.removeTrustedDevice(deviceId);
}

export async function requestTransferToPeer(params: {
  peer: DeviceInfo;
  sender: PeerAnnouncement;
  files: FileDescriptor[];
  folders?: FolderDescriptor[];
}): Promise<TransferAcceptResponse> {
  const rawAccept = await LocalDropNativeBridge.requestTransfer(
    params.peer.ip,
    params.peer.port,
    params.sender,
    params.files.map((f) => ({
      fileId: f.id,
      id: f.id,
      name: f.name,
      size: f.size,
      mimeType: f.mimeType,
      category: f.category,
      ...(f.kind ? { kind: f.kind } : {}),
      folderId: f.folderId,
      relativePath: f.relativePath,
    })),
    params.peer.id,
    params.peer.name,
    params.peer.type,
    (params.folders ?? []).map((fld) => ({
      id: fld.id,
      name: fld.name,
      fileCount: fld.fileCount,
      totalSize: fld.totalSize,
    }))
  );
  return TransferAcceptResponseSchema.parse(rawAccept);
}

export async function getActiveNativeTransfers(): Promise<NativeActiveTransferSnapshot[]> {
  return LocalDropNativeBridge.getActiveTransfers().catch(() => []);
}

export async function recordNativeUiError(
  source: string,
  message: string,
  stack?: string | null
): Promise<boolean> {
  return LocalDropNativeBridge.recordUiError(source, message, stack ?? null).catch(() => false);
}

export async function getRemoteUploadStatus(
  ip: string,
  port: number,
  token: string,
  fileId: string
): Promise<NativeUploadStatusResult> {
  return LocalDropNativeBridge.getUploadStatus(ip, port, token, fileId);
}

export async function setTransferForegroundState(
  active: boolean,
  title = 'LocalDrop transfer',
  text = 'Waiting for connection'
): Promise<void> {
  await LocalDropNativeBridge.setTransferForegroundState(active, title, text).catch(() => undefined);
}

export async function uploadFilesForSession(
  params: {
    peer: DeviceInfo;
    files: FileDescriptor[];
    resumeOffsets?: Record<string, number>;
  },
  accept: TransferAcceptResponse
): Promise<{ status: 'completed' | 'paused' | 'cancelled' | 'failed'; reason?: string | null }> {
  if (!accept.accepted || !accept.token) {
    return { status: 'failed', reason: accept.reason ?? 'Transfer not accepted' };
  }
  const sessionId = accept.sessionId || accept.token.slice(0, 24);
  if (params.files.length === 0) {
    return { status: 'completed', reason: null };
  }

  const { smallFiles, smallConcurrency, largeFiles } = buildTransferBatches(params.files);
  let paused = false;
  let cancelled = false;
  let failedReason: string | null = null;
  let pauseReason: string | null = null;

  const shouldStop = () => paused || cancelled || failedReason !== null;

  const uploadOne = async (file: FileDescriptor) => {
    if (shouldStop()) return;
    if (!file.uri) {
      failedReason = `Missing file URI for ${file.name}`;
      return;
    }
    try {
      const res: NativeUploadResult = await LocalDropNativeBridge.uploadFile({
        ip: params.peer.ip,
        port: params.peer.port,
        sessionId,
        token: accept.token,
        fileId: file.id,
        uriString: file.uri,
        fileName: file.name,
        totalBytes: file.size,
        startOffset: params.resumeOffsets?.[file.id] ?? 0,
      });
      if (res.status === 'cancelled') {
        cancelled = true;
      } else if (res.status === 'paused') {
        paused = true;
        pauseReason = res.reason ?? 'Waiting for connection';
      } else if (res.status === 'failed') {
        failedReason = res.reason ?? 'Transfer failed';
      }
    } catch (e) {
      paused = true;
      pauseReason = e instanceof Error ? e.message : 'Waiting for connection';
    }
  };

  // Send small files 3 to 6 in parallel to hide per-request RTT latency.
  if (smallFiles.length > 0 && !shouldStop()) {
    const queue = [...smallFiles];
    const workers: Promise<void>[] = [];
    const runSmallWorker = async () => {
      while (queue.length > 0 && !shouldStop()) {
        const next = queue.shift();
        if (!next) continue;
        await uploadOne(next);
      }
    };
    for (let i = 0; i < smallConcurrency; i++) {
      workers.push(runSmallWorker());
    }
    await Promise.all(workers);
  }

  // Send large files (>= 16 MB) one at a time so they saturate Wi-Fi and storage without contention.
  for (const largeFile of largeFiles) {
    if (shouldStop()) break;
    await uploadOne(largeFile);
  }

  if (cancelled) return { status: 'cancelled', reason: 'Cancelled' };
  if (failedReason) return { status: 'failed', reason: failedReason };
  if (paused) return { status: 'paused', reason: pauseReason ?? 'Waiting for connection' };
  return { status: 'completed', reason: null };
}

export async function sendFilesToPeer(params: {
  peer: DeviceInfo;
  sender: PeerAnnouncement;
  files: FileDescriptor[];
  resumeOffsets?: Record<string, number>;
}): Promise<TransferAcceptResponse> {
  const accept = await requestTransferToPeer(params);
  if (accept.accepted && accept.token) {
    await uploadFilesForSession(params, accept);
  }
  return accept;
}

export async function uploadTextForSession(params: {
  peer: DeviceInfo;
  sessionId: string;
  token: string;
  fileId: string;
  fileName: string;
  textContent: string;
  totalBytes: number;
}): Promise<NativeUploadResult> {
  return LocalDropNativeBridge.uploadFile({
    ip: params.peer.ip,
    port: params.peer.port,
    sessionId: params.sessionId,
    token: params.token,
    fileId: params.fileId,
    uriString: '',
    fileName: params.fileName,
    totalBytes: params.totalBytes,
    startOffset: 0,
    textContent: params.textContent,
  });
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  return LocalDropNativeBridge.copyToClipboard(text).catch(() => false);
}

export async function cancelNativeSession(
  peer: DeviceInfo,
  sessionId: string,
  token = '',
  fileId?: string
): Promise<void> {
  await LocalDropNativeBridge.cancelSession(peer.ip, peer.port, sessionId, token, fileId ?? null);
}

export async function getInstalledApps(): Promise<NativeInstalledApp[]> {
  return LocalDropNativeBridge.getInstalledApps();
}

export async function prepareAppArchive(packageName: string): Promise<NativePreparedAppArchive> {
  return LocalDropNativeBridge.prepareAppArchive(packageName);
}

export async function canRequestPackageInstalls(): Promise<boolean> {
  return LocalDropNativeBridge.canRequestPackageInstalls();
}

export async function installNativePackage(params: {
  savedUri?: string | null;
  savedPath?: string | null;
  fileName: string;
}): Promise<NativeInstallResult> {
  return LocalDropNativeBridge.installPackage(
    params.savedUri ?? null,
    params.savedPath ?? null,
    params.fileName
  );
}

export async function queryNativeMedia(
  kind: 'images' | 'videos' | 'audio',
  limit = 200,
  offset = 0
): Promise<NativeMediaItem[]> {
  return LocalDropNativeBridge.queryMedia(kind, limit, offset);
}

export async function getNativeMediaThumbnail(
  uriString: string,
  kind: 'images' | 'videos'
): Promise<string | null> {
  return LocalDropNativeBridge.getMediaThumbnail(uriString, kind).catch(() => null);
}

export async function enumerateNativeSafFolder(
  treeUriString: string
): Promise<NativeFolderSelection> {
  return LocalDropNativeBridge.enumerateSafFolder(treeUriString);
}

export async function startNativeStream(params: {
  peer: DeviceInfo;
  uriString: string;
  fileName: string;
  size: number;
  mime: string;
}): Promise<NativeStartStreamResult> {
  return LocalDropNativeBridge.startStream({
    ip: params.peer.ip,
    port: params.peer.port,
    peerName: params.peer.name,
    uriString: params.uriString,
    fileName: params.fileName,
    size: params.size,
    mime: params.mime,
  });
}

export async function stopNativeStream(
  streamId: string,
  peerIp: string,
  peerPort: number
): Promise<void> {
  await LocalDropNativeBridge.stopStream(streamId, peerIp, peerPort);
}

export async function respondToIncomingStreamRequest(
  requestId: string,
  accepted: boolean,
  reason?: string
): Promise<boolean> {
  return LocalDropNativeBridge.respondToIncomingStream(requestId, accepted, reason);
}

export async function openStreamInExternalPlayer(
  url: string,
  mime: string,
  fileName: string
): Promise<NativeOpenPlayerResult> {
  return LocalDropNativeBridge.openExternalPlayer(url, mime, fileName);
}

export async function getPendingSharedIntent(): Promise<NativeSharedFileItem[]> {
  return LocalDropNativeBridge.getPendingSharedIntent();
}

export function subscribeToSharedIntents(
  listener: (items: NativeSharedFileItem[]) => void
): () => void {
  const sub = LocalDropNativeBridge.addSharedIntentListener(listener);
  return () => {
    sub.remove();
  };
}
