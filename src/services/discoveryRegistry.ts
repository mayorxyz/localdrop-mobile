import {
  DeviceInfo,
  fromLocalDropWireType,
  LocalDropAnnouncement,
  LocalDropAnnouncementSchema,
  PEER_TIMEOUT_MS,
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
 * - Validates incoming localdrop announcement strictly (app="droplink", v=1)
 * - Ignores self (matching localDeviceId)
 * - Takes IP from the packet source address
 * - Replies directly to non-reply senders with "reply":true
 * - Never answers a packet that has "reply":true
 * - Expires silent peers after PEER_TIMEOUT_MS (6s)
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
    const parsed = LocalDropAnnouncementSchema.safeParse(raw);
    if (!parsed.success) {
      return { ignored: true, isNew: false, shouldReplyImmediately: false };
    }
    const ann: LocalDropAnnouncement = parsed.data;
    if (ann.v !== PROTOCOL_VERSION) {
      return { ignored: true, isNew: false, shouldReplyImmediately: false };
    }
    if (ann.id === this.localDeviceId) {
      return { ignored: true, isNew: false, shouldReplyImmediately: false };
    }

    const prev = this.peers.get(ann.id);
    const isNew = !prev;

    const peer: DeviceInfo = {
      id: ann.id,
      name: ann.name,
      type: fromLocalDropWireType(ann.type),
      port: ann.port,
      version: ann.v,
      ip: senderIp,
      online: true,
      trusted: prev?.trusted ?? false,
      lastSeenMs: nowMs,
    };

    this.peers.set(ann.id, peer);

    return {
      ignored: false,
      isNew,
      shouldReplyImmediately: ann.reply !== true,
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
