import React from 'react';
import {
  AlertCircle,
  Check,
  File as FileIcon,
  FileText,
  Film,
  Folder,
  Image as ImageIcon,
  Pause,
  Play,
  RotateCcw,
  X,
} from 'lucide-react';
import {
  FileCategory,
  formatBytes,
  formatEta,
  formatSpeed,
  TransferRecord,
} from '../shared/protocol';
import { SpeedWaveChart } from './SpeedWaveChart';

interface TransferCardProps {
  transfer: TransferRecord;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
}

function getCategoryIcon(category: FileCategory) {
  switch (category) {
    case 'video':
      return Film;
    case 'images':
      return ImageIcon;
    case 'documents':
      return FileText;
    default:
      return FileIcon;
  }
}

export const TransferCard: React.FC<TransferCardProps> = ({
  transfer,
  onPause,
  onResume,
  onCancel,
  onRetry,
}) => {
  const isQueued = transfer.status === 'queued';
  const isActive = transfer.status === 'sending' || transfer.status === 'receiving';
  const isPaused = transfer.status === 'paused';
  const isFailed = transfer.status === 'failed';
  const isCompleted = transfer.status === 'completed';
  const isCancelled = transfer.status === 'cancelled';

  const progressPct =
    transfer.totalBytes > 0
      ? Math.min(100, Math.round((transfer.transferredBytes / transfer.totalBytes) * 100))
      : isCompleted
      ? 100
      : 0;

  const doneText = formatBytes(transfer.transferredBytes).full;
  const totalText = formatBytes(transfer.totalBytes).full;
  const speedText = formatSpeed(transfer.speedBytesPerSec).full;
  const directionLabel = transfer.direction === 'sent' ? 'Sent' : 'Received';

  const stateLabel =
    transfer.status === 'queued'
      ? 'Queued'
      : transfer.status === 'sending'
      ? 'Sending'
      : transfer.status === 'receiving'
      ? 'Receiving'
      : transfer.status === 'paused'
      ? 'Waiting for connection'
      : transfer.status === 'failed'
      ? 'Failed'
      : transfer.status === 'cancelled'
      ? 'Cancelled'
      : 'Completed';

  const folder = transfer.folder;
  const isSingleFile = !folder && transfer.files.length === 1;
  const rowTitle = folder
    ? folder.name
    : isSingleFile
    ? transfer.files[0].name
    : `${transfer.files.length} files`;
  const fileCountLabel = folder
    ? `${folder.fileCount} ${folder.fileCount === 1 ? 'file' : 'files'}`
    : isSingleFile
    ? undefined
    : `${transfer.files.length} files`;
  const ItemIcon = folder ? Folder : getCategoryIcon(transfer.files[0].category);

  return (
    <article
      aria-label={`${directionLabel} ${rowTitle} with ${transfer.peer.name}, ${stateLabel}, ${progressPct} percent`}
      className={`w-full rounded-[24px] bg-[#FFFFFF] p-4 border ${
        isFailed ? 'border-[#A8382D]/45' : 'border-[#3A3A36]/14'
      }`}
    >
      {/* Top metadata: direction, status, other device, percentage */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-10 h-10 rounded-full bg-[#EAEAE3] flex items-center justify-center shrink-0 mt-0.5 text-[#161616]">
            <ItemIcon className="w-5 h-5" strokeWidth={1.5} />
          </div>
          <div className="min-w-0">
            <h3 className="text-[16px] font-medium text-[#161616] truncate leading-snug">
              {rowTitle}
            </h3>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12px] text-[#5E5F5A]">
              <span className="font-medium text-[#161616]">
                {isActive || isQueued ? (transfer.direction === 'sent' ? 'Sending' : 'Receiving') : directionLabel}
              </span>
              <span aria-hidden="true">·</span>
              <span className="truncate">{transfer.peer.name}</span>
              <span aria-hidden="true">·</span>
              <span className={isFailed ? 'text-[#A8382D] font-medium' : 'text-[#5E5F5A]'}>
                {stateLabel}
              </span>
              {isCompleted && transfer.verifiedSha256 && (
                <Check className="w-3 h-3 inline-block text-[#5E5F5A]" strokeWidth={1.75} />
              )}
            </div>
            <p className="mt-0.5 text-[12px] text-[#5E5F5A] tabular-nums">
              {totalText}
              {fileCountLabel ? ` · ${fileCountLabel}` : ''}
              {` · ${transfer.timestampLabel}`}
            </p>
          </div>
        </div>

        <span
          className={`text-[17px] font-light tabular-nums shrink-0 leading-tight ${
            isFailed ? 'text-[#A8382D]' : 'text-[#161616]'
          }`}
        >
          {progressPct}
          <span className="text-[11px] text-[#5E5F5A] ml-0.5">%</span>
        </span>
      </div>

      {/* Error message when failed or cancelled */}
      {(isFailed || isCancelled) && transfer.errorMessage && (
        <div
          role="alert"
          className={`mt-3 flex items-start gap-2 rounded-[16px] px-3 py-2.5 text-[12px] leading-snug ${
            isFailed ? 'bg-[#A8382D]/8 text-[#A8382D]' : 'bg-[#EAEAE3] text-[#5E5F5A]'
          }`}
        >
          {isFailed && <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />}
          <span>{transfer.errorMessage}</span>
        </div>
      )}

      {/* Overall progress bar */}
      <div className="mt-3">
        <div
          role="progressbar"
          aria-valuenow={progressPct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={`Progress ${progressPct} percent`}
          className="h-[6px] w-full rounded-full bg-[#E0E0D8] overflow-hidden"
        >
          <div
            className={`h-full rounded-full transition-[width] duration-300 ${
              isFailed ? 'bg-[#A8382D]' : isPaused || isCancelled ? 'bg-[#8B8C89]' : 'bg-[#161616]'
            }`}
            style={{ width: `${progressPct}%` }}
          />
        </div>
        <div className="mt-1.5 flex items-center justify-between text-[12px] text-[#5E5F5A] tabular-nums">
          <span>
            {doneText} / {totalText}
          </span>
          <span>
            {isActive
              ? `${speedText} · ${formatEta(transfer.etaSeconds)}`
              : isQueued
              ? 'Waiting to start'
              : isPaused
              ? 'Waiting for connection'
              : isFailed
              ? 'Interrupted'
              : isCompleted
              ? 'Done'
              : 'Cancelled'}
          </span>
        </div>
      </div>

      {/* Wavy speed chart for live/paused/failed items */}
      {(isActive || isPaused || isFailed) && (
        <div className="mt-3">
          <SpeedWaveChart
            samples={transfer.speedHistory}
            active={isActive}
            failed={isFailed}
            ariaLabel={`Speed chart, current ${speedText}`}
          />
        </div>
      )}

      {/* Action buttons — cancel or retry (plus pause/resume on active) */}
      {!isCompleted && (
        <div className="mt-3 flex items-center gap-2">
          {isActive && (
            <button
              type="button"
              onClick={() => onPause(transfer.id)}
              aria-label={`Pause ${rowTitle}`}
              className="flex-1 min-h-[48px] px-4 rounded-full bg-[#EAEAE3] text-[#161616] text-[14px] font-medium flex items-center justify-center gap-2 hover:bg-[#E0E0D8] active:scale-[0.98] transition-all cursor-pointer"
            >
              <Pause className="w-4 h-4" strokeWidth={1.5} />
              <span>Pause</span>
            </button>
          )}

          {isPaused && (
            <button
              type="button"
              onClick={() => onResume(transfer.id)}
              aria-label={`Resume ${rowTitle}`}
              className="flex-1 min-h-[48px] px-4 rounded-full bg-[#161616] text-white text-[14px] font-medium flex items-center justify-center gap-2 hover:bg-[#2c2c28] active:scale-[0.98] transition-all cursor-pointer"
            >
              <Play className="w-4 h-4" strokeWidth={1.5} />
              <span>Resume</span>
            </button>
          )}

          {(isFailed || isCancelled) && (
            <button
              type="button"
              onClick={() => onRetry(transfer.id)}
              aria-label={`Retry ${rowTitle}`}
              className="flex-1 min-h-[48px] px-4 rounded-full bg-[#161616] text-white text-[14px] font-medium flex items-center justify-center gap-2 hover:bg-[#2c2c28] active:scale-[0.98] transition-all cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" strokeWidth={1.5} />
              <span>Retry</span>
            </button>
          )}

          {!isCancelled && (
            <button
              type="button"
              onClick={() => onCancel(transfer.id)}
              aria-label={`Cancel ${rowTitle}`}
              className={`${isQueued ? 'flex-1' : ''} min-h-[48px] min-w-[48px] px-4 rounded-full border border-[#3A3A36]/25 text-[#161616] text-[14px] font-normal flex items-center justify-center gap-1.5 hover:bg-[#EAEAE3] active:scale-[0.98] transition-all cursor-pointer`}
            >
              <X className="w-4 h-4" strokeWidth={1.5} />
              <span>Cancel</span>
            </button>
          )}
        </div>
      )}
    </article>
  );
};
