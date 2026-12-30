import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  Check,
  File as FileIcon,
  Folder,
  Film,
  Image as ImageIcon,
  Trash2,
} from 'lucide-react';
import {
  classifyFileCategory,
  FileDescriptor,
  formatBytes,
  sanitizeRelativePath,
} from '../shared/protocol';
import { previewMockBridge } from '../services/previewMockBridge';
import { useLocalDropStore } from '../store/useLocalDropStore';
import { DeviceIcon } from './DeviceIcon';

type FileWithRelativePath = File & { webkitRelativePath?: string };

export const SendScreen: React.FC = () => {
  const {
    bridge,
    peers,
    selectedFiles,
    selectedPeerId,
    addSelectedFiles,
    removeSelectedFile,
    clearSelectedFiles,
    setSelectedPeerId,
    startSendTransfer,
    setShowManualIpModal,
  } = useLocalDropStore();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  const totalSelectedBytes = selectedFiles.reduce((acc, f) => acc + f.size, 0);

  const groupedSelection = useMemo(() => {
    const folders = new Map<string, { id: string; name: string; files: FileDescriptor[]; totalSize: number }>();
    const singles: FileDescriptor[] = [];
    for (const file of selectedFiles) {
      if (file.folderId && file.relativePath && file.relativePath.includes('/')) {
        const rootName = file.relativePath.split('/')[0];
        const existing = folders.get(file.folderId);
        if (existing) {
          existing.files.push(file);
          existing.totalSize += file.size;
        } else {
          folders.set(file.folderId, {
            id: file.folderId,
            name: rootName,
            files: [file],
            totalSize: file.size,
          });
        }
      } else {
        singles.push(file);
      }
    }
    return { folders: Array.from(folders.values()), singles };
  }, [selectedFiles]);

  const handleNativeFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const mapped = Array.from(fileList).map((f, idx) => ({
      id: `local-${Date.now()}-${idx}`,
      name: f.name,
      size: f.size,
      mimeType: f.type || 'application/octet-stream',
      category: classifyFileCategory(f.name, f.type),
    }));
    addSelectedFiles(mapped);
    setError(null);
    e.target.value = '';
  };

  const handleNativeFolderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const folderId = `fld-${Date.now()}`;
    const mapped = Array.from(fileList).map((raw, idx) => {
      const f = raw as FileWithRelativePath;
      const relRaw = f.webkitRelativePath || f.name;
      const relativePath = sanitizeRelativePath(relRaw);
      return {
        id: `local-fld-${Date.now()}-${idx}`,
        name: f.name,
        size: f.size,
        mimeType: f.type || 'application/octet-stream',
        category: classifyFileCategory(f.name, f.type),
        folderId,
        relativePath,
      };
    });
    addSelectedFiles(mapped);
    setError(null);
    e.target.value = '';
  };

  const handleRemoveFolder = (folderId: string) => {
    for (const file of selectedFiles) {
      if (file.folderId === folderId) {
        removeSelectedFile(file.id);
      }
    }
  };

  const handleQuickAdd = (kind: 'files' | 'photos' | 'videos' | 'folder') => {
    if (bridge?.mode === 'preview') {
      addSelectedFiles(previewMockBridge.getSampleFiles(kind));
      setError(null);
      return;
    }
    if (kind === 'folder') {
      folderInputRef.current?.click();
      return;
    }
    fileInputRef.current?.click();
  };

  const handleSend = async () => {
    const result = await startSendTransfer();
    if (!result.ok) {
      setError(result.error ?? 'Could not start transfer.');
    } else {
      setError(null);
    }
  };

  const pickerTiles: Array<{
    id: 'files' | 'photos' | 'videos' | 'folder';
    label: string;
    subtitle: string;
    icon: React.FC<{ className?: string; strokeWidth?: number }>;
  }> = [
    { id: 'files', label: 'Files', subtitle: 'Docs & PDFs', icon: FileIcon },
    { id: 'photos', label: 'Photos', subtitle: 'JPG, PNG, DNG', icon: ImageIcon },
    { id: 'videos', label: 'Videos', subtitle: 'MP4, MOV, 4K', icon: Film },
    { id: 'folder', label: 'Folder', subtitle: 'Keep structure', icon: Folder },
  ];

  const folderDirAttrs = { webkitdirectory: '', directory: '' } as Record<string, string>;

  return (
    <div className="px-4 pt-3 pb-6 space-y-5">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        onChange={handleNativeFileChange}
        className="hidden"
        aria-hidden="true"
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        {...folderDirAttrs}
        onChange={handleNativeFolderChange}
        className="hidden"
        aria-hidden="true"
      />

      {/* Step 1: Choose what to send */}
      <section aria-label="Pick items to send">
        <div className="flex items-end justify-between mb-3">
          <div>
            <h2 className="text-[17px] font-medium text-[#161616]">1. Pick items</h2>
            <p className="text-[13px] text-[#5E5F5A]">
              Up to 3 files stream at once over Wi-Fi
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => folderInputRef.current?.click()}
              className="min-h-[40px] px-3 rounded-full bg-[#EAEAE3] text-[13px] font-medium text-[#161616] hover:bg-[#8B8C89]/25 transition-colors cursor-pointer whitespace-nowrap"
            >
              Folder
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[40px] px-3.5 rounded-full bg-[#EAEAE3] text-[13px] font-medium text-[#161616] hover:bg-[#8B8C89]/25 transition-colors cursor-pointer whitespace-nowrap"
            >
              Browse
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          {pickerTiles.map((tile) => {
            const Icon = tile.icon;
            return (
              <button
                key={tile.id}
                type="button"
                onClick={() => handleQuickAdd(tile.id)}
                aria-label={`Add ${tile.label}`}
                className="min-h-[84px] text-left rounded-[24px] bg-[#FFFFFF] border border-[#3A3A36]/12 p-4 hover:bg-[#EAEAE3] active:scale-[0.98] transition-all flex flex-col justify-between cursor-pointer"
              >
                <div className="w-9 h-9 rounded-full bg-[#EAEAE3] flex items-center justify-center text-[#161616]">
                  <Icon className="w-[18px] h-[18px]" strokeWidth={1.5} />
                </div>
                <div className="mt-2.5">
                  <p className="text-[15px] font-medium text-[#161616] leading-tight">
                    {tile.label}
                  </p>
                  <p className="text-[12px] text-[#5E5F5A] mt-0.5">{tile.subtitle}</p>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Selected queue */}
      {selectedFiles.length > 0 && (
        <section
          aria-label="Selected files"
          className="rounded-[24px] bg-[#EAEAE3] border border-[#3A3A36]/12 p-4 space-y-2.5"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-[14px] font-medium text-[#161616] tabular-nums">
              {groupedSelection.folders.length + groupedSelection.singles.length}{' '}
              {groupedSelection.folders.length + groupedSelection.singles.length === 1
                ? 'item'
                : 'items'}{' '}
              · {formatBytes(totalSelectedBytes).full}
            </h3>
            <button
              type="button"
              onClick={clearSelectedFiles}
              className="min-h-[36px] px-2.5 text-[12px] font-normal text-[#5E5F5A] hover:text-[#161616] cursor-pointer"
            >
              Clear all
            </button>
          </div>

          <ul className="space-y-1.5">
            {groupedSelection.folders.map((folder) => (
              <li
                key={folder.id}
                className="flex items-center justify-between gap-2 rounded-[16px] bg-[#FFFFFF] pl-3.5 pr-1 py-1.5 border border-[#3A3A36]/8"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-full bg-[#EAEAE3] flex items-center justify-center text-[#161616] shrink-0">
                    <Folder className="w-4 h-4" strokeWidth={1.5} />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-[#161616] truncate">
                      {folder.name}
                    </p>
                    <p className="text-[11px] text-[#5E5F5A] tabular-nums">
                      {folder.files.length} {folder.files.length === 1 ? 'file' : 'files'} ·{' '}
                      {formatBytes(folder.totalSize).full}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleRemoveFolder(folder.id)}
                  aria-label={`Remove folder ${folder.name}`}
                  className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-[#5E5F5A] hover:text-[#A8382D] hover:bg-[#EAEAE3] transition-colors shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" strokeWidth={1.5} />
                </button>
              </li>
            ))}

            {groupedSelection.singles.map((file) => (
              <li
                key={file.id}
                className="flex items-center justify-between gap-2 rounded-[16px] bg-[#FFFFFF] pl-3.5 pr-1 py-1.5 border border-[#3A3A36]/8"
              >
                <div className="min-w-0">
                  <p className="text-[13px] font-medium text-[#161616] truncate">
                    {file.name}
                  </p>
                  <p className="text-[11px] text-[#5E5F5A] tabular-nums">
                    {formatBytes(file.size).full}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => removeSelectedFile(file.id)}
                  aria-label={`Remove ${file.name}`}
                  className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-[#5E5F5A] hover:text-[#A8382D] hover:bg-[#EAEAE3] transition-colors shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" strokeWidth={1.5} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Step 2: Choose nearby device */}
      <section aria-label="Choose a device">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-[17px] font-medium text-[#161616]">2. Choose device</h2>
          <button
            type="button"
            onClick={() => setShowManualIpModal(true)}
            className="min-h-[40px] px-3 rounded-full text-[13px] font-normal text-[#5E5F5A] hover:text-[#161616] hover:bg-[#EAEAE3] transition-colors cursor-pointer whitespace-nowrap"
          >
            Enter IP
          </button>
        </div>

        {peers.length === 0 ? (
          <div className="rounded-[24px] bg-[#EAEAE3] border border-[#3A3A36]/12 px-4 py-6 text-center">
            <p className="text-[14px] text-[#5E5F5A]">
              No devices discovered yet. Wait a moment or tap Enter IP.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {peers.map((peer) => {
              const selected = selectedPeerId === peer.id;
              return (
                <button
                  key={peer.id}
                  type="button"
                  onClick={() => {
                    setSelectedPeerId(peer.id);
                    setError(null);
                  }}
                  aria-pressed={selected}
                  className={`w-full min-h-[68px] flex items-center justify-between gap-3 rounded-[24px] p-3.5 text-left transition-all cursor-pointer border ${
                    selected
                      ? 'bg-[#FFFFFF] border-[#161616]'
                      : 'bg-[#FFFFFF] border-[#3A3A36]/12 hover:bg-[#EAEAE3]'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-11 h-11 rounded-full flex items-center justify-center shrink-0 ${
                        selected ? 'bg-[#161616] text-white' : 'bg-[#EAEAE3] text-[#161616]'
                      }`}
                    >
                      <DeviceIcon type={peer.type} className="w-5 h-5" strokeWidth={1.5} />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[15px] font-medium text-[#161616] truncate">
                        {peer.name}
                      </p>
                      <p className="text-[12px] text-[#5E5F5A] tabular-nums truncate">
                        {peer.ip} · {peer.platform ?? 'LocalDrop'}
                      </p>
                    </div>
                  </div>

                  <span
                    aria-hidden="true"
                    className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 border ${
                      selected
                        ? 'bg-[#161616] border-[#161616] text-white'
                        : 'border-[#3A3A36]/25 bg-transparent'
                    }`}
                  >
                    {selected && <Check className="w-3.5 h-3.5" strokeWidth={2} />}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {error && (
        <p role="alert" className="text-[13px] font-medium text-[#A8382D] px-1">
          {error}
        </p>
      )}

      {/* Primary accent Send CTA */}
      <button
        type="button"
        onClick={() => void handleSend()}
        className="w-full min-h-[54px] rounded-full bg-[#EFFF4F] text-[#161616] border border-[#3A3A36] text-[16px] font-medium flex items-center justify-center gap-2 hover:brightness-95 active:scale-[0.99] transition-all cursor-pointer"
      >
        <ArrowUp className="w-5 h-5" strokeWidth={1.75} />
        <span>
          {selectedFiles.length > 0
            ? `Send ${selectedFiles.length} ${selectedFiles.length === 1 ? 'item' : 'items'} (${formatBytes(totalSelectedBytes).full})`
            : 'Send files'}
        </span>
      </button>
    </div>
  );
};
