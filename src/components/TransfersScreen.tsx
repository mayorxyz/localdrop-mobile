import React, { useMemo, useState } from 'react';
import { ArrowUpRight, FolderOpen, QrCode, Smartphone } from 'lucide-react';
import { formatSpeed } from '../shared/protocol';
import {
  LOCAL_DEVICE_AVATAR,
  TimelineFilter,
  useLocalDropStore,
} from '../store/useLocalDropStore';
import { TransferCard } from './TransferCard';

const FILTER_ITEMS: Array<{ id: TimelineFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'sending', label: 'Sending' },
  { id: 'received', label: 'Received' },
  { id: 'video', label: 'Video' },
  { id: 'images', label: 'Images' },
  { id: 'documents', label: 'Documents' },
  { id: 'other', label: 'Other' },
];

export const TransfersScreen: React.FC = () => {
  const {
    localDeviceName,
    localIp,
    peers,
    transfers,
    filter,
    setFilter,
    setShowQrModal,
    setActiveTab,
    pauseTransfer,
    resumeTransfer,
    cancelTransfer,
    retryTransfer,
    clearCompleted,
  } = useLocalDropStore();

  const [avatarFailed, setAvatarFailed] = useState(false);

  const stats = useMemo(() => {
    const activeSpeed = transfers.reduce((acc, t) => {
      if (t.status === 'sending' || t.status === 'receiving') {
        return acc + t.speedBytesPerSec;
      }
      return acc;
    }, 0);
    return {
      speed: formatSpeed(activeSpeed),
      devices: peers.filter((p) => p.online).length,
    };
  }, [transfers, peers]);

  const hasCompleted = useMemo(
    () => transfers.some((t) => t.status === 'completed' || t.status === 'cancelled'),
    [transfers]
  );

  const filteredTransfers = useMemo(() => {
    return transfers.filter((t) => {
      if (filter === 'all') return true;
      if (filter === 'sending') {
        return t.status === 'queued' || t.status === 'sending' || t.direction === 'sent';
      }
      if (filter === 'received') {
        return t.status === 'receiving' || t.direction === 'received';
      }
      return t.files.some((f) => f.category === filter);
    });
  }, [transfers, filter]);

  return (
    <div className="px-4 pt-3 pb-6 space-y-4">
      {/* Device card: avatar, name, IP, online dot, QR button */}
      <section
        aria-label="This device"
        className="flex items-center justify-between gap-3 rounded-[24px] bg-[#EAEAE3] p-3.5 border border-[#3A3A36]/12"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="relative w-12 h-12 shrink-0 rounded-full overflow-hidden bg-[#D8D8D0] flex items-center justify-center border border-[#3A3A36]/15">
            {!avatarFailed ? (
              <img
                src={LOCAL_DEVICE_AVATAR}
                alt={`${localDeviceName} avatar`}
                referrerPolicy="no-referrer"
                onError={() => setAvatarFailed(true)}
                className="w-full h-full object-cover"
              />
            ) : (
              <Smartphone className="w-5 h-5 text-[#161616]" strokeWidth={1.5} />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-[17px] font-medium text-[#161616] truncate leading-tight">
                {localDeviceName}
              </h2>
              <span
                className="w-2 h-2 rounded-full bg-[#161616] shrink-0"
                title={localIp ? 'Ready on Wi-Fi' : 'Connecting'}
                aria-label={localIp ? 'Online' : 'Offline'}
              />
            </div>
            <p className="mt-0.5 text-[13px] font-normal text-[#5E5F5A] tabular-nums truncate">
              {localIp ? `${localIp} · Ready` : 'Waiting for Wi-Fi'}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setShowQrModal(true)}
          aria-label="Show device QR code"
          className="min-w-[48px] min-h-[48px] rounded-full bg-[#FFFFFF] border border-[#3A3A36]/20 flex items-center justify-center text-[#161616] hover:bg-[#E0E0D8] active:scale-[0.96] transition-all shrink-0 cursor-pointer"
        >
          <QrCode className="w-5 h-5" strokeWidth={1.5} />
        </button>
      </section>

      {/* Stats: Speed and Devices online (Sent/Received today removed) */}
      <section aria-label="Live stats" className="grid grid-cols-2 gap-2.5">
        <div className="rounded-[24px] bg-[#FFFFFF] px-4 py-3.5 border border-[#3A3A36]/10">
          <p className="text-[12px] font-normal text-[#5E5F5A]">Speed</p>
          <p className="mt-1 text-[30px] font-light leading-none tracking-[-0.02em] text-[#161616] tabular-nums">
            {stats.speed.value}
            <span className="ml-1 text-[13px] font-normal text-[#5E5F5A]">
              {stats.speed.unit}
            </span>
          </p>
        </div>

        <button
          type="button"
          onClick={() => setActiveTab('devices')}
          aria-label={`${stats.devices} devices online, tap to open Devices`}
          className="text-left rounded-[24px] bg-[#FFFFFF] px-4 py-3.5 border border-[#3A3A36]/10 hover:bg-[#EAEAE3] active:scale-[0.99] transition-all cursor-pointer"
        >
          <div className="flex items-center justify-between">
            <p className="text-[12px] font-normal text-[#5E5F5A]">Devices online</p>
            <ArrowUpRight className="w-3.5 h-3.5 text-[#5E5F5A]" strokeWidth={1.5} />
          </div>
          <p className="mt-1 text-[30px] font-light leading-none tracking-[-0.02em] text-[#161616] tabular-nums">
            {stats.devices}
            <span className="ml-1 text-[13px] font-normal text-[#5E5F5A]">
              online
            </span>
          </p>
        </button>
      </section>

      {/* Horizontally scrolling filter pills */}
      <div
        role="tablist"
        aria-label="Filter transfers"
        className="-mx-4 px-4 flex items-center gap-2 overflow-x-auto no-scrollbar py-0.5"
      >
        {FILTER_ITEMS.map((item) => {
          const active = filter === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setFilter(item.id)}
              className={`min-h-[40px] px-4 rounded-full text-[13px] whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                active
                  ? 'bg-[#161616] text-white font-medium'
                  : 'bg-[#EAEAE3] text-[#5E5F5A] font-normal hover:bg-[#8B8C89]/20 hover:text-[#161616]'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      {/* Session header + Clear completed action */}
      <div className="flex items-center justify-between gap-2 pt-0.5">
        <div className="flex items-center gap-3">
          <div className="w-[20px] flex justify-center shrink-0">
            <span className="w-2 h-2 rounded-full bg-[#8B8C89]" aria-hidden="true" />
          </div>
          <h2 className="text-[13px] font-medium text-[#5E5F5A]">Current session</h2>
        </div>

        {hasCompleted && (
          <button
            type="button"
            onClick={clearCompleted}
            className="min-h-[36px] px-3 rounded-full bg-[#EAEAE3] text-[12px] font-medium text-[#161616] hover:bg-[#8B8C89]/25 transition-colors cursor-pointer whitespace-nowrap"
          >
            Clear completed
          </button>
        )}
      </div>

      {/* Single-column timeline */}
      {filteredTransfers.length === 0 ? (
        <section
          aria-label="No session transfers"
          className="rounded-[24px] bg-[#EAEAE3] border border-[#3A3A36]/12 px-6 py-10 text-center"
        >
          <div className="mx-auto w-12 h-12 rounded-full bg-[#FFFFFF] flex items-center justify-center border border-[#3A3A36]/12">
            <FolderOpen className="w-5 h-5 text-[#5E5F5A]" strokeWidth={1.5} />
          </div>
          <h3 className="mt-4 text-[18px] font-medium text-[#161616]">
            {transfers.length === 0 ? 'No transfers in this session' : 'No matching transfers'}
          </h3>
          <p className="mt-1.5 text-[14px] text-[#5E5F5A] leading-relaxed max-w-[260px] mx-auto">
            {transfers.length === 0
              ? 'This list clears when you close the app. Send a file or folder to get started.'
              : 'Switch back to All to see your current session items.'}
          </p>
          <div className="mt-5 flex items-center justify-center gap-2.5">
            {transfers.length === 0 ? (
              <button
                type="button"
                onClick={() => setActiveTab('send')}
                className="min-h-[48px] px-5 rounded-full bg-[#EFFF4F] text-[#161616] border border-[#3A3A36] text-[14px] font-medium hover:brightness-95 transition-all cursor-pointer"
              >
                Send files
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setFilter('all')}
                className="min-h-[48px] px-5 rounded-full bg-[#161616] text-white text-[14px] font-medium cursor-pointer"
              >
                Show all
              </button>
            )}
          </div>
        </section>
      ) : (
        <section aria-label="Session transfer timeline" className="relative space-y-3">
          <span
            aria-hidden="true"
            className="absolute left-[9.5px] top-0 bottom-0 w-[1px] bg-[#3A3A36]/30"
          />

          {filteredTransfers.map((transfer, idx) => {
            const isLatestAccent =
              idx === 0 ||
              transfer.status === 'sending' ||
              transfer.status === 'receiving' ||
              transfer.status === 'queued';
            const isFailed = transfer.status === 'failed';

            return (
              <div key={transfer.id} className="relative flex items-start gap-2">
                <div className="relative w-[28px] shrink-0 pt-5">
                  <span
                    aria-hidden="true"
                    className={`relative z-10 block mx-auto rounded-full ${
                      isLatestAccent
                        ? 'w-[14px] h-[14px] bg-[#EFFF4F] border border-[#3A3A36] translate-x-[0.5px]'
                        : isFailed
                        ? 'w-[10px] h-[10px] bg-[#A8382D] translate-x-[0.5px]'
                        : 'w-[10px] h-[10px] bg-[#EAEAE3] border border-[#3A3A36]/70 translate-x-[0.5px]'
                    }`}
                    style={{
                      marginLeft: isLatestAccent ? '2.5px' : '4.5px',
                    }}
                  />
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 18 18"
                    fill="none"
                    aria-hidden="true"
                    className="absolute left-[10px] top-[26px] pointer-events-none"
                  >
                    <path
                      d="M 0 0 C 0 8, 6 10, 18 10"
                      stroke="#3A3A36"
                      strokeOpacity="0.3"
                      strokeWidth="1"
                      fill="none"
                    />
                  </svg>
                </div>

                <div className="flex-1 min-w-0">
                  <TransferCard
                    transfer={transfer}
                    onPause={pauseTransfer}
                    onResume={resumeTransfer}
                    onCancel={(id) => void cancelTransfer(id)}
                    onRetry={(id) => void retryTransfer(id)}
                  />
                </div>
              </div>
            );
          })}
        </section>
      )}
    </div>
  );
};
