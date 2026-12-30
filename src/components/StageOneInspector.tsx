import React from 'react';
import { BellRing, RotateCcw } from 'lucide-react';
import { previewMockBridge } from '../services/previewMockBridge';
import {
  NavTab,
  TextScaleOption,
  useLocalDropStore,
} from '../store/useLocalDropStore';

const SCREENS: Array<{ id: NavTab; label: string }> = [
  { id: 'transfers', label: 'Transfers' },
  { id: 'devices', label: 'Devices' },
  { id: 'send', label: 'Send' },
  { id: 'stream', label: 'Stream' },
  { id: 'settings', label: 'Settings' },
];

const SCALES: TextScaleOption[] = [1, 1.15, 1.3];

export const StageOneInspector: React.FC = () => {
  const {
    activeTab,
    textScale,
    reducedMotion,
    setActiveTab,
    setShowQrModal,
    setShowScanModal,
    setShowManualIpModal,
    setTextScale,
    setReducedMotion,
    registerSimulatedTransfer,
    clearAllData,
  } = useLocalDropStore();

  const handleSimSend = () => {
    const started = previewMockBridge.simulateFullSend();
    registerSimulatedTransfer({
      sessionId: started.sessionId,
      peer: started.peer,
      files: started.files,
      direction: 'sent',
    });
  };

  const handleSimReceive = () => {
    const started = previewMockBridge.simulateFullReceive();
    registerSimulatedTransfer({
      sessionId: started.sessionId,
      peer: started.peer,
      files: started.files,
      direction: 'received',
    });
  };

  const handleSimFolderSend = () => {
    const started = previewMockBridge.simulateFolderSend();
    registerSimulatedTransfer({
      sessionId: started.sessionId,
      peer: started.peer,
      files: started.files,
      folder: started.folder,
      direction: 'sent',
    });
  };

  return (
    <aside
      aria-label="Web preview simulation controls"
      className="hidden lg:flex flex-col justify-between w-full max-w-[440px] rounded-[24px] bg-[#EAEAE3] border border-[#3A3A36]/15 p-6 space-y-6"
    >
      <div className="space-y-6">
        <div>
          <p className="text-[12px] font-normal text-[#5E5F5A]">
            Web preview · Isolated mock bridge
          </p>
          <h2 className="mt-1.5 text-[28px] font-light tracking-[-0.02em] text-[#161616] leading-tight">
            LocalDrop Mobile
          </h2>
          <p className="mt-2 text-[14px] text-[#5E5F5A] leading-relaxed">
            No sample values live in screens or stores. Use these controls to simulate discovery and full transfers via the single web-preview bridge.
          </p>
        </div>

        {/* Screens */}
        <div>
          <p className="text-[12px] font-medium text-[#5E5F5A] mb-2">Screens</p>
          <div className="flex flex-wrap gap-1.5">
            {SCREENS.map((s) => {
              const active = activeTab === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setActiveTab(s.id)}
                  className={`min-h-[40px] px-3.5 rounded-full text-[13px] transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-[#161616] text-white font-medium'
                      : 'bg-[#FFFFFF] text-[#161616] border border-[#3A3A36]/12 hover:bg-[#E0E0D8]'
                  }`}
                >
                  {s.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Live discovery simulation */}
        <div>
          <p className="text-[12px] font-medium text-[#5E5F5A] mb-2">
            Discovery simulation
          </p>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => {
                setActiveTab('devices');
                previewMockBridge.simulatePeerAppear();
              }}
              className="min-h-[40px] px-3.5 rounded-full bg-[#FFFFFF] border border-[#3A3A36]/12 text-[13px] text-[#161616] hover:bg-[#E0E0D8] transition-colors cursor-pointer whitespace-nowrap"
            >
              Device appears
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('devices');
                previewMockBridge.simulatePeerDisappear();
              }}
              className="min-h-[40px] px-3.5 rounded-full bg-[#FFFFFF] border border-[#3A3A36]/12 text-[13px] text-[#161616] hover:bg-[#E0E0D8] transition-colors cursor-pointer whitespace-nowrap"
            >
              Device disappears
            </button>
          </div>
        </div>

        {/* Transfer simulation */}
        <div>
          <p className="text-[12px] font-medium text-[#5E5F5A] mb-2">
            Transfer simulation
          </p>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={handleSimSend}
              className="min-h-[40px] px-3.5 rounded-full bg-[#FFFFFF] border border-[#3A3A36]/12 text-[13px] text-[#161616] hover:bg-[#E0E0D8] transition-colors cursor-pointer whitespace-nowrap"
            >
              Full send
            </button>
            <button
              type="button"
              onClick={handleSimReceive}
              className="min-h-[40px] px-3.5 rounded-full bg-[#FFFFFF] border border-[#3A3A36]/12 text-[13px] text-[#161616] hover:bg-[#E0E0D8] transition-colors cursor-pointer whitespace-nowrap"
            >
              Full receive
            </button>
            <button
              type="button"
              onClick={handleSimFolderSend}
              className="min-h-[40px] px-3.5 rounded-full bg-[#FFFFFF] border border-[#3A3A36]/12 text-[13px] text-[#161616] hover:bg-[#E0E0D8] transition-colors cursor-pointer whitespace-nowrap"
            >
              Folder send
            </button>
            <button
              type="button"
              onClick={() => previewMockBridge.simulateIncomingRequest()}
              className="min-h-[40px] px-4 rounded-full bg-[#161616] text-white text-[13px] font-medium flex items-center gap-1.5 hover:bg-[#2c2c28] transition-colors cursor-pointer whitespace-nowrap"
            >
              <BellRing className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>Incoming request</span>
            </button>
          </div>
        </div>

        {/* Sheets */}
        <div>
          <p className="text-[12px] font-medium text-[#5E5F5A] mb-2">
            Sheets and modals
          </p>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setShowQrModal(true)}
              className="min-h-[40px] px-3.5 rounded-full bg-[#FFFFFF] border border-[#3A3A36]/12 text-[13px] text-[#161616] hover:bg-[#E0E0D8] transition-colors cursor-pointer whitespace-nowrap"
            >
              My QR
            </button>
            <button
              type="button"
              onClick={() => setShowScanModal(true)}
              className="min-h-[40px] px-3.5 rounded-full bg-[#FFFFFF] border border-[#3A3A36]/12 text-[13px] text-[#161616] hover:bg-[#E0E0D8] transition-colors cursor-pointer whitespace-nowrap"
            >
              Scan QR
            </button>
            <button
              type="button"
              onClick={() => setShowManualIpModal(true)}
              className="min-h-[40px] px-3.5 rounded-full bg-[#FFFFFF] border border-[#3A3A36]/12 text-[13px] text-[#161616] hover:bg-[#E0E0D8] transition-colors cursor-pointer whitespace-nowrap"
            >
              Enter IP
            </button>
          </div>
        </div>

        {/* Accessibility */}
        <div className="pt-4 border-t border-[#3A3A36]/12 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <span className="text-[13px] text-[#5E5F5A]">Font scale</span>
            <div className="flex items-center gap-1 bg-[#FFFFFF] rounded-full p-1 border border-[#3A3A36]/12">
              {SCALES.map((scale) => (
                <button
                  key={scale}
                  type="button"
                  onClick={() => setTextScale(scale)}
                  aria-pressed={textScale === scale}
                  className={`min-h-[32px] px-3 rounded-full text-[12px] tabular-nums transition-colors cursor-pointer ${
                    textScale === scale
                      ? 'bg-[#161616] text-white font-medium'
                      : 'text-[#5E5F5A] hover:text-[#161616]'
                  }`}
                >
                  {Math.round(scale * 100)}%
                </button>
              ))}
            </div>
          </div>

          <label className="flex items-center justify-between gap-3 min-h-[40px] cursor-pointer">
            <span className="text-[13px] text-[#5E5F5A]">Reduced motion</span>
            <input
              type="checkbox"
              checked={reducedMotion}
              onChange={(e) => setReducedMotion(e.target.checked)}
              className="sr-only"
            />
            <span
              aria-hidden="true"
              className={`w-11 h-6 rounded-full p-0.5 transition-colors flex items-center ${
                reducedMotion ? 'bg-[#161616] justify-end' : 'bg-[#8B8C89]/40 justify-start'
              }`}
            >
              <span className="w-5 h-5 rounded-full bg-white block" />
            </span>
          </label>
        </div>
      </div>

      <div className="pt-4 border-t border-[#3A3A36]/12 flex items-center justify-between gap-3">
        <p className="text-[12px] text-[#5E5F5A] leading-snug">
          Real Android builds live in /mobile with UDP multicast + broadcast.
        </p>
        <button
          type="button"
          onClick={clearAllData}
          className="min-h-[40px] px-3.5 rounded-full bg-[#FFFFFF] border border-[#3A3A36]/15 text-[12px] font-medium text-[#161616] flex items-center gap-1.5 hover:bg-[#E0E0D8] transition-colors shrink-0 cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.5} />
          <span>Empty state</span>
        </button>
      </div>
    </aside>
  );
};
