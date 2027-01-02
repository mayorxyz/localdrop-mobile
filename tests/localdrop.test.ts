import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  ANNOUNCE_INTERVAL_MS,
  APP_ID,
  AutoReceiveModeSchema,
  buildLocalDropAnnouncement,
  buildLocalDropQrPayload,
  buildTransferBatches,
  chooseStreamBufferBytes,
  classifyFileCategory,
  createProgressThrottle,
  shouldAutoReceive,
  TrustedDeviceEntrySchema,
  DeviceInfoSchema,
  DeviceNameSchema,
  DISCOVERY_PORT,
  FileDescriptorSchema,
  FolderDescriptorSchema,
  formatBytes,
  formatEta,
  formatSpeed,
  hasEnoughFreeSpace,
  HTTP_PORT,
  isTextTransferFile,
  LARGE_FILE_THRESHOLD_BYTES,
  LocalDropAnnouncementSchema,
  LocalDropRequestFileSchema,
  LocalDropRequestSchema,
  ManualIpInputSchema,
  MAX_STREAM_BUFFER_BYTES,
  MAX_TEXT_MESSAGE_BYTES,
  MIN_STREAM_BUFFER_BYTES,
  TEXT_MESSAGE_FILE_NAME,
  parseLocalDropQrPayload,
  PEER_TIMEOUT_MS,
  PeerAnnouncementSchema,
  PROTOCOL_PORT,
  PROTOCOL_VERSION,
  sanitizeFileName,
  sanitizeRelativePath,
  SMALL_FILE_CONCURRENCY_MAX,
  SMALL_FILE_CONCURRENCY_MIN,
  buildM3uPlaylist,
  buildStreamUrl,
  inferMediaMimeType,
  isValidStreamUrl,
  parseHttpByteRange,
  STREAM_REQUEST_TIMEOUT_MS,
  StreamRequestSchema,
  StreamStopSchema,
  TRANSFER_TOKEN_EXPIRY_MS,
  TransferAcceptResponseSchema,
  TransferRequestSchema,
  TransferStatusSchema,
  UploadStatusResponseSchema,
} from '../src/shared/protocol';
import {
  chunkArray as mobileChunkArray,
  formatBytes as mobileFormatBytes,
  formatSpeed as mobileFormatSpeed,
  MAX_FILES_PER_REQUEST,
} from '../mobile/src/shared/protocol';
import {
  applyProgressBatchToTransfers,
  buildChunkedSendPlan,
  createBatchedProgressController,
  mergeNativeTransfersSnapshot,
  NativeTransferSnapshotInput,
  nextUniqueId,
  sanitizeTransferRecord,
} from '../mobile/src/utils/transferOptimization';
import { DiscoveryRegistry } from '../src/services/discoveryRegistry';

function resolveUniqueSync(dir: string, rawName: string): string {
  const safe = sanitizeFileName(rawName);
  const first = path.join(dir, safe);
  if (!fs.existsSync(first)) return first;
  const ext = path.extname(safe);
  const stem = ext ? safe.slice(0, -ext.length) : safe;
  let i = 1;
  while (fs.existsSync(path.join(dir, `${stem} (${i})${ext}`))) i++;
  return path.join(dir, `${stem} (${i})${ext}`);
}

describe('localdrop protocol constants and schemas', () => {
  it('uses the exact required ports, intervals, timeouts, and JSON shape', () => {
    assert.equal(APP_ID, 'droplink');
    assert.equal(PROTOCOL_VERSION, 1);
    assert.equal(DISCOVERY_PORT, 45454);
    assert.equal(HTTP_PORT, 45455);
    assert.equal(PROTOCOL_PORT, 45455);
    assert.equal(ANNOUNCE_INTERVAL_MS, 2000);
    assert.equal(PEER_TIMEOUT_MS, 6000);

    const ann = buildLocalDropAnnouncement({
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Pixel 9',
      type: 'phone',
    });
    assert.deepEqual(ann, {
      app: 'droplink',
      v: 1,
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Pixel 9',
      type: 'mobile',
      port: 45455,
    });
    assert.equal(LocalDropAnnouncementSchema.safeParse(ann).success, true);

    const reply = buildLocalDropAnnouncement({
      id: '22222222-2222-4222-8222-222222222222',
      name: 'Workstation',
      type: 'desktop',
      reply: true,
    });
    assert.deepEqual(reply, {
      app: 'droplink',
      v: 1,
      id: '22222222-2222-4222-8222-222222222222',
      name: 'Workstation',
      type: 'pc',
      port: 45455,
      reply: true,
    });
    assert.equal(LocalDropAnnouncementSchema.safeParse(reply).success, true);
  });

  it('validates localdrop QR payload format and rejects invalid codes', () => {
    const qr = buildLocalDropQrPayload({
      ips: ['192.168.43.1', '192.168.1.24'],
      port: HTTP_PORT,
      id: 'uuid-abc',
      name: 'My Phone',
    });
    assert.deepEqual(qr, {
      app: 'droplink',
      ips: ['192.168.43.1', '192.168.1.24'],
      port: 45455,
      id: 'uuid-abc',
      name: 'My Phone',
    });

    const parsed = parseLocalDropQrPayload(JSON.stringify(qr));
    assert.deepEqual(parsed, qr);
    assert.equal(parseLocalDropQrPayload('{"kind":"localdrop","ip":"192.168.1.2"}'), null);
    assert.equal(parseLocalDropQrPayload('not-json'), null);
  });

  it('validates localdrop POST /request and {token}-only accept response', () => {
    const req = LocalDropRequestSchema.safeParse({
      id: 'sender-uuid',
      name: 'Office PC',
      files: [{ fileId: 'f1', name: 'report.pdf', size: 1024 }],
    });
    assert.equal(req.success, true);

    const acc = TransferAcceptResponseSchema.safeParse({ token: 'tok_abc123' });
    assert.equal(acc.success, true);
    if (acc.success) {
      assert.equal(acc.data.token, 'tok_abc123');
      assert.equal(acc.data.accepted, true);
    }
  });

  it('validates optional kind:"text" message.txt entries on existing schemas', () => {
    assert.equal(MAX_TEXT_MESSAGE_BYTES, 64 * 1024);
    assert.equal(TEXT_MESSAGE_FILE_NAME, 'message.txt');

    const textReqFile = LocalDropRequestFileSchema.safeParse({
      fileId: 'msg1',
      name: TEXT_MESSAGE_FILE_NAME,
      size: 42,
      kind: 'text',
    });
    assert.equal(textReqFile.success, true);

    const textDesc = FileDescriptorSchema.safeParse({
      id: 'msg1',
      name: TEXT_MESSAGE_FILE_NAME,
      size: 42,
      mimeType: 'text/plain',
      category: 'documents',
      kind: 'text',
    });
    assert.equal(textDesc.success, true);
    if (textDesc.success) {
      assert.equal(isTextTransferFile(textDesc.data), true);
    }

    assert.equal(isTextTransferFile({}), false);
    assert.equal(isTextTransferFile({ kind: 'file' }), false);
    assert.equal(
      LocalDropRequestFileSchema.safeParse({
        fileId: 'bad1',
        name: TEXT_MESSAGE_FILE_NAME,
        size: 10,
        kind: 'binary',
      }).success,
      false
    );
  });

  it('validates Auto-receive modes, trusted device entries, and optional pairing trustToken', () => {
    assert.equal(AutoReceiveModeSchema.safeParse('off').success, true);
    assert.equal(AutoReceiveModeSchema.safeParse('trusted').success, true);
    assert.equal(AutoReceiveModeSchema.safeParse('everyone').success, true);
    assert.equal(AutoReceiveModeSchema.safeParse('invalid').success, false);

    assert.equal(shouldAutoReceive('off', false), false);
    assert.equal(shouldAutoReceive('off', true), false);
    assert.equal(shouldAutoReceive('trusted', false), false);
    assert.equal(shouldAutoReceive('trusted', true), true);
    assert.equal(shouldAutoReceive('everyone', false), true);
    assert.equal(shouldAutoReceive('everyone', true), true);

    assert.equal(
      TrustedDeviceEntrySchema.safeParse({
        id: 'peer-uuid-1',
        name: 'Office Laptop',
        type: 'laptop',
        ip: '192.168.1.42',
        pairedAtMs: Date.now(),
      }).success,
      true
    );

    const pairedAcc = TransferAcceptResponseSchema.safeParse({
      token: 'sess_tok_123',
      trustToken: 'a'.repeat(64),
    });
    assert.equal(pairedAcc.success, true);
    if (pairedAcc.success) {
      assert.equal(pairedAcc.data.trustToken, 'a'.repeat(64));
    }
  });

  it('keeps UI-level schemas, sanitizers, formatters, and streaming helpers intact', () => {
    assert.equal(
      PeerAnnouncementSchema.safeParse({
        id: 'peer-1',
        name: 'Test Device',
        type: 'laptop',
        port: PROTOCOL_PORT,
        version: PROTOCOL_VERSION,
      }).success,
      true
    );
    assert.equal(ManualIpInputSchema.safeParse({ ip: '192.168.10.5' }).success, true);
    assert.equal(ManualIpInputSchema.safeParse({ ip: '10.0.0.12', port: 45455 }).success, true);
    assert.equal(ManualIpInputSchema.safeParse({ ip: '999.1.1.1' }).success, false);
    assert.equal(DeviceInfoSchema.safeParse({ id: 'a', name: 'A', type: 'phone', port: 45455, version: 1, ip: 'bad' }).success, false);
    assert.equal(DeviceNameSchema.safeParse('').success, false);
    assert.equal(DeviceNameSchema.safeParse('   ').success, false);
    assert.equal(DeviceNameSchema.safeParse('A').success, true);
    assert.equal(DeviceNameSchema.safeParse('Pixel 8 (5G)').success, true);
    assert.equal(DeviceNameSchema.safeParse('Galaxy S24+').success, true);
    assert.equal(DeviceNameSchema.safeParse('x'.repeat(32)).success, true);
    assert.equal(DeviceNameSchema.safeParse('x'.repeat(33)).success, false);

    assert.equal(sanitizeFileName('../../etc/passwd'), 'passwd');
    assert.equal(sanitizeFileName('folder\\sub\\..\\report?.pdf'), 'report_.pdf');
    assert.equal(sanitizeFileName('...hidden.txt'), 'hidden.txt');
    assert.equal(sanitizeFileName('   '), 'unnamed_file');

    assert.equal(sanitizeRelativePath('album/sub/notes.txt'), 'album/sub/notes.txt');
    assert.equal(sanitizeRelativePath('../../etc/passwd'), 'etc/passwd');
    assert.equal(sanitizeRelativePath('album\\..\\sub\\.\\photo?.jpg'), 'album/sub/photo_.jpg');

    assert.equal(TransferStatusSchema.safeParse('queued').success, true);
    assert.equal(
      FolderDescriptorSchema.safeParse({ id: 'fld-1', name: 'album', fileCount: 2, totalSize: 1024 }).success,
      true
    );
    assert.equal(
      TransferRequestSchema.safeParse({
        sender: { id: 'p', name: 'S', type: 'desktop', port: 45455, version: 1 },
        files: [{ id: 'f1', name: 'a.txt', size: 1, mimeType: 'text/plain', category: 'documents' }],
        totalSize: 1,
        createdAt: new Date().toISOString(),
      }).success,
      true
    );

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
    assert.ok(batches.smallConcurrency >= SMALL_FILE_CONCURRENCY_MIN);
    assert.equal(batches.smallConcurrency, SMALL_FILE_CONCURRENCY_MAX);

    const throttle = createProgressThrottle(250);
    assert.equal(throttle(0), true);
    assert.equal(throttle(100), false);
    assert.equal(throttle(250), true);
    assert.equal(throttle(260, true), true);
  });
});

describe('DiscoveryRegistry localdrop rules', () => {
  it('ignores self, replies once with reply:true, never answers a reply, and drops after 6s', () => {
    const registry = new DiscoveryRegistry('self-uuid', PEER_TIMEOUT_MS);

    const selfRes = registry.processAnnouncement(
      buildLocalDropAnnouncement({ id: 'self-uuid', name: 'Me', type: 'mobile' }),
      '192.168.1.2',
      1000
    );
    assert.equal(selfRes.ignored, true);

    const wrongApp = registry.processAnnouncement(
      { app: 'otherapp', v: 1, id: 'x', name: 'X', type: 'pc', port: 45455 },
      '192.168.1.3',
      1000
    );
    assert.equal(wrongApp.ignored, true);

    const first = registry.processAnnouncement(
      buildLocalDropAnnouncement({ id: 'pc-uuid', name: 'Desk PC', type: 'pc' }),
      '192.168.1.10',
      1000
    );
    assert.equal(first.ignored, false);
    assert.equal(first.isNew, true);
    assert.equal(first.shouldReplyImmediately, true);
    assert.equal(first.peer?.ip, '192.168.1.10');
    assert.equal(first.peer?.type, 'desktop');

    // A packet with reply:true MUST NEVER trigger a reply
    const replyPacket = registry.processAnnouncement(
      buildLocalDropAnnouncement({ id: 'pc-uuid', name: 'Desk PC', type: 'pc', reply: true }),
      '192.168.1.10',
      2000
    );
    assert.equal(replyPacket.ignored, false);
    assert.equal(replyPacket.shouldReplyImmediately, false);

    // Still online at 5.5s of silence
    assert.equal(registry.sweepSilent(7500).length, 0);
    assert.equal(registry.list().length, 1);

    // Removed after >6s of silence
    const expired = registry.sweepSilent(8001);
    assert.equal(expired.length, 1);
    assert.equal(expired[0].id, 'pc-uuid');
    assert.equal(registry.list().length, 0);
  });
});

describe('Loopback localdrop UDP & HTTP end-to-end protocol tests', () => {
  it('exchanges UDP discovery packets and never answers a reply', async () => {
    const mobileReg = new DiscoveryRegistry('mobile-id');
    const pcReg = new DiscoveryRegistry('pc-id');
    const mobileRepliesSent = { count: 0 };
    const pcRepliesSent = { count: 0 };

    const mobileSock = dgram.createSocket('udp4');
    const pcSock = dgram.createSocket('udp4');
    await new Promise<void>((r) => mobileSock.bind(0, '127.0.0.1', r));
    await new Promise<void>((r) => pcSock.bind(0, '127.0.0.1', r));
    const mobilePort = mobileSock.address().port;
    const pcPort = pcSock.address().port;

    mobileSock.on('message', (msg, rinfo) => {
      const parsed = JSON.parse(msg.toString('utf8')) as unknown;
      const res = mobileReg.processAnnouncement(parsed, rinfo.address, Date.now());
      if (!res.ignored && res.shouldReplyImmediately) {
        mobileRepliesSent.count++;
        const reply = Buffer.from(
          JSON.stringify(buildLocalDropAnnouncement({ id: 'mobile-id', name: 'Phone', type: 'mobile', reply: true }))
        );
        mobileSock.send(reply, rinfo.port, rinfo.address);
      }
    });

    pcSock.on('message', (msg, rinfo) => {
      const parsed = JSON.parse(msg.toString('utf8')) as unknown;
      const res = pcReg.processAnnouncement(parsed, rinfo.address, Date.now());
      if (!res.ignored && res.shouldReplyImmediately) {
        pcRepliesSent.count++;
        const reply = Buffer.from(
          JSON.stringify(buildLocalDropAnnouncement({ id: 'pc-id', name: 'PC', type: 'pc', reply: true }))
        );
        pcSock.send(reply, rinfo.port, rinfo.address);
      }
    });

    const ann = Buffer.from(
      JSON.stringify(buildLocalDropAnnouncement({ id: 'pc-id', name: 'PC', type: 'pc' }))
    );
    pcSock.send(ann, mobilePort, '127.0.0.1');

    await new Promise((r) => setTimeout(r, 150));

    assert.equal(mobileReg.list().length, 1);
    assert.equal(pcReg.list().length, 1);
    assert.equal(mobileRepliesSent.count, 1);
    assert.equal(pcRepliesSent.count, 0); // PC must NEVER answer mobile's reply:true

    mobileSock.close();
    pcSock.close();
    assert.ok(pcPort > 0);
  });

  it('supports GET /info, POST /hello, POST /request (accept/403), streaming POST /upload, and non-overwrite', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'localdrop-test-'));
    const helloPeers: Array<{ id: string; name: string; ip: string }> = [];
    let shouldAccept = true;
    const tokens = new Map<string, Map<string, { name: string; size: number }>>();

    const server = http.createServer(async (req, res) => {
      const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = parsedUrl.pathname;

      if (req.method === 'GET' && pathname === '/info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify(buildLocalDropAnnouncement({ id: 'mobile-id', name: 'Phone', type: 'mobile' }))
        );
        return;
      }

      if (req.method === 'POST' && pathname === '/hello') {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { id: string; name: string };
        helloPeers.push({ id: body.id, name: body.name, ip: req.socket.remoteAddress ?? '127.0.0.1' });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify(buildLocalDropAnnouncement({ id: 'mobile-id', name: 'Phone', type: 'mobile' }))
        );
        return;
      }

      if (req.method === 'POST' && pathname === '/request') {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          id: string;
          name: string;
          files: Array<{ fileId: string; name: string; size: number }>;
        };
        if (!shouldAccept) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Declined' }));
          return;
        }
        const token = crypto.randomBytes(16).toString('hex');
        const map = new Map<string, { name: string; size: number }>();
        for (const f of body.files) map.set(f.fileId, { name: f.name, size: f.size });
        tokens.set(token, map);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ token }));
        return;
      }

      if (req.method === 'POST' && pathname === '/upload') {
        const token = parsedUrl.searchParams.get('token') ?? '';
        const fileId = parsedUrl.searchParams.get('fileId') ?? '';
        const meta = tokens.get(token)?.get(fileId);
        if (!meta) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid token' }));
          return;
        }
        const outPath = resolveUniqueSync(tmpDir, meta.name);
        const out = fs.createWriteStream(outPath);
        await new Promise<void>((resolve, reject) => {
          req.pipe(out);
          out.on('finish', resolve);
          out.on('error', reject);
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, savedName: path.basename(outPath) }));
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      // 1. QR payload validation + GET /info
      const qr = parseLocalDropQrPayload(
        JSON.stringify(
          buildLocalDropQrPayload({
            ips: ['127.0.0.1'],
            port: addr.port,
            id: 'mobile-id',
            name: 'Phone',
          })
        )
      );
      assert.ok(qr);
      const infoRes = await fetch(`${base}/info`);
      assert.equal(infoRes.status, 200);
      const infoJson = LocalDropAnnouncementSchema.parse(await infoRes.json());
      assert.equal(infoJson.app, 'droplink');
      assert.equal(infoJson.type, 'mobile');

      // 2. Scanner calls POST /hello so both sides list each other
      const helloRes = await fetch(`${base}/hello`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildLocalDropAnnouncement({ id: 'pc-id', name: 'Office PC', type: 'pc' })),
      });
      assert.equal(helloRes.status, 200);
      assert.equal(helloPeers.length, 1);
      assert.equal(helloPeers[0].id, 'pc-id');

      // 3. Decline returns 403
      shouldAccept = false;
      const declineRes = await fetch(`${base}/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'pc-id',
          name: 'Office PC',
          files: [{ fileId: 'f1', name: 'a.bin', size: 16 }],
        }),
      });
      assert.equal(declineRes.status, 403);

      // 4. Accept returns {token} and streams multiple + duplicate/traversal filenames safely
      shouldAccept = true;
      const payloadLarge = crypto.randomBytes(2 * 1024 * 1024); // 2 MB streamed binary
      const reqRes = await fetch(`${base}/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'pc-id',
          name: 'Office PC',
          files: [
            { fileId: 'f1', name: '../../evil.bin', size: payloadLarge.length },
            { fileId: 'f2', name: 'evil.bin', size: 5 },
          ],
        }),
      });
      assert.equal(reqRes.status, 200);
      const { token } = (await reqRes.json()) as { token: string };
      assert.ok(token.length > 0);

      const up1 = await fetch(`${base}/upload?token=${encodeURIComponent(token)}&fileId=f1`, {
        method: 'POST',
        body: payloadLarge,
      });
      assert.equal(up1.status, 200);
      const up1Json = (await up1.json()) as { savedName: string };
      assert.equal(up1Json.savedName, 'evil.bin');

      const up2 = await fetch(`${base}/upload?token=${encodeURIComponent(token)}&fileId=f2`, {
        method: 'POST',
        body: Buffer.from('hello'),
      });
      assert.equal(up2.status, 200);
      const up2Json = (await up2.json()) as { savedName: string };
      assert.equal(up2Json.savedName, 'evil (1).bin'); // never overwrites existing file

      assert.equal(fs.readFileSync(path.join(tmpDir, 'evil.bin')).length, payloadLarge.length);
      assert.equal(fs.readFileSync(path.join(tmpDir, 'evil (1).bin'), 'utf8'), 'hello');
    } finally {
      server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('LocalDrop media streaming protocol, Range seeking, and security', () => {
  it('validates stream schemas, URLs, MIME types, Range parsing, and M3U output', () => {
    assert.equal(STREAM_REQUEST_TIMEOUT_MS, 30_000);

    const url = buildStreamUrl({
      ip: '192.168.1.25',
      port: HTTP_PORT,
      streamId: 'strm_abc123',
      fileName: 'My Movie (4K).mp4',
      key: 'a'.repeat(64),
    });
    assert.equal(
      url,
      `http://192.168.1.25:45455/stream/strm_abc123/My%20Movie%20(4K).mp4?key=${'a'.repeat(64)}`
    );
    assert.equal(isValidStreamUrl(url), true);
    assert.equal(isValidStreamUrl('file:///etc/passwd'), false);
    assert.equal(isValidStreamUrl('content://media/external/video/1'), false);
    assert.equal(isValidStreamUrl('javascript:alert(1)'), false);
    assert.equal(isValidStreamUrl('http://224.0.0.167:45455/stream/a/b.mp4?key=1'), false);
    assert.equal(isValidStreamUrl('http://192.168.1.25:45455/upload?token=1'), false);

    assert.equal(inferMediaMimeType('clip.mkv', ''), 'video/x-matroska');
    assert.equal(inferMediaMimeType('song.mp3', 'application/octet-stream'), 'audio/mpeg');
    assert.equal(inferMediaMimeType('doc.pdf', 'application/pdf'), 'application/octet-stream');

    assert.equal(
      StreamRequestSchema.safeParse({
        id: 'sender-1',
        name: 'Office PC',
        streamId: 'strm_abc123',
        fileName: 'My Movie (4K).mp4',
        size: 1024,
        mime: 'video/mp4',
        url,
      }).success,
      true
    );
    assert.equal(
      StreamRequestSchema.safeParse({
        id: 'sender-1',
        name: 'Office PC',
        streamId: 'strm_abc123',
        fileName: 'installer.apk',
        size: 1024,
        mime: 'application/vnd.android.package-archive',
        url,
      }).success,
      false
    );
    assert.equal(StreamStopSchema.safeParse({ streamId: 'strm_abc123' }).success, true);
    assert.equal(StreamStopSchema.safeParse({ streamId: '../bad' }).success, false);

    const m3u = buildM3uPlaylist('clip\r\n.mp4', `${url}\r\n`);
    assert.equal(m3u, `#EXTM3U\n#EXTINF:-1,clip__.mp4\n${url}\n`);

    assert.deepEqual(parseHttpByteRange(undefined, 1000), { kind: 'full', start: 0, end: 999 });
    assert.deepEqual(parseHttpByteRange('bytes=0-99', 1000), { kind: 'partial', start: 0, end: 99 });
    assert.deepEqual(parseHttpByteRange('bytes=500-', 1000), { kind: 'partial', start: 500, end: 999 });
    assert.deepEqual(parseHttpByteRange('bytes=-250', 1000), { kind: 'partial', start: 750, end: 999 });
    assert.deepEqual(parseHttpByteRange('bytes=900-5000', 1000), { kind: 'partial', start: 900, end: 999 });
    assert.deepEqual(parseHttpByteRange('bytes=1000-', 1000), { kind: 'invalid' });
    assert.deepEqual(parseHttpByteRange('bytes=500-200', 1000), { kind: 'invalid' });
    assert.deepEqual(parseHttpByteRange('bytes=0-1, 2-3', 1000), { kind: 'invalid' });
    assert.deepEqual(parseHttpByteRange('items=0-5', 1000), { kind: 'invalid' });
  });

  it('streams from disk with Range (206) seeking, enforces key/file confinement, and handles bidirectional stream-request/stop', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'localdrop-stream-test-'));
    const mediaPath = path.join(tmpDir, 'sample video.mp4');
    const mediaBytes = crypto.randomBytes(1024 * 1024 + 321); // >1 MB with odd tail
    fs.writeFileSync(mediaPath, mediaBytes);

    type ActiveStream = { streamId: string; key: string; fileName: string; filePath: string; size: number; mime: string };
    const createStreamNode = (nodeId: string, nodeName: string) => {
      const active = new Map<string, ActiveStream>();
      const stoppedIds: string[] = [];
      let acceptNext = true;
      let delayMs = 0;

      const server = http.createServer(async (req, res) => {
        const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
        const pathname = parsed.pathname;

        if ((req.method === 'GET' || req.method === 'HEAD') && pathname.startsWith('/stream/')) {
          const tail = pathname.slice('/stream/'.length);
          const slashIdx = tail.indexOf('/');
          if (slashIdx <= 0 || slashIdx >= tail.length - 1 || tail.includes('/', slashIdx + 1)) {
            res.writeHead(404);
            res.end();
            return;
          }
          const streamId = tail.slice(0, slashIdx);
          const decodedName = decodeURIComponent(tail.slice(slashIdx + 1));
          const session = active.get(streamId);
          if (!session) {
            res.writeHead(404);
            res.end();
            return;
          }
          const providedKey = parsed.searchParams.get('key') ?? '';
          const keyOk =
            providedKey.length === session.key.length &&
            crypto.timingSafeEqual(Buffer.from(providedKey), Buffer.from(session.key));
          if (!keyOk) {
            res.writeHead(403);
            res.end();
            return;
          }
          if (decodedName !== session.fileName || decodedName.includes('/') || decodedName.includes('\\')) {
            res.writeHead(403);
            res.end();
            return;
          }

          const range = parseHttpByteRange(req.headers.range, session.size);
          if (range.kind === 'invalid') {
            res.writeHead(416, {
              'Content-Range': `bytes */${session.size}`,
              'Accept-Ranges': 'bytes',
            });
            res.end();
            return;
          }
          const length = range.end - range.start + 1;
          const headers: Record<string, string | number> = {
            'Content-Type': session.mime,
            'Accept-Ranges': 'bytes',
            'Content-Length': length,
            'Cache-Control': 'no-store',
          };
          if (range.kind === 'partial') {
            headers['Content-Range'] = `bytes ${range.start}-${range.end}/${session.size}`;
          }
          res.writeHead(range.kind === 'partial' ? 206 : 200, headers);
          if (req.method === 'HEAD') {
            res.end();
            return;
          }
          fs.createReadStream(session.filePath, { start: range.start, end: range.end }).pipe(res);
          return;
        }

        if (req.method === 'POST' && pathname === '/stream-request') {
          const chunks: Buffer[] = [];
          for await (const c of req) chunks.push(c as Buffer);
          const body = StreamRequestSchema.safeParse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          if (!body.success) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Invalid stream request' }));
            return;
          }
          if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
          if (!acceptNext) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Declined' }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, accepted: true }));
          return;
        }

        if (req.method === 'POST' && pathname === '/stream-stop') {
          const chunks: Buffer[] = [];
          for await (const c of req) chunks.push(c as Buffer);
          const body = StreamStopSchema.safeParse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          if (!body.success) {
            res.writeHead(400);
            res.end();
            return;
          }
          active.delete(body.data.streamId);
          stoppedIds.push(body.data.streamId);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
          return;
        }

        res.writeHead(404);
        res.end();
      });

      return {
        nodeId,
        nodeName,
        active,
        stoppedIds,
        setAccept: (v: boolean) => { acceptNext = v; },
        setDelay: (ms: number) => { delayMs = ms; },
        server,
        listen: async () => {
          await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
          return (server.address() as { port: number }).port;
        },
        close: () => server.close(),
      };
    };

    const mobile = createStreamNode('mobile-1', 'Pixel 9');
    const pc = createStreamNode('pc-1', 'Office PC');

    try {
      const mobilePort = await mobile.listen();
      const pcPort = await pc.listen();

      // Direction 1: Mobile -> PC
      const s1Id = 'strm_mob_to_pc';
      const s1Key = crypto.randomBytes(32).toString('hex');
      const s1Url = buildStreamUrl({
        ip: '127.0.0.1',
        port: mobilePort,
        streamId: s1Id,
        fileName: 'sample video.mp4',
        key: s1Key,
      });
      mobile.active.set(s1Id, {
        streamId: s1Id,
        key: s1Key,
        fileName: 'sample video.mp4',
        filePath: mediaPath,
        size: mediaBytes.length,
        mime: 'video/mp4',
      });

      const req1 = await fetch(`http://127.0.0.1:${pcPort}/stream-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: mobile.nodeId,
          name: mobile.nodeName,
          streamId: s1Id,
          fileName: 'sample video.mp4',
          size: mediaBytes.length,
          mime: 'video/mp4',
          url: s1Url,
        }),
      });
      assert.equal(req1.status, 200);

      // Security: wrong key & missing key & wrong fileName rejected
      assert.equal((await fetch(s1Url.replace(s1Key, '0'.repeat(64)))).status, 403);
      assert.equal((await fetch(s1Url.split('?')[0])).status, 403);
      assert.equal((await fetch(s1Url.replace('sample%20video.mp4', 'other.mp4'))).status, 403);
      assert.equal((await fetch(s1Url.replace('sample%20video.mp4', '..%2Fsecret.mp4'))).status, 403);

      // HEAD probe
      const headRes = await fetch(s1Url, { method: 'HEAD' });
      assert.equal(headRes.status, 200);
      assert.equal(headRes.headers.get('accept-ranges'), 'bytes');
      assert.equal(headRes.headers.get('content-type'), 'video/mp4');
      assert.equal(Number(headRes.headers.get('content-length')), mediaBytes.length);

      // Seeking: start, middle, open-ended, suffix, and invalid 416
      const rStart = await fetch(s1Url, { headers: { Range: 'bytes=0-1023' } });
      assert.equal(rStart.status, 206);
      assert.equal(rStart.headers.get('content-range'), `bytes 0-1023/${mediaBytes.length}`);
      assert.deepEqual(Buffer.from(await rStart.arrayBuffer()), mediaBytes.subarray(0, 1024));

      const rMid = await fetch(s1Url, { headers: { Range: 'bytes=500000-501023' } });
      assert.equal(rMid.status, 206);
      assert.equal(rMid.headers.get('content-range'), `bytes 500000-501023/${mediaBytes.length}`);
      assert.deepEqual(Buffer.from(await rMid.arrayBuffer()), mediaBytes.subarray(500000, 501024));

      const tailStart = mediaBytes.length - 500;
      const rOpen = await fetch(s1Url, { headers: { Range: `bytes=${tailStart}-` } });
      assert.equal(rOpen.status, 206);
      assert.deepEqual(Buffer.from(await rOpen.arrayBuffer()), mediaBytes.subarray(tailStart));

      const rSuffix = await fetch(s1Url, { headers: { Range: 'bytes=-256' } });
      assert.equal(rSuffix.status, 206);
      assert.deepEqual(Buffer.from(await rSuffix.arrayBuffer()), mediaBytes.subarray(mediaBytes.length - 256));

      const rBad = await fetch(s1Url, { headers: { Range: `bytes=${mediaBytes.length + 10}-` } });
      assert.equal(rBad.status, 416);

      // Stop disables URL and notifies receiver
      mobile.active.delete(s1Id);
      const stop1 = await fetch(`http://127.0.0.1:${pcPort}/stream-stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ streamId: s1Id }),
      });
      assert.equal(stop1.status, 200);
      assert.deepEqual(pc.stoppedIds, [s1Id]);
      assert.equal((await fetch(s1Url)).status, 404);

      // Direction 2: PC -> Mobile (decline returns 403, then accept plays + receiver stop notifies sender)
      const s2Id = 'strm_pc_to_mob';
      const s2Key = crypto.randomBytes(32).toString('hex');
      const s2Url = buildStreamUrl({
        ip: '127.0.0.1',
        port: pcPort,
        streamId: s2Id,
        fileName: 'sample video.mp4',
        key: s2Key,
      });
      pc.active.set(s2Id, {
        streamId: s2Id,
        key: s2Key,
        fileName: 'sample video.mp4',
        filePath: mediaPath,
        size: mediaBytes.length,
        mime: 'video/mp4',
      });

      mobile.setAccept(false);
      const declined = await fetch(`http://127.0.0.1:${mobilePort}/stream-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: pc.nodeId,
          name: pc.nodeName,
          streamId: s2Id,
          fileName: 'sample video.mp4',
          size: mediaBytes.length,
          mime: 'video/mp4',
          url: s2Url,
        }),
      });
      assert.equal(declined.status, 403);

      mobile.setAccept(true);
      const accepted = await fetch(`http://127.0.0.1:${mobilePort}/stream-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: pc.nodeId,
          name: pc.nodeName,
          streamId: s2Id,
          fileName: 'sample video.mp4',
          size: mediaBytes.length,
          mime: 'video/mp4',
          url: s2Url,
        }),
      });
      assert.equal(accepted.status, 200);

      // Receiver fetches a Range slice, then sends POST /stream-stop back to PC
      const pcSlice = await fetch(s2Url, { headers: { Range: 'bytes=100-199' } });
      assert.equal(pcSlice.status, 206);
      assert.deepEqual(Buffer.from(await pcSlice.arrayBuffer()), mediaBytes.subarray(100, 200));

      const stop2 = await fetch(`http://127.0.0.1:${pcPort}/stream-stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ streamId: s2Id }),
      });
      assert.equal(stop2.status, 200);
      assert.equal((await fetch(s2Url)).status, 404);
    } finally {
      mobile.close();
      pc.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('LocalDrop pause and auto-resume (.part, /upload-status, offset, 10-min expiry)', () => {
  it('preserves .part on disconnect, matches rediscovered peer by id across IP/port change, verifies final size, skips completed files, and deletes .part on cancel or expiry', async () => {
    assert.equal(TRANSFER_TOKEN_EXPIRY_MS, 10 * 60 * 1000);
    assert.equal(
      UploadStatusResponseSchema.safeParse({ received: 4096, completed: false, size: 10000 }).success,
      true
    );

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'localdrop-resume-test-'));
    const partsDir = path.join(tmpDir, '.parts');
    const outDir = path.join(tmpDir, 'out');
    fs.mkdirSync(partsDir, { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });

    let nowMs = 1_000_000;
    type FileEntry = { name: string; size: number; partPath: string; completed: boolean };
    type SessionEntry = {
      token: string;
      files: Map<string, FileEntry>;
      disconnectedAtMs: number | null;
      lastActivityMs: number;
      cancelled: boolean;
      expired: boolean;
    };
    const sessions = new Map<string, SessionEntry>();

    const cleanupParts = (sess: SessionEntry) => {
      for (const f of sess.files.values()) {
        if (fs.existsSync(f.partPath)) fs.rmSync(f.partPath, { force: true });
      }
    };

    const sweepExpired = () => {
      for (const [tok, sess] of sessions.entries()) {
        if (sess.cancelled || sess.expired) continue;
        const ref = sess.disconnectedAtMs ?? sess.lastActivityMs;
        if (nowMs - ref >= TRANSFER_TOKEN_EXPIRY_MS) {
          sess.expired = true;
          cleanupParts(sess);
          sessions.delete(tok);
        }
      }
    };

    const createReceiverHandler = (): http.RequestListener => async (req, res) => {
      const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'POST' && parsed.pathname === '/request') {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          files: Array<{ fileId: string; name: string; size: number }>;
        };
        const token = crypto.randomBytes(16).toString('hex');
        const files = new Map<string, FileEntry>();
        for (const f of body.files) {
          files.set(f.fileId, {
            name: f.name,
            size: f.size,
            partPath: path.join(partsDir, `${token}_${f.fileId}.part`),
            completed: false,
          });
        }
        sessions.set(token, {
          token,
          files,
          disconnectedAtMs: null,
          lastActivityMs: nowMs,
          cancelled: false,
          expired: false,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ token }));
        return;
      }

      if (req.method === 'GET' && parsed.pathname === '/upload-status') {
        sweepExpired();
        const token = parsed.searchParams.get('token') ?? '';
        const fileId = parsed.searchParams.get('fileId') ?? '';
        const sess = sessions.get(token);
        if (!sess || sess.cancelled || sess.expired) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Expired or cancelled' }));
          return;
        }
        const meta = sess.files.get(fileId);
        if (!meta) {
          res.writeHead(404);
          res.end();
          return;
        }
        const received = meta.completed
          ? meta.size
          : fs.existsSync(meta.partPath)
          ? Math.min(fs.statSync(meta.partPath).size, meta.size)
          : 0;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ received, completed: meta.completed, size: meta.size }));
        return;
      }

      if (req.method === 'POST' && parsed.pathname === '/upload') {
        sweepExpired();
        const token = parsed.searchParams.get('token') ?? '';
        const fileId = parsed.searchParams.get('fileId') ?? '';
        const offset = Number(parsed.searchParams.get('offset') ?? '0');
        const sess = sessions.get(token);
        if (!sess || sess.cancelled || sess.expired) {
          res.writeHead(401);
          res.end();
          return;
        }
        const meta = sess.files.get(fileId);
        if (!meta) {
          res.writeHead(404);
          res.end();
          return;
        }
        if (meta.completed) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, alreadyCompleted: true }));
          return;
        }

        const existingLen = fs.existsSync(meta.partPath) ? fs.statSync(meta.partPath).size : 0;
        if (offset > existingLen) {
          res.writeHead(409, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ received: existingLen }));
          return;
        }

        const outStream = fs.createWriteStream(meta.partPath, { flags: offset > 0 ? 'a' : 'w' });
        let interrupted = false;
        await new Promise<void>((resolve) => {
          req.on('data', (chunk: Buffer) => {
            outStream.write(chunk);
          });
          req.on('aborted', () => {
            interrupted = true;
            outStream.end(() => resolve());
          });
          req.on('end', () => {
            outStream.end(() => resolve());
          });
        });

        const partSize = fs.existsSync(meta.partPath) ? fs.statSync(meta.partPath).size : 0;
        if (interrupted || partSize !== meta.size) {
          // Do NOT publish/rename or delete .part; pause with Waiting for connection.
          sess.disconnectedAtMs = nowMs;
          if (!res.writableEnded) {
            res.writeHead(409, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Waiting for connection', received: partSize }));
          }
          return;
        }

        // Verify final size before publishing/renaming.
        const dest = resolveUniqueSync(outDir, meta.name);
        fs.renameSync(meta.partPath, dest);
        meta.completed = true;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, savedName: path.basename(dest), bytesReceived: partSize }));
        return;
      }

      if (req.method === 'POST' && parsed.pathname === '/cancel') {
        const token = parsed.searchParams.get('token') ?? '';
        const sess = sessions.get(token);
        if (sess) {
          sess.cancelled = true;
          cleanupParts(sess);
          sessions.delete(token);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      res.writeHead(404);
      res.end();
    };

    const server1 = http.createServer(createReceiverHandler());
    // Simulate receiver binding to a new port/IP after Wi-Fi reconnect
    const server2 = http.createServer(createReceiverHandler());
    await new Promise<void>((r) => server1.listen(0, '127.0.0.1', r));
    await new Promise<void>((r) => server2.listen(0, '127.0.0.1', r));
    const port1 = (server1.address() as { port: number }).port;
    const port2 = (server2.address() as { port: number }).port;

    try {
      const registry = new DiscoveryRegistry('sender-id', PEER_TIMEOUT_MS);
      // Initial discovery at old IP 192.168.1.50 (routed in test to port1)
      const disc1 = registry.processAnnouncement(
        buildLocalDropAnnouncement({ id: 'receiver-uuid', name: 'Pixel 9', type: 'mobile' }),
        '192.168.1.50',
        1000
      );
      assert.equal(disc1.peer?.id, 'receiver-uuid');

      const file1 = Buffer.from('small-already-completed-file');
      const file2 = crypto.randomBytes(256 * 1024);
      const file3 = Buffer.from('never-completed-cancel-me');

      const reqRes = await fetch(`http://127.0.0.1:${port1}/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'sender-id',
          name: 'Office PC',
          files: [
            { fileId: 'f1', name: 'done.txt', size: file1.length },
            { fileId: 'f2', name: 'big.bin', size: file2.length },
            { fileId: 'f3', name: 'later.bin', size: file3.length },
          ],
        }),
      });
      const { token } = (await reqRes.json()) as { token: string };

      // 1. Complete file 1 before drop
      const up1 = await fetch(`http://127.0.0.1:${port1}/upload?token=${token}&fileId=f1&offset=0`, {
        method: 'POST',
        body: file1,
      });
      assert.equal(up1.status, 200);

      // 2. Start file 2, upload first 100 KB, then drop TCP connection cleanly
      const partialLen = 100 * 1024;
      await new Promise<void>((resolve) => {
        const req = http.request(
          `http://127.0.0.1:${port1}/upload?token=${token}&fileId=f2&offset=0`,
          { method: 'POST', headers: { 'Content-Length': file2.length } }
        );
        req.on('error', () => resolve());
        req.write(file2.subarray(0, partialLen), () => {
          setTimeout(() => {
            req.destroy();
            resolve();
          }, 40);
        });
      });
      await new Promise((r) => setTimeout(r, 60));

      // Verify .part exists (NOT deleted on failure/drop) and final output does NOT exist yet
      const partPathF2 = path.join(partsDir, `${token}_f2.part`);
      assert.equal(fs.existsSync(partPathF2), true);
      assert.equal(fs.statSync(partPathF2).size, partialLen);
      assert.equal(fs.existsSync(path.join(outDir, 'big.bin')), false);

      // 3. Rediscover the same device ID at a NEW IP (e.g. 192.168.43.88 -> server2 / port2)
      const disc2 = registry.processAnnouncement(
        buildLocalDropAnnouncement({ id: 'receiver-uuid', name: 'Pixel 9', type: 'mobile' }),
        '192.168.43.88',
        5000
      );
      assert.equal(disc2.peer?.id, 'receiver-uuid');
      assert.equal(disc2.peer?.ip, '192.168.43.88');

      // Query GET /upload-status?token=&fileId= for f1 (completed -> skip) and f2 (offset -> resume)
      const st1 = UploadStatusResponseSchema.parse(
        await (await fetch(`http://127.0.0.1:${port2}/upload-status?token=${token}&fileId=f1`)).json()
      );
      assert.equal(st1.completed, true);
      assert.equal(st1.received, file1.length);

      const st2 = UploadStatusResponseSchema.parse(
        await (await fetch(`http://127.0.0.1:${port2}/upload-status?token=${token}&fileId=f2`)).json()
      );
      assert.equal(st2.completed, false);
      assert.equal(st2.received, partialLen);

      // Trying to send fewer remaining bytes than declared fails final size check & keeps .part
      const shortRes = await fetch(
        `http://127.0.0.1:${port2}/upload?token=${token}&fileId=f2&offset=${st2.received}`,
        { method: 'POST', body: file2.subarray(st2.received, st2.received + 1024) }
      );
      assert.equal(shortRes.status, 409);
      assert.equal(fs.existsSync(partPathF2), true);
      assert.equal(fs.existsSync(path.join(outDir, 'big.bin')), false);

      // Query exact offset again and resume remainder cleanly to completion
      const st2b = UploadStatusResponseSchema.parse(
        await (await fetch(`http://127.0.0.1:${port2}/upload-status?token=${token}&fileId=f2`)).json()
      );
      const resumeRes = await fetch(
        `http://127.0.0.1:${port2}/upload?token=${token}&fileId=f2&offset=${st2b.received}`,
        { method: 'POST', body: file2.subarray(st2b.received) }
      );
      assert.equal(resumeRes.status, 200);
      assert.equal(fs.existsSync(partPathF2), false);
      assert.deepEqual(fs.readFileSync(path.join(outDir, 'big.bin')), file2);

      // 4. Upload partial f3, verify .part is kept, then test 10-minute expiry deletes .part and returns 401
      await fetch(`http://127.0.0.1:${port2}/upload?token=${token}&fileId=f3&offset=0`, {
        method: 'POST',
        body: file3.subarray(0, 6),
      });
      const partPathF3 = path.join(partsDir, `${token}_f3.part`);
      assert.equal(fs.existsSync(partPathF3), true);

      // Advance clock by 10 minutes -> expired
      nowMs += TRANSFER_TOKEN_EXPIRY_MS;
      const expiredStatus = await fetch(`http://127.0.0.1:${port2}/upload-status?token=${token}&fileId=f3`);
      assert.equal(expiredStatus.status, 401);
      assert.equal(fs.existsSync(partPathF3), false);

      // 5. Verify explicit cancel deletes .part
      const req2 = await fetch(`http://127.0.0.1:${port2}/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'sender-id',
          name: 'Office PC',
          files: [{ fileId: 'fc', name: 'cancel.bin', size: 100 }],
        }),
      });
      const { token: tok2 } = (await req2.json()) as { token: string };
      await fetch(`http://127.0.0.1:${port2}/upload?token=${tok2}&fileId=fc&offset=0`, {
        method: 'POST',
        body: Buffer.alloc(20),
      });
      assert.equal(fs.existsSync(path.join(partsDir, `${tok2}_fc.part`)), true);
      const cancelRes = await fetch(`http://127.0.0.1:${port2}/cancel?token=${tok2}`, { method: 'POST' });
      assert.equal(cancelRes.status, 200);
      assert.equal(fs.existsSync(path.join(partsDir, `${tok2}_fc.part`)), false);
    } finally {
      server1.close();
      server2.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Mobile-to-mobile and hotspot discovery + transfer protocol', () => {
  it('discovers mobile peers symmetrically, ignores duplicate reply packets, and transfers files after QR/IP fallback', async () => {
    const phoneHostReg = new DiscoveryRegistry('phone-host-uuid', PEER_TIMEOUT_MS);
    const phoneClientReg = new DiscoveryRegistry('phone-client-uuid', PEER_TIMEOUT_MS);

    const hostSock = dgram.createSocket('udp4');
    const clientSock = dgram.createSocket('udp4');
    await new Promise<void>((r) => hostSock.bind(0, '127.0.0.1', r));
    await new Promise<void>((r) => clientSock.bind(0, '127.0.0.1', r));
    const hostUdpPort = hostSock.address().port;
    const clientUdpPort = clientSock.address().port;

    let hostReplies = 0;
    let clientReplies = 0;

    hostSock.on('message', (msg, rinfo) => {
      const parsed = JSON.parse(msg.toString('utf8')) as unknown;
      const res = phoneHostReg.processAnnouncement(parsed, rinfo.address, Date.now());
      if (!res.ignored && res.shouldReplyImmediately) {
        hostReplies++;
        const reply = Buffer.from(
          JSON.stringify(
            buildLocalDropAnnouncement({
              id: 'phone-host-uuid',
              name: 'Pixel 9 Hotspot',
              type: 'mobile',
              reply: true,
            })
          )
        );
        hostSock.send(reply, rinfo.port, rinfo.address);
      }
    });

    clientSock.on('message', (msg, rinfo) => {
      const parsed = JSON.parse(msg.toString('utf8')) as unknown;
      const res = phoneClientReg.processAnnouncement(parsed, rinfo.address, Date.now());
      if (!res.ignored && res.shouldReplyImmediately) {
        clientReplies++;
        const reply = Buffer.from(
          JSON.stringify(
            buildLocalDropAnnouncement({
              id: 'phone-client-uuid',
              name: 'Galaxy S24',
              type: 'mobile',
              reply: true,
            })
          )
        );
        clientSock.send(reply, rinfo.port, rinfo.address);
      }
    });

    // Client phone announces across hotspot subnet to host phone
    clientSock.send(
      Buffer.from(
        JSON.stringify(
          buildLocalDropAnnouncement({
            id: 'phone-client-uuid',
            name: 'Galaxy S24',
            type: 'mobile',
          })
        )
      ),
      hostUdpPort,
      '127.0.0.1'
    );

    await new Promise((r) => setTimeout(r, 150));

    assert.equal(phoneHostReg.list().length, 1);
    assert.equal(phoneHostReg.list()[0].type, 'phone');
    assert.equal(phoneClientReg.list().length, 1);
    assert.equal(phoneClientReg.list()[0].type, 'phone');
    assert.equal(hostReplies, 1);
    assert.equal(clientReplies, 0);

    const hotspotQr = parseLocalDropQrPayload(
      JSON.stringify(
        buildLocalDropQrPayload({
          ips: ['192.168.43.1', '192.168.49.1'],
          port: HTTP_PORT,
          id: 'phone-host-uuid',
          name: 'Pixel 9 Hotspot',
        })
      )
    );
    assert.deepEqual(hotspotQr?.ips, ['192.168.43.1', '192.168.49.1']);

    const hotspotPeer = phoneClientReg.processAnnouncement(
      buildLocalDropAnnouncement({
        id: 'phone-host-uuid',
        name: 'Pixel 9 Hotspot',
        type: 'mobile',
      }),
      '192.168.43.1',
      Date.now()
    );
    assert.equal(hotspotPeer.peer?.ip, '192.168.43.1');

    hostSock.close();
    clientSock.close();
    assert.ok(clientUdpPort > 0);
  });
});

describe('Large batch transfer scaling, 4Hz progress throttling, and crash hardening', () => {
  it('plans 1, 50, 500, and 500+1 large video transfers within v1 500-file /request limits with unique keys', () => {
    const mkFile = (idx: number, size = 4096) => ({
      id: nextUniqueId('f'),
      name: `file_${idx}.bin`,
      size,
      mimeType: 'application/octet-stream',
      category: 'other' as const,
      uri: `content://media/external/file/${idx}`,
    });

    const ids501 = Array.from({ length: 501 }, (_, i) =>
      i === 500 ? mkFile(i, 650 * 1024 * 1024) : mkFile(i, 8192)
    );
    assert.equal(new Set(ids501.map((f) => f.id)).size, 501);

    // 1, 50, 500 files fit in 1 protocol /request chunk
    assert.equal(buildChunkedSendPlan(ids501.slice(0, 1), [], MAX_FILES_PER_REQUEST).length, 1);
    assert.equal(buildChunkedSendPlan(ids501.slice(0, 50), [], MAX_FILES_PER_REQUEST).length, 1);
    const plan500 = buildChunkedSendPlan(ids501.slice(0, 500), [], MAX_FILES_PER_REQUEST);
    assert.equal(plan500.length, 1);
    assert.equal(plan500[0].files.length, 500);
    assert.equal(plan500[0].rows.length, 500);

    // 500 files + 1 large video splits cleanly into [500, 1] without losing the 501st large video
    assert.equal(mobileChunkArray(ids501).length, 2);
    const plan501 = buildChunkedSendPlan(ids501, [], MAX_FILES_PER_REQUEST);
    assert.equal(plan501.length, 2);
    assert.equal(plan501[0].files.length, 500);
    assert.equal(plan501[1].files.length, 1);
    assert.equal(plan501[1].files[0].size, 650 * 1024 * 1024);
  });

  it('throttles progress flushes to ~4 Hz and re-references ONLY changed transfer rows', () => {
    let clockMs = 1000;
    const timers: Array<{ fn: () => void; at: number }> = [];
    const flushedBatches: number[] = [];

    const controller = createBatchedProgressController({
      minIntervalMs: 250,
      now: () => clockMs,
      setTimer: (fn, ms) => {
        const handle = { fn, at: clockMs + ms } as unknown as ReturnType<typeof setTimeout>;
        timers.push({ fn, at: clockMs + ms });
        return handle;
      },
      clearTimer: () => {
        timers.length = 0;
      },
      onFlush: (batch) => {
        flushedBatches.push(batch.length);
      },
    });

    // First push flushes immediately; rapid subsequent pushes within 250ms coalesce by (sessionId, fileId)
    controller.push({
      sessionId: 'sess-1',
      fileId: 'f0',
      status: 'sending',
      transferredBytes: 100,
      speedBytesPerSec: 1024,
      etaSeconds: 5,
    });
    assert.deepEqual(flushedBatches, [1]);

    clockMs += 20;
    controller.push({
      sessionId: 'sess-1',
      fileId: 'f1',
      status: 'sending',
      transferredBytes: 200,
      speedBytesPerSec: 2048,
      etaSeconds: 4,
    });
    clockMs += 20;
    controller.push({
      sessionId: 'sess-1',
      fileId: 'f1',
      status: 'completed',
      transferredBytes: 1000,
      speedBytesPerSec: 4096,
      etaSeconds: 0,
    });
    assert.equal(flushedBatches.length, 1);
    assert.equal(controller.pendingCount(), 1);

    // Fire trailing timer at 250ms -> emits latest coalesced event
    clockMs += 230;
    assert.equal(timers.length, 1);
    timers.shift()!.fn();
    assert.deepEqual(flushedBatches, [1, 1]);
    controller.dispose();

    // Verify applyProgressBatchToTransfers preserves === identity on untouched rows
    const peer = {
      id: 'peer-1',
      name: 'Pixel',
      type: 'phone' as const,
      port: 45455,
      version: 1,
      ip: '192.168.1.50',
      online: true,
      trusted: false,
      lastSeenMs: 1000,
    };
    const rows = Array.from({ length: 500 }, (_, i) =>
      sanitizeTransferRecord({
        id: `row_${i}`,
        sessionId: 'sess-1',
        fileId: `f${i}`,
        direction: 'sent',
        status: 'sending',
        peer,
        files: [
          {
            id: `f${i}`,
            name: `item_${i}.jpg`,
            size: 1000,
            mimeType: 'image/jpeg',
            category: 'images',
          },
        ],
        completedFileCount: 0,
        totalBytes: 1000,
        transferredBytes: 0,
        speedBytesPerSec: 0,
        etaSeconds: null,
        dateGroup: 'Session',
        timestampLabel: '12:00',
        speedHistory: [{ label: '0s', mbps: 0 }],
        resumable: true,
        verifiedSha256: false,
      })
    );

    const next = applyProgressBatchToTransfers(
      { transfers: rows, fileProgressBySession: {}, fileStatusBySession: {} },
      [
        {
          sessionId: 'sess-1',
          fileId: 'f42',
          status: 'completed',
          transferredBytes: 1000,
          speedBytesPerSec: 1024 * 1024,
          etaSeconds: 0,
        },
      ],
      '12:01'
    );

    assert.equal(next.transfersChanged, true);
    assert.equal(next.nextTransfers[42]?.status, 'completed');
    assert.equal(next.nextTransfers[42]?.transferredBytes, 1000);
    assert.notStrictEqual(next.nextTransfers[42], rows[42]);
    // Every other row MUST keep exact object identity for React.memo
    assert.strictEqual(next.nextTransfers[0], rows[0]);
    assert.strictEqual(next.nextTransfers[41], rows[41]);
    assert.strictEqual(next.nextTransfers[43], rows[43]);
    assert.strictEqual(next.nextTransfers[499], rows[499]);
  });

  it('guards formatters and records against missing files, NaN, and Infinity', () => {
    assert.equal(mobileFormatBytes(Number.NaN).full, '0 MB');
    assert.equal(mobileFormatBytes(Number.POSITIVE_INFINITY).full, '0 MB');
    assert.equal(mobileFormatSpeed(Number.NaN).full, '0 MB/s');
    assert.equal(mobileFormatSpeed(-5).full, '0 MB/s');

    const malformed = sanitizeTransferRecord({
      id: '',
      sessionId: '',
      direction: 'sent',
      status: 'sending',
      peer: {
        id: '',
        name: '   ',
        type: 'phone',
        port: Number.NaN,
        version: 1,
        ip: '',
        online: true,
        trusted: false,
        lastSeenMs: Number.NaN,
      },
      files: undefined as unknown as never[],
      totalBytes: Number.NaN,
      transferredBytes: Number.POSITIVE_INFINITY,
      speedBytesPerSec: Number.NaN,
      etaSeconds: Number.NaN,
      dateGroup: 'Session',
      timestampLabel: '12:00',
      speedHistory: [{ label: '', mbps: Number.NaN }],
      resumable: true,
      verifiedSha256: false,
    });

    assert.ok(malformed.id.length > 0);
    assert.ok(malformed.sessionId.length > 0);
    assert.equal(malformed.peer.name, 'Unknown device');
    assert.deepEqual(malformed.files, []);
    assert.equal(malformed.totalBytes, 0);
    assert.equal(malformed.transferredBytes, 0);
    assert.equal(malformed.speedBytesPerSec, 0);
    assert.equal(malformed.etaSeconds, null);
    assert.equal(malformed.speedHistory[0].mbps, 0);
  });

  it('restores active/grouped native transfers without restarting or duplicating and preserves === identity', () => {
    const peerPhone = {
      id: 'peer-phone',
      name: 'Pixel 9 Pro',
      type: 'phone' as const,
      ip: '192.168.1.44',
      port: 45455,
    };

    const files500 = Array.from({ length: 500 }, (_, i) => ({
      id: `nf_${i}`,
      name: `photo_${i}.jpg`,
      size: 2048,
      mimeType: 'image/jpeg',
      category: 'images' as const,
      folderId: i < 3 ? 'fld_trip' : undefined,
      relativePath: i < 3 ? `Trip/photo_${i}.jpg` : undefined,
    }));

    const fileStates500: Record<string, {
      status: 'completed' | 'sending';
      transferredBytes: number;
      speedBytesPerSec: number;
      etaSeconds: number | null;
    }> = {};
    for (let i = 0; i < 500; i++) {
      fileStates500[`nf_${i}`] =
        i === 0
          ? { status: 'completed', transferredBytes: 2048, speedBytesPerSec: 0, etaSeconds: 0 }
          : { status: 'sending', transferredBytes: 512, speedBytesPerSec: 4 * 1024 * 1024, etaSeconds: 8 };
    }

    const snapshots: NativeTransferSnapshotInput[] = [
      {
        sessionId: 'sess-out-500',
        token: 'tok-out-500',
        direction: 'sent' as const,
        peer: peerPhone,
        files: files500,
        folders: [{ id: 'fld_trip', name: 'Trip', fileCount: 3, totalSize: 6144 }],
        fileStates: fileStates500,
        startedAtMs: 1700000000000,
      },
      {
        sessionId: 'sess-in-video',
        token: 'tok-in-video',
        direction: 'received' as const,
        peer: { ...peerPhone, id: 'peer-mac', name: 'MacBook', type: 'laptop' as const },
        files: [
          {
            id: 'nv_0',
            name: 'movie.mp4',
            size: 100_000_000,
            mimeType: 'video/mp4',
            category: 'video' as const,
          },
        ],
        fileStates: {
          nv_0: {
            status: 'receiving' as const,
            transferredBytes: 25_000_000,
            speedBytesPerSec: 12 * 1024 * 1024,
            etaSeconds: 6,
          },
        },
        startedAtMs: 1700000005000,
      },
      {
        // Text-only sessions must be ignored by the Transfers timeline
        sessionId: 'sess-text-only',
        token: 'tok-text',
        direction: 'received' as const,
        peer: peerPhone,
        files: [
          {
            id: 'txt_0',
            name: TEXT_MESSAGE_FILE_NAME,
            size: 128,
            mimeType: 'text/plain',
            category: 'documents' as const,
            kind: 'text' as const,
          },
        ],
        fileStates: {
          txt_0: {
            status: 'completed' as const,
            transferredBytes: 128,
            speedBytesPerSec: 0,
            etaSeconds: 0,
          },
        },
        startedAtMs: 1700000006000,
      },
    ];

    // 1. Cold/auto-reload hydration into empty store
    const first = mergeNativeTransfersSnapshot(
      { transfers: [], fileProgressBySession: {}, fileStatusBySession: {} },
      snapshots,
      '14:00'
    );
    assert.equal(first.changed, true);
    // 1 folder group (3 files) + 497 loose files + 1 incoming video = 499 rows, 0 text rows
    assert.equal(first.nextTransfers.length, 499);
    assert.equal(new Set(first.nextTransfers.map((r) => r.id)).size, 499);
    assert.equal(
      first.nextTransfers.some((r) => r.sessionId === 'sess-text-only'),
      false
    );
    const folderRow = first.nextTransfers.find(
      (r) => r.sessionId === 'sess-out-500' && r.folder?.id === 'fld_trip'
    );
    assert.ok(folderRow);
    assert.equal(folderRow.files.length, 3);
    assert.equal(folderRow.completedFileCount, 1);

    // 2. Identical snapshot re-run must be a complete no-op with zero duplicates
    const second = mergeNativeTransfersSnapshot(
      {
        transfers: first.nextTransfers,
        fileProgressBySession: first.nextFileProgressBySession,
        fileStatusBySession: first.nextFileStatusBySession,
      },
      snapshots,
      '14:01'
    );
    assert.equal(second.changed, false);
    assert.strictEqual(second.nextTransfers, first.nextTransfers);
    assert.equal(second.nextTransfers.length, 499);

    // 3. Advancing only video progress updates only the video row and keeps === on all 498 outgoing rows
    const updatedSnapshots: NativeTransferSnapshotInput[] = [
      snapshots[0],
      {
        ...snapshots[1],
        fileStates: {
          nv_0: {
            status: 'receiving' as const,
            transferredBytes: 60_000_000,
            speedBytesPerSec: 15 * 1024 * 1024,
            etaSeconds: 3,
          },
        },
      },
    ];
    const third = mergeNativeTransfersSnapshot(
      {
        transfers: first.nextTransfers,
        fileProgressBySession: first.nextFileProgressBySession,
        fileStatusBySession: first.nextFileStatusBySession,
      },
      updatedSnapshots,
      '14:02'
    );
    assert.equal(third.changed, true);
    assert.equal(third.nextTransfers.length, 499);
    assert.equal(new Set(third.nextTransfers.map((r) => r.id)).size, 499);

    const videoIdx = third.nextTransfers.findIndex((r) => r.sessionId === 'sess-in-video');
    assert.ok(videoIdx >= 0);
    assert.equal(third.nextTransfers[videoIdx].transferredBytes, 60_000_000);
    assert.notStrictEqual(third.nextTransfers[videoIdx], first.nextTransfers[videoIdx]);

    for (let i = 0; i < third.nextTransfers.length; i++) {
      if (i === videoIdx) continue;
      assert.strictEqual(third.nextTransfers[i], first.nextTransfers[i]);
    }
  });
});
