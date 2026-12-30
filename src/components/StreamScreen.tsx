import React from 'react';
import { MonitorPlay, Radio, Wifi } from 'lucide-react';
import { useLocalDropStore } from '../store/useLocalDropStore';

/**
 * Stage 7 placeholder screen for local Wi-Fi streaming.
 * Intentionally calm and minimal with no dead controls.
 */
export const StreamScreen: React.FC = () => {
  const { setActiveTab } = useLocalDropStore();

  return (
    <div className="px-4 pt-3 pb-6 space-y-4">
      <section className="rounded-[24px] bg-[#EAEAE3] border border-[#3A3A36]/12 px-6 py-10 text-center">
        <div className="mx-auto w-14 h-14 rounded-full bg-[#FFFFFF] border border-[#3A3A36]/15 flex items-center justify-center text-[#161616]">
          <Radio className="w-6 h-6" strokeWidth={1.5} />
        </div>
        <p className="mt-4 text-[12px] font-normal text-[#5E5F5A]">Stage 7 preview</p>
        <h2 className="mt-1 text-[22px] font-medium text-[#161616] leading-tight">
          Local streaming is coming later
        </h2>
        <p className="mt-2.5 text-[14px] text-[#5E5F5A] leading-relaxed max-w-[270px] mx-auto">
          Share audio, video, or screen playback straight to LocalDrop desktop over Wi-Fi without uploading anything.
        </p>

        <div className="mt-6 flex justify-center">
          <button
            type="button"
            onClick={() => setActiveTab('transfers')}
            className="min-h-[48px] px-5 rounded-full bg-[#161616] text-white text-[14px] font-medium hover:bg-[#2c2c28] transition-colors cursor-pointer"
          >
            Back to Transfers
          </button>
        </div>
      </section>

      <section
        aria-label="Planned capabilities"
        className="rounded-[24px] bg-[#FFFFFF] border border-[#3A3A36]/12 p-4 space-y-3"
      >
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-full bg-[#EAEAE3] flex items-center justify-center shrink-0">
            <MonitorPlay className="w-4 h-4 text-[#161616]" strokeWidth={1.5} />
          </div>
          <div>
            <h3 className="text-[14px] font-medium text-[#161616]">Direct media casting</h3>
            <p className="text-[13px] text-[#5E5F5A] leading-snug mt-0.5">
              Play a phone video on desktop without copying the full file first.
            </p>
          </div>
        </div>

        <div className="h-[1px] bg-[#3A3A36]/10" />

        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-full bg-[#EAEAE3] flex items-center justify-center shrink-0">
            <Wifi className="w-4 h-4 text-[#161616]" strokeWidth={1.5} />
          </div>
          <div>
            <h3 className="text-[14px] font-medium text-[#161616]">Same-network only</h3>
            <p className="text-[13px] text-[#5E5F5A] leading-snug mt-0.5">
              Zero internet, zero relay servers, paired with the same LocalDrop session approval.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
};
