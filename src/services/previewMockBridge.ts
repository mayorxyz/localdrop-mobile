import {
  ANNOUNCE_INTERVAL_MS,
  DeviceInfo,
  FileDescriptor,
  FolderDescriptor,
  PEER_TIMEOUT_MS,
  PeerAnnouncement,
  PROTOCOL_PORT,
  PROTOCOL_VERSION,
  TransferAcceptResponse,
  TransferRequest,
} from '../shared/protocol';
import { DiscoveryRegistry } from './discoveryRegistry';
import { LocalDropBridge, LocalDropBridgeEvents } from './localDropTransport';

/**
 * SINGLE web-preview mock bridge.
 * All sample devices, IPs, files, and simulated discovery/transfer events live
 * strictly inside this file and are NEVER imported by /mobile native builds.
 */
interface SimulatedPeerSeed {
  id: string;
  name: string;
  type: 'phone' | 'tablet' | 'desktop' | 'laptop';
  ip: string;
  platform: string;
}

const PREVIEW_LOCAL_DEVICE_ID = 'preview-local-phone';
const PREVIEW_LOCAL_IP = '192.168.1.42';
const PREVIEW_FREE_STORAGE_BYTES = 64 * 1024 * 1024 * 1024;

const PREVIEW_PEER_POOL: SimulatedPeerSeed[] = [
  {
    id: 'preview-peer-laptop',
    name: 'Studio Laptop',
    type: 'laptop',
    ip: '192.168.1.18',
    platform: 'Desktop',
  },
  {
    id: 'preview-peer-desktop',
    name: 'Desk Tower',
    type: 'desktop',
    ip: '192.168.1.24',
    platform: 'Desktop',
  },
  {
    id: 'preview-peer-tablet',
    name: 'Studio Tablet',
    type: 'tablet',
    ip: '192.168.1.51',
    platform: 'Android',
  },
  {
    id: 'preview-peer-phone',
    name: 'Spare Phone',
    type: 'phone',
    ip: '192.168.1.63',
    platform: 'Android',
  },
];

const PREVIEW_SAMPLE_FILES: Record<'files' | 'photos' | 'videos' | 'folder', FileDescriptor[]> = {
  files: [
    {
      id: 'pv-doc-1',
      name: 'project_notes.pdf',
      size: 14260633,
      mimeType: 'application/pdf',
      category: 'documents',
    },
  ],
  photos: [
    {
      id: 'pv-img-1',
      name: 'window_light.jpg',
      size: 18432000,
      mimeType: 'image/jpeg',
      category: 'images',
    },
  ],
  videos: [
    {
      id: 'pv-vid-1',
      name: 'walkthrough_clip.mp4',
      size: 320 * 1024 * 1024,
      mimeType: 'video/mp4',
      category: 'video',
    },
  ],
  folder: [
    {
      id: 'pv-fld-1',
      name: 'cover.jpg',
      size: 8200000,
      mimeType: 'image/jpeg',
      category: 'images',
      folderId: 'pv-folder-album',
      relativePath: 'album/cover.jpg',
    },
    {
      id: 'pv-fld-2',
      name: 'notes.txt',
      size: 48000,
      mimeType: 'text/plain',
      category: 'documents',
      folderId: 'pv-folder-album',
      relativePath: 'album/sub/notes.txt',
    },
    {
      id: 'pv-fld-3',
      name: 'tracklist.pdf',
      size: 312000,
      mimeType: 'application/pdf',
      category: 'documents',
      folderId: 'pv-folder-album',
      relativePath: 'album/sub/tracklist.pdf',
    },
  ],
};

interface ActiveSimTimer {
  sessionId: string;
  intervalId: ReturnType<typeof setInterval>;
}

export class PreviewMockBridge implements LocalDropBridge {
  readonly mode = 'preview' as const;

  private listeners: LocalDropBridgeEvents = {};
  private registry = new DiscoveryRegistry(PREVIEW_LOCAL_DEVICE_ID, PEER_TIMEOUT_MS);
  private nextPeerIdx = 0;
  private activeTransfers = new Map<string, ActiveSimTimer>();
  private pendingRequests = new Map<string, { sender: DeviceInfo; files: FileDescriptor[]; totalSize: number }>();
  private timers: Array<ReturnType<typeof setTimeout>> = [];
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private silentPeerIds = new Set<string>();
  private tickMs = 280;

  constructor(options?: { tickMs?: number }) {
    if (options?.tickMs && options.tickMs > 0) {
      this.tickMs = options.tickMs;
    }
  }

  subscribe(listeners: LocalDropBridgeEvents): () => void {
    this.listeners = listeners;
    return () => {
      this.listeners = {};
    };
  }

  async start(
    _deviceName: string,
    port = PROTOCOL_PORT
  ): Promise<{ localIp: string; port: number; deviceId: string }> {
    this.listeners.onServerState?.(true, PREVIEW_LOCAL_IP, port);
    this.listeners.onFreeStorage?.(PREVIEW_FREE_STORAGE_BYTES);

    // Periodic heartbeat keeps active simulated peers alive (and drops silent ones after 10s)
    this.stopTimers();
    this.heartbeatTimer = setInterval(() => {
      const now = Date.now();
      for (const peer of this.registry.list()) {
        if (this.silentPeerIds.has(peer.id)) continue;
        this.registry.processAnnouncement(
          {
            id: peer.id,
            name: peer.name,
            type: peer.type,
            port: peer.port,
            version: peer.version,
          },
          peer.ip,
          now
        );
      }
    }, ANNOUNCE_INTERVAL_MS);

    this.sweepTimer = setInterval(() => {
      const expired = this.registry.sweepSilent(Date.now());
      for (const peer of expired) {
        this.silentPeerIds.delete(peer.id);
        this.listeners.onPeerLost?.({ id: peer.id, ip: peer.ip });
        this.listeners.onStatusBanner?.(`${peer.name} left Wi-Fi`);
      }
    }, 1000);

    // Automatically demonstrate a device appearing right after launch
    const t1 = setTimeout(() => {
      this.simulatePeerAppear();
    }, 900);
    this.timers.push(t1);

    return {
      localIp: PREVIEW_LOCAL_IP,
      port,
      deviceId: PREVIEW_LOCAL_DEVICE_ID,
    };
  }

  async stop(): Promise<void> {
    this.stopTimers();
    for (const active of this.activeTransfers.values()) {
      clearInterval(active.intervalId);
    }
    this.activeTransfers.clear();
    this.pendingRequests.clear();
    this.registry.clear();
    this.listeners.onServerState?.(false, '', PROTOCOL_PORT);
  }

  async announceNow(): Promise<void> {
    // Emit a peer appear if none are currently discovered
    if (this.registry.list().length === 0) {
      this.simulatePeerAppear();
    } else {
      this.listeners.onStatusBanner?.('Announced on local network');
    }
  }

  async updateDeviceName(): Promise<void> {
    // No-op in preview
  }

  async fetchPeerInfo(ip: string, port = PROTOCOL_PORT): Promise<DeviceInfo> {
    const existing = PREVIEW_PEER_POOL.find((p) => p.ip === ip);
    const seed = existing ?? {
      id: `preview-manual-${ip.replace(/\./g, '-')}`,
      name: `Device ${ip.split('.').pop() ?? ''}`.trim(),
      type: 'desktop' as const,
      ip,
      platform: 'Manual IP',
    };
    const res = this.registry.processAnnouncement(
      { id: seed.id, name: seed.name, type: seed.type, port, version: PROTOCOL_VERSION },
      ip,
      Date.now()
    );
    if (res.peer) {
      this.listeners.onPeerDiscovered?.(res.peer);
      return res.peer;
    }
    throw new Error('Could not resolve preview device');
  }

  async sendFiles(params: {
    peer: DeviceInfo;
    sender: PeerAnnouncement;
    files: FileDescriptor[];
  }): Promise<TransferAcceptResponse> {
    const sessionId = `pv-send-${Date.now()}`;
    const token = `pv-tok-${Math.random().toString(16).slice(2)}`;
    this.runSimulatedStream(sessionId, params.files, 'sent');
    return { sessionId, token, accepted: true };
  }

  async respondToIncoming(requestId: string, accepted: boolean): Promise<string | null> {
    const pending = this.pendingRequests.get(requestId);
    this.pendingRequests.delete(requestId);
    if (!pending || !accepted) return null;
    const sessionId = `pv-recv-${Date.now()}`;
    this.runSimulatedStream(sessionId, pending.files, 'received');
    return sessionId;
  }

  async cancelSession(sessionId: string): Promise<void> {
    const active = this.activeTransfers.get(sessionId);
    if (active) {
      clearInterval(active.intervalId);
      this.activeTransfers.delete(sessionId);
    }
  }

  /**
   * Preview-only helpers for testing every dynamic scenario.
   */
  getSampleFiles(kind: 'files' | 'photos' | 'videos' | 'folder'): FileDescriptor[] {
    return PREVIEW_SAMPLE_FILES[kind].map((f, idx) => ({
      ...f,
      id: `${f.id}-${Date.now()}-${idx}`,
    }));
  }

  simulatePeerAppear(): DeviceInfo {
    const activeIds = new Set(this.registry.list().map((p) => p.id));
    let seed = PREVIEW_PEER_POOL.find((p) => !activeIds.has(p.id));
    if (!seed) {
      seed = PREVIEW_PEER_POOL[this.nextPeerIdx % PREVIEW_PEER_POOL.length];
    }
    this.nextPeerIdx++;
    this.silentPeerIds.delete(seed.id);

    const result = this.registry.processAnnouncement(
      {
        id: seed.id,
        name: seed.name,
        type: seed.type,
        port: PROTOCOL_PORT,
        version: PROTOCOL_VERSION,
      },
      seed.ip,
      Date.now()
    );
    const peer: DeviceInfo = {
      ...(result.peer as DeviceInfo),
      platform: seed.platform,
    };
    this.listeners.onPeerDiscovered?.(peer);
    this.listeners.onStatusBanner?.(`${peer.name} appeared nearby`);
    return peer;
  }

  simulatePeerDisappear(peerId?: string): string | null {
    const current = this.registry.list();
    if (current.length === 0) return null;
    const target = peerId ? current.find((p) => p.id === peerId) : current[current.length - 1];
    if (!target) return null;

    // Force immediate silence expiry mirroring the 10s timeout removal
    this.silentPeerIds.add(target.id);
    this.registry.processAnnouncement(
      {
        id: target.id,
        name: target.name,
        type: target.type,
        port: target.port,
        version: target.version,
      },
      target.ip,
      Date.now() - PEER_TIMEOUT_MS - 1000
    );
    const expired = this.registry.sweepSilent(Date.now());
    for (const p of expired) {
      this.silentPeerIds.delete(p.id);
      this.listeners.onPeerLost?.({ id: p.id, ip: p.ip });
      this.listeners.onStatusBanner?.(`${p.name} disappeared (silent 10s)`);
    }
    return target.id;
  }

  simulateIncomingRequest(): TransferRequest {
    const peer = this.registry.list()[0] ?? this.simulatePeerAppear();
    const files = this.getSampleFiles('videos').concat(this.getSampleFiles('files'));
    const totalSize = files.reduce((sum, f) => sum + f.size, 0);
    const requestId = `pv-req-${Date.now()}`;
    const request: TransferRequest = {
      sender: {
        id: peer.id,
        name: peer.name,
        type: peer.type,
        port: peer.port,
        version: PROTOCOL_VERSION,
      },
      files,
      totalSize,
      createdAt: new Date().toISOString(),
    };
    this.pendingRequests.set(requestId, { sender: peer, files, totalSize });
    this.listeners.onIncomingRequest?.({ requestId, senderIp: peer.ip, request });
    return request;
  }

  simulateQrScanPeer(): DeviceInfo {
    return this.simulatePeerAppear();
  }

  simulateFullSend(files?: FileDescriptor[]): { sessionId: string; peer: DeviceInfo; files: FileDescriptor[] } {
    const peer = this.registry.list()[0] ?? this.simulatePeerAppear();
    const batch = files && files.length > 0 ? files : this.getSampleFiles('videos');
    const sessionId = `pv-send-${Date.now()}`;
    this.runSimulatedStream(sessionId, batch, 'sent');
    return { sessionId, peer, files: batch };
  }

  simulateFullReceive(): { sessionId: string; peer: DeviceInfo; files: FileDescriptor[] } {
    const peer = this.registry.list()[0] ?? this.simulatePeerAppear();
    const files = this.getSampleFiles('photos');
    const sessionId = `pv-recv-${Date.now()}`;
    this.runSimulatedStream(sessionId, files, 'received');
    return { sessionId, peer, files };
  }

  simulateFolderSend(): {
    sessionId: string;
    peer: DeviceInfo;
    files: FileDescriptor[];
    folder: FolderDescriptor;
  } {
    const peer = this.registry.list()[0] ?? this.simulatePeerAppear();
    const files = this.getSampleFiles('folder');
    const totalSize = files.reduce((sum, f) => sum + f.size, 0);
    const folder: FolderDescriptor = {
      id: files[0]?.folderId ?? `pv-fld-${Date.now()}`,
      name: 'album',
      fileCount: files.length,
      totalSize,
    };
    const sessionId = `pv-fld-send-${Date.now()}`;
    this.runSimulatedStream(sessionId, files, 'sent');
    return { sessionId, peer, files, folder };
  }

  simulateFolderReceive(): {
    sessionId: string;
    peer: DeviceInfo;
    files: FileDescriptor[];
    folder: FolderDescriptor;
  } {
    const peer = this.registry.list()[0] ?? this.simulatePeerAppear();
    const files = this.getSampleFiles('folder');
    const totalSize = files.reduce((sum, f) => sum + f.size, 0);
    const folder: FolderDescriptor = {
      id: files[0]?.folderId ?? `pv-fld-${Date.now()}`,
      name: 'album',
      fileCount: files.length,
      totalSize,
    };
    const sessionId = `pv-fld-recv-${Date.now()}`;
    this.runSimulatedStream(sessionId, files, 'received');
    return { sessionId, peer, files, folder };
  }

  private runSimulatedStream(
    sessionId: string,
    files: FileDescriptor[],
    direction: 'sent' | 'received'
  ): void {
    const primary = files[0];
    if (!primary) return;
    const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
    let step = 0;
    const totalSteps = 10;

    // Emit initial 0% event immediately
    this.listeners.onProgress?.({
      sessionId,
      fileId: primary.id,
      fileName: primary.name,
      direction,
      status: direction === 'sent' ? 'sending' : 'receiving',
      transferredBytes: 0,
      totalBytes,
      speedBytesPerSec: 0,
      etaSeconds: null,
    });

    const intervalId = setInterval(() => {
      step += 1;
      const done = step >= totalSteps;
      const progressRatio = Math.min(1, step / totalSteps);
      const transferredBytes = Math.round(totalBytes * progressRatio);
      const wave = Math.sin(step * 0.9) * 8.5;
      const mbps = done ? 0 : Math.max(18, 42 + wave);
      const speedBytesPerSec = mbps * 1024 * 1024;
      const etaSeconds = done ? 0 : Math.max(1, Math.round((totalSteps - step) * 0.8));

      this.listeners.onProgress?.({
        sessionId,
        fileId: primary.id,
        fileName: primary.name,
        direction,
        status: done ? 'completed' : direction === 'sent' ? 'sending' : 'receiving',
        transferredBytes,
        totalBytes,
        speedBytesPerSec,
        etaSeconds,
      });

      if (done) {
        clearInterval(intervalId);
        this.activeTransfers.delete(sessionId);
      }
    }, this.tickMs);

    this.activeTransfers.set(sessionId, { sessionId, intervalId });
  }

  private stopTimers(): void {
    for (const t of this.timers) {
      clearTimeout(t);
    }
    this.timers = [];
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }
}

export const previewMockBridge = new PreviewMockBridge();
