import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/**
 * Generates all Android app icons directly from assets/icon.svg using exact
 * analytical SDF + 4x4 supersampled rendering (zero external dependencies).
 *
 * Windows .ico generation is intentionally skipped because this project has
 * no Electron/Windows desktop target.
 */

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface ArrowShape {
  strokeHex: string;
  segments: Segment[];
}

interface ParsedIcon {
  size: number;
  rx: number;
  bgHex: string;
  strokeWidth: number;
  arrows: ArrowShape[];
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '').trim();
  if (clean.length !== 6) throw new Error(`Invalid hex color: ${hex}`);
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

function attr(tag: string, name: string): string {
  const m = new RegExp(`\\b${name}\\s*=\\s*"([^"]+)"`).exec(tag);
  if (!m) throw new Error(`Missing attribute "${name}" in SVG tag: ${tag}`);
  return m[1];
}

function parseMasterSvg(svgPath: string): ParsedIcon {
  const xml = fs.readFileSync(svgPath, 'utf8');

  const rectMatch = /<rect\b[^>]*>/i.exec(xml);
  if (!rectMatch) throw new Error('Master SVG missing <rect>');
  const rectTag = rectMatch[0];
  const size = Number(attr(rectTag, 'width'));
  const height = Number(attr(rectTag, 'height'));
  if (size !== height || size <= 0) {
    throw new Error(`Expected square SVG canvas, got ${size}x${height}`);
  }
  const rx = Number(attr(rectTag, 'rx'));
  const bgHex = attr(rectTag, 'fill');

  const outerStrokeMatch = /stroke-width\s*=\s*"(\d+(?:\.\d+)?)"/i.exec(xml);
  if (!outerStrokeMatch) throw new Error('Master SVG missing stroke-width');
  const strokeWidth = Number(outerStrokeMatch[1]);

  const groupRegex = /<g\b[^>]*stroke="(#[0-9a-fA-F]{6})"[^>]*>([\s\S]*?)<\/g>/gi;
  const arrows: ArrowShape[] = [];
  let gMatch: RegExpExecArray | null;
  while ((gMatch = groupRegex.exec(xml)) !== null) {
    const strokeHex = gMatch[1];
    const body = gMatch[2];
    const segments: Segment[] = [];

    const lineRegex = /<line\b[^>]*>/gi;
    let lMatch: RegExpExecArray | null;
    while ((lMatch = lineRegex.exec(body)) !== null) {
      const tag = lMatch[0];
      segments.push({
        x1: Number(attr(tag, 'x1')),
        y1: Number(attr(tag, 'y1')),
        x2: Number(attr(tag, 'x2')),
        y2: Number(attr(tag, 'y2')),
      });
    }

    const polyRegex = /<polyline\b[^>]*>/gi;
    let pMatch: RegExpExecArray | null;
    while ((pMatch = polyRegex.exec(body)) !== null) {
      const rawPts = attr(pMatch[0], 'points')
        .trim()
        .split(/\s+/)
        .map((pair) => {
          const [x, y] = pair.split(',').map(Number);
          return { x, y };
        });
      for (let i = 0; i < rawPts.length - 1; i++) {
        segments.push({
          x1: rawPts[i].x,
          y1: rawPts[i].y,
          x2: rawPts[i + 1].x,
          y2: rawPts[i + 1].y,
        });
      }
    }

    if (segments.length > 0) {
      arrows.push({ strokeHex, segments });
    }
  }

  if (arrows.length !== 2) {
    throw new Error(`Expected 2 arrow groups in ${svgPath}, found ${arrows.length}`);
  }

  return { size, rx, bgHex, strokeWidth, arrows };
}

function distToSegment(px: number, py: number, s: Segment): number {
  const dx = s.x2 - s.x1;
  const dy = s.y2 - s.y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - s.x1, py - s.y1);
  const t = Math.max(0, Math.min(1, ((px - s.x1) * dx + (py - s.y1) * dy) / lenSq));
  return Math.hypot(px - (s.x1 + t * dx), py - (s.y1 + t * dy));
}

function distToRoundedRect(px: number, py: number, size: number, rx: number): number {
  const half = size / 2;
  const qx = Math.abs(px - half) - (half - rx);
  const qy = Math.abs(py - half) - (half - rx);
  const outX = Math.max(qx, 0);
  const outY = Math.max(qy, 0);
  return Math.hypot(outX, outY) + Math.min(Math.max(qx, qy), 0) - rx;
}

function blendOver(dst: Rgba, srcR: number, srcG: number, srcB: number, srcA: number): Rgba {
  if (srcA <= 0) return dst;
  const outA = srcA + dst.a * (1 - srcA);
  if (outA <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: (srcR * srcA + dst.r * dst.a * (1 - srcA)) / outA,
    g: (srcG * srcA + dst.g * dst.a * (1 - srcA)) / outA,
    b: (srcB * srcA + dst.b * dst.a * (1 - srcA)) / outA,
    a: outA,
  };
}

interface RenderOptions {
  icon: ParsedIcon;
  outSize: number;
  includeBackground: boolean;
  arrowScale?: number;
  monochromeWhite?: boolean;
  extraStrokePx?: number;
  samplesPerAxis?: number;
}

function renderIconRgba(opts: RenderOptions): Uint8Array {
  const {
    icon,
    outSize,
    includeBackground,
    arrowScale = 1,
    monochromeWhite = false,
    extraStrokePx = 0,
    samplesPerAxis = outSize <= 192 ? 6 : 4,
  } = opts;

  const pixels = new Uint8Array(outSize * outSize * 4);
  const bgRgb = hexToRgb(icon.bgHex);
  const arrowColors = icon.arrows.map((a) =>
    monochromeWhite ? { r: 255, g: 255, b: 255 } : hexToRgb(a.strokeHex)
  );
  const center = icon.size / 2;
  const halfStroke = (icon.strokeWidth + extraStrokePx) / 2;
  const totalSamples = samplesPerAxis * samplesPerAxis;
  const invOut = icon.size / outSize;

  for (let y = 0; y < outSize; y++) {
    for (let x = 0; x < outSize; x++) {
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;

      for (let sy = 0; sy < samplesPerAxis; sy++) {
        const py = (y + (sy + 0.5) / samplesPerAxis) * invOut;
        const apy = center + (py - center) / arrowScale;

        for (let sx = 0; sx < samplesPerAxis; sx++) {
          const px = (x + (sx + 0.5) / samplesPerAxis) * invOut;
          const apx = center + (px - center) / arrowScale;

          let sample: Rgba = { r: 0, g: 0, b: 0, a: 0 };

          if (includeBackground) {
            if (distToRoundedRect(px, py, icon.size, icon.rx) <= 0) {
              sample = { r: bgRgb.r, g: bgRgb.g, b: bgRgb.b, a: 1 };
            }
          }

          for (let i = 0; i < icon.arrows.length; i++) {
            const arrow = icon.arrows[i];
            let minD = Infinity;
            for (const seg of arrow.segments) {
              const d = distToSegment(apx, apy, seg);
              if (d < minD) minD = d;
            }
            if (minD <= halfStroke) {
              const c = arrowColors[i];
              sample = blendOver(sample, c.r, c.g, c.b, 1);
            }
          }

          sumR += sample.r * sample.a;
          sumG += sample.g * sample.a;
          sumB += sample.b * sample.a;
          sumA += sample.a;
        }
      }

      const idx = (y * outSize + x) * 4;
      const alpha = sumA / totalSamples;
      if (alpha > 0) {
        pixels[idx] = Math.round(sumR / sumA);
        pixels[idx + 1] = Math.round(sumG / sumA);
        pixels[idx + 2] = Math.round(sumB / sumA);
        pixels[idx + 3] = Math.round(alpha * 255);
      }
    }
  }

  return pixels;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function writePng(targetPath: string, size: number, rgba: Uint8Array) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, encodePng(size, size, rgba));
  const stat = fs.statSync(targetPath);
  console.log(`Generated ${path.relative(process.cwd(), targetPath)} (${size}x${size}, ${stat.size} bytes)`);
}

function main() {
  const svgPath = path.resolve(process.cwd(), 'assets/icon.svg');
  const icon = parseMasterSvg(svgPath);
  console.log(
    `Loaded ${path.relative(process.cwd(), svgPath)}: ${icon.size}x${icon.size}, rx=${icon.rx}, bg=${icon.bgHex}, stroke=${icon.strokeWidth}, arrows=${icon.arrows.length}`
  );

  const mobileAssets = path.resolve(process.cwd(), 'mobile/assets');

  // 1. Main icon (1024x1024)
  writePng(
    path.join(mobileAssets, 'icon.png'),
    1024,
    renderIconRgba({ icon, outSize: 1024, includeBackground: true, arrowScale: 1 })
  );

  // 2. Android adaptive foreground (arrows scaled to 0.70 inside central 66% safe zone)
  writePng(
    path.join(mobileAssets, 'adaptive-icon-foreground.png'),
    1024,
    renderIconRgba({ icon, outSize: 1024, includeBackground: false, arrowScale: 0.7 })
  );

  // 3. Android 13+ themed monochrome icon (white-only arrows in safe zone)
  writePng(
    path.join(mobileAssets, 'adaptive-icon-monochrome.png'),
    1024,
    renderIconRgba({
      icon,
      outSize: 1024,
      includeBackground: false,
      arrowScale: 0.7,
      monochromeWhite: true,
    })
  );

  // 4. Android white-only notification icon (96x96, slightly bolder stroke for crisp status bar display)
  writePng(
    path.join(mobileAssets, 'notification-icon.png'),
    96,
    renderIconRgba({
      icon,
      outSize: 96,
      includeBackground: false,
      arrowScale: 1.05,
      monochromeWhite: true,
      extraStrokePx: 16,
    })
  );

  // 5. Android legacy launcher PNG sizes (mdpi -> xxxhdpi)
  const legacySizes: Array<{ dir: string; size: number }> = [
    { dir: 'mipmap-mdpi', size: 48 },
    { dir: 'mipmap-hdpi', size: 72 },
    { dir: 'mipmap-xhdpi', size: 96 },
    { dir: 'mipmap-xxhdpi', size: 144 },
    { dir: 'mipmap-xxxhdpi', size: 192 },
  ];
  for (const entry of legacySizes) {
    writePng(
      path.join(mobileAssets, 'android-legacy', entry.dir, 'ic_launcher.png'),
      entry.size,
      renderIconRgba({ icon, outSize: entry.size, includeBackground: true, arrowScale: 1 })
    );
  }
}

main();
