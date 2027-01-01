
import React from 'react';
import {
  ArrowLeftRight,
  ArrowUp,
  Radio,
  Settings,
  Wifi,
} from 'lucide-react';
import { NavTab } from '../store/useLocalDropStore';

interface FloatingPillNavProps {
  activeTab: NavTab;
  onSelect: (tab: NavTab) => void;
  hasActiveTransfer?: boolean;
}

export const FloatingPillNav: React.FC<FloatingPillNavProps> = ({
  activeTab,
  onSelect,
  hasActiveTransfer = false,
}) => {
  const navItems = [
    { id: 'transfers' as NavTab, label: 'Transfers', icon: ArrowLeftRight },
    { id: 'devices' as NavTab, label: 'Devices', icon: Wifi },
    { id: 'send' as NavTab, label: 'Send', icon: ArrowUp },
    { id: 'stream' as NavTab, label: 'Stream', icon: Radio },
    { id: 'settings' as NavTab, label: 'Settings', icon: Settings },
  ];

  return (
    <div className="pointer-events-none sticky bottom-0 left-0 right-0 z-30 px-4 pt-3 pb-3 pb-safe">
      <nav
        aria-label="Primary navigation"
        className="
          pointer-events-auto relative mx-auto
          grid h-[62px] w-full max-w-[440px]
          grid-cols-5 items-center
          rounded-full
          border border-[#161616]/[0.08]
          bg-white/95
          px-1.5
          shadow-[0_4px_24px_rgba(0,0,0,0.08)]
          backdrop-blur-xl
        "
      >
        {navItems.map((item) => {
          const isActive = activeTab === item.id;
          const isSend = item.id === 'send';
          const Icon = item.icon;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              aria-label={item.label}
              aria-current={isActive ? 'page' : undefined}
              className={`
                group relative flex h-[50px] w-full
                flex-col items-center justify-center
                gap-[5px] rounded-full
                transition-all duration-300
                ease-[cubic-bezier(0.22,1,0.36,1)]
                active:scale-[0.94]
                focus-visible:outline focus-visible:outline-2
                focus-visible:outline-offset-2
                focus-visible:outline-[#161616]
              `}
            >
              {/* Active background */}
              <span
                className={`
                  absolute inset-x-1 inset-y-0
                  rounded-full
                  transition-all duration-300
                  ease-[cubic-bezier(0.22,1,0.36,1)]
                  ${
                    isActive && !isSend
                      ? 'bg-[#F0F0EB] opacity-100'
                      : 'bg-[#F0F0EB] opacity-0'
                  }
                `}
              />

              {/* Send highlight */}
              {isSend && (
                <span
                  className="
                    absolute inset-x-1 inset-y-0
                    rounded-full bg-[#EFFF4F]
                    transition-all duration-300
                    ease-[cubic-bezier(0.22,1,0.36,1)]
                  "
                />
              )}

              {/* Icon */}
              <span className="relative z-10 flex items-center justify-center">
                <Icon
                  size={20}
                  strokeWidth={isActive ? 2 : 1.6}
                  className={`
                    transition-transform duration-300
                    ease-[cubic-bezier(0.22,1,0.36,1)]
                    ${
                      isActive
                        ? 'scale-105'
                        : 'scale-100 group-hover:-translate-y-0.5'
                    }
                    ${isSend ? 'text-[#161616]' : ''}
                  `}
                />

                {item.id === 'transfers' && hasActiveTransfer && (
                  <span className="absolute -right-1 -top-0.5 h-[6px] w-[6px] rounded-full bg-[#B9D52A] ring-2 ring-white" />
                )}
              </span>

              {/* Label */}
              <span
                className={`
                  relative z-10 text-[10px]
                  leading-none tracking-[-0.2px]
                  whitespace-nowrap
                  transition-all duration-300
                  ${
                    isActive
                      ? 'font-semibold text-[#161616]'
                      : 'font-medium text-[#777872] group-hover:text-[#161616]'
                  }
                `}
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
