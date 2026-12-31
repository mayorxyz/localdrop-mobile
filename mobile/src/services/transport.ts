import {
  LocalDropNativeBridge,
  NativeIncomingStreamRequest,
  NativeOpenPlayerResult,
  NativePeerInfo,
  NativePeerLostPayload,
  NativeSaveLocation,
  NativeStartStreamResult,
  NativeStreamState,
  NativeStreamStoppedPayload,
  NativeTransferProgressPayload,
  NativeTransferRequestPayload,
} from 'localdrop-native';
import {
  buildTransferBatches,
  DeviceInfo,
  DeviceInfoSchema,
  FileDescriptor,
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
}

export function subscribeToNativeEvents(listeners: TransportListeners): () => void {
  const subIncoming = LocalDropNativeBridge.addIncomingRequestListener((raw) => {
    const cleanedFiles = raw.files.map((f) => ({
      ...f,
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
  reason?: string
): Promise<string | null> {
  return LocalDropNativeBridge.respondToIncoming(requestId, accepted, reason);
}

export async function requestTransferToPeer(params: {
  peer: DeviceInfo;
  sender: PeerAnnouncement;
  files: FileDescriptor[];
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
      folderId: f.folderId,
      relativePath: f.relativePath,
    }))
  );
  return TransferAcceptResponseSchema.parse(rawAccept);
}

export async function uploadFilesForSession(
  params: {
    peer: DeviceInfo;
    files: FileDescriptor[];
    resumeOffsets?: Record<string, number>;
  },
  accept: TransferAcceptResponse
): Promise<void> {
  if (!accept.accepted || !accept.token) return;
  const sessionId = accept.sessionId || accept.token.slice(0, 24);

  const { smallFiles, smallConcurrency, largeFiles } = buildTransferBatches(params.files);

  const uploadOne = async (file: FileDescriptor) => {
    if (!file.uri) {
      throw new Error(`Missing file URI for ${file.name}`);
    }
    await LocalDropNativeBridge.uploadFile({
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
  };

  // Send small files 3 to 6 in parallel to hide per-request RTT latency.
  if (smallFiles.length > 0) {
    const queue = [...smallFiles];
    const workers: Promise<void>[] = [];
    const runSmallWorker = async () => {
      while (queue.length > 0) {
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
    await uploadOne(largeFile);
  }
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

export async function cancelNativeSession(
  peer: DeviceInfo,
  sessionId: string,
  token = ''
): Promise<void> {
  await LocalDropNativeBridge.cancelSession(peer.ip, peer.port, sessionId, token);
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
