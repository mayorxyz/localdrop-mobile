import {
  DeviceInfo,
  FileDescriptor,
  PeerAnnouncement,
  TransferAcceptResponse,
  TransferRequest,
  TransferStatus,
} from '../shared/protocol';

export interface TransferProgressEvent {
  sessionId: string;
  fileId: string;
  fileName: string;
  direction: 'sent' | 'received';
  status: TransferStatus;
  transferredBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  errorMessage?: string;
}

export interface IncomingRequestEvent {
  requestId: string;
  senderIp: string;
  request: TransferRequest;
}

export interface PeerLostEvent {
  id: string;
  ip: string;
}

export interface LocalDropBridgeEvents {
  onServerState?: (running: boolean, localIp: string, port: number) => void;
  onFreeStorage?: (bytes: number | null) => void;
  onPeerDiscovered?: (peer: DeviceInfo) => void;
  onPeerLost?: (event: PeerLostEvent) => void;
  onIncomingRequest?: (event: IncomingRequestEvent) => void;
  onProgress?: (event: TransferProgressEvent) => void;
  onStatusBanner?: (message: string) => void;
}

/**
 * Pure bridge interface shared across real native builds and web preview.
 * Contains zero hard-coded sample devices, IPs, files, or stats.
 */
export interface LocalDropBridge {
  readonly mode: 'native' | 'preview';
  subscribe(listeners: LocalDropBridgeEvents): () => void;
  start(deviceName: string, port: number): Promise<{ localIp: string; port: number; deviceId: string }>;
  stop(): Promise<void>;
  announceNow(): Promise<void>;
  updateDeviceName(name: string): Promise<void>;
  fetchPeerInfo(ip: string, port: number): Promise<DeviceInfo>;
  sendFiles(params: {
    peer: DeviceInfo;
    sender: PeerAnnouncement;
    files: FileDescriptor[];
  }): Promise<TransferAcceptResponse>;
  respondToIncoming(requestId: string, accepted: boolean, reason?: string): Promise<string | null>;
  cancelSession(sessionId: string): Promise<void>;
}
