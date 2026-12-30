import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildTransferBatches,
  chooseStreamBufferBytes,
  classifyFileCategory,
  createProgressThrottle,
  DeviceInfoSchema,
  FolderDescriptorSchema,
  formatBytes,
  formatEta,
  formatSpeed,
  hasEnoughFreeSpace,
  LARGE_FILE_THRESHOLD_BYTES,
  ManualIpInputSchema,
  MAX_STREAM_BUFFER_BYTES,
  MIN_STREAM_BUFFER_BYTES,
  PEER_TIMEOUT_MS,
  PeerAnnouncementSchema,
  PROTOCOL_PORT,
  PROTOCOL_VERSION,
  sanitizeFileName,
  sanitizeRelativePath,
  SMALL_FILE_CONCURRENCY_MAX,
  SMALL_FILE_CONCURRENCY_MIN,
  TransferRequestSchema,
  TransferStatusSchema,
} from '../src/shared/protocol';
import { DiscoveryRegistry } from '../src/services/discoveryRegistry';
import { PreviewMockBridge } from '../src/services/previewMockBridge';
import type { TransferProgressEvent } from '../src/services/localDropTransport';

describe('LocalDrop shared protocol validation', () => {
  it('accepts a valid PeerAnnouncement with unchanged message fields', () => {
    const res = PeerAnnouncementSchema.safeParse({
      id: 'peer-1',
      name: 'Test Device',
      type: 'laptop',
      port: PROTOCOL_PORT,
      version: PROTOCOL_VERSION,
    });
    assert.equal(res.success, true);
  });

  it('rejects invalid PeerAnnouncement port or empty name', () => {
    assert.equal(
      PeerAnnouncementSchema.safeParse({
        id: 'peer-1',
        name: '   ',
        type: 'phone',
        port: PROTOCOL_PORT,
        version: PROTOCOL_VERSION,
      }).success,
      false
    );
    assert.equal(
      PeerAnnouncementSchema.safeParse({
        id: 'peer-1',
        name: 'Device',
        type: 'phone',
        port: 80,
        version: PROTOCOL_VERSION,
      }).success,
      false
    );
  });

  it('validates IPv4 manual IP inputs strictly', () => {
    assert.equal(ManualIpInputSchema.safeParse({ ip: '192.168.10.5' }).success, true);
    assert.equal(ManualIpInputSchema.safeParse({ ip: '10.0.0.12', port: 53318 }).success, true);
    assert.equal(ManualIpInputSchema.safeParse({ ip: '999.1.1.1' }).success, false);
    assert.equal(ManualIpInputSchema.safeParse({ ip: 'http://10.0.0.1' }).success, false);
    assert.equal(DeviceInfoSchema.safeParse({ id: 'a', name: 'A', type: 'phone', port: 53318, version: 1, ip: 'bad' }).success, false);
  });

  it('sanitizes unsafe file names against path traversal and control characters', () => {
    assert.equal(sanitizeFileName('../../etc/passwd'), 'passwd');
    assert.equal(sanitizeFileName('folder\\sub\\..\\report?.pdf'), 'report_.pdf');
    assert.equal(sanitizeFileName('...hidden.txt'), 'hidden.txt');
    assert.equal(sanitizeFileName('   '), 'unnamed_file');
  });

  it('sanitizes nested relative paths for folder transfers', () => {
    assert.equal(sanitizeRelativePath('album/sub/notes.txt'), 'album/sub/notes.txt');
    assert.equal(sanitizeRelativePath('../../etc/passwd'), 'etc/passwd');
    assert.equal(sanitizeRelativePath('album\\..\\sub\\.\\photo?.jpg'), 'album/sub/photo_.jpg');
    const deep = Array.from({ length: 16 }, (_, i) => `d${i}`).join('/');
    assert.equal(sanitizeRelativePath(deep).split('/').length, 12);
  });

  it('accepts queued status and optional folders metadata in TransferRequestSchema', () => {
    assert.equal(TransferStatusSchema.safeParse('queued').success, true);

    const folderRes = FolderDescriptorSchema.safeParse({
      id: 'fld-1',
      name: 'album',
      fileCount: 2,
      totalSize: 1024,
    });
    assert.equal(folderRes.success, true);

    const reqRes = TransferRequestSchema.safeParse({
      sender: {
        id: 'peer-1',
        name: 'Sender',
        type: 'desktop',
        port: PROTOCOL_PORT,
        version: PROTOCOL_VERSION,
      },
      files: [
        {
          id: 'f1',
          name: 'cover.jpg',
          size: 512,
          mimeType: 'image/jpeg',
          category: 'images',
          folderId: 'fld-1',
          relativePath: 'album/cover.jpg',
        },
        {
          id: 'f2',
          name: 'notes.txt',
          size: 512,
          mimeType: 'text/plain',
          category: 'documents',
          folderId: 'fld-1',
          relativePath: 'album/sub/notes.txt',
        },
      ],
      folders: [
        {
          id: 'fld-1',
          name: 'album',
          fileCount: 2,
          totalSize: 1024,
        },
      ],
      totalSize: 1024,
      createdAt: new Date().toISOString(),
    });
    assert.equal(reqRes.success, true);
  });

  it('classifies file categories and formats sizes/speeds/ETA cleanly', () => {
    assert.equal(classifyFileCategory('clip.mp4', 'video/mp4'), 'video');
    assert.equal(classifyFileCategory('photo.heic', ''), 'images');
    assert.equal(classifyFileCategory('notes.pdf', 'application/pdf'), 'documents');
    assert.equal(classifyFileCategory('archive.tar', ''), 'other');

    assert.equal(formatBytes(0).full, '0 MB');
    assert.equal(formatBytes(1024 * 1024).full, '1 MB');
    assert.equal(formatSpeed(0).full, '0 MB/s');
    assert.equal(formatEta(0), 'Done');
    assert.equal(formatEta(45), '45s left');
    assert.equal(hasEnoughFreeSpace(100, 100 + 60 * 1024 * 1024), true);
    assert.equal(hasEnoughFreeSpace(100, 100 + 10 * 1024 * 1024), false);
  });

  it('chooses stream buffers in [256 KB, 4 MB], schedules large files sequentially, and caps progress at 4 Hz', () => {
    assert.equal(chooseStreamBufferBytes(512 * 1024), MIN_STREAM_BUFFER_BYTES);
    assert.equal(chooseStreamBufferBytes(10 * 1024 * 1024), 1024 * 1024);
    assert.equal(chooseStreamBufferBytes(100 * 1024 * 1024), 2 * 1024 * 1024);
    assert.equal(chooseStreamBufferBytes(512 * 1024 * 1024), MAX_STREAM_BUFFER_BYTES);

    const mixed = [
      { id: 'big1', size: LARGE_FILE_THRESHOLD_BYTES + 1 },
      { id: 'big2', size: LARGE_FILE_THRESHOLD_BYTES * 2 },
      ...Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, size: 256 * 1024 })),
    ];
    const batches = buildTransferBatches(mixed);
    assert.equal(batches.largeFiles.length, 2);
    assert.equal(batches.largeConcurrency, 1);
    assert.equal(batches.smallFiles.length, 8);
    assert.ok(batches.smallConcurrency >= SMALL_FILE_CONCURRENCY_MIN);
    assert.equal(batches.smallConcurrency, SMALL_FILE_CONCURRENCY_MAX);

    const twoSmall = buildTransferBatches([
      { id: 'a', size: 100 },
      { id: 'b', size: 200 },
    ]);
    assert.equal(twoSmall.smallConcurrency, 2);

    const throttle = createProgressThrottle(250);
    assert.equal(throttle(0), true);
    assert.equal(throttle(100), false);
    assert.equal(throttle(249), false);
    assert.equal(throttle(250), true);
    assert.equal(throttle(260, true), true); // terminal events bypass throttle
  });
});

describe('DiscoveryRegistry lifecycle rules', () => {
  it('ignores self announcements, replies immediately to new peers, and drops after 10s silence', () => {
    const registry = new DiscoveryRegistry('self-id', PEER_TIMEOUT_MS);

    // Self must be ignored
    const selfRes = registry.processAnnouncement(
      { id: 'self-id', name: 'Me', type: 'phone', port: PROTOCOL_PORT, version: PROTOCOL_VERSION },
      '10.0.0.2',
      1000
    );
    assert.equal(selfRes.ignored, true);
    assert.equal(registry.list().length, 0);

    // Wrong version ignored
    const badVer = registry.processAnnouncement(
      { id: 'other', name: 'Old', type: 'desktop', port: PROTOCOL_PORT, version: 99 },
      '10.0.0.3',
      1000
    );
    assert.equal(badVer.ignored, true);

    // First sighting of peer -> immediate reply
    const first = registry.processAnnouncement(
      { id: 'peer-a', name: 'Laptop', type: 'laptop', port: PROTOCOL_PORT, version: PROTOCOL_VERSION },
      '10.0.0.5',
      1000
    );
    assert.equal(first.ignored, false);
    assert.equal(first.isNew, true);
    assert.equal(first.shouldReplyImmediately, true);
    assert.equal(registry.list().length, 1);

    // Repeat sighting -> updates lastSeenMs, no extra immediate reply
    const repeat = registry.processAnnouncement(
      { id: 'peer-a', name: 'Laptop', type: 'laptop', port: PROTOCOL_PORT, version: PROTOCOL_VERSION },
      '10.0.0.5',
      4000
    );
    assert.equal(repeat.isNew, false);
    assert.equal(repeat.shouldReplyImmediately, false);

    // After 9s silence -> still present
    assert.equal(registry.sweepSilent(13000).length, 0);
    assert.equal(registry.list().length, 1);

    // After >10s silence -> removed
    const expired = registry.sweepSilent(14001);
    assert.equal(expired.length, 1);
    assert.equal(expired[0].id, 'peer-a');
    assert.equal(registry.list().length, 0);
  });
});

describe('PreviewMockBridge simulations (web preview only)', () => {
  it('simulates device appearing and disappearing', async () => {
    const bridge = new PreviewMockBridge({ tickMs: 10 });
    const found: string[] = [];
    const lost: string[] = [];

    bridge.subscribe({
      onPeerDiscovered: (p) => found.push(p.id),
      onPeerLost: (e) => lost.push(e.id),
    });

    const peer = bridge.simulatePeerAppear();
    assert.ok(found.includes(peer.id));

    const removedId = bridge.simulatePeerDisappear(peer.id);
    assert.equal(removedId, peer.id);
    assert.ok(lost.includes(peer.id));

    await bridge.stop();
  });

  it('simulates a full send and full receive to completion', async () => {
    const bridge = new PreviewMockBridge({ tickMs: 5 });
    const events: TransferProgressEvent[] = [];

    bridge.subscribe({
      onProgress: (ev) => events.push(ev),
    });

    const sendInfo = bridge.simulateFullSend();
    const recvInfo = bridge.simulateFullReceive();

    await new Promise((resolve) => setTimeout(resolve, 140));

    const sendFinal = events.filter((e) => e.sessionId === sendInfo.sessionId).at(-1);
    const recvFinal = events.filter((e) => e.sessionId === recvInfo.sessionId).at(-1);

    assert.equal(sendFinal?.status, 'completed');
    assert.equal(sendFinal?.transferredBytes, sendFinal?.totalBytes);
    assert.equal(recvFinal?.status, 'completed');
    assert.equal(recvFinal?.transferredBytes, recvFinal?.totalBytes);

    await bridge.stop();
  });

  it('simulates a folder send to completion with intact folderId and nested paths', async () => {
    const bridge = new PreviewMockBridge({ tickMs: 5 });
    const events: TransferProgressEvent[] = [];

    bridge.subscribe({
      onProgress: (ev) => events.push(ev),
    });

    const folderInfo = bridge.simulateFolderSend();
    assert.equal(folderInfo.folder.name, 'album');
    assert.equal(folderInfo.folder.fileCount, folderInfo.files.length);
    assert.ok(folderInfo.files.every((f) => f.folderId === folderInfo.folder.id));
    assert.ok(folderInfo.files.some((f) => f.relativePath?.includes('/sub/')));

    await new Promise((resolve) => setTimeout(resolve, 140));

    const finalEvent = events.filter((e) => e.sessionId === folderInfo.sessionId).at(-1);
    assert.equal(finalEvent?.status, 'completed');
    assert.equal(finalEvent?.transferredBytes, folderInfo.folder.totalSize);

    await bridge.stop();
  });
});
