import {
  DeviceInfo,
  PEER_TIMEOUT_MS,
  PeerAnnouncement,
  PeerAnnouncementSchema,
  PROTOCOL_VERSION,
} from '../shared/protocol';

export interface ProcessAnnouncementResult {
  ignored: boolean;
  isNew: boolean;
  shouldReplyImmediately: boolean;
  peer?: DeviceInfo;
}

/**
 * Pure discovery state machine mirroring Kotlin's LocalDropDiscovery rules:
 * - Validates incoming PeerAnnouncement strictly
 * - Ignores self (matching localDeviceId)
 * - Flags new/changed peers for immediate reply
 * - Expires silent peers after PEER_TIMEOUT_MS (10s)
 */
export class DiscoveryRegistry {
  private readonly peers = new Map<string, DeviceInfo>();

  constructor(
    private readonly localDeviceId: string,
    private readonly timeoutMs: number = PEER_TIMEOUT_MS
  ) {}

  processAnnouncement(
    raw: unknown,
    senderIp: string,
    nowMs: number
  ): ProcessAnnouncementResult {
    const parsed = PeerAnnouncementSchema.safeParse(raw);
    if (!parsed.success) {
      return { ignored: true, isNew: false, shouldReplyImmediately: false };
    }
    const ann: PeerAnnouncement = parsed.data;
    if (ann.version !== PROTOCOL_VERSION) {
      return { ignored: true, isNew: false, shouldReplyImmediately: false };
    }
    if (ann.id === this.localDeviceId) {
      return { ignored: true, isNew: false, shouldReplyImmediately: false };
    }

    const prev = this.peers.get(ann.id);
    const isNew = !prev;
    const changed = prev ? prev.ip !== senderIp || prev.name !== ann.name : false;

    const peer: DeviceInfo = {
      id: ann.id,
      name: ann.name,
      type: ann.type,
      port: ann.port,
      version: ann.version,
      ip: senderIp,
      online: true,
      trusted: prev?.trusted ?? false,
      lastSeenMs: nowMs,
    };

    this.peers.set(ann.id, peer);

    return {
      ignored: false,
      isNew,
      shouldReplyImmediately: isNew || changed,
      peer,
    };
  }

  sweepSilent(nowMs: number): DeviceInfo[] {
    const expired: DeviceInfo[] = [];
    for (const [id, peer] of this.peers.entries()) {
      if (nowMs - peer.lastSeenMs > this.timeoutMs) {
        this.peers.delete(id);
        expired.push(peer);
      }
    }
    return expired;
  }

  list(): DeviceInfo[] {
    return Array.from(this.peers.values());
  }

  clear(): void {
    this.peers.clear();
  }
}
