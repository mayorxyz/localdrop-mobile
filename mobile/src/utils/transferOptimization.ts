import {
  FileDescriptor,
  FolderDescriptor,
  groupTransferFilesIntoRows,
  PROGRESS_MIN_INTERVAL_MS,
  SpeedSample,
  TransferRecord,
  TransferStatus,
} from '../shared/protocol';

let uniqueIdSeq = 0;

/**
 * Generates collision-free IDs even when called hundreds of times inside the same millisecond.
 */
export function nextUniqueId(prefix = 'id'): string {
  uniqueIdSeq = (uniqueIdSeq + 1) % 1_000_000_000;
  const rand = Math.random().toString(36).slice(2, 7);
  return `${prefix}_${Date.now()}_${uniqueIdSeq}_${rand}`;
}

export interface ProgressEventInput {
  sessionId: string;
  fileId: string;
  status: TransferStatus;
  transferredBytes: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  errorMessage?: string;
  savedPath?: string;
  savedUri?: string;
  sha256?: string;
}

export interface CompletedFileMeta {
  savedPath?: string;
  savedUri?: string;
  sha256?: boolean;
  errorMessage?: string;
}

export interface TransferProgressStateSlice {
  transfers: TransferRecord[];
  fileProgressBySession: Record<string, Record<string, number>>;
  fileStatusBySession: Record<string, Record<string, TransferStatus>>;
}

export function sanitizeFiniteNonNegative(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

export function sanitizeSpeedSamples(samples: readonly SpeedSample[] | undefined | null): SpeedSample[] {
  if (!Array.isArray(samples) || samples.length === 0) {
    return [{ label: '0s', mbps: 0 }];
  }
  return samples.map((s) => ({
    label: typeof s?.label === 'string' && s.label.length > 0 ? s.label : '0s',
    mbps: sanitizeFiniteNonNegative(s?.mbps, 0),
  }));
}

export function sanitizeTransferRecord(record: TransferRecord): TransferRecord {
  const safeFiles: FileDescriptor[] = Array.isArray(record.files)
    ? record.files.filter(
        (f): f is FileDescriptor =>
          Boolean(f) && typeof f.id === 'string' && typeof f.name === 'string'
      )
    : [];
  const totalBytes = sanitizeFiniteNonNegative(record.totalBytes, 0);
  const transferredBytes = Math.min(
    totalBytes > 0 ? totalBytes : Number.MAX_SAFE_INTEGER,
    sanitizeFiniteNonNegative(record.transferredBytes, 0)
  );
  const speedBytesPerSec = sanitizeFiniteNonNegative(record.speedBytesPerSec, 0);
  const etaSeconds =
    record.etaSeconds !== null &&
    record.etaSeconds !== undefined &&
    Number.isFinite(record.etaSeconds) &&
    record.etaSeconds >= 0
      ? record.etaSeconds
      : null;

  return {
    ...record,
    id: record.id || nextUniqueId('tr'),
    sessionId: record.sessionId || nextUniqueId('sess'),
    peer: {
      ...(record.peer ?? {}),
      id: record.peer?.id || 'unknown-peer',
      name:
        typeof record.peer?.name === 'string' && record.peer.name.trim().length > 0
          ? record.peer.name
          : 'Unknown device',
      type: record.peer?.type || 'phone',
      port: typeof record.peer?.port === 'number' && Number.isFinite(record.peer.port) ? record.peer.port : 45455,
      version: typeof record.peer?.version === 'number' && Number.isFinite(record.peer.version) ? record.peer.version : 1,
      ip: typeof record.peer?.ip === 'string' && record.peer.ip.length > 0 ? record.peer.ip : '0.0.0.0',
      online: Boolean(record.peer?.online),
      trusted: Boolean(record.peer?.trusted),
      lastSeenMs: sanitizeFiniteNonNegative(record.peer?.lastSeenMs, 0),
    },
    files: safeFiles,
    completedFileCount: sanitizeFiniteNonNegative(record.completedFileCount, 0),
    totalBytes,
    transferredBytes,
    speedBytesPerSec,
    etaSeconds,
    speedHistory: sanitizeSpeedSamples(record.speedHistory),
  };
}

/**
 * Applies a batch of native progress events in a single pass while preserving exact object
 * references (`===`) for every TransferRecord whose session/files were not part of the batch.
 */
export function applyProgressBatchToTransfers(
  state: TransferProgressStateSlice,
  events: readonly ProgressEventInput[],
  timeLabel: string
): {
  nextTransfers: TransferRecord[];
  nextFileProgressBySession: Record<string, Record<string, number>>;
  nextFileStatusBySession: Record<string, Record<string, TransferStatus>>;
  earlyMetaBySession: Map<string, Map<string, CompletedFileMeta>>;
  statusChanged: boolean;
  transfersChanged: boolean;
} {
  const nextProgressBySession = { ...state.fileProgressBySession };
  const nextStatusBySession = { ...state.fileStatusBySession };
  const touchedSessionIds = new Set<string>();
  const latestEventBySessionFile = new Map<string, ProgressEventInput>();
  const latestEventBySession = new Map<string, ProgressEventInput>();

  for (const event of events) {
    if (!event?.sessionId || !event?.fileId) continue;
    touchedSessionIds.add(event.sessionId);

    const prevSessionProgress = nextProgressBySession[event.sessionId];
    if (
      !prevSessionProgress ||
      prevSessionProgress === state.fileProgressBySession[event.sessionId]
    ) {
      nextProgressBySession[event.sessionId] = prevSessionProgress
        ? { ...prevSessionProgress }
        : {};
    }
    nextProgressBySession[event.sessionId][event.fileId] = sanitizeFiniteNonNegative(
      event.transferredBytes,
      0
    );

    const prevSessionStatus = nextStatusBySession[event.sessionId];
    if (
      !prevSessionStatus ||
      prevSessionStatus === state.fileStatusBySession[event.sessionId]
    ) {
      nextStatusBySession[event.sessionId] = prevSessionStatus
        ? { ...prevSessionStatus }
        : {};
    }
    nextStatusBySession[event.sessionId][event.fileId] = event.status;

    latestEventBySessionFile.set(`${event.sessionId}::${event.fileId}`, event);
    latestEventBySession.set(event.sessionId, event);
  }

  const matchedSessionIds = new Set<string>();
  const earlyMetaBySession = new Map<string, Map<string, CompletedFileMeta>>();
  let statusChanged = false;
  let transfersChanged = false;

  const nextTransfers = state.transfers.map((current) => {
    if (!touchedSessionIds.has(current.sessionId)) {
      return current;
    }

    const rowFiles = Array.isArray(current.files) ? current.files : [];
    let matchedEvent: ProgressEventInput | undefined;
    for (const f of rowFiles) {
      const candidate = latestEventBySessionFile.get(`${current.sessionId}::${f.id}`);
      if (candidate) {
        matchedEvent = candidate;
      }
    }
    if (!matchedEvent) {
      return current;
    }

    matchedSessionIds.add(current.sessionId);

    // Preserve terminal cancelled states unless completion arrived afterward.
    if (current.status === 'cancelled' && matchedEvent.status !== 'completed') {
      return current;
    }

    const sessionProgress = nextProgressBySession[current.sessionId] ?? {};
    const sessionStatuses = nextStatusBySession[current.sessionId] ?? {};

    const rowStatuses = rowFiles
      .map((f) => sessionStatuses[f.id])
      .filter((s): s is TransferStatus => Boolean(s));
    const rowTransferred = rowFiles.reduce(
      (sum, f) => sum + sanitizeFiniteNonNegative(sessionProgress[f.id], 0),
      0
    );

    const expectedFiles = Math.max(1, rowFiles.length);
    const completedCount = rowStatuses.filter((s) => s === 'completed').length;
    const anyFailed = rowStatuses.includes('failed');
    const anyCancelled = rowStatuses.includes('cancelled');
    const anyPaused = rowStatuses.includes('paused');
    const anyActive = rowStatuses.some(
      (s) => s === 'sending' || s === 'receiving' || s === 'queued'
    );
    const allCompleted = completedCount >= expectedFiles;
    const overallStatus: TransferStatus = allCompleted
      ? 'completed'
      : anyFailed
      ? 'failed'
      : anyCancelled && !anyActive
      ? 'cancelled'
      : anyPaused
      ? 'paused'
      : matchedEvent.status === 'completed' || matchedEvent.status === 'paused'
      ? current.status === 'queued'
        ? current.direction === 'sent'
          ? 'sending'
          : 'receiving'
        : current.status
      : matchedEvent.status;

    if (overallStatus !== current.status) {
      statusChanged = true;
    }

    const isNowPaused = overallStatus === 'paused';
    const isNowActive = overallStatus === 'sending' || overallStatus === 'receiving';
    const safeSpeed =
      overallStatus === 'completed' || isNowPaused
        ? 0
        : sanitizeFiniteNonNegative(matchedEvent.speedBytesPerSec, 0);
    const rawMbps = safeSpeed / (1024 * 1024);
    const mbps = Number.isFinite(rawMbps) ? Number(rawMbps.toFixed(1)) : 0;
    const totalBytes = sanitizeFiniteNonNegative(current.totalBytes, 0);
    const clampedTransferred = Math.min(totalBytes, rowTransferred);
    const nextEta =
      overallStatus === 'completed'
        ? 0
        : isNowPaused
        ? null
        : matchedEvent.etaSeconds !== null &&
          matchedEvent.etaSeconds !== undefined &&
          Number.isFinite(matchedEvent.etaSeconds)
        ? Math.max(0, matchedEvent.etaSeconds)
        : null;

    const prevHistory = Array.isArray(current.speedHistory) ? current.speedHistory : [];
    const lastSample = prevHistory[prevHistory.length - 1];
    const nextSpeedHistory =
      lastSample && lastSample.mbps === mbps && overallStatus !== 'completed'
        ? prevHistory
        : [...prevHistory.slice(-11), { label: timeLabel, mbps }];

    transfersChanged = true;
    return {
      ...current,
      status: overallStatus,
      completedFileCount: completedCount,
      transferredBytes: clampedTransferred,
      speedBytesPerSec: safeSpeed,
      etaSeconds: nextEta,
      disconnectedAtMs: isNowPaused
        ? current.disconnectedAtMs ?? Date.now()
        : isNowActive || overallStatus === 'completed'
        ? undefined
        : current.disconnectedAtMs,
      errorMessage: isNowPaused
        ? matchedEvent.errorMessage ?? 'Waiting for connection'
        : isNowActive || overallStatus === 'completed'
        ? undefined
        : matchedEvent.errorMessage ?? current.errorMessage,
      savedPath: matchedEvent.savedPath ?? current.savedPath,
      savedUri: matchedEvent.savedUri ?? current.savedUri,
      verifiedSha256: matchedEvent.sha256 ? true : current.verifiedSha256,
      speedHistory: nextSpeedHistory,
    };
  });

  for (const event of latestEventBySessionFile.values()) {
    if (matchedSessionIds.has(event.sessionId)) continue;
    if (event.savedPath || event.savedUri || event.sha256 || event.errorMessage) {
      const metaMap = earlyMetaBySession.get(event.sessionId) ?? new Map<string, CompletedFileMeta>();
      metaMap.set(event.fileId, {
        savedPath: event.savedPath,
        savedUri: event.savedUri,
        sha256: Boolean(event.sha256),
        errorMessage: event.errorMessage,
      });
      earlyMetaBySession.set(event.sessionId, metaMap);
    }
  }

  return {
    nextTransfers: transfersChanged ? nextTransfers : state.transfers,
    nextFileProgressBySession: nextProgressBySession,
    nextFileStatusBySession: nextStatusBySession,
    earlyMetaBySession,
    statusChanged,
    transfersChanged,
  };
}

export interface BatchedProgressController {
  push: (event: ProgressEventInput) => void;
  flushNow: () => void;
  dispose: () => void;
  pendingCount: () => number;
}

export function createBatchedProgressController(options: {
  minIntervalMs?: number;
  onFlush: (batch: ProgressEventInput[]) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
}): BatchedProgressController {
  const minIntervalMs = options.minIntervalMs ?? PROGRESS_MIN_INTERVAL_MS;
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle));

  const queue = new Map<string, ProgressEventInput>();
  let lastFlushAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flushNow = () => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
    if (queue.size === 0) return;
    const batch = Array.from(queue.values());
    queue.clear();
    lastFlushAt = now();
    options.onFlush(batch);
  };

  const push = (event: ProgressEventInput) => {
    const key = `${event.sessionId}::${event.fileId}`;
    queue.set(key, event);

    const elapsed = now() - lastFlushAt;
    if (elapsed >= minIntervalMs) {
      flushNow();
      return;
    }
    if (timer === null) {
      const waitMs = Math.max(1, minIntervalMs - elapsed);
      timer = setTimer(() => {
        timer = null;
        flushNow();
      }, waitMs);
    }
  };

  const dispose = () => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
    queue.clear();
  };

  return {
    push,
    flushNow,
    dispose,
    pendingCount: () => queue.size,
  };
}

/**
 * Splits a selected file list into <= MAX_FILES_PER_REQUEST protocol chunks and produces
 * per-batch TransferRowGroups so each chunk maps cleanly to one v1 `/request` session.
 */
export function buildChunkedSendPlan(
  files: readonly FileDescriptor[],
  folders: readonly FolderDescriptor[],
  chunkSize = 500
): Array<{ files: FileDescriptor[]; rows: ReturnType<typeof groupTransferFilesIntoRows<FileDescriptor>> }> {
  const safeSize = Number.isFinite(chunkSize) && chunkSize >= 1 ? Math.floor(chunkSize) : 500;
  if (files.length === 0) return [];
  const plan: Array<{
    files: FileDescriptor[];
    rows: ReturnType<typeof groupTransferFilesIntoRows<FileDescriptor>>;
  }> = [];
  for (let i = 0; i < files.length; i += safeSize) {
    const slice = files.slice(i, i + safeSize);
    plan.push({
      files: slice,
      rows: groupTransferFilesIntoRows(slice, folders),
    });
  }
  return plan;
}

export interface NativeTransferFileStateSnapshot {
  status: TransferStatus;
  transferredBytes: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  savedPath?: string | null;
  savedUri?: string | null;
  sha256?: string | null;
  errorMessage?: string | null;
}

export interface NativeTransferSnapshotInput {
  sessionId: string;
  token?: string | null;
  direction: 'sent' | 'received';
  peer: {
    id: string;
    name: string;
    type: 'phone' | 'tablet' | 'desktop' | 'laptop';
    ip: string;
    port: number;
  };
  files: Array<{
    id: string;
    name: string;
    size: number;
    mimeType: string;
    category: 'video' | 'images' | 'documents' | 'other';
    kind?: 'file' | 'text' | null;
    folderId?: string | null;
    relativePath?: string | null;
  }>;
  folders?: FolderDescriptor[];
  fileStates: Record<string, NativeTransferFileStateSnapshot>;
  startedAtMs: number;
}

function deriveOverallStatusFromFileStates(
  files: readonly FileDescriptor[],
  sessionStatuses: Record<string, TransferStatus>,
  fallbackStatus: TransferStatus
): { status: TransferStatus; completedCount: number } {
  const expectedFiles = Math.max(1, files.length);
  const statuses = files.map((f) => sessionStatuses[f.id] ?? fallbackStatus);
  const completedCount = statuses.filter((s) => s === 'completed').length;
  const anyFailed = statuses.includes('failed');
  const anyCancelled = statuses.includes('cancelled');
  const anyPaused = statuses.includes('paused');
  const anySending = statuses.includes('sending');
  const anyReceiving = statuses.includes('receiving');
  const anyQueued = statuses.includes('queued');
  const anyActive = anySending || anyReceiving || anyQueued;

  const status: TransferStatus =
    completedCount >= expectedFiles
      ? 'completed'
      : anyFailed
      ? 'failed'
      : anyCancelled && !anyActive
      ? 'cancelled'
      : anyPaused
      ? 'paused'
      : anySending
      ? 'sending'
      : anyReceiving
      ? 'receiving'
      : fallbackStatus;

  return { status, completedCount };
}

/**
 * Hydrates or reconciles `transfers` from Kotlin native session snapshots without
 * restarting any native jobs or duplicating already-present session rows.
 */
export function mergeNativeTransfersSnapshot(
  state: TransferProgressStateSlice,
  snapshots: readonly NativeTransferSnapshotInput[],
  timeLabel: string
): {
  nextTransfers: TransferRecord[];
  nextFileProgressBySession: Record<string, Record<string, number>>;
  nextFileStatusBySession: Record<string, Record<string, TransferStatus>>;
  changed: boolean;
} {
  if (!Array.isArray(snapshots) || snapshots.length === 0) {
    return {
      nextTransfers: state.transfers,
      nextFileProgressBySession: state.fileProgressBySession,
      nextFileStatusBySession: state.fileStatusBySession,
      changed: false,
    };
  }

  let nextProgressBySession = state.fileProgressBySession;
  let nextStatusBySession = state.fileStatusBySession;
  let sessionMapsChanged = false;

  const snapshotBySessionId = new Map<string, NativeTransferSnapshotInput>();

  for (const snap of snapshots) {
    if (!snap?.sessionId || !Array.isArray(snap.files) || snap.files.length === 0) continue;
    const nonTextFiles = snap.files.filter(
      (f: NativeTransferSnapshotInput['files'][number]) => Boolean(f) && f.kind !== 'text'
    );
    if (nonTextFiles.length === 0) continue;

    snapshotBySessionId.set(snap.sessionId, snap);

    const prevProg = nextProgressBySession[snap.sessionId] ?? {};
    const prevStat = nextStatusBySession[snap.sessionId] ?? {};
    let sessProgCopy: Record<string, number> | null = null;
    let sessStatCopy: Record<string, TransferStatus> | null = null;

    for (const file of nonTextFiles) {
      const fState = snap.fileStates?.[file.id];
      if (!fState) continue;

      const prevBytes = sanitizeFiniteNonNegative(prevProg[file.id], 0);
      const snapBytes = sanitizeFiniteNonNegative(fState.transferredBytes, 0);
      const targetBytes =
        fState.status === 'completed'
          ? Math.max(snapBytes, sanitizeFiniteNonNegative(file.size, snapBytes))
          : Math.max(prevBytes, snapBytes);

      if (prevProg[file.id] !== targetBytes) {
        if (!sessProgCopy) sessProgCopy = { ...prevProg };
        sessProgCopy[file.id] = targetBytes;
      }

      const prevStatus = prevStat[file.id];
      const nextStatus =
        prevStatus === 'completed' && fState.status !== 'completed'
          ? 'completed'
          : prevStatus === 'cancelled' && fState.status !== 'completed'
          ? 'cancelled'
          : fState.status;

      if (prevStatus !== nextStatus) {
        if (!sessStatCopy) sessStatCopy = { ...prevStat };
        sessStatCopy[file.id] = nextStatus;
      }
    }

    if (sessProgCopy) {
      if (nextProgressBySession === state.fileProgressBySession) {
        nextProgressBySession = { ...state.fileProgressBySession };
      }
      nextProgressBySession[snap.sessionId] = sessProgCopy;
      sessionMapsChanged = true;
    }

    if (sessStatCopy) {
      if (nextStatusBySession === state.fileStatusBySession) {
        nextStatusBySession = { ...state.fileStatusBySession };
      }
      nextStatusBySession[snap.sessionId] = sessStatCopy;
      sessionMapsChanged = true;
    }
  }

  if (snapshotBySessionId.size === 0) {
    return {
      nextTransfers: state.transfers,
      nextFileProgressBySession: state.fileProgressBySession,
      nextFileStatusBySession: state.fileStatusBySession,
      changed: false,
    };
  }

  let rowsChanged = false;
  const existingSessionIds = new Set<string>();
  const seenRowIds = new Set<string>();

  const updatedExisting = state.transfers.map((row) => {
    seenRowIds.add(row.id);
    if (row.sessionId) {
      existingSessionIds.add(row.sessionId);
    }
    const snap = snapshotBySessionId.get(row.sessionId);
    if (!snap) return row;

    const sessionProgress = nextProgressBySession[row.sessionId] ?? {};
    const sessionStatuses = nextStatusBySession[row.sessionId] ?? {};
    const rowFiles = Array.isArray(row.files) ? row.files : [];
    const fallbackStatus: TransferStatus = snap.direction === 'sent' ? 'sending' : 'receiving';
    const { status: nextStatus, completedCount } = deriveOverallStatusFromFileStates(
      rowFiles,
      sessionStatuses,
      fallbackStatus
    );
    const totalBytes = sanitizeFiniteNonNegative(row.totalBytes, 0);
    const rowTransferred = Math.min(
      totalBytes > 0 ? totalBytes : Number.MAX_SAFE_INTEGER,
      rowFiles.reduce((sum, f) => sum + sanitizeFiniteNonNegative(sessionProgress[f.id], 0), 0)
    );

    const activeState = rowFiles
      .map((f) => snap.fileStates?.[f.id])
      .find((s) => s && (s.status === 'sending' || s.status === 'receiving'));
    const firstCompletedMeta = rowFiles
      .map((f) => snap.fileStates?.[f.id])
      .find((s) => s && (s.savedPath || s.savedUri || s.sha256 || s.errorMessage));

    const nextSpeed =
      nextStatus === 'completed' || nextStatus === 'paused' || nextStatus === 'cancelled' || nextStatus === 'failed'
        ? 0
        : sanitizeFiniteNonNegative(activeState?.speedBytesPerSec ?? row.speedBytesPerSec, 0);
    const nextEta =
      nextStatus === 'completed'
        ? 0
        : nextStatus === 'sending' || nextStatus === 'receiving'
        ? activeState?.etaSeconds ?? row.etaSeconds ?? null
        : null;
    const nextToken = row.token ?? snap.token ?? undefined;
    const nextSavedPath = row.savedPath ?? firstCompletedMeta?.savedPath ?? undefined;
    const nextSavedUri = row.savedUri ?? firstCompletedMeta?.savedUri ?? undefined;
    const nextSha = row.verifiedSha256 || Boolean(firstCompletedMeta?.sha256);
    const nextErr =
      nextStatus === 'sending' || nextStatus === 'receiving' || nextStatus === 'completed'
        ? undefined
        : row.errorMessage ?? firstCompletedMeta?.errorMessage ?? undefined;

    const unchanged =
      row.status === nextStatus &&
      row.completedFileCount === completedCount &&
      row.transferredBytes === rowTransferred &&
      row.speedBytesPerSec === nextSpeed &&
      row.etaSeconds === nextEta &&
      row.token === nextToken &&
      row.savedPath === nextSavedPath &&
      row.savedUri === nextSavedUri &&
      row.verifiedSha256 === nextSha &&
      row.errorMessage === nextErr;

    if (unchanged) return row;

    rowsChanged = true;
    const mbpsRaw = nextSpeed / (1024 * 1024);
    const mbps = Number.isFinite(mbpsRaw) ? Number(mbpsRaw.toFixed(1)) : 0;
    const prevHistory = Array.isArray(row.speedHistory) ? row.speedHistory : [];
    const lastSample = prevHistory[prevHistory.length - 1];
    const nextHistory =
      lastSample && lastSample.mbps === mbps
        ? prevHistory
        : [...prevHistory.slice(-11), { label: timeLabel, mbps }];

    return sanitizeTransferRecord({
      ...row,
      token: nextToken,
      status: nextStatus,
      completedFileCount: completedCount,
      transferredBytes: rowTransferred,
      speedBytesPerSec: nextSpeed,
      etaSeconds: nextEta,
      savedPath: nextSavedPath,
      savedUri: nextSavedUri,
      verifiedSha256: nextSha,
      errorMessage: nextErr,
      speedHistory: nextHistory,
    });
  });

  const restoredRows: TransferRecord[] = [];
  for (const snap of snapshotBySessionId.values()) {
    if (existingSessionIds.has(snap.sessionId)) continue;

    const nonTextFiles: FileDescriptor[] = snap.files
      .filter((f) => f && f.kind !== 'text')
      .map((f) => ({
        id: f.id,
        name: f.name,
        size: sanitizeFiniteNonNegative(f.size, 0),
        mimeType: f.mimeType || 'application/octet-stream',
        category: f.category || 'other',
        kind: f.kind ?? undefined,
        folderId: f.folderId ?? undefined,
        relativePath: f.relativePath ?? undefined,
      }));
    if (nonTextFiles.length === 0) continue;

    const rowGroups = groupTransferFilesIntoRows(nonTextFiles, snap.folders);
    const sessionProgress = nextProgressBySession[snap.sessionId] ?? {};
    const sessionStatuses = nextStatusBySession[snap.sessionId] ?? {};
    const fallbackStatus: TransferStatus = snap.direction === 'sent' ? 'sending' : 'receiving';

    const snapDate = Number.isFinite(snap.startedAtMs) && snap.startedAtMs > 0
      ? new Date(snap.startedAtMs)
      : null;
    const rowTimeLabel =
      snapDate && !Number.isNaN(snapDate.getTime())
        ? `${String(snapDate.getHours()).padStart(2, '0')}:${String(snapDate.getMinutes()).padStart(2, '0')}`
        : timeLabel;

    rowGroups.forEach((group, idx) => {
      const deterministicId = `native-${snap.sessionId}-${group.key || idx}`;
      if (seenRowIds.has(deterministicId)) return;
      seenRowIds.add(deterministicId);

      const { status, completedCount } = deriveOverallStatusFromFileStates(
        group.files,
        sessionStatuses,
        fallbackStatus
      );
      const totalBytes = sanitizeFiniteNonNegative(group.totalBytes, 0);
      const transferredBytes = Math.min(
        totalBytes > 0 ? totalBytes : Number.MAX_SAFE_INTEGER,
        group.files.reduce(
          (sum, f) => sum + sanitizeFiniteNonNegative(sessionProgress[f.id], 0),
          0
        )
      );
      const activeFileState = group.files
        .map((f) => snap.fileStates?.[f.id])
        .find((s) => s && (s.status === 'sending' || s.status === 'receiving'));
      const metaFileState = group.files
        .map((f) => snap.fileStates?.[f.id])
        .find((s) => s && (s.savedPath || s.savedUri || s.sha256 || s.errorMessage));

      const speed =
        status === 'sending' || status === 'receiving'
          ? sanitizeFiniteNonNegative(activeFileState?.speedBytesPerSec, 0)
          : 0;
      const eta =
        status === 'completed'
          ? 0
          : status === 'sending' || status === 'receiving'
          ? activeFileState?.etaSeconds ?? null
          : null;
      const mbps = Number.isFinite(speed / (1024 * 1024))
        ? Number((speed / (1024 * 1024)).toFixed(1))
        : 0;

      restoredRows.push(
        sanitizeTransferRecord({
          id: deterministicId,
          sessionId: snap.sessionId,
          fileId: group.kind === 'file' ? group.files[0]?.id : undefined,
          token: snap.token || undefined,
          direction: snap.direction,
          status,
          peer: {
            id: snap.peer?.id || 'unknown-peer',
            name: snap.peer?.name || 'Nearby device',
            type: snap.peer?.type || 'phone',
            ip: snap.peer?.ip || '0.0.0.0',
            port: snap.peer?.port || 45455,
            version: 1,
            online: true,
            trusted: false,
            lastSeenMs: snap.startedAtMs || Date.now(),
          },
          files: group.files,
          folder: group.folder,
          completedFileCount: completedCount,
          totalBytes,
          transferredBytes,
          speedBytesPerSec: speed,
          etaSeconds: eta,
          dateGroup: 'Session',
          timestampLabel: rowTimeLabel,
          speedHistory: [{ label: rowTimeLabel, mbps }],
          resumable: true,
          savedPath: metaFileState?.savedPath ?? undefined,
          savedUri: metaFileState?.savedUri ?? undefined,
          verifiedSha256: Boolean(metaFileState?.sha256),
          errorMessage:
            status === 'sending' || status === 'receiving' || status === 'completed'
              ? undefined
              : metaFileState?.errorMessage ?? undefined,
        })
      );
      rowsChanged = true;
    });
  }

  if (!rowsChanged && !sessionMapsChanged) {
    return {
      nextTransfers: state.transfers,
      nextFileProgressBySession: state.fileProgressBySession,
      nextFileStatusBySession: state.fileStatusBySession,
      changed: false,
    };
  }

  const nextTransfers =
    restoredRows.length > 0 ? [...restoredRows, ...updatedExisting] : updatedExisting;

  return {
    nextTransfers,
    nextFileProgressBySession: nextProgressBySession,
    nextFileStatusBySession: nextStatusBySession,
    changed: true,
  };
}
