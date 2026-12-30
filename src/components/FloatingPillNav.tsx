import React from 'react';
import { ArrowLeftRight, ArrowUp, Radio, Settings, Wifi } from 'lucide-react';
import { NavTab } from '../store/useLocalDropStore';

interface FloatingPillNavProps {
  activeTab: NavTab;
  onSelect: (tab: NavTab) => void;
  hasActiveTransfer?: boolean;
}

export const FloatingPillNav: React.FC<FloatingPillNavProps> = ({
  activeTab,
  onSelect,
}) => {
  const navItems: Array<{
    id: NavTab;
    label: string;
    icon: React.FC<{ className?: string; strokeWidth?: number }>;
  }> = [
    { id: 'transfers', label: 'Transfers', icon: ArrowLeftRight },
    { id: 'devices', label: 'Devices', icon: Wifi },
    { id: 'send', label: 'Send', icon: ArrowUp },
    { id: 'stream', label: 'Stream', icon: Radio },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  return (
    <div className="pointer-events-none sticky bottom-0 left-0 right-0 z-30 px-3 pb-3 pt-2 pb-safe">
      <nav
        aria-label="Primary navigation"
        className="pointer-events-auto mx-auto flex items-center justify-between h-[64px] px-2 rounded-full bg-[#FFFFFF] border border-[#3A3A36]/20"
      >
        {navItems.map((item) => {
          const isSend = item.id === 'send';
          const isActive = activeTab === item.id;
          const Icon = item.icon;

          if (isSend) {
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelect('send')}
                aria-label="Send files"
                aria-current={isActive ? 'page' : undefined}
                className="relative flex flex-col items-center justify-center min-w-[56px] min-h-[52px] -mt-3 rounded-full bg-[#EFFF4F] text-[#161616] border border-[#3A3A36] active:scale-[0.96] transition-transform cursor-pointer focus-visible:outline-offset-4"
              >
                <Icon className="w-[22px] h-[22px]" strokeWidth={1.75} />
                <span className="text-[10px] font-medium leading-none mt-0.5 tracking-tight">
                  Send
                </span>
              </button>
            );
          }

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              aria-label={item.label}
              aria-current={isActive ? 'page' : undefined}
              className={`flex flex-col items-center justify-center flex-1 min-h-[48px] min-w-[48px] rounded-full transition-colors cursor-pointer ${
                isActive
                  ? 'text-[#161616] bg-[#EAEAE3]'
                  : 'text-[#5E5F5A] hover:text-[#161616] hover:bg-[#EAEAE3]/50'
              }`}
            >
              <Icon
                className="w-[20px] h-[20px]"
                strokeWidth={isActive ? 1.8 : 1.5}
              />
              <span
                className={`text-[10px] leading-none mt-1 tracking-tight whitespace-nowrap ${
                  isActive ? 'font-medium text-[#161616]' : 'font-normal text-[#5E5F5A]'
                }`}
              >
                {item.label}
              </span>
            </button>
          );
        })}
      </nav>
    </div>
  );
};
