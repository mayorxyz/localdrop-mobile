import React from 'react';
import { BellRing } from 'lucide-react';

interface TopSCurveHeaderProps {
  title: string;
  onSimulateIncoming?: () => void;
  showSimulateAction?: boolean;
}

/**
 * Dark top band (#5F605C) with a light app-name tab (#E0E0D8) joined by
 * an inverted S-curve inline SVG. Matches the calm, flat, rounded reference language.
 */
export const TopSCurveHeader: React.FC<TopSCurveHeaderProps> = ({
  title,
  onSimulateIncoming,
  showSimulateAction = false,
}) => {
  return (
    <header className="relative bg-[#5F605C] text-white shrink-0 pt-safe select-none">
      {/* Upper dark band breathing room */}
      <div className="flex items-end justify-between px-4 pt-4 pb-0">
        {/* Subtle safe space on top-left */}
        <div className="h-7 flex items-center" aria-hidden="true">
          <span className="text-[12px] font-normal tracking-wide text-white/75">
            Local Wi-Fi
          </span>
        </div>

        {/* Optional subtle trigger to test incoming bottom sheet directly on phone */}
        {showSimulateAction && onSimulateIncoming && (
          <button
            type="button"
            onClick={onSimulateIncoming}
            aria-label="Preview incoming transfer request"
            className="min-h-[40px] px-3 -mr-1 mb-1 rounded-full text-[12px] font-normal text-white/90 hover:bg-white/10 active:bg-white/15 flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <BellRing className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>Test incoming</span>
          </button>
        )}
      </div>

      {/* Inverted S-curve tab bar seamlessly merging into #E0E0D8 canvas */}
      <div className="relative flex items-end h-[46px] bg-[#5F605C]">
        {/* Left light tab */}
        <div className="relative z-10 h-full bg-[#E0E0D8] pl-5 pr-4 pt-2.5 flex items-center rounded-tr-[22px] shrink-0">
          <h1 className="text-[20px] leading-none font-medium tracking-[-0.015em] text-[#161616] whitespace-nowrap">
            {title}
          </h1>
        </div>

        {/* Inverted S-curve fillet connecting top of light tab smoothly down into base #E0E0D8 */}
        <svg
          width="48"
          height="46"
          viewBox="0 0 48 46"
          fill="none"
          aria-hidden="true"
          className="relative z-10 -ml-[1px] shrink-0 block"
        >
          {/* Fills the concave curve curving smoothly from left tab top down to bottom baseline */}
          <path
            d="M 0 0 C 18 0, 20 40, 48 40 L 48 46 L 0 46 Z"
            fill="#E0E0D8"
          />
        </svg>

        {/* Remaining right flat baseline matching #E0E0D8 bottom strip */}
        <div className="flex-1 h-[6px] bg-[#E0E0D8] -ml-[1px]" aria-hidden="true" />
      </div>
    </header>
  );
};
