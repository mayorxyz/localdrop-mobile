import crypto from 'node:crypto';
import http from 'node:http';
import { performance } from 'node:perf_hooks';
import {
  buildTransferBatches,
  chooseStreamBufferBytes,
  createProgressThrottle,
} from '../src/shared/protocol';

/**
 * LocalDrop loopback HTTP transfer benchmark (Node.js runtime).
 * Measures real TCP/HTTP streaming throughput in MB/s comparing:
 *  - Buffer sweep: 256 KB, 512 KB, 1 MB, 2 MB, 4 MB
 *  - Large file (128 MB): before (256 KB, Connection: close, 2-pass SHA-256)
 *    vs after (adaptive buffer, HTTP keep-alive, inline single-pass SHA-256)
 *  - Small files (60 x 512 KB = 30 MB): before (256 KB, Connection: close, concurrency 3, 2-pass SHA-256)
 *    vs after (keep-alive, concurrency 6 via buildTransferBatches, inline single-pass SHA-256)
 */

interface BenchResult {
  label: string;
  totalBytes: number;
  elapsedMs: number;
  mbPerSec: number;
  progressEvents: number;
  hashOk: boolean;
}

const MB = 1024 * 1024;
const KB = 1024;

async function runMedian(
  runs: number,
  factory: () => Promise<BenchResult>
): Promise<BenchResult> {
  // Warmup pass so JIT / OpenSSL SHA-256 / TCP loopback buffers settle.
  await factory();
  const samples: BenchResult[] = [];
  for (let i = 0; i < runs; i++) {
    samples.push(await factory());
  }
  samples.sort((a, b) => a.mbPerSec - b.mbPerSec);
  return samples[Math.floor(samples.length / 2)];
}

function makePatternBuffer(size: number): Buffer {
  const buf = Buffer.allocUnsafe(size);
  for (let i = 0; i < size; i += 4) {
    buf.writeUInt32LE((i * 2654435761) >>> 0, i < size - 3 ? i : size - 4);
  }
  return buf;
}

function startSinkServer(options: {
  inlineHash: boolean;
  keepAlive: boolean;
}): Promise<{ server: http.Server; port: number; agent: http.Agent }> {
  return new Promise((resolve) => {
    const server = http.createServer({ keepAliveTimeout: 30_000 }, (req, res) => {
      const hash = options.inlineHash ? crypto.createHash('sha256') : null;
      const chunks: Buffer[] = [];
      let total = 0;

      req.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (hash) {
          hash.update(chunk);
        } else {
          // Simulate a separate second-pass read/hash buffer retained briefly only for baseline.
          chunks.push(chunk);
        }
      });

      req.on('end', () => {
        let digestHex = '';
        if (hash) {
          digestHex = hash.digest('hex');
        } else {
          const pass2 = crypto.createHash('sha256');
          for (const c of chunks) pass2.update(c);
          digestHex = pass2.digest('hex');
        }

        const body = JSON.stringify({ ok: true, bytes: total, sha256: digestHex });
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Encoding': 'identity',
          'Content-Length': Buffer.byteLength(body),
          Connection: options.keepAlive ? 'keep-alive' : 'close',
        });
        res.end(body);
      });
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const agent = new http.Agent({
        keepAlive: options.keepAlive,
        maxSockets: options.keepAlive ? 8 : Infinity,
        maxFreeSockets: options.keepAlive ? 8 : 0,
      });
      resolve({ server, port, agent });
    });
  });
}

function sendOneStream(params: {
  port: number;
  agent: http.Agent;
  totalBytes: number;
  chunkSize: number;
  pattern: Buffer;
  keepAlive: boolean;
  inlineHash: boolean;
  throttle: (nowMs: number, force?: boolean) => boolean;
  onEmit: () => void;
}): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: params.port,
        method: 'PUT',
        path: '/transfer/bench/file',
        agent: params.agent,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Encoding': 'identity',
          'Accept-Encoding': 'identity',
          'Content-Length': params.totalBytes,
          Connection: params.keepAlive ? 'keep-alive' : 'close',
        },
      },
      (res) => {
        const parts: Buffer[] = [];
        res.on('data', (d: Buffer) => parts.push(d));
        res.on('end', () => {
          const json = JSON.parse(Buffer.concat(parts).toString('utf8')) as {
            ok: boolean;
            sha256: string;
          };
          const expected = senderHash.digest('hex');
          params.throttle(performance.now(), true);
          params.onEmit();
          resolve(json.ok && json.sha256 === expected);
        });
      }
    );

    req.on('error', reject);
    const senderHash = crypto.createHash('sha256');
    const secondPassChunks: Buffer[] = [];
    let remaining = params.totalBytes;

    // Respects Node stream backpressure via req.write() return value + 'drain' event.
    const pump = () => {
      let ok = true;
      while (remaining > 0 && ok) {
        const take = Math.min(remaining, params.chunkSize);
        const slice =
          take === params.pattern.length ? params.pattern : params.pattern.subarray(0, take);
        if (params.inlineHash) {
          senderHash.update(slice);
        } else {
          secondPassChunks.push(slice);
        }
        remaining -= take;
        ok = req.write(slice);
        if (params.throttle(performance.now())) {
          params.onEmit();
        }
      }
      if (remaining === 0) {
        if (!params.inlineHash) {
          for (const c of secondPassChunks) senderHash.update(c);
        }
        req.end();
      } else {
        req.once('drain', pump);
      }
    };

    pump();
  });
}

async function runScenario(params: {
  label: string;
  fileSizes: number[];
  chunkSize: number;
  keepAlive: boolean;
  inlineHash: boolean;
  concurrency: number;
}): Promise<BenchResult> {
  const { server, port, agent } = await startSinkServer({
    inlineHash: params.inlineHash,
    keepAlive: params.keepAlive,
  });

  const pattern = makePatternBuffer(Math.max(...params.fileSizes.map((s) => Math.min(s, params.chunkSize))));
  const totalBytes = params.fileSizes.reduce((a, b) => a + b, 0);
  const throttle = createProgressThrottle(250);
  let progressEvents = 0;
  let allHashesOk = true;

  const start = performance.now();
  const queue = [...params.fileSizes];

  const workers = Array.from({ length: Math.min(params.concurrency, queue.length) }, async () => {
    while (queue.length > 0) {
      const size = queue.shift();
      if (size === undefined) continue;
      const ok = await sendOneStream({
        port,
        agent,
        totalBytes: size,
        chunkSize: params.chunkSize,
        pattern,
        keepAlive: params.keepAlive,
        inlineHash: params.inlineHash,
        throttle,
        onEmit: () => {
          progressEvents++;
        },
      });
      if (!ok) allHashesOk = false;
    }
  });

  await Promise.all(workers);
  const elapsedMs = performance.now() - start;
  agent.destroy();
  await new Promise<void>((res) => server.close(() => res()));

  return {
    label: params.label,
    totalBytes,
    elapsedMs,
    mbPerSec: totalBytes / MB / (elapsedMs / 1000),
    progressEvents,
    hashOk: allHashesOk,
  };
}

function formatResult(r: BenchResult): string {
  const mb = (r.totalBytes / MB).toFixed(0);
  return `${r.label.padEnd(46)} | ${mb.padStart(3)} MB | ${r.elapsedMs
    .toFixed(1)
    .padStart(7)} ms | ${r.mbPerSec.toFixed(1).padStart(7)} MB/s | events=${String(
    r.progressEvents
  ).padStart(2)} | sha256=${r.hashOk ? 'ok' : 'FAIL'}`;
}

async function main() {
  console.log('LocalDrop loopback HTTP transfer benchmark (Node.js)');
  console.log('Warmup + median of 3 runs per scenario (measures loopback TCP/HTTP, buffer sizing, keep-alive, parallelism, SHA-256).\n');

  // 1. Buffer sweep on 64 MB single-file transfer with keep-alive + inline SHA-256
  console.log('--- Buffer Sweep (64 MB, keep-alive, inline SHA-256, uncompressed) ---');
  const bufferSizes = [256 * KB, 512 * KB, 1 * MB, 2 * MB, 4 * MB];
  for (const bufSize of bufferSizes) {
    const res = await runMedian(3, () =>
      runScenario({
        label: `Buffer ${(bufSize / KB).toString().padStart(4)} KB`,
        fileSizes: [64 * MB],
        chunkSize: bufSize,
        keepAlive: true,
        inlineHash: true,
        concurrency: 1,
      })
    );
    console.log(formatResult(res));
  }

  // 2. Large file: Before vs After (128 MB)
  console.log('\n--- Large File (128 MB): Before vs After ---');
  const largeBefore = await runMedian(3, () =>
    runScenario({
      label: 'BEFORE (256 KB, close, 2-pass hash)',
      fileSizes: [128 * MB],
      chunkSize: 256 * KB,
      keepAlive: false,
      inlineHash: false,
      concurrency: 1,
    })
  );
  const largeAfter = await runMedian(3, () =>
    runScenario({
      label: 'AFTER  (adaptive 2 MB, keep-alive, 1-pass)',
      fileSizes: [128 * MB],
      chunkSize: chooseStreamBufferBytes(128 * MB),
      keepAlive: true,
      inlineHash: true,
      concurrency: 1,
    })
  );
  console.log(formatResult(largeBefore));
  console.log(formatResult(largeAfter));
  const largeDelta = ((largeAfter.mbPerSec - largeBefore.mbPerSec) / largeBefore.mbPerSec) * 100;
  console.log(`Delta: ${largeDelta >= 0 ? '+' : ''}${largeDelta.toFixed(1)}%\n`);

  // 3. Small files burst: Before vs After (60 x 512 KB = 30 MB)
  console.log('--- Small Files Burst (60 x 512 KB = 30 MB): Before vs After ---');
  const smallItems = Array.from({ length: 60 }, () => ({ size: 512 * KB }));
  const batches = buildTransferBatches(smallItems);
  const smallBefore = await runMedian(3, () =>
    runScenario({
      label: 'BEFORE (256 KB, close, conc=3, 2-pass)',
      fileSizes: smallItems.map((f) => f.size),
      chunkSize: 256 * KB,
      keepAlive: false,
      inlineHash: false,
      concurrency: 3,
    })
  );
  const smallAfter = await runMedian(3, () =>
    runScenario({
      label: `AFTER  (keep-alive, conc=${batches.smallConcurrency}, 1-pass)`,
      fileSizes: batches.smallFiles.map((f) => f.size),
      chunkSize: chooseStreamBufferBytes(512 * KB),
      keepAlive: true,
      inlineHash: true,
      concurrency: batches.smallConcurrency,
    })
  );
  console.log(formatResult(smallBefore));
  console.log(formatResult(smallAfter));
  const smallDelta = ((smallAfter.mbPerSec - smallBefore.mbPerSec) / smallBefore.mbPerSec) * 100;
  console.log(`Delta: ${smallDelta >= 0 ? '+' : ''}${smallDelta.toFixed(1)}%`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
