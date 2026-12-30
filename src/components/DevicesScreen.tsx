import React from 'react';
import {
  Plus,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Wifi,
} from 'lucide-react';
import { MULTICAST_GROUP, PROTOCOL_PORT } from '../shared/protocol';
import { useLocalDropStore } from '../store/useLocalDropStore';
import { DeviceIcon } from './DeviceIcon';

export const DevicesScreen: React.FC = () => {
  const {
    peers,
    devicesViewState,
    setDevicesViewState,
    setShowScanModal,
    setShowManualIpModal,
    setSelectedPeerId,
    setActiveTab,
    togglePeerTrusted,
  } = useLocalDropStore();

  const handleRefresh = () => {
    setDevicesViewState('searching');
    window.setTimeout(() => {
      setDevicesViewState('ready');
    }, 1500);
  };

  const handleQuickSend = (peerId: string) => {
    setSelectedPeerId(peerId);
    setActiveTab('send');
  };

  return (
    <div className="px-4 pt-3 pb-6 space-y-4">
      {/* Quick discovery actions: Scan QR & Enter IP */}
      <section aria-label="Connect manually" className="grid grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={() => setShowScanModal(true)}
          className="min-h-[56px] rounded-[24px] bg-[#FFFFFF] border border-[#3A3A36]/15 px-4 flex items-center justify-center gap-2 text-[14px] font-medium text-[#161616] hover:bg-[#EAEAE3] active:scale-[0.98] transition-all cursor-pointer"
        >
          <QrCode className="w-[18px] h-[18px]" strokeWidth={1.5} />
          <span>Scan QR</span>
        </button>

        <button
          type="button"
          onClick={() => setShowManualIpModal(true)}
          className="min-h-[56px] rounded-[24px] bg-[#FFFFFF] border border-[#3A3A36]/15 px-4 flex items-center justify-center gap-2 text-[14px] font-medium text-[#161616] hover:bg-[#EAEAE3] active:scale-[0.98] transition-all cursor-pointer"
        >
          <Plus className="w-[18px] h-[18px]" strokeWidth={1.5} />
          <span>Enter IP</span>
        </button>
      </section>

      {/* Nearby section header */}
      <div className="flex items-center justify-between pt-1">
        <div>
          <h2 className="text-[17px] font-medium text-[#161616]">Nearby devices</h2>
          <p className="text-[12px] text-[#5E5F5A] tabular-nums">
            {MULTICAST_GROUP}:{PROTOCOL_PORT} · Wi-Fi multicast
          </p>
        </div>

        <button
          type="button"
          onClick={handleRefresh}
          aria-label="Scan for nearby devices"
          className="min-w-[48px] min-h-[48px] rounded-full bg-[#EAEAE3] flex items-center justify-center text-[#161616] hover:bg-[#8B8C89]/25 transition-colors cursor-pointer"
        >
          <RefreshCw
            className={`w-[18px] h-[18px] ${
              devicesViewState === 'searching' ? 'animate-spin' : ''
            }`}
            strokeWidth={1.5}
          />
        </button>
      </div>

      {/* Searching state */}
      {devicesViewState === 'searching' && (
        <section
          aria-live="polite"
          className="rounded-[24px] bg-[#EAEAE3] border border-[#3A3A36]/12 px-6 py-10 text-center"
        >
          <div className="relative mx-auto w-16 h-16 flex items-center justify-center">
            <span
              aria-hidden="true"
              className="absolute inset-0 rounded-full border border-[#3A3A36]/30 animate-ping motion-reduce:animate-none"
            />
            <div className="relative w-12 h-12 rounded-full bg-[#FFFFFF] border border-[#3A3A36]/20 flex items-center justify-center">
              <Wifi className="w-5 h-5 text-[#161616]" strokeWidth={1.5} />
            </div>
          </div>
          <h3 className="mt-5 text-[18px] font-medium text-[#161616]">
            Looking for devices
          </h3>
          <p className="mt-1.5 text-[14px] text-[#5E5F5A] max-w-[250px] mx-auto leading-relaxed">
            Make sure LocalDrop is open on your computer or other phone on the same Wi-Fi.
          </p>
        </section>
      )}

      {/* Empty state */}
      {devicesViewState === 'empty' && (
        <section
          aria-label="No devices found"
          className="rounded-[24px] bg-[#EAEAE3] border border-[#3A3A36]/12 px-6 py-10 text-center"
        >
          <div className="mx-auto w-12 h-12 rounded-full bg-[#FFFFFF] border border-[#3A3A36]/15 flex items-center justify-center">
            <Wifi className="w-5 h-5 text-[#5E5F5A]" strokeWidth={1.5} />
          </div>
          <h3 className="mt-4 text-[18px] font-medium text-[#161616]">
            No devices found
          </h3>
          <p className="mt-1.5 text-[14px] text-[#5E5F5A] max-w-[260px] mx-auto leading-relaxed">
            Some hotspots block multicast discovery. Try Scan QR or Enter IP instead.
          </p>
          <div className="mt-5 flex items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => setShowManualIpModal(true)}
              className="min-h-[48px] px-5 rounded-full bg-[#161616] text-white text-[14px] font-medium cursor-pointer"
            >
              Enter IP
            </button>
            <button
              type="button"
              onClick={handleRefresh}
              className="min-h-[48px] px-4 rounded-full bg-[#FFFFFF] border border-[#3A3A36]/20 text-[#161616] text-[14px] font-normal cursor-pointer"
            >
              Retry scan
            </button>
          </div>
        </section>
      )}

      {/* Ready device list */}
      {devicesViewState === 'ready' && (
        <ul className="space-y-2.5" aria-label="Discovered devices">
          {peers.map((peer) => (
            <li
              key={peer.id}
              className="rounded-[24px] bg-[#FFFFFF] border border-[#3A3A36]/12 p-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-12 h-12 rounded-full bg-[#EAEAE3] flex items-center justify-center text-[#161616] shrink-0">
                    <DeviceIcon type={peer.type} className="w-5 h-5" strokeWidth={1.5} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="text-[16px] font-medium text-[#161616] truncate">
                        {peer.name}
                      </h3>
                      <span
                        className="w-2 h-2 rounded-full bg-[#161616] shrink-0"
                        aria-label="Online"
                      />
                    </div>
                    <p className="mt-0.5 text-[12px] text-[#5E5F5A] tabular-nums truncate">
                      {peer.ip}:{peer.port} · {peer.platform ?? 'LocalDrop'}
                    </p>
                  </div>
                </div>

                {peer.trusted && (
                  <span
                    className="inline-flex items-center gap-1 text-[12px] text-[#5E5F5A] shrink-0 pt-0.5"
                    title="Trusted device"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>Trusted</span>
                  </span>
                )}
              </div>

              <div className="mt-3.5 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleQuickSend(peer.id)}
                  className="flex-1 min-h-[48px] rounded-full bg-[#EAEAE3] text-[#161616] text-[14px] font-medium hover:bg-[#E0E0D8] active:scale-[0.98] transition-all cursor-pointer"
                >
                  Send files
                </button>
                <button
                  type="button"
                  onClick={() => togglePeerTrusted(peer.id)}
                  className="min-h-[48px] px-4 rounded-full border border-[#3A3A36]/20 text-[13px] font-normal text-[#161616] hover:bg-[#EAEAE3] transition-colors cursor-pointer whitespace-nowrap"
                >
                  {peer.trusted ? 'Untrust' : 'Trust'}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
