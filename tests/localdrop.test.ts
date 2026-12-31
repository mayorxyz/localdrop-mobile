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
