import { z } from 'zod';

/**
 * localdrop local LAN protocol v1 (mirror of /src/shared/protocol.ts, app="droplink").
 * Keeps UI-level LocalDrop types and streaming helpers intact.
 */
export const APP_ID = 'droplink' as const;
export const PROTOCOL_VERSION = 1;
export const MULTICAST_GROUP = '224.0.0.167';
export const DISCOVERY_PORT = 45454;
export const HTTP_PORT = 45455;
export const PROTOCOL_PORT = HTTP_PORT;
export const ANNOUNCE_INTERVAL_MS = 2000;
export const PEER_TIMEOUT_MS = 6000;
export const MAX_CONCURRENT_FILES = 3;
export const LARGE_FILE_THRESHOLD_BYTES = 16 * 1024 * 1024;
export const SMALL_FILE_CONCURRENCY_MIN = 3;
export const SMALL_FILE_CONCURRENCY_MAX = 6;
export const MIN_STREAM_BUFFER_BYTES = 256 * 1024;
export const DEFAULT_STREAM_BUFFER_BYTES = 1024 * 1024;
export const MAX_STREAM_BUFFER_BYTES = 4 * 1024 * 1024;
export const PROGRESS_THROTTLE_HZ = 4;
export const PROGRESS_MIN_INTERVAL_MS = Math.floor(1000 / PROGRESS_THROTTLE_HZ);
export const STREAM_REQUEST_TIMEOUT_MS = 30_000;
export const TRANSFER_TOKEN_EXPIRY_MS = 10 * 60 * 1000;
export const MAX_TEXT_MESSAGE_BYTES = 64 * 1024;
export const TEXT_MESSAGE_FILE_NAME = 'message.txt' as const;
export const MAX_FILES_PER_REQUEST = 500;

export function chunkArray<T>(items: readonly T[], chunkSize = MAX_FILES_PER_REQUEST): T[][] {
  const safeSize = Number.isFinite(chunkSize) && chunkSize >= 1 ? Math.floor(chunkSize) : MAX_FILES_PER_REQUEST;
  if (items.length === 0) return [];
  if (items.length <= safeSize) return [[...items]];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    chunks.push(items.slice(i, i + safeSize));
  }
  return chunks;
}

const IPV4_REGEX =
  /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

export const DeviceTypeSchema = z.enum(['phone', 'tablet', 'desktop', 'laptop']);
export type DeviceType = z.infer<typeof DeviceTypeSchema>;

export const LocalDropDeviceTypeSchema = z.enum(['pc', 'mobile']);
export type LocalDropDeviceType = z.infer<typeof LocalDropDeviceTypeSchema>;

export function toLocalDropWireType(type: DeviceType): LocalDropDeviceType {
  return type === 'desktop' || type === 'laptop' ? 'pc' : 'mobile';
}

export function fromLocalDropWireType(type: string): DeviceType {
  const lower = type.toLowerCase();
  if (lower === 'pc' || lower === 'desktop') return 'desktop';
  if (lower === 'laptop') return 'laptop';
  if (lower === 'tablet') return 'tablet';
  return 'phone';
}

export const LocalDropAnnouncementSchema = z.object({
  app: z.literal(APP_ID),
  v: z.literal(PROTOCOL_VERSION),
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(48),
  type: LocalDropDeviceTypeSchema,
  port: z.number().int().min(1024).max(65535),
  reply: z.boolean().optional(),
});
export type LocalDropAnnouncement = z.infer<typeof LocalDropAnnouncementSchema>;

export const PeerAnnouncementSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(48),
  type: DeviceTypeSchema,
  port: z.number().int().min(1024).max(65535),
  version: z.number().int().positive(),
});
export type PeerAnnouncement = z.infer<typeof PeerAnnouncementSchema>;

export const DeviceInfoSchema = PeerAnnouncementSchema.extend({
  ip: z.string().regex(IPV4_REGEX, 'Enter a valid IPv4 address'),
  platform: z.string().min(1).max(32).optional(),
  online: z.boolean().default(true),
  trusted: z.boolean().default(false),
  lastSeenMs: z.number().nonnegative(),
  fingerprint: z.string().min(4).max(64).optional(),
});
export type DeviceInfo = z.infer<typeof DeviceInfoSchema>;

export const FileCategorySchema = z.enum(['video', 'images', 'documents', 'other']);
export type FileCategory = z.infer<typeof FileCategorySchema>;

export const FileKindSchema = z.enum(['file', 'text']);
export type FileKind = z.infer<typeof FileKindSchema>;

export const FileDescriptorSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(255),
  size: z.number().int().nonnegative(),
  mimeType: z.string().min(1).max(128),
  category: FileCategorySchema,
  kind: FileKindSchema.optional(),
  uri: z.string().optional(),
  folderId: z.string().min(1).max(64).optional(),
  relativePath: z.string().max(512).optional(),
  sha256: z.string().length(64).optional(),
});
export type FileDescriptor = z.infer<typeof FileDescriptorSchema>;

export const FolderDescriptorSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(200),
  fileCount: z.number().int().positive(),
  totalSize: z.number().int().nonnegative(),
});
export type FolderDescriptor = z.infer<typeof FolderDescriptorSchema>;

export const LocalDropRequestFileSchema = z.object({
  fileId: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(255),
  size: z.number().int().nonnegative(),
  mimeType: z.string().min(1).max(128).optional(),
  category: FileCategorySchema.optional(),
  kind: FileKindSchema.optional(),
  folderId: z.string().min(1).max(64).optional(),
  relativePath: z.string().max(512).optional(),
});

export const LocalDropRequestSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(48),
  type: LocalDropDeviceTypeSchema.optional(),
  port: z.number().int().min(1024).max(65535).optional(),
  files: z.array(LocalDropRequestFileSchema).min(1).max(500),
  folders: z.array(FolderDescriptorSchema).max(100).optional(),
});
export type LocalDropRequest = z.infer<typeof LocalDropRequestSchema>;

export const TransferRequestSchema = z.object({
  sender: PeerAnnouncementSchema,
  files: z.array(FileDescriptorSchema).min(1).max(500),
  folders: z.array(FolderDescriptorSchema).max(100).optional(),
  totalSize: z.number().int().nonnegative(),
  createdAt: z.string(),
});
export type TransferRequest = z.infer<typeof TransferRequestSchema>;

export const AutoReceiveModeSchema = z.enum(['off', 'trusted', 'everyone']);
export type AutoReceiveMode = z.infer<typeof AutoReceiveModeSchema>;

export const TrustedDeviceEntrySchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(48),
  type: DeviceTypeSchema,
  ip: z.string().max(64).default(''),
  pairedAtMs: z.number().nonnegative(),
});
export type TrustedDeviceEntry = z.infer<typeof TrustedDeviceEntrySchema>;

export function shouldAutoReceive(mode: AutoReceiveMode, trustedVerified: boolean): boolean {
  if (mode === 'everyone') return true;
  if (mode === 'trusted') return trustedVerified === true;
  return false;
}

export const TransferAcceptResponseSchema = z.object({
  sessionId: z.string().max(128).optional(),
  token: z.string().max(256),
  accepted: z.boolean(),
  reason: z.string().max(240).optional(),
  trustToken: z.string().min(16).max(256).optional(),
});
export type TransferAcceptResponse = z.infer<typeof TransferAcceptResponseSchema>;

export const UploadStatusResponseSchema = z.object({
  received: z.number().int().nonnegative(),
  completed: z.boolean().optional().default(false),
  size: z.number().int().nonnegative().optional(),
});
export type UploadStatusResponse = z.infer<typeof UploadStatusResponseSchema>;

export const TransferDirectionSchema = z.enum(['sent', 'received']);
export type TransferDirection = z.infer<typeof TransferDirectionSchema>;

export const TransferStatusSchema = z.enum([
  'queued',
  'sending',
  'receiving',
  'paused',
  'failed',
  'completed',
  'cancelled',
]);
export type TransferStatus = z.infer<typeof TransferStatusSchema>;

export const SpeedSampleSchema = z.object({
  label: z.string(),
  mbps: z.number().nonnegative(),
});
export type SpeedSample = z.infer<typeof SpeedSampleSchema>;

export const TransferRecordSchema = z.object({
  id: z.string().min(1),
  sessionId: z.string().min(1),
  fileId: z.string().min(1).max(64).optional(),
  token: z.string().max(256).optional(),
  direction: TransferDirectionSchema,
  status: TransferStatusSchema,
  peer: DeviceInfoSchema,
  files: z.array(FileDescriptorSchema).min(1),
  folder: FolderDescriptorSchema.optional(),
  completedFileCount: z.number().int().nonnegative().optional(),
  totalBytes: z.number().int().nonnegative(),
  transferredBytes: z.number().int().nonnegative(),
  speedBytesPerSec: z.number().nonnegative(),
  etaSeconds: z.number().nonnegative().nullable(),
  dateGroup: z.string(),
  timestampLabel: z.string(),
  errorMessage: z.string().optional(),
  savedPath: z.string().optional(),
  savedUri: z.string().optional(),
  disconnectedAtMs: z.number().nonnegative().optional(),
  speedHistory: z.array(SpeedSampleSchema),
  resumable: z.boolean().default(true),
  verifiedSha256: z.boolean().default(false),
});
export type TransferRecord = z.infer<typeof TransferRecordSchema>;

export function isInstallablePackageFileName(fileName: string): boolean {
  const lower = fileName.trim().toLowerCase();
  return lower.endsWith('.apk') || lower.endsWith('.apks');
}

export function isTextTransferFile(file: { kind?: string | null }): boolean {
  return file.kind === 'text';
}

export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export const TextMessageItemSchema = z.object({
  id: z.string().min(1).max(128),
  direction: z.enum(['sent', 'received']),
  peerId: z.string().min(1).max(64),
  peerName: z.string().min(1).max(64),
  peerIp: z.string().max(64).optional(),
  text: z.string().max(MAX_TEXT_MESSAGE_BYTES),
  timestampMs: z.number().int().nonnegative(),
  timestampLabel: z.string().max(32),
  status: z.enum(['sending', 'sent', 'received', 'failed']),
  errorMessage: z.string().max(240).optional(),
});
export type TextMessageItem = z.infer<typeof TextMessageItemSchema>;

export interface TransferRowGroup<T extends FileDescriptor = FileDescriptor> {
  kind: 'file' | 'folder';
  key: string;
  files: T[];
  folder?: FolderDescriptor;
  totalBytes: number;
}

/**
 * Splits a selected or incoming batch into individual per-file rows while keeping
 * each folder grouped as a single row.
 */
export function groupTransferFilesIntoRows<T extends FileDescriptor>(
  files: readonly T[],
  folders?: readonly FolderDescriptor[]
): TransferRowGroup<T>[] {
  const folderMetaById = new Map<string, FolderDescriptor>();
  if (folders) {
    for (const fld of folders) {
      folderMetaById.set(fld.id, fld);
    }
  }

  const folderBuckets = new Map<string, T[]>();
  const rows: TransferRowGroup<T>[] = [];
  const emittedFolders = new Set<string>();

  for (const file of files) {
    const fldId = file.folderId?.trim();
    if (fldId) {
      const bucket = folderBuckets.get(fldId);
      if (bucket) {
        bucket.push(file);
      } else {
        folderBuckets.set(fldId, [file]);
      }
    }
  }

  for (const file of files) {
    const fldId = file.folderId?.trim();
    if (fldId) {
      if (emittedFolders.has(fldId)) continue;
      emittedFolders.add(fldId);
      const folderFiles = folderBuckets.get(fldId) ?? [file];
      const totalBytes = folderFiles.reduce((sum, item) => sum + item.size, 0);
      const meta = folderMetaById.get(fldId);
      const inferredName =
        meta?.name ||
        (file.relativePath && file.relativePath.includes('/')
          ? file.relativePath.split('/')[0]
          : 'Folder');
      rows.push({
        kind: 'folder',
        key: `folder::${fldId}`,
        files: folderFiles,
        folder: {
          id: fldId,
          name: inferredName,
          fileCount: meta?.fileCount ?? folderFiles.length,
          totalSize: meta?.totalSize ?? totalBytes,
        },
        totalBytes,
      });
    } else {
      rows.push({
        kind: 'file',
        key: `file::${file.id}`,
        files: [file],
        totalBytes: file.size,
      });
    }
  }

  return rows;
}

export const ManualIpInputSchema = z.object({
  ip: z.string().trim().regex(IPV4_REGEX, 'Enter a valid local IPv4 address'),
  port: z.number().int().min(1024).max(65535).default(HTTP_PORT),
});

export const DeviceNameSchema = z
  .string()
  .trim()
  .min(1, 'Device name cannot be empty')
  .max(32, 'Name must be 32 characters or fewer')
  .refine((v) => !/[\u0000-\u001F\u007F]/.test(v), 'Remove invalid control characters');

export const QrPayloadSchema = z.object({
  app: z.literal(APP_ID),
  ips: z.array(z.string().regex(IPV4_REGEX, 'Enter a valid local IPv4 address')).min(1),
  port: z.number().int().min(1024).max(65535),
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(48),
});
export type QrPayload = z.infer<typeof QrPayloadSchema>;

export function buildLocalDropAnnouncement(params: {
  id: string;
  name: string;
  type: DeviceType | LocalDropDeviceType;
  port?: number;
  reply?: boolean;
}): LocalDropAnnouncement {
  const wireType: LocalDropDeviceType =
    params.type === 'pc' || params.type === 'mobile'
      ? params.type
      : toLocalDropWireType(params.type);
  const base: LocalDropAnnouncement = {
    app: APP_ID,
    v: PROTOCOL_VERSION,
    id: params.id,
    name: params.name,
    type: wireType,
    port: params.port ?? HTTP_PORT,
  };
  return params.reply ? { ...base, reply: true } : base;
}

export function buildLocalDropQrPayload(params: {
  ips: string[];
  port?: number;
  id: string;
  name: string;
}): QrPayload {
  return {
    app: APP_ID,
    ips: params.ips.filter((ip) => IPV4_REGEX.test(ip.trim())),
    port: params.port ?? HTTP_PORT,
    id: params.id,
    name: params.name,
  };
}

export function parseLocalDropQrPayload(raw: string): QrPayload | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    const res = QrPayloadSchema.safeParse(parsed);
    return res.success ? res.data : null;
  } catch {
    return null;
  }
}

export function sanitizeFileName(raw: string): string {
  const stripped = raw.replace(/\\/g, '/').split('/').pop() ?? 'file';
  const cleaned = stripped
    .replace(/[\u0000-\u001F\u007F<>:"|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  return cleaned.length > 0 ? cleaned.slice(0, 200) : 'unnamed_file';
}

export function sanitizeRelativePath(raw: string): string {
  const parts = raw
    .replace(/\\/g, '/')
    .split('/')
    .map((seg) => seg.trim())
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
    .slice(0, 12)
    .map((seg) => sanitizeFileName(seg));
  return parts.join('/');
}

export function classifyFileCategory(name: string, mimeType = ''): FileCategory {
  const lowerMime = mimeType.toLowerCase();
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (lowerMime.startsWith('video/') || ['mp4', 'mov', 'mkv', 'webm', 'avi'].includes(ext)) {
    return 'video';
  }
  if (lowerMime.startsWith('image/') || ['jpg', 'jpeg', 'png', 'webp', 'heic', 'raw', 'dng'].includes(ext)) {
    return 'images';
  }
  if (
    lowerMime.includes('pdf') ||
    lowerMime.includes('document') ||
    lowerMime.includes('text/') ||
    ['pdf', 'doc', 'docx', 'txt', 'md', 'csv', 'xlsx', 'pptx', 'rtf'].includes(ext)
  ) {
    return 'documents';
  }
  return 'other';
}

export function formatBytes(bytes: number): { value: string; unit: string; full: string } {
  if (!Number.isFinite(bytes) || bytes <= 0) return { value: '0', unit: 'MB', full: '0 MB' };
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const k = 1024;
  const i = Math.max(0, Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(k))));
  const raw = bytes / Math.pow(k, i);
  const formatted = raw >= 100 ? raw.toFixed(0) : raw >= 10 ? raw.toFixed(1) : raw.toFixed(2);
  const clean = formatted.replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
  return { value: clean, unit: units[i], full: `${clean} ${units[i]}` };
}

export function formatSpeed(bytesPerSec: number): { value: string; unit: string; full: string } {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return { value: '0', unit: 'MB/s', full: '0 MB/s' };
  const mb = bytesPerSec / (1024 * 1024);
  if (mb >= 1) {
    const val = mb.toFixed(1).replace(/\.0$/, '');
    return { value: val, unit: 'MB/s', full: `${val} MB/s` };
  }
  const val = Math.round(bytesPerSec / 1024).toString();
  return { value: val, unit: 'KB/s', full: `${val} KB/s` };
}

export function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return 'Done';
  if (seconds < 60) return `${Math.ceil(seconds)}s left`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s left` : `${mins}m left`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m left`;
}

export function hasEnoughFreeSpace(requiredBytes: number, availableBytes: number): boolean {
  const safetyBuffer = 50 * 1024 * 1024;
  return availableBytes > requiredBytes + safetyBuffer;
}

export function chooseStreamBufferBytes(fileSizeBytes: number): number {
  if (fileSizeBytes >= 256 * 1024 * 1024) return MAX_STREAM_BUFFER_BYTES; // 4 MB
  if (fileSizeBytes >= 64 * 1024 * 1024) return 2 * 1024 * 1024; // 2 MB
  if (fileSizeBytes >= 4 * 1024 * 1024) return DEFAULT_STREAM_BUFFER_BYTES; // 1 MB
  return MIN_STREAM_BUFFER_BYTES; // 256 KB
}

export interface TransferBatches<T extends { size: number }> {
  largeFiles: T[];
  largeConcurrency: 1;
  smallFiles: T[];
  smallConcurrency: number;
}

export function buildTransferBatches<T extends { size: number }>(files: readonly T[]): TransferBatches<T> {
  const largeFiles: T[] = [];
  const smallFiles: T[] = [];
  for (const file of files) {
    if (file.size >= LARGE_FILE_THRESHOLD_BYTES) {
      largeFiles.push(file);
    } else {
      smallFiles.push(file);
    }
  }
  const smallConcurrency =
    smallFiles.length === 0
      ? 0
      : Math.min(
          smallFiles.length,
          Math.max(SMALL_FILE_CONCURRENCY_MIN, Math.min(SMALL_FILE_CONCURRENCY_MAX, smallFiles.length))
        );
  return {
    largeFiles,
    largeConcurrency: 1,
    smallFiles,
    smallConcurrency,
  };
}

export function createProgressThrottle(minIntervalMs = PROGRESS_MIN_INTERVAL_MS): (nowMs: number, force?: boolean) => boolean {
  let lastEmitMs = -Infinity;
  return (nowMs: number, force = false): boolean => {
    if (force || nowMs - lastEmitMs >= minIntervalMs) {
      lastEmitMs = nowMs;
      return true;
    }
    return false;
  };
}

const STREAM_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

export function isValidLanIpv4Address(ip: string): boolean {
  const trimmed = ip.trim();
  if (!IPV4_REGEX.test(trimmed)) return false;
  const first = Number(trimmed.split('.')[0]);
  return first > 0 && first < 224;
}

export function isValidStreamUrl(rawUrl: string): boolean {
  if (!rawUrl || /[\u0000-\u001F\u007F]/.test(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:') return false;
    if (!isValidLanIpv4Address(parsed.hostname)) return false;
    const port = parsed.port ? Number(parsed.port) : 80;
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return false;
    if (!parsed.pathname.startsWith('/stream/')) return false;
    return true;
  } catch {
    return false;
  }
}

export function inferMediaMimeType(fileName: string, providedMime = ''): string {
  const clean = providedMime.split(';')[0]?.trim().toLowerCase() ?? '';
  if (clean.startsWith('video/') || clean.startsWith('audio/')) {
    return clean;
  }
  const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    mp4: 'video/mp4',
    m4v: 'video/mp4',
    mov: 'video/quicktime',
    mkv: 'video/x-matroska',
    webm: 'video/webm',
    avi: 'video/x-msvideo',
    ts: 'video/mp2t',
    wmv: 'video/x-ms-wmv',
    flv: 'video/x-flv',
    '3gp': 'video/3gpp',
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    flac: 'audio/flac',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    opus: 'audio/opus',
    wma: 'audio/x-ms-wma',
  };
  return map[ext] ?? 'application/octet-stream';
}

export function isSupportedStreamMedia(fileName: string, mime = ''): boolean {
  const resolved = inferMediaMimeType(fileName, mime);
  return resolved.startsWith('video/') || resolved.startsWith('audio/');
}

export const StreamRequestSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(48),
  streamId: z.string().regex(STREAM_ID_REGEX, 'Invalid stream ID'),
  fileName: z.string().trim().min(1).max(255),
  size: z.number().int().nonnegative(),
  mime: z.string().trim().min(1).max(128).refine(
    (v) => v.toLowerCase().startsWith('video/') || v.toLowerCase().startsWith('audio/'),
    'Only video or audio streams are supported'
  ),
  url: z.string().min(1).max(2048).refine(isValidStreamUrl, 'Invalid stream URL'),
});
export type StreamRequestPayload = z.infer<typeof StreamRequestSchema>;

export const StreamStopSchema = z.object({
  streamId: z.string().regex(STREAM_ID_REGEX, 'Invalid stream ID'),
});
export type StreamStopPayload = z.infer<typeof StreamStopSchema>;

export function buildStreamUrl(params: {
  ip: string;
  port: number;
  streamId: string;
  fileName: string;
  key: string;
}): string {
  const safeName = sanitizeFileName(params.fileName);
  const encodedName = encodeURIComponent(safeName);
  const encodedKey = encodeURIComponent(params.key);
  return `http://${params.ip}:${params.port}/stream/${params.streamId}/${encodedName}?key=${encodedKey}`;
}

export function buildM3uPlaylist(fileName: string, url: string): string {
  const safeTitle = sanitizeFileName(fileName).replace(/[\r\n]/g, ' ');
  const safeUrl = url.replace(/[\r\n]/g, '');
  return `#EXTM3U\n#EXTINF:-1,${safeTitle}\n${safeUrl}\n`;
}

export type ParsedByteRange =
  | { kind: 'full'; start: number; end: number }
  | { kind: 'partial'; start: number; end: number }
  | { kind: 'invalid' };

export function parseHttpByteRange(
  rangeHeader: string | null | undefined,
  totalSize: number
): ParsedByteRange {
  if (!rangeHeader || rangeHeader.trim().length === 0) {
    return { kind: 'full', start: 0, end: Math.max(-1, totalSize - 1) };
  }
  const trimmed = rangeHeader.trim();
  if (!/^bytes=/i.test(trimmed)) return { kind: 'invalid' };
  const spec = trimmed.slice(6).trim();
  if (!spec || spec.includes(',') || !spec.includes('-')) return { kind: 'invalid' };
  if (totalSize <= 0) return { kind: 'invalid' };

  const dashIdx = spec.indexOf('-');
  const startStr = spec.slice(0, dashIdx).trim();
  const endStr = spec.slice(dashIdx + 1).trim();

  if (startStr === '') {
    const suffix = Number(endStr);
    if (!/^\d+$/.test(endStr) || !Number.isSafeInteger(suffix) || suffix <= 0) {
      return { kind: 'invalid' };
    }
    const start = Math.max(0, totalSize - suffix);
    return { kind: 'partial', start, end: totalSize - 1 };
  }

  if (!/^\d+$/.test(startStr)) return { kind: 'invalid' };
  const start = Number(startStr);
  if (!Number.isSafeInteger(start) || start < 0 || start >= totalSize) {
    return { kind: 'invalid' };
  }

  if (endStr === '') {
    return { kind: 'partial', start, end: totalSize - 1 };
  }

  if (!/^\d+$/.test(endStr)) return { kind: 'invalid' };
  const rawEnd = Number(endStr);
  if (!Number.isSafeInteger(rawEnd) || rawEnd < start) {
    return { kind: 'invalid' };
  }
  return { kind: 'partial', start, end: Math.min(rawEnd, totalSize - 1) };
}

