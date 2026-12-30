import { useEffect } from 'react';
import { FloatingPillNav } from './components/FloatingPillNav';
import {
  DeviceQrModal,
  IncomingRequestSheet,
  ManualIpModal,
  ScanQrModal,
} from './components/ModalsAndSheets';
import { DevicesScreen } from './components/DevicesScreen';
import { SendScreen } from './components/SendScreen';
import { SettingsScreen } from './components/SettingsScreen';
import { StageOneInspector } from './components/StageOneInspector';
import { StreamScreen } from './components/StreamScreen';
import { TopSCurveHeader } from './components/TopSCurveHeader';
import { TransfersScreen } from './components/TransfersScreen';
import { previewMockBridge } from './services/previewMockBridge';
import { useLocalDropStore } from './store/useLocalDropStore';

const SCREEN_TITLES = {
  transfers: 'LocalDrop',
  devices: 'Devices',
  send: 'Send',
  stream: 'Stream',
  settings: 'Settings',
} as const;

export default function App() {
  const {
    activeTab,
    setActiveTab,
    attachBridge,
    statusBanner,
    setStatusBanner,
    textScale,
    reducedMotion,
    transfers,
  } = useLocalDropStore();

  // Attach the isolated web-preview mock bridge on mount.
  // Native Android builds run /mobile using the real Kotlin Expo module instead.
  useEffect(() => {
    let detach: (() => void) | undefined;
    void attachBridge(previewMockBridge).then((fn) => {
      detach = fn;
    });
    return () => {
      detach?.();
    };
  }, [attachBridge]);

  // Auto-dismiss transient feedback banner
  useEffect(() => {
    if (!statusBanner) return;
    const t = window.setTimeout(() => {
      setStatusBanner(null);
    }, 2800);
    return () => window.clearTimeout(t);
  }, [statusBanner, setStatusBanner]);

  const hasActiveTransfer = transfers.some(
    (t) => t.status === 'sending' || t.status === 'receiving'
  );

  const renderScreen = () => {
    switch (activeTab) {
      case 'devices':
        return <DevicesScreen />;
      case 'send':
        return <SendScreen />;
      case 'stream':
        return <StreamScreen />;
      case 'settings':
        return <SettingsScreen />;
      case 'transfers':
      default:
        return <TransfersScreen />;
    }
  };

  return (
    <div
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
      className="min-h-dvh w-full bg-[#E0E0D8] text-[#161616] lg:bg-[#D7D7CE] lg:flex lg:items-center lg:justify-center lg:p-8 lg:gap-10"
    >
      {/* Interactive 360dp Android App Shell (edge-to-edge on mobile, framed flatly on desktop) */}
      <div
        className="relative w-full min-h-dvh lg:min-h-0 lg:w-[390px] lg:h-[820px] lg:rounded-[38px] lg:border lg:border-[#3A3A36]/35 bg-[#E0E0D8] flex flex-col overflow-hidden"
        style={{
          fontSize: `${textScale * 16}px`,
        }}
      >
        <TopSCurveHeader
          title={SCREEN_TITLES[activeTab]}
          showSimulateAction={activeTab === 'transfers'}
          onSimulateIncoming={() => previewMockBridge.simulateIncomingRequest()}
        />

        {/* Scrollable screen body */}
        <main
          id="main-content"
          className="flex-1 overflow-y-auto overscroll-contain bg-[#E0E0D8]"
          style={{
            zoom: textScale === 1 ? undefined : textScale,
          }}
        >
          {renderScreen()}
        </main>

        {/* Quiet feedback toast banner */}
        {statusBanner && (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-none absolute left-4 right-4 bottom-[86px] z-40 flex justify-center"
          >
            <div className="rounded-full bg-[#161616] text-white px-4 py-2 text-[13px] font-normal text-center max-w-full truncate">
              {statusBanner}
            </div>
          </div>
        )}

        <FloatingPillNav
          activeTab={activeTab}
          onSelect={setActiveTab}
          hasActiveTransfer={hasActiveTransfer}
        />

        {/* Sheets & Modals scoped cleanly inside phone viewport */}
        <IncomingRequestSheet />
        <DeviceQrModal />
        <ScanQrModal />
        <ManualIpModal />
      </div>

      {/* Desktop-only companion inspector for web preview simulation */}
      <StageOneInspector />
    </div>
  );
}
