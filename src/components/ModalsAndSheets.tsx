import React, { useState } from 'react';
import {
  Camera,
  Check,
  File as FileIcon,
  FileText,
  Film,
  Image as ImageIcon,
  X,
} from 'lucide-react';
import {
  FileCategory,
  formatBytes,
  PROTOCOL_PORT,
  PROTOCOL_VERSION,
} from '../shared/protocol';
import { previewMockBridge } from '../services/previewMockBridge';
import { useLocalDropStore } from '../store/useLocalDropStore';
import { DeviceIcon } from './DeviceIcon';
import { QrCodeMatrix } from './QrCodeMatrix';

function fileIcon(category: FileCategory) {
  switch (category) {
    case 'video':
      return Film;
    case 'images':
      return ImageIcon;
    case 'documents':
      return FileText;
    default:
      return FileIcon;
  }
}

export const IncomingRequestSheet: React.FC = () => {
  const {
    incomingRequest,
    freeStorageBytes,
    acceptIncomingRequest,
    declineIncomingRequest,
  } = useLocalDropStore();

  if (!incomingRequest) return null;

  const enoughSpace =
    freeStorageBytes === null ||
    freeStorageBytes > incomingRequest.totalSize + 50 * 1024 * 1024;

  return (
    <div
      className="absolute inset-0 z-50 flex items-end justify-center bg-[#161616]/45 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="incoming-title"
    >
      <div className="w-full rounded-t-[28px] bg-[#FFFFFF] px-5 pt-3 pb-6 pb-safe border-t border-[#3A3A36]/20">
        <div
          aria-hidden="true"
          className="mx-auto mb-4 h-1 w-10 rounded-full bg-[#8B8C89]/50"
        />

        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-12 h-12 rounded-full bg-[#EAEAE3] flex items-center justify-center shrink-0">
              <DeviceIcon
                type={incomingRequest.sender.type}
                className="w-5 h-5 text-[#161616]"
                strokeWidth={1.5}
              />
            </div>
            <div className="min-w-0">
              <p className="text-[12px] text-[#5E5F5A]">Incoming transfer</p>
              <h2
                id="incoming-title"
                className="text-[19px] font-medium text-[#161616] truncate"
              >
                {incomingRequest.sender.name}
              </h2>
            </div>
          </div>

          <span className="text-[14px] font-medium text-[#161616] tabular-nums shrink-0 pt-1">
            {formatBytes(incomingRequest.totalSize).full}
          </span>
        </div>

        <ul className="mt-4 space-y-1.5 max-h-[190px] overflow-y-auto">
          {incomingRequest.files.map((file) => {
            const Icon = fileIcon(file.category);
            return (
              <li
                key={file.id}
                className="flex items-center justify-between gap-2 rounded-[16px] bg-[#EAEAE3] px-3.5 py-2.5"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Icon className="w-4 h-4 text-[#5E5F5A] shrink-0" strokeWidth={1.5} />
                  <span className="text-[13px] font-medium text-[#161616] truncate">
                    {file.name}
                  </span>
                </div>
                <span className="text-[12px] text-[#5E5F5A] tabular-nums shrink-0">
                  {formatBytes(file.size).full}
                </span>
              </li>
            );
          })}
        </ul>

        <p className="mt-3 text-[12px] text-[#5E5F5A] tabular-nums">
          {enoughSpace
            ? freeStorageBytes !== null
              ? `Saves to your LocalDrop folder · ${formatBytes(freeStorageBytes).full} free`
              : 'Saves to your LocalDrop folder'
            : 'Not enough free storage on this phone.'}
        </p>

        <div className="mt-5 grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => void declineIncomingRequest()}
            className="min-h-[52px] rounded-full border border-[#3A3A36]/25 bg-[#FFFFFF] text-[#161616] text-[15px] font-medium hover:bg-[#EAEAE3] active:scale-[0.98] transition-all cursor-pointer"
          >
            Decline
          </button>
          <button
            type="button"
            onClick={() => void acceptIncomingRequest()}
            disabled={!enoughSpace}
            className="min-h-[52px] rounded-full bg-[#161616] text-white text-[15px] font-medium hover:bg-[#2c2c28] active:scale-[0.98] transition-all disabled:opacity-40 cursor-pointer flex items-center justify-center gap-1.5"
          >
            <Check className="w-4 h-4" strokeWidth={1.75} />
            <span>Accept</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export const DeviceQrModal: React.FC = () => {
  const { showQrModal, setShowQrModal, localDeviceId, localDeviceName, localIp, localPort } =
    useLocalDropStore();

  if (!showQrModal) return null;

  const qrValue = JSON.stringify({
    v: PROTOCOL_VERSION,
    id: localDeviceId || 'local',
    name: localDeviceName,
    ip: localIp,
    port: localPort,
    type: 'phone',
  });

  return (
    <div
      className="absolute inset-0 z-50 flex items-center justify-center bg-[#161616]/45 p-5 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="device-qr-title"
    >
      <div className="w-full max-w-[320px] rounded-[28px] bg-[#FFFFFF] p-5 border border-[#3A3A36]/20 text-center">
        <div className="flex items-center justify-between">
          <h2 id="device-qr-title" className="text-[18px] font-medium text-[#161616]">
            {localDeviceName}
          </h2>
          <button
            type="button"
            onClick={() => setShowQrModal(false)}
            aria-label="Close QR code"
            className="min-w-[44px] min-h-[44px] -mr-2 rounded-full flex items-center justify-center text-[#5E5F5A] hover:bg-[#EAEAE3] cursor-pointer"
          >
            <X className="w-5 h-5" strokeWidth={1.5} />
          </button>
        </div>

        <p className="text-[13px] text-[#5E5F5A] mt-0.5 text-left tabular-nums">
          {localIp ? `${localIp}:${localPort}` : `Port ${localPort}`}
        </p>

        <div className="mt-5 flex justify-center rounded-[24px] bg-[#EAEAE3] p-5">
          <QrCodeMatrix value={qrValue} size={184} />
        </div>

        <p className="mt-4 text-[13px] text-[#5E5F5A] leading-relaxed">
          Scan from LocalDrop on another phone or computer to connect directly on this Wi-Fi.
        </p>

        <button
          type="button"
          onClick={() => setShowQrModal(false)}
          className="mt-5 w-full min-h-[48px] rounded-full bg-[#161616] text-white text-[14px] font-medium cursor-pointer"
        >
          Done
        </button>
      </div>
    </div>
  );
};

export const ScanQrModal: React.FC = () => {
  const { showScanModal, setShowScanModal, bridge } = useLocalDropStore();
  const [cameraGranted, setCameraGranted] = useState(false);

  if (!showScanModal) return null;

  const handleClose = () => {
    setCameraGranted(false);
    setShowScanModal(false);
  };

  const handleSimulateScan = () => {
    if (bridge?.mode === 'preview') {
      previewMockBridge.simulateQrScanPeer();
    }
    setCameraGranted(false);
    setShowScanModal(false);
  };

  return (
    <div
      className="absolute inset-0 z-50 flex items-end justify-center bg-[#161616]/45 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="scan-qr-title"
    >
      <div className="w-full rounded-t-[28px] bg-[#FFFFFF] px-5 pt-3 pb-6 pb-safe border-t border-[#3A3A36]/20">
        <div aria-hidden="true" className="mx-auto mb-4 h-1 w-10 rounded-full bg-[#8B8C89]/50" />
        <div className="flex items-center justify-between">
          <h2 id="scan-qr-title" className="text-[19px] font-medium text-[#161616]">
            Scan device QR
          </h2>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close scanner"
            className="min-w-[44px] min-h-[44px] -mr-2 rounded-full flex items-center justify-center text-[#5E5F5A] hover:bg-[#EAEAE3] cursor-pointer"
          >
            <X className="w-5 h-5" strokeWidth={1.5} />
          </button>
        </div>

        {!cameraGranted ? (
          <div className="mt-4 text-center py-4">
            <div className="mx-auto w-14 h-14 rounded-full bg-[#EAEAE3] flex items-center justify-center text-[#161616]">
              <Camera className="w-6 h-6" strokeWidth={1.5} />
            </div>
            <h3 className="mt-4 text-[17px] font-medium text-[#161616]">
              Camera access needed
            </h3>
            <p className="mt-1.5 text-[14px] text-[#5E5F5A] max-w-[270px] mx-auto leading-relaxed">
              LocalDrop uses your camera only while scanning a nearby device QR code. Nothing is recorded or uploaded.
            </p>
            <div className="mt-5 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => setCameraGranted(true)}
                className="w-full min-h-[50px] rounded-full bg-[#161616] text-white text-[15px] font-medium cursor-pointer"
              >
                Allow camera
              </button>
              <button
                type="button"
                onClick={handleClose}
                className="w-full min-h-[48px] rounded-full text-[#5E5F5A] text-[14px] font-normal cursor-pointer"
              >
                Not now
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            <div className="relative h-[220px] rounded-[24px] bg-[#5F605C] flex items-center justify-center overflow-hidden">
              <div className="w-40 h-40 rounded-[20px] border border-white/80" />
              <p className="absolute bottom-3 text-[12px] text-white/85">
                Point at the QR code on the other screen
              </p>
            </div>
            {bridge?.mode === 'preview' && (
              <button
                type="button"
                onClick={handleSimulateScan}
                className="w-full min-h-[50px] rounded-full bg-[#EFFF4F] text-[#161616] border border-[#3A3A36] text-[15px] font-medium cursor-pointer"
              >
                Simulate scanned device
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export const ManualIpModal: React.FC = () => {
  const { showManualIpModal, setShowManualIpModal, addManualPeer } = useLocalDropStore();
  const [ipValue, setIpValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (!showManualIpModal) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await addManualPeer(ipValue, PROTOCOL_PORT);
    if (!res.ok) {
      setError(res.error ?? 'Enter a valid IPv4 address');
    } else {
      setError(null);
      setIpValue('');
    }
  };

  return (
    <div
      className="absolute inset-0 z-50 flex items-end justify-center bg-[#161616]/45 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="manual-ip-title"
    >
      <div className="w-full rounded-t-[28px] bg-[#FFFFFF] px-5 pt-3 pb-6 pb-safe border-t border-[#3A3A36]/20">
        <div aria-hidden="true" className="mx-auto mb-4 h-1 w-10 rounded-full bg-[#8B8C89]/50" />
        <div className="flex items-center justify-between">
          <h2 id="manual-ip-title" className="text-[19px] font-medium text-[#161616]">
            Enter IP address
          </h2>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setShowManualIpModal(false);
            }}
            aria-label="Close IP dialog"
            className="min-w-[44px] min-h-[44px] -mr-2 rounded-full flex items-center justify-center text-[#5E5F5A] hover:bg-[#EAEAE3] cursor-pointer"
          >
            <X className="w-5 h-5" strokeWidth={1.5} />
          </button>
        </div>

        <p className="mt-1 text-[13px] text-[#5E5F5A]">
          Find the IP shown on the other device. Connects over port {PROTOCOL_PORT}.
        </p>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3">
          <div>
            <label htmlFor="manual-ip-input" className="sr-only">
              Local IPv4 address
            </label>
            <input
              id="manual-ip-input"
              type="text"
              inputMode="decimal"
              value={ipValue}
              onChange={(e) => {
                setIpValue(e.target.value);
                setError(null);
              }}
              placeholder="IPv4 address"
              className="w-full min-h-[52px] rounded-full bg-[#EAEAE3] px-5 text-[16px] text-[#161616] tabular-nums border border-transparent focus:border-[#161616] focus:outline-none"
            />
            {error && (
              <p role="alert" className="mt-2 px-2 text-[12px] text-[#A8382D]">
                {error}
              </p>
            )}
          </div>

          <button
            type="submit"
            className="w-full min-h-[52px] rounded-full bg-[#161616] text-white text-[15px] font-medium hover:bg-[#2c2c28] active:scale-[0.98] transition-all cursor-pointer"
          >
            Connect
          </button>
        </form>
      </div>
    </div>
  );
};
