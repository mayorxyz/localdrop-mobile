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
  buildLocalDropAnnouncement,
  buildLocalDropQrPayload,
  buildTransferBatches,
  chooseStreamBufferBytes,
  classifyFileCategory,
  createProgressThrottle,
  DeviceInfoSchema,
  DeviceNameSchema,
  DISCOVERY_PORT,
  FolderDescriptorSchema,
  formatBytes,
  formatEta,
  formatSpeed,
  hasEnoughFreeSpace,
  HTTP_PORT,
  LARGE_FILE_THRESHOLD_BYTES,
  LocalDropAnnouncementSchema,
  LocalDropRequestSchema,
  ManualIpInputSchema,
  MAX_STREAM_BUFFER_BYTES,
  MIN_STREAM_BUFFER_BYTES,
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
  TransferAcceptResponseSchema,
  TransferRequestSchema,
  TransferStatusSchema,
} from '../src/shared/protocol';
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

