import React from 'react';
import { DevicesScreen } from './components/DevicesScreen';
import { FloatingPillNav } from './components/FloatingPillNav';
import {
  DeviceQrModal,
  IncomingRequestSheet,
  ManualIpModal,
  ScanQrModal,
} from './components/ModalsAndSheets';
import { SendScreen } from './components/SendScreen';
import { SettingsScreen } from './components/SettingsScreen';
import { StreamScreen } from './components/StreamScreen';
import { TopSCurveHeader } from './components/TopSCurveHeader';
import { TransfersScreen } from './components/TransfersScreen';
import { NavTab, useLocalDropStore } from './store/useLocalDropStore';

const TAB_TITLES: Record<NavTab, string> = {
  transfers: 'LocalDrop',
  devices: 'Devices',
  send: 'Send',
  stream: 'Stream',
  settings: 'Settings',
};

export default function App() {
  const { activeTab, setActiveTab, transfers, textScale, reducedMotion, statusBanner, setStatusBanner } =
    useLocalDropStore();

  const hasActiveTransfer = transfers.some(
    (t) => t.status === 'sending' || t.status === 'receiving' || t.status === 'queued'
  );

  return (
    <div
      className="min-h-dvh w-full bg-[#D6D6CD] flex items-start justify-center sm:py-6"
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
      style={{ fontSize: `${textScale * 100}%` }}
    >
      <div className="relative flex flex-col w-full max-w-[430px] min-h-dvh sm:min-h-[820px] sm:h-[820px] sm:rounded-[36px] sm:border sm:border-[#3A3A36]/20 bg-[#E0E0D8] overflow-hidden">
        <TopSCurveHeader title={TAB_TITLES[activeTab]} />

        {statusBanner ? (
          <div className="mx-4 mt-3 flex items-center justify-between gap-2 rounded-[16px] bg-[#FFFFFF] border border-[#3A3A36]/15 px-3.5 py-2.5 text-[12px] text-[#161616]">
            <span>{statusBanner}</span>
            <button
              type="button"
              onClick={() => setStatusBanner(null)}
              className="text-[#5E5F5A] hover:text-[#161616] text-[11px] font-medium cursor-pointer shrink-0"
            >
              Dismiss
            </button>
          </div>
        ) : null}

        <main className="flex-1 overflow-y-auto no-scrollbar">
          {activeTab === 'transfers' && <TransfersScreen />}
          {activeTab === 'devices' && <DevicesScreen />}
          {activeTab === 'send' && <SendScreen />}
          {activeTab === 'stream' && <StreamScreen />}
          {activeTab === 'settings' && <SettingsScreen />}
        </main>

        <FloatingPillNav
          activeTab={activeTab}
          onSelect={setActiveTab}
          hasActiveTransfer={hasActiveTransfer}
        />

        <IncomingRequestSheet />
        <DeviceQrModal />
        <ScanQrModal />
        <ManualIpModal />
      </div>
    </div>
  );
}
