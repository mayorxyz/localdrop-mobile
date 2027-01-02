import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  ViewToken,
} from 'react-native';
import { usePathname, useRouter } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system';
import {
  ArrowUp,
  ArrowUpDown,
  Check,
  Copy,
  File as FileIcon,
  Folder,
  FolderOpen,
  Image as ImageIcon,
  LayoutGrid,
  List,
  MessageSquare,
  Music,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  Smartphone,
  Trash2,
  Video,
  X,
} from 'lucide-react-native';
import { NativeInstalledApp, NativeMediaItem } from 'localdrop-native';
import { DeviceIcon } from '../../src/components/DeviceIcon';
import { TopSCurveHeader } from '../../src/components/TopSCurveHeader';
import {
  checkMediaPermission,
  MediaPermissionKind,
  MediaPermissionState,
  openAppPermissionSettings,
  requestMediaPermission,
} from '../../src/services/permissions';
import {
  copyTextToClipboard,
  enumerateNativeSafFolder,
  getInstalledApps,
  getNativeMediaThumbnail,
  queryNativeMedia,
} from '../../src/services/transport';
import {
  classifyFileCategory,
  FileDescriptor,
  formatBytes,
  groupTransferFilesIntoRows,
  MAX_TEXT_MESSAGE_BYTES,
  sanitizeFileName,
  utf8ByteLength,
} from '../../src/shared/protocol';
import { useLocalDropStore } from '../../src/store/useLocalDropStore';
import { nextUniqueId } from '../../src/utils/transferOptimization';
import { fonts, radius, ThemeColors, TOUCH_TARGET_MIN } from '../../src/theme/tokens';
import { useTheme } from '../../src/theme/useTheme';

type SendTab = 'apps' | 'images' | 'videos' | 'audio' | 'files' | 'folders' | 'text';

const TABS: Array<{ id: SendTab; label: string }> = [
  { id: 'apps', label: 'Apps' },
  { id: 'images', label: 'Images' },
  { id: 'videos', label: 'Videos' },
  { id: 'audio', label: 'Audio' },
  { id: 'files', label: 'Files' },
  { id: 'folders', label: 'Folders' },
  { id: 'text', label: 'Text' },
];

const MEDIA_TABS: MediaPermissionKind[] = ['images', 'videos', 'audio'];
const MEDIA_PAGE_SIZE = 90;
const GRID_GAP = 6;
const GRID_PADDING = 16;
const GRID_COLS = 3;
const THUMB_BUFFER_BEFORE = 9;
const THUMB_BUFFER_AFTER = 12;
const THUMB_WORKER_CONCURRENCY = 3;
const MEDIA_VIEW_PREF_FILE = FileSystem.documentDirectory
  ? `${FileSystem.documentDirectory}localdrop-media-view.json`
  : null;

type MediaSortMode = 'newest' | 'oldest' | 'nameAsc' | 'nameDesc' | 'largest' | 'smallest';
type MediaViewModeMap = Record<'images' | 'videos', 'grid' | 'list'>;

const DEFAULT_MEDIA_VIEW_MODE: MediaViewModeMap = {
  images: 'grid',
  videos: 'grid',
};

const SORT_OPTIONS: Array<{ id: MediaSortMode; label: string }> = [
  { id: 'newest', label: 'Newest first' },
  { id: 'oldest', label: 'Oldest first' },
  { id: 'nameAsc', label: 'Name A–Z' },
  { id: 'nameDesc', label: 'Name Z–A' },
  { id: 'largest', label: 'Largest' },
  { id: 'smallest', label: 'Smallest' },
];

function sortMediaItems(items: NativeMediaItem[], mode: MediaSortMode): NativeMediaItem[] {
  const copy = [...items];
  switch (mode) {
    case 'newest':
      return copy.sort((a, b) => b.dateModifiedMs - a.dateModifiedMs);
    case 'oldest':
      return copy.sort((a, b) => a.dateModifiedMs - b.dateModifiedMs);
    case 'nameAsc':
      return copy.sort((a, b) => a.fileName.localeCompare(b.fileName, undefined, { sensitivity: 'accent', numeric: true }));
    case 'nameDesc':
      return copy.sort((a, b) => a.fileName.localeCompare(b.fileName, undefined, { sensitivity: 'accent', numeric: true }) * -1);
    case 'largest':
      return copy.sort((a, b) => b.size - a.size);
    case 'smallest':
      return copy.sort((a, b) => a.size - b.size);
    default:
      return copy;
  }
}

function formatDate(dateMs: number): string {
  if (!dateMs || !Number.isFinite(dateMs)) return '';
  const date = new Date(dateMs);
  if (isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatDuration(durationMs: number): string {
  if (!durationMs || !Number.isFinite(durationMs) || durationMs <= 0) return '';
  const totalSec = Math.floor(durationMs / 1000);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

interface MediaGridTileProps {
  item: NativeMediaItem;
  kind: 'images' | 'videos';
  size: number;
  selected: boolean;
  thumbnailUri?: string;
  onToggle: (item: NativeMediaItem) => void;
  colors: ThemeColors;
  styles: ReturnType<typeof createStyles>;
}

const MediaGridTile = React.memo(function MediaGridTile({
  item,
  kind,
  size,
  selected,
  thumbnailUri,
  onToggle,
  colors,
  styles,
}: MediaGridTileProps) {
  const durationLabel = kind === 'videos' ? formatDuration(item.durationMs) : '';
  return (
    <Pressable
      onPress={() => onToggle(item)}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: selected }}
      accessibilityLabel={item.fileName}
      style={[
        styles.gridTile,
        { width: size, height: size },
        selected && styles.gridTileSelected,
      ]}
    >
      {thumbnailUri ? (
        <Image source={{ uri: thumbnailUri }} style={styles.gridImage} resizeMode="cover" />
      ) : (
        <View style={styles.gridFallback}>
          {kind === 'videos' ? (
            <Video size={22} color={colors.muted} strokeWidth={1.5} />
          ) : (
            <ImageIcon size={22} color={colors.muted} strokeWidth={1.5} />
          )}
        </View>
      )}
      {durationLabel ? (
        <View style={styles.durationBadge}>
          <Text style={styles.durationText}>{durationLabel}</Text>
        </View>
      ) : null}
      <View
        style={[
          styles.gridCheck,
          selected ? styles.gridCheckActive : styles.gridCheckIdle,
        ]}
      >
        {selected ? <Check size={13} color={colors.onInk} strokeWidth={2.5} /> : null}
      </View>
    </Pressable>
  );
});

interface MediaListItemProps {
  item: NativeMediaItem;
  kind: 'images' | 'videos';
  selected: boolean;
  thumbnailUri?: string;
  onToggle: (item: NativeMediaItem) => void;
  colors: ThemeColors;
  styles: ReturnType<typeof createStyles>;
}

const MediaListItem = React.memo(function MediaListItem({
  item,
  kind,
  selected,
  thumbnailUri,
  onToggle,
  colors,
  styles,
}: MediaListItemProps) {
  const durationLabel = kind === 'videos' ? formatDuration(item.durationMs) : '';
  const dateLabel = formatDate(item.dateModifiedMs);
  const sizeLabel = formatBytes(item.size).full;
  const metaParts = [sizeLabel, dateLabel, durationLabel].filter(Boolean);

  return (
    <Pressable
      onPress={() => onToggle(item)}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: selected }}
      accessibilityLabel={item.fileName}
      style={[styles.listRow, selected && styles.listRowSelected]}
    >
      <View style={styles.mediaListThumbWrap}>
        {thumbnailUri ? (
          <Image source={{ uri: thumbnailUri }} style={styles.mediaListThumb} resizeMode="cover" />
        ) : (
          <View style={styles.gridFallback}>
            {kind === 'videos' ? (
              <Video size={18} color={colors.muted} strokeWidth={1.5} />
            ) : (
              <ImageIcon size={18} color={colors.muted} strokeWidth={1.5} />
            )}
          </View>
        )}
        {durationLabel && kind === 'videos' ? (
          <View style={styles.durationBadgeSmall}>
            <Text style={styles.durationTextSmall}>{durationLabel}</Text>
          </View>
        ) : null}
      </View>
      <View style={styles.flex1}>
        <Text style={styles.rowTitle} numberOfLines={2}>
          {item.fileName}
        </Text>
        <Text style={styles.rowMeta} numberOfLines={2}>
          {metaParts.join(' · ')}
        </Text>
      </View>
      <View style={[styles.checkCircle, selected && styles.checkCircleActive]}>
        {selected ? <Check size={14} color={colors.onInk} strokeWidth={2.5} /> : null}
      </View>
    </Pressable>
  );
});

export default function SendScreen() {
  const router = useRouter();
  const pathname = usePathname();
  const { width: windowWidth } = useWindowDimensions();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const {
    peers,
    textMessages,
    selectedFiles,
    selectedFolders,
    selectedApps,
    selectedPeerId,
    addSelectedFiles,
    sharedIntentPickerPending,
    consumeSharedIntentPicker,
    toggleSelectedFile,
    addSelectedFolder,
    removeSelectedFolder,
    toggleSelectedApp,
    removeSelectedFile,
    clearSelectedFiles,
    setSelectedPeerId,
    sendSelectedFiles,
    sendTextMessage,
    clearTextHistory,
  } = useLocalDropStore();

  const [activeTab, setActiveTab] = useState<SendTab>('images');
  const [mediaViewMode, setMediaViewMode] = useState<MediaViewModeMap>(DEFAULT_MEDIA_VIEW_MODE);
  const [mediaSortMode, setMediaSortMode] = useState<Record<'images' | 'videos', MediaSortMode>>({
    images: 'newest',
    videos: 'newest',
  });
  const [sortModalKind, setSortModalKind] = useState<'images' | 'videos' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [pickerModalOpen, setPickerModalOpen] = useState(false);
  const [pickerMode, setPickerMode] = useState<'files' | 'text'>('files');
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderNotice, setFolderNotice] = useState<string | null>(null);
  const [textDraft, setTextDraft] = useState('');
  const [textSending, setTextSending] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const textListRef = useRef<FlatList>(null);

  // Apps tab state
  const [apps, setApps] = useState<NativeInstalledApp[]>([]);
  const [appsLoaded, setAppsLoaded] = useState(false);
  const [appsLoading, setAppsLoading] = useState(false);
  const [appsSearch, setAppsSearch] = useState('');

  // Media tabs state
  const [mediaPerm, setMediaPerm] = useState<Partial<Record<MediaPermissionKind, MediaPermissionState>>>({});
  const [mediaItems, setMediaItems] = useState<Record<MediaPermissionKind, NativeMediaItem[]>>({
    images: [],
    videos: [],
    audio: [],
  });
  const [mediaLoaded, setMediaLoaded] = useState<Record<MediaPermissionKind, boolean>>({
    images: false,
    videos: false,
    audio: false,
  });
  const [mediaLoading, setMediaLoading] = useState<Record<MediaPermissionKind, boolean>>({
    images: false,
    videos: false,
    audio: false,
  });
  const [mediaLoadingMore, setMediaLoadingMore] = useState<Record<MediaPermissionKind, boolean>>({
    images: false,
    videos: false,
    audio: false,
  });
  const [mediaHasMore, setMediaHasMore] = useState<Record<MediaPermissionKind, boolean>>({
    images: true,
    videos: true,
    audio: true,
  });
  const [thumbMap, setThumbMap] = useState<Record<string, string>>({});

  const mediaNextOffsetRef = useRef<Record<MediaPermissionKind, number>>({
    images: 0,
    videos: 0,
    audio: 0,
  });
  const mediaFetchingMoreRef = useRef<Record<MediaPermissionKind, boolean>>({
    images: false,
    videos: false,
    audio: false,
  });

  const sortedImages = useMemo(
    () => sortMediaItems(mediaItems.images, mediaSortMode.images),
    [mediaItems.images, mediaSortMode.images]
  );
  const sortedVideos = useMemo(
    () => sortMediaItems(mediaItems.videos, mediaSortMode.videos),
    [mediaItems.videos, mediaSortMode.videos]
  );

  const activeTabRef = useRef<SendTab>(activeTab);
  activeTabRef.current = activeTab;
  const sortedMediaRef = useRef<Record<'images' | 'videos', NativeMediaItem[]>>({
    images: sortedImages,
    videos: sortedVideos,
  });
  sortedMediaRef.current = { images: sortedImages, videos: sortedVideos };

  const visibleRangeRef = useRef<Record<'images' | 'videos', { minIndex: number; maxIndex: number }>>({
    images: { minIndex: 0, maxIndex: 23 },
    videos: { minIndex: 0, maxIndex: 23 },
  });
  const thumbMapRef = useRef<Record<string, string>>({});
  const failedThumbsRef = useRef<Set<string>>(new Set());
  const thumbQueueRef = useRef<Array<{ uriString: string; kind: 'images' | 'videos' }>>([]);
  const thumbInFlightRef = useRef<Map<string, { kind: 'images' | 'videos'; cancelled: boolean }>>(
    new Map()
  );
  const activeThumbWorkersRef = useRef(0);
  const thumbEpochRef = useRef(0);

  const onlinePeers = useMemo(() => peers.filter((p) => p.online), [peers]);

  const tileSize = useMemo(() => {
    const inner = Math.max(240, windowWidth - GRID_PADDING * 2 - GRID_GAP * (GRID_COLS - 1));
    return Math.floor(inner / GRID_COLS);
  }, [windowWidth]);

  // Restore saved Grid/List view choice per tab on mount.
  useEffect(() => {
    if (!MEDIA_VIEW_PREF_FILE) return;
    let active = true;
    void (async () => {
      try {
        const info = await FileSystem.getInfoAsync(MEDIA_VIEW_PREF_FILE);
        if (!info.exists) return;
        const raw = await FileSystem.readAsStringAsync(MEDIA_VIEW_PREF_FILE);
        const parsed = JSON.parse(raw) as Partial<MediaViewModeMap>;
        if (!active) return;
        setMediaViewMode({
          images: parsed.images === 'list' ? 'list' : 'grid',
          videos: parsed.videos === 'list' ? 'list' : 'grid',
        });
      } catch {
        // Ignore unreadable preference file and keep defaults.
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const updateMediaViewMode = useCallback((kind: 'images' | 'videos', nextMode: 'grid' | 'list') => {
    visibleRangeRef.current[kind] = { minIndex: 0, maxIndex: 23 };
    setMediaViewMode((prev) => {
      const updated = { ...prev, [kind]: nextMode };
      if (MEDIA_VIEW_PREF_FILE) {
        void FileSystem.writeAsStringAsync(MEDIA_VIEW_PREF_FILE, JSON.stringify(updated)).catch(
          () => undefined
        );
      }
      return updated;
    });
  }, []);

  const cancelAllThumbnailLoads = useCallback(() => {
    thumbEpochRef.current += 1;
    thumbQueueRef.current = [];
    for (const token of thumbInFlightRef.current.values()) {
      token.cancelled = true;
    }
    thumbInFlightRef.current.clear();
  }, []);

  const releasePickerThumbnails = useCallback(() => {
    cancelAllThumbnailLoads();
    thumbMapRef.current = {};
    failedThumbsRef.current.clear();
    setThumbMap((prev) => (Object.keys(prev).length === 0 ? prev : {}));
  }, [cancelAllThumbnailLoads]);

  const scheduleVisibleThumbnails = useCallback((kind: 'images' | 'videos') => {
    if (activeTabRef.current !== kind) return;
    const items = sortedMediaRef.current[kind];
    if (items.length === 0) {
      thumbQueueRef.current = [];
      for (const [uri, token] of thumbInFlightRef.current.entries()) {
        if (token.kind === kind) {
          token.cancelled = true;
          thumbInFlightRef.current.delete(uri);
        }
      }
      return;
    }

    const range = visibleRangeRef.current[kind];
    const startIdx = Math.max(0, range.minIndex - THUMB_BUFFER_BEFORE);
    const endIdx = Math.min(items.length - 1, range.maxIndex + THUMB_BUFFER_AFTER);

    const nearScreenUris = new Set<string>();
    const orderedCandidates: string[] = [];

    // Prioritize visible items first, then look-ahead below, then look-behind above.
    const visStart = Math.max(startIdx, Math.min(range.minIndex, items.length - 1));
    const visEnd = Math.min(endIdx, Math.max(visStart, range.maxIndex));
    for (let i = visStart; i <= visEnd; i++) {
      const uri = items[i].uriString;
      if (nearScreenUris.add(uri)) orderedCandidates.push(uri);
    }
    for (let i = visEnd + 1; i <= endIdx; i++) {
      const uri = items[i].uriString;
      if (nearScreenUris.add(uri)) orderedCandidates.push(uri);
    }
    for (let i = visStart - 1; i >= startIdx; i--) {
      const uri = items[i].uriString;
      if (nearScreenUris.add(uri)) orderedCandidates.push(uri);
    }

    // Cancel any queued or in-flight thumbnail loads that have scrolled off-screen.
    thumbQueueRef.current = thumbQueueRef.current.filter(
      (entry) => entry.kind === kind && nearScreenUris.has(entry.uriString)
    );
    for (const [uri, token] of thumbInFlightRef.current.entries()) {
      if (token.kind !== kind || !nearScreenUris.has(uri)) {
        token.cancelled = true;
        thumbInFlightRef.current.delete(uri);
      }
    }

    const queuedSet = new Set(thumbQueueRef.current.map((e) => e.uriString));
    for (const uriString of orderedCandidates) {
      if (
        thumbMapRef.current[uriString] ||
        failedThumbsRef.current.has(uriString) ||
        thumbInFlightRef.current.has(uriString) ||
        queuedSet.has(uriString)
      ) {
        continue;
      }
      thumbQueueRef.current.push({ uriString, kind });
      queuedSet.add(uriString);
    }

    const runWorker = async () => {
      activeThumbWorkersRef.current += 1;
      try {
        while (thumbQueueRef.current.length > 0) {
          const next = thumbQueueRef.current.shift();
          if (!next) continue;
          if (activeTabRef.current !== next.kind) continue;
          if (thumbMapRef.current[next.uriString] || thumbInFlightRef.current.has(next.uriString)) {
            continue;
          }

          const epoch = thumbEpochRef.current;
          const token = { kind: next.kind, cancelled: false };
          thumbInFlightRef.current.set(next.uriString, token);

          const resolvedUri = await getNativeMediaThumbnail(next.uriString, next.kind);

          if (thumbInFlightRef.current.get(next.uriString) === token) {
            thumbInFlightRef.current.delete(next.uriString);
          }

          if (token.cancelled || epoch !== thumbEpochRef.current) {
            continue;
          }

          if (resolvedUri) {
            thumbMapRef.current[next.uriString] = resolvedUri;
            setThumbMap((prev) =>
              prev[next.uriString] === resolvedUri
                ? prev
                : { ...prev, [next.uriString]: resolvedUri }
            );
          } else {
            failedThumbsRef.current.add(next.uriString);
          }
        }
      } finally {
        activeThumbWorkersRef.current = Math.max(0, activeThumbWorkersRef.current - 1);
      }
    };

    const neededWorkers = Math.min(
      THUMB_WORKER_CONCURRENCY - activeThumbWorkersRef.current,
      thumbQueueRef.current.length
    );
    for (let i = 0; i < neededWorkers; i++) {
      void runWorker();
    }
  }, []);

  const scheduleRef = useRef(scheduleVisibleThumbnails);
  scheduleRef.current = scheduleVisibleThumbnails;

  const mediaViewabilityConfigRef = useRef({
    itemVisiblePercentThreshold: 1,
    minimumViewTime: 0,
  });

  const makeViewableHandler = (kind: 'images' | 'videos') =>
    ({ viewableItems }: { viewableItems: ViewToken[] }) => {
      let minIdx = Number.POSITIVE_INFINITY;
      let maxIdx = -1;
      for (const token of viewableItems) {
        if (typeof token.index === 'number' && token.index >= 0) {
          if (token.index < minIdx) minIdx = token.index;
          if (token.index > maxIdx) maxIdx = token.index;
        }
      }
      if (maxIdx >= 0 && Number.isFinite(minIdx)) {
        visibleRangeRef.current[kind] = { minIndex: minIdx, maxIndex: maxIdx };
        scheduleRef.current(kind);
      }
    };

  const onViewableImagesChangedRef = useRef(makeViewableHandler('images'));
  const onViewableVideosChangedRef = useRef(makeViewableHandler('videos'));

  useEffect(() => {
    if (!sharedIntentPickerPending) return;
    setActiveTab('files');
    setError(null);
    setPickerMode('files');
    setPickerModalOpen(true);
    consumeSharedIntentPicker();
  }, [sharedIntentPickerPending, consumeSharedIntentPicker]);

  const loadApps = useCallback(async (force = false) => {
    if (appsLoading || (appsLoaded && !force)) return;
    setAppsLoading(true);
    setError(null);
    try {
      const list = await getInstalledApps();
      setApps(list);
      setAppsLoaded(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load installed apps.');
    } finally {
      setAppsLoading(false);
    }
  }, [appsLoaded, appsLoading]);

  const loadMedia = useCallback(
    async (kind: MediaPermissionKind, shouldRequest: boolean, force = false) => {
      setError(null);
      const currentPerm = shouldRequest
        ? await requestMediaPermission(kind)
        : await checkMediaPermission(kind);

      setMediaPerm((prev) => ({ ...prev, [kind]: currentPerm }));
      if (!currentPerm.granted) {
        return;
      }
      if (mediaLoaded[kind] && !force) return;

      if (force) {
        mediaNextOffsetRef.current[kind] = 0;
        mediaFetchingMoreRef.current[kind] = false;
        failedThumbsRef.current.clear();
        if (kind === 'images' || kind === 'videos') {
          visibleRangeRef.current[kind] = { minIndex: 0, maxIndex: 23 };
        }
      }

      setMediaLoading((prev) => ({ ...prev, [kind]: true }));
      try {
        const items = await queryNativeMedia(kind, MEDIA_PAGE_SIZE, 0);
        mediaNextOffsetRef.current[kind] = items.length;
        setMediaItems((prev) => ({ ...prev, [kind]: items }));
        setMediaHasMore((prev) => ({ ...prev, [kind]: items.length >= MEDIA_PAGE_SIZE }));
        setMediaLoaded((prev) => ({ ...prev, [kind]: true }));
      } catch (e) {
        setError(e instanceof Error ? e.message : `Could not load ${kind}.`);
      } finally {
        setMediaLoading((prev) => ({ ...prev, [kind]: false }));
      }
    },
    [mediaLoaded]
  );

  const loadMoreMedia = useCallback(
    async (kind: MediaPermissionKind) => {
      const perm = mediaPerm[kind];
      if (
        !perm?.granted ||
        mediaLoading[kind] ||
        mediaLoadingMore[kind] ||
        !mediaHasMore[kind] ||
        mediaFetchingMoreRef.current[kind]
      ) {
        return;
      }

      const offset = mediaNextOffsetRef.current[kind];
      mediaFetchingMoreRef.current[kind] = true;
      setMediaLoadingMore((prev) => ({ ...prev, [kind]: true }));
      try {
        const page = await queryNativeMedia(kind, MEDIA_PAGE_SIZE, offset);
        mediaNextOffsetRef.current[kind] = offset + page.length;
        setMediaHasMore((prev) => ({ ...prev, [kind]: page.length >= MEDIA_PAGE_SIZE }));
        if (page.length > 0) {
          setMediaItems((prev) => {
            const existing = prev[kind];
            const seen = new Set(existing.map((it) => it.id));
            const appended = page.filter((it) => !seen.has(it.id));
            return appended.length > 0 ? { ...prev, [kind]: [...existing, ...appended] } : prev;
          });
        }
      } catch {
        // Keep currently loaded pages usable if trailing page fails.
      } finally {
        mediaFetchingMoreRef.current[kind] = false;
        setMediaLoadingMore((prev) => ({ ...prev, [kind]: false }));
      }
    },
    [mediaHasMore, mediaLoading, mediaLoadingMore, mediaPerm]
  );

  // Lazy-load active tab content and request only the permission needed for that tab.
  useEffect(() => {
    if (activeTab === 'apps' && !appsLoaded) {
      void loadApps(false);
      return;
    }
    if (MEDIA_TABS.includes(activeTab as MediaPermissionKind)) {
      const kind = activeTab as MediaPermissionKind;
      const existingPerm = mediaPerm[kind];
      if (!existingPerm) {
        void loadMedia(kind, true, false);
      } else if (existingPerm.granted && !mediaLoaded[kind]) {
        void loadMedia(kind, false, false);
      }
    }
  }, [activeTab, appsLoaded, loadApps, loadMedia, mediaLoaded, mediaPerm]);

  // Schedule near-screen cached thumbnails and cancel off-screen loads on tab/sort/view/route changes.
  useEffect(() => {
    const isSendRoute = pathname === '/send' || pathname === '/(tabs)/send';
    if (!isSendRoute || (activeTab !== 'images' && activeTab !== 'videos')) {
      cancelAllThumbnailLoads();
      return;
    }
    scheduleVisibleThumbnails(activeTab);
  }, [
    pathname,
    activeTab,
    mediaViewMode,
    mediaSortMode,
    sortedImages,
    sortedVideos,
    cancelAllThumbnailLoads,
    scheduleVisibleThumbnails,
  ]);

  useEffect(() => () => cancelAllThumbnailLoads(), [cancelAllThumbnailLoads]);

  const filteredApps = useMemo(() => {
    const q = appsSearch.trim().toLowerCase();
    if (!q) return apps;
    return apps.filter(
      (app) =>
        app.name.toLowerCase().includes(q) ||
        app.packageName.toLowerCase().includes(q)
    );
  }, [apps, appsSearch]);

  const selectedUriSet = useMemo(() => {
    const set = new Set<string>();
    for (const f of selectedFiles) {
      if (!f.folderId && f.uri) set.add(f.uri);
    }
    return set;
  }, [selectedFiles]);

  const selectedAppSet = useMemo(
    () => new Set(selectedApps.map((a) => a.packageName)),
    [selectedApps]
  );

  const individualFiles = useMemo(
    () => selectedFiles.filter((f) => !f.folderId),
    [selectedFiles]
  );

  const tabCounts = useMemo<Record<SendTab, number>>(() => {
    let images = 0;
    let videos = 0;
    let audio = 0;
    let files = 0;
    for (const f of individualFiles) {
      const lowerMime = f.mimeType.toLowerCase();
      if (lowerMime.startsWith('image/')) images++;
      else if (lowerMime.startsWith('video/')) videos++;
      else if (lowerMime.startsWith('audio/')) audio++;
      else files++;
    }
    return {
      apps: selectedApps.length,
      images,
      videos,
      audio,
      files,
      folders: selectedFolders.length,
      text: 0,
    };
  }, [individualFiles, selectedApps.length, selectedFolders.length]);

  const selectionSummary = useMemo(() => {
    const rows = groupTransferFilesIntoRows(selectedFiles, selectedFolders);
    const count = rows.length + selectedApps.length;
    const totalBytes =
      selectedFiles.reduce((sum, f) => sum + f.size, 0) +
      selectedApps.reduce((sum, a) => sum + Math.max(0, Math.round(a.size)), 0);
    return { count, totalBytes };
  }, [selectedFiles, selectedFolders, selectedApps]);

  const handleToggleMediaItem = useCallback(
    (item: NativeMediaItem) => {
      const descriptor: FileDescriptor = {
        id: item.id,
        name: sanitizeFileName(item.fileName),
        size: Math.max(0, Math.round(item.size)),
        mimeType: item.mimeType || 'application/octet-stream',
        category: classifyFileCategory(item.fileName, item.mimeType),
        uri: item.uriString,
      };
      toggleSelectedFile(descriptor);
      setError(null);
    },
    [toggleSelectedFile]
  );

  const handlePickFiles = async () => {
    setError(null);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        multiple: true,
        copyToCacheDirectory: true,
      });
      if (result.canceled) return;
      const mapped: FileDescriptor[] = result.assets.map((asset, i) => {
        const name = sanitizeFileName(asset.name || `file_${i}`);
        const mimeType = asset.mimeType || 'application/octet-stream';
        return {
          id: nextUniqueId('file'),
          name,
          size: Math.max(0, Math.round(asset.size ?? 0)),
          mimeType,
          category: classifyFileCategory(name, mimeType),
          uri: asset.uri,
        };
      });
      addSelectedFiles(mapped);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open file picker.');
    }
  };

  const handlePickFolder = async () => {
    setError(null);
    setFolderNotice(null);
    setFolderBusy(true);
    try {
      const permission =
        await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
      if (!permission.granted || !permission.directoryUri) {
        return;
      }
      const folder = await enumerateNativeSafFolder(permission.directoryUri);
      if (folder.fileCount === 0) {
        setFolderNotice(`"${folder.folderName}" has no readable files.`);
        return;
      }
      const descriptors: FileDescriptor[] = folder.files.map((item) => {
        const safeName = sanitizeFileName(item.name);
        return {
          id: item.id,
          name: safeName,
          size: Math.max(0, Math.round(item.size)),
          mimeType: item.mimeType || 'application/octet-stream',
          category: classifyFileCategory(safeName, item.mimeType),
          uri: item.uriString,
          folderId: folder.folderId,
          relativePath: item.relativePath,
        };
      });
      addSelectedFolder(
        {
          id: folder.folderId,
          name: folder.folderName,
          fileCount: descriptors.length,
          totalSize: Math.max(0, Math.round(folder.totalSize)),
        },
        descriptors
      );
      if (folder.truncated) {
        setFolderNotice(`Added first ${descriptors.length} files from "${folder.folderName}".`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read the selected folder.');
    } finally {
      setFolderBusy(false);
    }
  };

  const executeSend = async (peerId: string) => {
    setSelectedPeerId(peerId);
    setPickerModalOpen(false);
    setSending(true);
    setError(null);
    releasePickerThumbnails();
    try {
      const result = await sendSelectedFiles();
      if (!result.ok) {
        setError(result.error || 'Could not start transfer.');
        return;
      }
      router.navigate('/(tabs)');
    } finally {
      setSending(false);
    }
  };

  const textByteCount = useMemo(() => utf8ByteLength(textDraft.trim()), [textDraft]);
  const textOverLimit = textByteCount > MAX_TEXT_MESSAGE_BYTES;

  const executeSendText = async (peerId: string) => {
    const draft = textDraft.trim();
    if (!draft) return;
    if (utf8ByteLength(draft) > MAX_TEXT_MESSAGE_BYTES) {
      setError('Text message must be 64 KB or smaller.');
      return;
    }
    setSelectedPeerId(peerId);
    setPickerModalOpen(false);
    setTextSending(true);
    setError(null);
    try {
      const result = await sendTextMessage(draft, peerId);
      if (!result.ok) {
        setError(result.error || 'Could not send message.');
        return;
      }
      setTextDraft('');
      setTimeout(() => {
        textListRef.current?.scrollToEnd({ animated: true });
      }, 60);
    } finally {
      setTextSending(false);
    }
  };

  const handleSendTextPress = () => {
    if (!textDraft.trim() || textSending) return;
    if (textOverLimit) {
      setError('Text message must be 64 KB or smaller.');
      return;
    }
    setError(null);
    setPickerMode('text');
    if (onlinePeers.length === 0) {
      setPickerModalOpen(true);
      return;
    }
    const chosen = onlinePeers.find((p) => p.id === selectedPeerId);
    if (chosen) {
      void executeSendText(chosen.id);
      return;
    }
    if (onlinePeers.length === 1) {
      void executeSendText(onlinePeers[0].id);
      return;
    }
    setPickerModalOpen(true);
  };

  const handleCopyMessage = async (id: string, value: string) => {
    const ok = await copyTextToClipboard(value);
    if (ok) {
      setCopiedId(id);
      setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 1800);
    }
  };

  const handleSendPress = () => {
    if (selectionSummary.count === 0 || sending) return;
    setError(null);
    setPickerMode('files');
    if (onlinePeers.length === 0) {
      setPickerModalOpen(true);
      return;
    }
    const chosen = onlinePeers.find((p) => p.id === selectedPeerId);
    if (chosen) {
      void executeSend(chosen.id);
      return;
    }
    if (onlinePeers.length === 1) {
      void executeSend(onlinePeers[0].id);
      return;
    }
    setPickerModalOpen(true);
  };

  const renderPermissionCard = (kind: MediaPermissionKind) => {
    const state = mediaPerm[kind];
    const title =
      kind === 'images'
        ? 'Allow image access'
        : kind === 'videos'
        ? 'Allow video access'
        : 'Allow audio access';
    const body =
      state?.reason ||
      `LocalDrop needs permission to display your ${kind} so you can select and send them.`;
    const permanentlyDenied = state?.canAskAgain === false;

    return (
      <View style={styles.permissionCard}>
        <View style={styles.permissionIcon}>
          <ShieldAlert size={22} color={colors.ink} strokeWidth={1.5} />
        </View>
        <Text style={styles.permissionTitle}>{title}</Text>
        <Text style={styles.permissionBody}>
          {permanentlyDenied
            ? `${body} Permission is disabled in system settings.`
            : body}
        </Text>
        <View style={styles.permissionActions}>
          {!permanentlyDenied ? (
            <Pressable
              onPress={() => void loadMedia(kind, true, true)}
              style={styles.primaryBtn}
              accessibilityRole="button"
            >
              <Text style={styles.primaryBtnText}>Allow access</Text>
            </Pressable>
          ) : null}
          <Pressable
            onPress={() => void openAppPermissionSettings()}
            style={permanentlyDenied ? styles.primaryBtn : styles.secondaryBtn}
            accessibilityRole="button"
          >
            <Settings
              size={16}
              color={permanentlyDenied ? colors.onInk : colors.ink}
              strokeWidth={1.5}
            />
            <Text style={permanentlyDenied ? styles.primaryBtnText : styles.secondaryBtnText}>
              Open Settings
            </Text>
          </Pressable>
        </View>
      </View>
    );
  };

  const renderAppsTab = () => {
    if (appsLoading && !appsLoaded) {
      return (
        <View style={styles.centerState}>
          <ActivityIndicator color={colors.ink} />
          <Text style={styles.stateText}>Loading installed apps…</Text>
        </View>
      );
    }

    return (
      <View style={styles.tabFill}>
        <View style={styles.searchRow}>
          <View style={styles.searchBox}>
            <Search size={16} color={colors.muted} strokeWidth={1.5} />
            <TextInput
              value={appsSearch}
              onChangeText={setAppsSearch}
              placeholder="Search installed apps"
              placeholderTextColor={colors.muted}
              style={styles.searchInput}
              autoCapitalize="none"
              autoCorrect={false}
              clearButtonMode="while-editing"
            />
            {appsSearch.length > 0 ? (
              <Pressable onPress={() => setAppsSearch('')} hitSlop={8}>
                <X size={16} color={colors.muted} strokeWidth={1.5} />
              </Pressable>
            ) : null}
          </View>
          <Pressable
            onPress={() => void loadApps(true)}
            style={styles.iconSquareBtn}
            accessibilityRole="button"
            accessibilityLabel="Refresh installed apps"
          >
            <RefreshCw size={17} color={colors.ink} strokeWidth={1.5} />
          </Pressable>
        </View>

        <FlatList
          data={filteredApps}
          keyExtractor={(item) => item.packageName}
          contentContainerStyle={styles.listContent}
          initialNumToRender={16}
          maxToRenderPerBatch={16}
          windowSize={7}
          ListEmptyComponent={
            <View style={styles.emptyCard}>
              <Smartphone size={22} color={colors.muted} strokeWidth={1.5} />
              <Text style={styles.emptyTitle}>
                {appsSearch.trim() ? 'No matching apps' : 'No launchable apps found'}
              </Text>
              <Text style={styles.emptyBody}>
                {appsSearch.trim()
                  ? 'Try another app name or package name.'
                  : 'Tap refresh to scan launchable apps on this phone.'}
              </Text>
            </View>
          }
          renderItem={({ item }) => {
            const selected = selectedAppSet.has(item.packageName);
            return (
              <Pressable
                onPress={() => toggleSelectedApp(item)}
                style={[styles.listRow, selected && styles.listRowSelected]}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: selected }}
              >
                <View style={styles.appIconWrap}>
                  {item.iconUri ? (
                    <Image
                      source={{ uri: item.iconUri }}
                      style={styles.appIcon}
                      resizeMode="contain"
                    />
                  ) : (
                    <Smartphone size={20} color={colors.muted} strokeWidth={1.5} />
                  )}
                </View>
                <View style={styles.flex1}>
                  <Text style={styles.rowTitle} numberOfLines={1}>
                    {item.name}
                  </Text>
                  <Text style={styles.rowMeta} numberOfLines={1}>
                    v{item.versionName} · {formatBytes(item.size).full}
                    {item.isSplit ? ` · ${item.splitCount} splits (.apks)` : ' · .apk'}
                  </Text>
                </View>
                <View style={[styles.checkCircle, selected && styles.checkCircleActive]}>
                  {selected ? (
                    <Check size={14} color={colors.onInk} strokeWidth={2.5} />
                  ) : null}
                </View>
              </Pressable>
            );
          }}
        />
      </View>
    );
  };

  const renderMediaTab = (kind: 'images' | 'videos') => {
    const perm = mediaPerm[kind];
    if (!perm || mediaLoading[kind]) {
      return (
        <View style={styles.centerState}>
          <ActivityIndicator color={colors.ink} />
          <Text style={styles.stateText}>
            {perm?.granted ? `Loading ${kind}…` : 'Checking permission…'}
          </Text>
        </View>
      );
    }

    if (!perm.granted) {
      return <View style={styles.padded}>{renderPermissionCard(kind)}</View>;
    }

    const viewMode = mediaViewMode[kind];
    const sortMode = mediaSortMode[kind];
    const sortedItems = kind === 'images' ? sortedImages : sortedVideos;
    const currentSortLabel = SORT_OPTIONS.find((o) => o.id === sortMode)?.label ?? 'Newest first';
    const viewableHandler =
      kind === 'images' ? onViewableImagesChangedRef.current : onViewableVideosChangedRef.current;

    const renderEmpty = () => (
      <View style={styles.emptyCard}>
        {kind === 'videos' ? (
          <Video size={22} color={colors.muted} strokeWidth={1.5} />
        ) : (
          <ImageIcon size={22} color={colors.muted} strokeWidth={1.5} />
        )}
        <Text style={styles.emptyTitle}>No {kind} found</Text>
        <Text style={styles.emptyBody}>
          Pull new {kind} onto this device or refresh to check again.
        </Text>
        <Pressable
          onPress={() => void loadMedia(kind, false, true)}
          style={styles.secondaryBtn}
        >
          <RefreshCw size={15} color={colors.ink} strokeWidth={1.5} />
          <Text style={styles.secondaryBtnText}>Refresh</Text>
        </Pressable>
      </View>
    );

    const renderFooter = () =>
      mediaLoadingMore[kind] ? (
        <View style={styles.footerLoader}>
          <ActivityIndicator size="small" color={colors.ink} />
        </View>
      ) : null;

    return (
      <View style={styles.tabFill}>
        <View style={styles.mediaControlBar}>
          <View style={styles.mediaControlLeft}>
            <Pressable
              onPress={() => setSortModalKind(kind)}
              style={styles.mediaSortBtn}
              accessibilityRole="button"
              accessibilityLabel="Sort options"
            >
              <ArrowUpDown size={14} color={colors.ink} strokeWidth={1.5} />
              <Text style={styles.mediaSortText}>{currentSortLabel}</Text>
            </Pressable>
          </View>
          <View style={styles.mediaViewToggle}>
            <Pressable
              onPress={() => updateMediaViewMode(kind, 'grid')}
              style={[styles.toggleBtn, viewMode === 'grid' && styles.toggleBtnActive]}
              accessibilityRole="button"
              accessibilityLabel="Grid view"
            >
              <LayoutGrid size={16} color={viewMode === 'grid' ? colors.onInk : colors.ink} strokeWidth={1.5} />
            </Pressable>
            <Pressable
              onPress={() => updateMediaViewMode(kind, 'list')}
              style={[styles.toggleBtn, viewMode === 'list' && styles.toggleBtnActive]}
              accessibilityRole="button"
              accessibilityLabel="List view"
            >
              <List size={16} color={viewMode === 'list' ? colors.onInk : colors.ink} strokeWidth={1.5} />
            </Pressable>
          </View>
        </View>

        {perm.limited ? (
          <View style={styles.limitedBanner}>
            <Text style={styles.limitedText} numberOfLines={2}>
              Showing selected {kind} only.
            </Text>
            <Pressable
              onPress={() => void openAppPermissionSettings()}
              style={styles.limitedAction}
            >
              <Text style={styles.limitedActionText}>Manage</Text>
            </Pressable>
          </View>
        ) : null}

        {viewMode === 'grid' ? (
          <FlatList
            key={`${kind}_grid`}
            data={sortedItems}
            numColumns={GRID_COLS}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.gridContent}
            columnWrapperStyle={styles.gridRow}
            initialNumToRender={18}
            maxToRenderPerBatch={12}
            windowSize={5}
            viewabilityConfig={mediaViewabilityConfigRef.current}
            onViewableItemsChanged={viewableHandler}
            onEndReached={() => void loadMoreMedia(kind)}
            onEndReachedThreshold={0.6}
            ListFooterComponent={renderFooter}
            ListEmptyComponent={renderEmpty()}
            renderItem={({ item }) => (
              <MediaGridTile
                item={item}
                kind={kind}
                size={tileSize}
                selected={selectedUriSet.has(item.uriString)}
                thumbnailUri={thumbMap[item.uriString]}
                onToggle={handleToggleMediaItem}
                colors={colors}
                styles={styles}
              />
            )}
          />
        ) : (
          <FlatList
            key={`${kind}_list`}
            data={sortedItems}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.listContent}
            initialNumToRender={16}
            maxToRenderPerBatch={12}
            windowSize={5}
            viewabilityConfig={mediaViewabilityConfigRef.current}
            onViewableItemsChanged={viewableHandler}
            onEndReached={() => void loadMoreMedia(kind)}
            onEndReachedThreshold={0.6}
            ListFooterComponent={renderFooter}
            ListEmptyComponent={renderEmpty()}
            renderItem={({ item }) => (
              <MediaListItem
                item={item}
                kind={kind}
                selected={selectedUriSet.has(item.uriString)}
                thumbnailUri={thumbMap[item.uriString]}
                onToggle={handleToggleMediaItem}
                colors={colors}
                styles={styles}
              />
            )}
          />
        )}
      </View>
    );
  };

  const renderAudioTab = () => {
    const perm = mediaPerm.audio;
    if (!perm || mediaLoading.audio) {
      return (
        <View style={styles.centerState}>
          <ActivityIndicator color={colors.ink} />
          <Text style={styles.stateText}>
            {perm?.granted ? 'Loading audio…' : 'Checking permission…'}
          </Text>
        </View>
      );
    }

    if (!perm.granted) {
      return <View style={styles.padded}>{renderPermissionCard('audio')}</View>;
    }

    return (
      <FlatList
        data={mediaItems.audio}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        initialNumToRender={20}
        maxToRenderPerBatch={20}
        windowSize={7}
        onEndReached={() => void loadMoreMedia('audio')}
        onEndReachedThreshold={0.6}
        ListFooterComponent={
          mediaLoadingMore.audio ? (
            <View style={styles.footerLoader}>
              <ActivityIndicator size="small" color={colors.ink} />
            </View>
          ) : null
        }
        ListEmptyComponent={
          <View style={styles.emptyCard}>
            <Music size={22} color={colors.muted} strokeWidth={1.5} />
            <Text style={styles.emptyTitle}>No audio files found</Text>
            <Text style={styles.emptyBody}>
              Music, voice recordings, and podcasts saved on this phone appear here.
            </Text>
            <Pressable
              onPress={() => void loadMedia('audio', false, true)}
              style={styles.secondaryBtn}
            >
              <RefreshCw size={15} color={colors.ink} strokeWidth={1.5} />
              <Text style={styles.secondaryBtnText}>Refresh</Text>
            </Pressable>
          </View>
        }
        renderItem={({ item }) => {
          const selected = selectedUriSet.has(item.uriString);
          const dur = formatDuration(item.durationMs);
          const metaParts = [item.artist, dur, formatBytes(item.size).full].filter(Boolean);
          return (
            <Pressable
              onPress={() => handleToggleMediaItem(item)}
              style={[styles.listRow, selected && styles.listRowSelected]}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: selected }}
            >
              <View style={styles.circleIconWrap}>
                <Music size={18} color={colors.ink} strokeWidth={1.5} />
              </View>
              <View style={styles.flex1}>
                <Text style={styles.rowTitle} numberOfLines={1}>
                  {item.fileName}
                </Text>
                <Text style={styles.rowMeta} numberOfLines={1}>
                  {metaParts.join(' · ')}
                </Text>
              </View>
              <View style={[styles.checkCircle, selected && styles.checkCircleActive]}>
                {selected ? (
                  <Check size={14} color={colors.onInk} strokeWidth={2.5} />
                ) : null}
              </View>
            </Pressable>
          );
        }}
      />
    );
  };

  const renderFilesTab = () => (
    <ScrollView contentContainerStyle={styles.listContent}>
      <Pressable onPress={() => void handlePickFiles()} style={styles.pickerCard}>
        <View style={styles.circleIconWrap}>
          <FileIcon size={20} color={colors.ink} strokeWidth={1.5} />
        </View>
        <View style={styles.flex1}>
          <Text style={styles.pickerTitle}>Choose files</Text>
          <Text style={styles.pickerBody}>
            Opens Android system file picker. Each file transfers as its own row.
          </Text>
        </View>
      </Pressable>

      {individualFiles.length > 0 ? (
        <View style={styles.sectionBlock}>
          <Text style={styles.sectionLabel}>
            Selected files ({individualFiles.length})
          </Text>
          {individualFiles.map((file) => (
            <View key={file.id} style={styles.listRow}>
              <View style={styles.circleIconWrap}>
                <FileIcon size={17} color={colors.ink} strokeWidth={1.5} />
              </View>
              <View style={styles.flex1}>
                <Text style={styles.rowTitle} numberOfLines={1}>
                  {file.name}
                </Text>
                <Text style={styles.rowMeta} numberOfLines={1}>
                  {formatBytes(file.size).full}
                </Text>
              </View>
              <Pressable
                onPress={() => removeSelectedFile(file.id)}
                hitSlop={10}
                accessibilityLabel={`Remove ${file.name}`}
              >
                <Trash2 size={17} color={colors.muted} strokeWidth={1.5} />
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
    </ScrollView>
  );

  const renderFoldersTab = () => (
    <ScrollView contentContainerStyle={styles.listContent}>
      <Pressable
        onPress={() => void handlePickFolder()}
        disabled={folderBusy}
        style={styles.pickerCard}
      >
        <View style={styles.circleIconWrap}>
          {folderBusy ? (
            <ActivityIndicator size="small" color={colors.ink} />
          ) : (
            <FolderOpen size={20} color={colors.ink} strokeWidth={1.5} />
          )}
        </View>
        <View style={styles.flex1}>
          <Text style={styles.pickerTitle}>
            {folderBusy ? 'Scanning folder…' : 'Choose a folder'}
          </Text>
          <Text style={styles.pickerBody}>
            Opens Android folder picker and keeps each folder grouped as one row.
          </Text>
        </View>
      </Pressable>

      {folderNotice ? (
        <View style={styles.noticeBox}>
          <Text style={styles.noticeText}>{folderNotice}</Text>
        </View>
      ) : null}

      {selectedFolders.length > 0 ? (
        <View style={styles.sectionBlock}>
          <Text style={styles.sectionLabel}>
            Selected folders ({selectedFolders.length})
          </Text>
          {selectedFolders.map((folder) => (
            <View key={folder.id} style={styles.listRow}>
              <View style={styles.circleIconWrap}>
                <Folder size={18} color={colors.ink} strokeWidth={1.5} />
              </View>
              <View style={styles.flex1}>
                <Text style={styles.rowTitle} numberOfLines={1}>
                  {folder.name}
                </Text>
                <Text style={styles.rowMeta} numberOfLines={1}>
                  {folder.fileCount} {folder.fileCount === 1 ? 'file' : 'files'} ·{' '}
                  {formatBytes(folder.totalSize).full}
                </Text>
              </View>
              <Pressable
                onPress={() => removeSelectedFolder(folder.id)}
                hitSlop={10}
                accessibilityLabel={`Remove ${folder.name}`}
              >
                <Trash2 size={17} color={colors.muted} strokeWidth={1.5} />
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
    </ScrollView>
  );

  const renderTextTab = () => (
    <View style={styles.tabFill}>
      <View style={styles.textHeader}>
        <Text style={styles.textHeaderTitle}>
          Messages{textMessages.length > 0 ? ` (${textMessages.length})` : ''}
        </Text>
        {textMessages.length > 0 ? (
          <Pressable
            onPress={clearTextHistory}
            style={styles.clearBtn}
            accessibilityRole="button"
            accessibilityLabel="Clear text message history"
          >
            <Text style={styles.clearBtnText}>Clear</Text>
          </Pressable>
        ) : null}
      </View>

      <FlatList
        ref={textListRef}
        data={textMessages}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.chatContent}
        onContentSizeChange={() => {
          if (textMessages.length > 0) {
            textListRef.current?.scrollToEnd({ animated: false });
          }
        }}
        ListEmptyComponent={
          <View style={styles.emptyCard}>
            <MessageSquare size={22} color={colors.muted} strokeWidth={1.5} />
            <Text style={styles.emptyTitle}>No messages yet</Text>
            <Text style={styles.emptyBody}>
              Type or paste plain text below (up to 64 KB) to send it to a nearby device. Messages stay here instead of saving to Downloads.
            </Text>
          </View>
        }
        renderItem={({ item }) => {
          const isSent = item.direction === 'sent';
          const isCopied = copiedId === item.id;
          return (
            <View
              style={[
                styles.chatRow,
                isSent ? styles.chatRowSent : styles.chatRowReceived,
              ]}
            >
              <View
                style={[
                  styles.chatBubble,
                  isSent ? styles.chatBubbleSent : styles.chatBubbleReceived,
                ]}
              >
                <Text
                  style={[
                    styles.chatSender,
                    isSent ? styles.chatSenderSent : styles.chatSenderReceived,
                  ]}
                  numberOfLines={1}
                >
                  {isSent ? `To ${item.peerName}` : item.peerName}
                  {isSent && item.status === 'sending' ? ' · Sending…' : ''}
                  {isSent && item.status === 'failed' ? ' · Failed' : ''}
                </Text>
                <Text
                  selectable
                  style={[
                    styles.chatText,
                    isSent ? styles.chatTextSent : styles.chatTextReceived,
                  ]}
                >
                  {item.text}
                </Text>
                {item.errorMessage ? (
                  <Text
                    style={[
                      styles.chatError,
                      isSent && styles.chatErrorSent,
                    ]}
                  >
                    {item.errorMessage}
                  </Text>
                ) : null}
                <View style={styles.chatFooter}>
                  <Text
                    style={[
                      styles.chatTime,
                      isSent ? styles.chatTimeSent : styles.chatTimeReceived,
                    ]}
                  >
                    {item.timestampLabel}
                  </Text>
                  <Pressable
                    onPress={() => void handleCopyMessage(item.id, item.text)}
                    hitSlop={8}
                    style={[
                      styles.copyBtn,
                      isSent ? styles.copyBtnSent : styles.copyBtnReceived,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel="Copy message text"
                  >
                    {isCopied ? (
                      <Check
                        size={12}
                        color={isSent ? colors.onInk : colors.ink}
                        strokeWidth={2}
                      />
                    ) : (
                      <Copy
                        size={12}
                        color={isSent ? colors.onInk : colors.ink}
                        strokeWidth={1.75}
                      />
                    )}
                    <Text
                      style={[
                        styles.copyBtnText,
                        isSent ? styles.copyBtnTextSent : styles.copyBtnTextReceived,
                      ]}
                    >
                      {isCopied ? 'Copied' : 'Copy'}
                    </Text>
                  </Pressable>
                </View>
              </View>
            </View>
          );
        }}
      />

      <View style={styles.composerWrap}>
        <View style={styles.composerBox}>
          <TextInput
            value={textDraft}
            onChangeText={setTextDraft}
            placeholder="Type or paste text to send"
            placeholderTextColor={colors.muted}
            style={styles.composerInput}
            multiline
            textAlignVertical="top"
          />
          {textByteCount > 0 ? (
            <Text
              style={[
                styles.byteCounter,
                textOverLimit && styles.byteCounterError,
              ]}
            >
              {formatBytes(textByteCount).full} / 64 KB
            </Text>
          ) : null}
        </View>
        <Pressable
          onPress={handleSendTextPress}
          disabled={!textDraft.trim() || textSending || textOverLimit}
          style={[
            styles.sendBtn,
            (!textDraft.trim() || textSending || textOverLimit) && styles.sendBtnDisabled,
          ]}
          accessibilityRole="button"
          accessibilityLabel="Send text message"
        >
          {textSending ? (
            <ActivityIndicator size="small" color={colors.onInk} />
          ) : (
            <ArrowUp size={17} color={colors.onInk} strokeWidth={1.75} />
          )}
          <Text style={styles.sendBtnText}>{textSending ? 'Sending…' : 'Send'}</Text>
        </Pressable>
      </View>
    </View>
  );

  return (
    <View style={styles.root}>
      <TopSCurveHeader title="Send" />

      {/* Horizontal 7-tab bar */}
      <View style={styles.tabBarWrap}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.tabBarContent}
        >
          {TABS.map((tab) => {
            const active = activeTab === tab.id;
            const count = tabCounts[tab.id];
            return (
              <Pressable
                key={tab.id}
                onPress={() => setActiveTab(tab.id)}
                style={[styles.tabBtn, active && styles.tabBtnActive]}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
              >
                <Text style={[styles.tabText, active && styles.tabTextActive]}>
                  {tab.label}
                </Text>
                {count > 0 ? (
                  <View style={[styles.tabBadge, active && styles.tabBadgeActive]}>
                    <Text style={[styles.tabBadgeText, active && styles.tabBadgeTextActive]}>
                      {count}
                    </Text>
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {error ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText} numberOfLines={2}>
            {error}
          </Text>
          <Pressable onPress={() => setError(null)} hitSlop={8}>
            <X size={15} color={colors.error} strokeWidth={1.75} />
          </Pressable>
        </View>
      ) : null}

      {/* Active tab panel */}
      <View style={styles.body}>
        {activeTab === 'apps' && renderAppsTab()}
        {activeTab === 'images' && renderMediaTab('images')}
        {activeTab === 'videos' && renderMediaTab('videos')}
        {activeTab === 'audio' && renderAudioTab()}
        {activeTab === 'files' && renderFilesTab()}
        {activeTab === 'folders' && renderFoldersTab()}
        {activeTab === 'text' && renderTextTab()}
      </View>

      {/* Sticky multi-select bottom bar */}
      {activeTab !== 'text' && selectionSummary.count > 0 ? (
        <View style={styles.bottomBar}>
          <View style={styles.bottomMeta}>
            <Text style={styles.bottomCount}>
              {selectionSummary.count} selected
            </Text>
            <Text style={styles.bottomSize}>
              {formatBytes(selectionSummary.totalBytes).full}
            </Text>
          </View>
          <Pressable
            onPress={clearSelectedFiles}
            style={styles.clearBtn}
            accessibilityRole="button"
            accessibilityLabel="Clear selection"
          >
            <Text style={styles.clearBtnText}>Clear</Text>
          </Pressable>
          <Pressable
            onPress={handleSendPress}
            disabled={sending}
            style={[styles.sendBtn, sending && styles.sendBtnDisabled]}
            accessibilityRole="button"
            accessibilityLabel="Send selected items"
          >
            {sending ? (
              <ActivityIndicator size="small" color={colors.onInk} />
            ) : (
              <ArrowUp size={17} color={colors.onInk} strokeWidth={1.75} />
            )}
            <Text style={styles.sendBtnText}>{sending ? 'Preparing…' : 'Send'}</Text>
          </Pressable>
        </View>
      ) : null}

      {/* Recipient picker modal */}
      <Modal
        visible={pickerModalOpen}
        transparent
        animationType="none"
        onRequestClose={() => setPickerModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                {onlinePeers.length === 0 ? 'No devices found' : 'Choose a device'}
              </Text>
              <Pressable onPress={() => setPickerModalOpen(false)} hitSlop={8}>
                <X size={20} color={colors.ink} strokeWidth={1.5} />
              </Pressable>
            </View>

            {onlinePeers.length === 0 ? (
              <View style={styles.modalEmpty}>
                <Text style={styles.modalBody}>
                  Make sure LocalDrop is open on another device on the same Wi-Fi network, or connect by IP on the Devices tab.
                </Text>
                <Pressable
                  onPress={() => {
                    setPickerModalOpen(false);
                    router.push('/(tabs)/devices');
                  }}
                  style={styles.primaryBtn}
                >
                  <Text style={styles.primaryBtnText}>Open Devices</Text>
                </Pressable>
              </View>
            ) : (
              <ScrollView style={styles.modalList}>
                {onlinePeers.map((peer) => (
                  <Pressable
                    key={peer.id}
                    onPress={() =>
                      void (pickerMode === 'text'
                        ? executeSendText(peer.id)
                        : executeSend(peer.id))
                    }
                    style={styles.peerOption}
                  >
                    <View style={styles.circleIconWrap}>
                      <DeviceIcon type={peer.type} size={18} color={colors.ink} />
                    </View>
                    <View style={styles.flex1}>
                      <Text style={styles.rowTitle} numberOfLines={1}>
                        {peer.name}
                      </Text>
                      <Text style={styles.rowMeta} numberOfLines={1}>
                        {peer.ip}:{peer.port}
                      </Text>
                    </View>
                    <ArrowUp size={16} color={colors.muted} strokeWidth={1.5} />
                  </Pressable>
                ))}
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>
      {/* Sort selection modal */}
      <Modal
        visible={sortModalKind !== null}
        transparent
        animationType="none"
        onRequestClose={() => setSortModalKind(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Sort {sortModalKind}</Text>
              <Pressable onPress={() => setSortModalKind(null)} hitSlop={8}>
                <X size={20} color={colors.ink} strokeWidth={1.5} />
              </Pressable>
            </View>
            <ScrollView style={styles.modalList}>
              {SORT_OPTIONS.map((opt) => {
                const active = sortModalKind ? mediaSortMode[sortModalKind] === opt.id : false;
                return (
                  <Pressable
                    key={opt.id}
                    onPress={() => {
                      if (sortModalKind) {
                        visibleRangeRef.current[sortModalKind] = { minIndex: 0, maxIndex: 23 };
                        setMediaSortMode((prev) => ({ ...prev, [sortModalKind]: opt.id }));
                      }
                      setSortModalKind(null);
                    }}
                    style={[styles.peerOption, active && styles.peerOptionActive]}
                  >
                    <Text style={[styles.rowTitle, active && styles.rowTitleActive]}>
                      {opt.label}
                    </Text>
                    {active ? <Check size={16} color={colors.ink} strokeWidth={2} /> : null}
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    flex1: { flex: 1 },
    body: { flex: 1 },
    tabFill: { flex: 1 },
    padded: { padding: 16 },
    tabBarWrap: {
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      backgroundColor: colors.bg,
    },
    tabBarContent: {
      paddingHorizontal: 16,
      paddingVertical: 10,
      gap: 8,
    },
    tabBtn: {
      minHeight: 38,
      paddingHorizontal: 14,
      borderRadius: radius.pill,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    tabBtnActive: {
      backgroundColor: colors.ink,
      borderColor: colors.ink,
    },
    tabText: { fontFamily: fonts.medium, fontSize: 13, color: colors.muted },
    tabTextActive: { color: colors.onInk },
    tabBadge: {
      minWidth: 18,
      height: 18,
      paddingHorizontal: 5,
      borderRadius: radius.pill,
      backgroundColor: colors.ink,
      alignItems: 'center',
      justifyContent: 'center',
    },
    tabBadgeActive: {
      backgroundColor: colors.onInk,
    },
    tabBadgeText: {
      fontFamily: fonts.medium,
      fontSize: 11,
      color: colors.onInk,
      fontVariant: ['tabular-nums'],
    },
    tabBadgeTextActive: {
      color: colors.ink,
    },
    errorBanner: {
      marginHorizontal: 16,
      marginTop: 10,
      borderRadius: radius.inner,
      backgroundColor: colors.errorBg,
      borderWidth: 1,
      borderColor: colors.errorBorder,
      paddingHorizontal: 12,
      paddingVertical: 10,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    errorText: { flex: 1, fontFamily: fonts.regular, fontSize: 12, color: colors.error },
    noticeBox: {
      borderRadius: radius.inner,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 12,
    },
    noticeText: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted },
    centerState: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 10,
      padding: 24,
    },
    stateText: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted },
    searchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 16,
      paddingTop: 12,
      paddingBottom: 6,
    },
    searchBox: {
      flex: 1,
      minHeight: 44,
      borderRadius: radius.inner,
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: 12,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    searchInput: {
      flex: 1,
      fontFamily: fonts.regular,
      fontSize: 14,
      color: colors.ink,
      paddingVertical: 8,
    },
    iconSquareBtn: {
      width: 44,
      height: 44,
      borderRadius: radius.inner,
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    listContent: {
      padding: 16,
      gap: 10,
      paddingBottom: 24,
    },
    listRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      borderRadius: radius.card,
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 12,
      minHeight: 64,
    },
    listRowSelected: {
      borderColor: colors.ink,
      backgroundColor: colors.surface,
    },
    appIconWrap: {
      width: 42,
      height: 42,
      borderRadius: 10,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
      overflow: 'hidden',
    },
    appIcon: { width: 42, height: 42 },
    circleIconWrap: {
      width: 40,
      height: 40,
      borderRadius: radius.pill,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    rowTitle: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink },
    rowMeta: {
      fontFamily: fonts.regular,
      fontSize: 12,
      color: colors.muted,
      marginTop: 2,
      fontVariant: ['tabular-nums'],
    },
    checkCircle: {
      width: 24,
      height: 24,
      borderRadius: radius.pill,
      borderWidth: 1.5,
      borderColor: colors.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
    },
    checkCircleActive: {
      backgroundColor: colors.ink,
      borderColor: colors.ink,
    },
    limitedBanner: {
      marginHorizontal: 16,
      marginTop: 12,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: radius.inner,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
    },
    limitedText: { flex: 1, fontFamily: fonts.regular, fontSize: 12, color: colors.muted },
    limitedAction: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: radius.pill,
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.borderStrong,
    },
    limitedActionText: { fontFamily: fonts.medium, fontSize: 12, color: colors.ink },
    gridContent: {
      padding: GRID_PADDING,
      gap: GRID_GAP,
      paddingBottom: 24,
    },
    gridRow: {
      gap: GRID_GAP,
    },
    gridTile: {
      borderRadius: 10,
      backgroundColor: colors.surface,
      overflow: 'hidden',
      borderWidth: 2,
      borderColor: 'transparent',
    },
    gridTileSelected: {
      borderColor: colors.ink,
    },
    gridImage: {
      width: '100%',
      height: '100%',
    },
    gridFallback: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
    durationBadge: {
      position: 'absolute',
      left: 5,
      bottom: 5,
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: 6,
      backgroundColor: 'rgba(17, 17, 17, 0.72)',
    },
    durationText: {
      fontFamily: fonts.medium,
      fontSize: 10,
      color: '#FFFFFF',
      fontVariant: ['tabular-nums'],
    },
    gridCheck: {
      position: 'absolute',
      top: 6,
      right: 6,
      width: 22,
      height: 22,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    gridCheckIdle: {
      backgroundColor: 'rgba(255, 255, 255, 0.75)',
      borderWidth: 1,
      borderColor: 'rgba(17, 17, 17, 0.25)',
    },
    gridCheckActive: {
      backgroundColor: colors.ink,
    },
    pickerCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      borderRadius: radius.card,
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.borderStrong,
      padding: 16,
    },
    pickerTitle: { fontFamily: fonts.medium, fontSize: 15, color: colors.ink },
    pickerBody: {
      fontFamily: fonts.regular,
      fontSize: 12,
      color: colors.muted,
      marginTop: 2,
      lineHeight: 17,
    },
    sectionBlock: { gap: 8, marginTop: 6 },
    sectionLabel: { fontFamily: fonts.medium, fontSize: 12, color: colors.muted },
    permissionCard: {
      borderRadius: radius.card,
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 20,
      alignItems: 'center',
      gap: 10,
    },
    permissionIcon: {
      width: 48,
      height: 48,
      borderRadius: radius.pill,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    permissionTitle: { fontFamily: fonts.medium, fontSize: 16, color: colors.ink },
    permissionBody: {
      fontFamily: fonts.regular,
      fontSize: 13,
      color: colors.muted,
      textAlign: 'center',
      lineHeight: 19,
    },
    permissionActions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'center',
      gap: 10,
      marginTop: 6,
    },
    emptyCard: {
      borderRadius: radius.card,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 24,
      alignItems: 'center',
      gap: 8,
    },
    emptyTitle: { fontFamily: fonts.medium, fontSize: 15, color: colors.ink },
    emptyBody: {
      fontFamily: fonts.regular,
      fontSize: 13,
      color: colors.muted,
      textAlign: 'center',
      lineHeight: 18,
    },
    primaryBtn: {
      minHeight: TOUCH_TARGET_MIN,
      paddingHorizontal: 18,
      borderRadius: radius.pill,
      backgroundColor: colors.ink,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
    },
    primaryBtnText: { fontFamily: fonts.medium, fontSize: 14, color: colors.onInk },
    secondaryBtn: {
      minHeight: TOUCH_TARGET_MIN,
      paddingHorizontal: 16,
      borderRadius: radius.pill,
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.borderStrong,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
    },
    secondaryBtnText: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink },
    bottomBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 16,
      paddingVertical: 12,
      backgroundColor: colors.white,
      borderTopWidth: 1,
      borderTopColor: colors.border,
    },
    bottomMeta: { flex: 1 },
    bottomCount: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink },
    bottomSize: {
      fontFamily: fonts.regular,
      fontSize: 12,
      color: colors.muted,
      marginTop: 1,
      fontVariant: ['tabular-nums'],
    },
    clearBtn: {
      minHeight: 40,
      paddingHorizontal: 12,
      borderRadius: radius.pill,
      backgroundColor: colors.surface,
      justifyContent: 'center',
    },
    clearBtnText: { fontFamily: fonts.medium, fontSize: 13, color: colors.ink },
    sendBtn: {
      minHeight: TOUCH_TARGET_MIN,
      paddingHorizontal: 18,
      borderRadius: radius.pill,
      backgroundColor: colors.ink,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    sendBtnDisabled: { opacity: 0.7 },
    sendBtnText: { fontFamily: fonts.medium, fontSize: 14, color: colors.onInk },
    modalBackdrop: {
      flex: 1,
      backgroundColor: 'rgba(17, 17, 17, 0.4)',
      justifyContent: 'flex-end',
      padding: 16,
    },
    modalCard: {
      borderRadius: radius.card,
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 16,
      maxHeight: '65%',
      gap: 12,
    },
    modalHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    modalTitle: { fontFamily: fonts.medium, fontSize: 17, color: colors.ink },
    modalEmpty: { gap: 14, paddingVertical: 6 },
    modalBody: {
      fontFamily: fonts.regular,
      fontSize: 13,
      color: colors.muted,
      lineHeight: 19,
    },
    modalList: { maxHeight: 320 },
    peerOption: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 10,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    textHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 16,
      paddingTop: 12,
      paddingBottom: 6,
    },
    textHeaderTitle: {
      fontFamily: fonts.medium,
      fontSize: 13,
      color: colors.muted,
    },
    chatContent: {
      paddingHorizontal: 16,
      paddingTop: 6,
      paddingBottom: 16,
      gap: 10,
    },
    chatRow: {
      flexDirection: 'row',
    },
    chatRowSent: {
      justifyContent: 'flex-end',
    },
    chatRowReceived: {
      justifyContent: 'flex-start',
    },
    chatBubble: {
      maxWidth: '84%',
      borderRadius: radius.card,
      paddingHorizontal: 14,
      paddingVertical: 10,
      gap: 6,
    },
    chatBubbleSent: {
      backgroundColor: colors.ink,
    },
    chatBubbleReceived: {
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.border,
    },
    chatSender: {
      fontFamily: fonts.medium,
      fontSize: 11,
    },
    chatSenderSent: {
      color: colors.onInk,
      opacity: 0.72,
    },
    chatSenderReceived: {
      color: colors.muted,
    },
    chatText: {
      fontFamily: fonts.regular,
      fontSize: 14,
      lineHeight: 20,
    },
    chatTextSent: {
      color: colors.onInk,
    },
    chatTextReceived: {
      color: colors.ink,
    },
    chatError: {
      fontFamily: fonts.regular,
      fontSize: 11,
      color: colors.error,
    },
    chatErrorSent: {
      color: colors.onInk,
      opacity: 0.85,
    },
    chatFooter: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      marginTop: 2,
    },
    chatTime: {
      fontFamily: fonts.regular,
      fontSize: 11,
      fontVariant: ['tabular-nums'],
    },
    chatTimeSent: {
      color: colors.onInk,
      opacity: 0.7,
    },
    chatTimeReceived: {
      color: colors.muted,
    },
    copyBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: radius.pill,
    },
    copyBtnSent: {
      backgroundColor: 'rgba(255, 255, 255, 0.16)',
    },
    copyBtnReceived: {
      backgroundColor: colors.surface,
    },
    copyBtnText: {
      fontFamily: fonts.medium,
      fontSize: 11,
    },
    copyBtnTextSent: {
      color: colors.onInk,
    },
    copyBtnTextReceived: {
      color: colors.ink,
    },
    composerWrap: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      gap: 10,
      paddingHorizontal: 16,
      paddingVertical: 12,
      backgroundColor: colors.white,
      borderTopWidth: 1,
      borderTopColor: colors.border,
    },
    composerBox: {
      flex: 1,
      minHeight: TOUCH_TARGET_MIN,
      maxHeight: 132,
      borderRadius: radius.inner,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    composerInput: {
      fontFamily: fonts.regular,
      fontSize: 14,
      color: colors.ink,
      minHeight: 28,
      maxHeight: 96,
      padding: 0,
    },
    byteCounter: {
      fontFamily: fonts.regular,
      fontSize: 11,
      color: colors.muted,
      textAlign: 'right',
      marginTop: 4,
      fontVariant: ['tabular-nums'],
    },
    byteCounterError: {
      color: colors.error,
    },
    mediaControlBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 16,
      paddingTop: 12,
      paddingBottom: 6,
    },
    mediaControlLeft: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    mediaSortBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      minHeight: 38,
      paddingHorizontal: 12,
      borderRadius: radius.inner,
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.border,
    },
    mediaSortText: {
      fontFamily: fonts.medium,
      fontSize: 13,
      color: colors.ink,
    },
    mediaViewToggle: {
      flexDirection: 'row',
      backgroundColor: colors.surface,
      borderRadius: radius.inner,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 2,
      gap: 2,
    },
    toggleBtn: {
      width: 34,
      height: 34,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    toggleBtnActive: {
      backgroundColor: colors.ink,
    },
    mediaListThumbWrap: {
      width: 42,
      height: 42,
      borderRadius: 8,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
      overflow: 'hidden',
    },
    mediaListThumb: {
      width: 42,
      height: 42,
    },
    durationBadgeSmall: {
      position: 'absolute',
      right: 2,
      bottom: 2,
      paddingHorizontal: 4,
      paddingVertical: 1,
      borderRadius: 4,
      backgroundColor: 'rgba(17, 17, 17, 0.75)',
    },
    durationTextSmall: {
      fontFamily: fonts.medium,
      fontSize: 8,
      color: '#FFFFFF',
      fontVariant: ['tabular-nums'],
    },
    peerOptionActive: {
      backgroundColor: colors.surface,
    },
    rowTitleActive: {
      fontFamily: fonts.medium,
    },
    footerLoader: {
      paddingVertical: 16,
      alignItems: 'center',
      justifyContent: 'center',
    },
  });
