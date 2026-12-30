import React, { useState } from 'react';
import {
  Check,
  Folder,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { formatBytes } from '../shared/protocol';
import { SAVE_FOLDER_OPTIONS, useLocalDropStore } from '../store/useLocalDropStore';
import { DeviceIcon } from './DeviceIcon';

export const SettingsScreen: React.FC = () => {
  const {
    localDeviceName,
    saveFolderId,
    freeStorageBytes,
    autoAcceptTrusted,
    wifiOnly,
    peers,
    updateDeviceName,
    setSaveFolderId,
    setAutoAcceptTrusted,
    setWifiOnly,
    removeTrustedPeer,
  } = useLocalDropStore();

  const [nameDraft, setNameDraft] = useState(localDeviceName);
  const [nameError, setNameError] = useState<string | null>(null);
  const [savedFlag, setSavedFlag] = useState(false);

  const trustedPeers = peers.filter((p) => p.trusted);

  const handleSaveName = (e: React.FormEvent) => {
    e.preventDefault();
    const res = updateDeviceName(nameDraft);
    if (!res.ok) {
      setNameError(res.error ?? 'Invalid device name');
      setSavedFlag(false);
    } else {
      setNameError(null);
      setSavedFlag(true);
      window.setTimeout(() => setSavedFlag(false), 1800);
    }
  };

  return (
    <div className="px-4 pt-3 pb-6 space-y-4">
      {/* Device name */}
      <section
        aria-label="Device name"
        className="rounded-[24px] bg-[#FFFFFF] border border-[#3A3A36]/12 p-4"
      >
        <h2 className="text-[16px] font-medium text-[#161616]">Device name</h2>
        <p className="mt-0.5 text-[13px] text-[#5E5F5A]">
          Shown to other phones and computers on your Wi-Fi.
        </p>

        <form onSubmit={handleSaveName} className="mt-3 flex items-center gap-2">
          <input
            type="text"
            value={nameDraft}
            onChange={(e) => {
              setNameDraft(e.target.value);
              setNameError(null);
              setSavedFlag(false);
            }}
            aria-label="Device name"
            maxLength={32}
            className="flex-1 min-w-0 min-h-[48px] rounded-full bg-[#EAEAE3] px-4 text-[15px] text-[#161616] border border-transparent focus:border-[#161616] focus:outline-none"
          />
          <button
            type="submit"
            className="min-h-[48px] px-5 rounded-full bg-[#161616] text-white text-[14px] font-medium shrink-0 hover:bg-[#2c2c28] active:scale-[0.98] transition-all cursor-pointer flex items-center gap-1.5"
          >
            {savedFlag ? (
              <>
                <Check className="w-4 h-4" strokeWidth={1.75} />
                <span>Saved</span>
              </>
            ) : (
              <span>Save</span>
            )}
          </button>
        </form>
        {nameError && (
          <p role="alert" className="mt-2 text-[12px] text-[#A8382D]">
            {nameError}
          </p>
        )}
      </section>

      {/* Save folder */}
      <section
        aria-label="Save folder"
        className="rounded-[24px] bg-[#FFFFFF] border border-[#3A3A36]/12 p-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-[16px] font-medium text-[#161616]">Save folder</h2>
            <p className="mt-0.5 text-[13px] text-[#5E5F5A]">
              Incoming files never overwrite existing names.
            </p>
          </div>
          {freeStorageBytes !== null && (
            <span className="text-[12px] text-[#5E5F5A] tabular-nums shrink-0 pt-0.5">
              {formatBytes(freeStorageBytes).full} free
            </span>
          )}
        </div>

        <div className="mt-3 space-y-1.5">
          {SAVE_FOLDER_OPTIONS.map((folder) => {
            const active = saveFolderId === folder.id;
            return (
              <button
                key={folder.id}
                type="button"
                onClick={() => setSaveFolderId(folder.id)}
                aria-pressed={active}
                className={`w-full min-h-[52px] rounded-[18px] px-3.5 py-2.5 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                  active ? 'bg-[#EAEAE3] border border-[#161616]/25' : 'bg-[#EAEAE3]/45 hover:bg-[#EAEAE3]'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <Folder className="w-4 h-4 text-[#5E5F5A] shrink-0" strokeWidth={1.5} />
                  <div className="min-w-0">
                    <p className="text-[14px] font-medium text-[#161616] truncate">
                      {folder.label}
                    </p>
                  </div>
                </div>
                {active && <Check className="w-4 h-4 text-[#161616] shrink-0" strokeWidth={1.75} />}
              </button>
            );
          })}
        </div>
      </section>

      {/* Trusted devices */}
      <section
        aria-label="Trusted devices"
        className="rounded-[24px] bg-[#FFFFFF] border border-[#3A3A36]/12 p-4"
      >
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-[#161616]" strokeWidth={1.5} />
          <h2 className="text-[16px] font-medium text-[#161616]">Trusted devices</h2>
        </div>

        {trustedPeers.length === 0 ? (
          <p className="mt-3 text-[13px] text-[#5E5F5A] rounded-[16px] bg-[#EAEAE3]/60 px-3.5 py-3">
            No trusted devices yet. Every incoming transfer will ask for your approval.
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {trustedPeers.map((peer) => (
              <li
                key={peer.id}
                className="flex items-center justify-between gap-3 rounded-[18px] bg-[#EAEAE3]/60 pl-3 pr-1.5 py-1.5"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-9 h-9 rounded-full bg-[#FFFFFF] flex items-center justify-center shrink-0">
                    <DeviceIcon type={peer.type} className="w-4 h-4 text-[#161616]" strokeWidth={1.5} />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[14px] font-medium text-[#161616] truncate">
                      {peer.name}
                    </p>
                    <p className="text-[11px] text-[#5E5F5A] tabular-nums truncate">
                      {peer.ip}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => removeTrustedPeer(peer.id)}
                  aria-label={`Remove ${peer.name} from trusted devices`}
                  className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-[#5E5F5A] hover:text-[#A8382D] hover:bg-[#FFFFFF] transition-colors shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" strokeWidth={1.5} />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="mt-4 pt-3 border-t border-[#3A3A36]/10 space-y-2">
          <label className="flex items-center justify-between gap-3 min-h-[48px] cursor-pointer">
            <span className="text-[14px] text-[#161616]">Auto-accept from trusted</span>
            <input
              type="checkbox"
              checked={autoAcceptTrusted}
              onChange={(e) => setAutoAcceptTrusted(e.target.checked)}
              className="sr-only"
            />
            <span
              aria-hidden="true"
              className={`w-11 h-6 rounded-full p-0.5 transition-colors flex items-center ${
                autoAcceptTrusted ? 'bg-[#161616] justify-end' : 'bg-[#8B8C89]/40 justify-start'
              }`}
            >
              <span className="w-5 h-5 rounded-full bg-white block" />
            </span>
          </label>

          <label className="flex items-center justify-between gap-3 min-h-[48px] cursor-pointer">
            <span className="text-[14px] text-[#161616]">Wi-Fi and hotspot only</span>
            <input
              type="checkbox"
              checked={wifiOnly}
              onChange={(e) => setWifiOnly(e.target.checked)}
              className="sr-only"
            />
            <span
              aria-hidden="true"
              className={`w-11 h-6 rounded-full p-0.5 transition-colors flex items-center ${
                wifiOnly ? 'bg-[#161616] justify-end' : 'bg-[#8B8C89]/40 justify-start'
              }`}
            >
              <span className="w-5 h-5 rounded-full bg-white block" />
            </span>
          </label>
        </div>
      </section>

      {/* Permissions explanation */}
      <section
        aria-label="Permissions"
        className="rounded-[24px] bg-[#EAEAE3] border border-[#3A3A36]/12 p-4"
      >
        <h2 className="text-[14px] font-medium text-[#161616]">Permissions</h2>
        <p className="mt-1.5 text-[13px] text-[#5E5F5A] leading-relaxed">
          LocalDrop only asks when needed: Wi-Fi multicast to find nearby devices, notifications to show progress with the screen off, and the camera solely to scan QR codes.
        </p>
      </section>
    </div>
  );
};
