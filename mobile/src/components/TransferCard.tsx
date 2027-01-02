import React, { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Check, Download, Folder, RotateCcw, X } from 'lucide-react-native';
import {
  formatBytes,
  formatEta,
  formatSpeed,
  isInstallablePackageFileName,
  TransferRecord,
} from '../shared/protocol';
import { fonts, radius, ThemeColors, TOUCH_TARGET_MIN } from '../theme/tokens';
import { useTheme } from '../theme/useTheme';
import { SpeedWaveChart } from './SpeedWaveChart';

interface Props {
  transfer: TransferRecord;
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
  onInstall?: (params: {
    savedUri?: string;
    savedPath?: string;
    fileName: string;
  }) => Promise<{ ok: boolean; message: string; permissionRequired?: boolean }>;
}

export const TransferCard = React.memo(function TransferCard({
  transfer,
  onCancel,
  onRetry,
  onInstall,
}: Props) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [installNotice, setInstallNotice] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);

  const safeFiles = Array.isArray(transfer?.files)
    ? transfer.files.filter((f): f is TransferRecord['files'][number] => Boolean(f))
    : [];
  const totalBytes =
    typeof transfer?.totalBytes === 'number' && Number.isFinite(transfer.totalBytes) && transfer.totalBytes >= 0
      ? transfer.totalBytes
      : 0;
  const transferredBytes =
    typeof transfer?.transferredBytes === 'number' &&
    Number.isFinite(transfer.transferredBytes) &&
    transfer.transferredBytes >= 0
      ? transfer.transferredBytes
      : 0;
  const speedBytesPerSec =
    typeof transfer?.speedBytesPerSec === 'number' &&
    Number.isFinite(transfer.speedBytesPerSec) &&
    transfer.speedBytesPerSec >= 0
      ? transfer.speedBytesPerSec
      : 0;
  const etaSeconds =
    transfer?.etaSeconds !== null &&
    transfer?.etaSeconds !== undefined &&
    Number.isFinite(transfer.etaSeconds)
      ? transfer.etaSeconds
      : null;
  const peerName =
    typeof transfer?.peer?.name === 'string' && transfer.peer.name.trim().length > 0
      ? transfer.peer.name
      : 'Unknown device';

  const isQueued = transfer?.status === 'queued';
  const isPaused = transfer?.status === 'paused';
  const isActive = transfer?.status === 'sending' || transfer?.status === 'receiving';
  const isFailed = transfer?.status === 'failed';
  const isCompleted = transfer?.status === 'completed';
  const isCancelled = transfer?.status === 'cancelled';

  const rawPct = totalBytes > 0 ? Math.round((transferredBytes / totalBytes) * 100) : isCompleted ? 100 : 0;
  const pct = Number.isFinite(rawPct) ? Math.max(0, Math.min(100, rawPct)) : 0;
  const dirLabel =
    isActive || isQueued
      ? transfer?.direction === 'sent'
        ? 'Sending'
        : 'Receiving'
      : transfer?.direction === 'sent'
      ? 'Sent'
      : 'Received';
  const stateLabel =
    transfer?.status === 'queued'
      ? 'Queued'
      : transfer?.status === 'sending'
      ? 'Sending'
      : transfer?.status === 'receiving'
      ? 'Receiving'
      : transfer?.status === 'paused'
      ? 'Waiting for connection'
      : transfer?.status === 'failed'
      ? 'Failed'
      : transfer?.status === 'cancelled'
      ? 'Cancelled'
      : 'Completed';

  const folder = transfer?.folder;
  const firstFile = safeFiles[0];
  const rowTitle = folder?.name
    ? folder.name
    : safeFiles.length === 1
    ? firstFile?.name || 'Unnamed file'
    : safeFiles.length > 1
    ? `${safeFiles.length} files`
    : 'Transfer';
  const countText = folder
    ? `${folder.fileCount} ${folder.fileCount === 1 ? 'file' : 'files'}`
    : safeFiles.length > 1
    ? `${safeFiles.length} files`
    : null;
  const singleFile = !folder && safeFiles.length === 1 && firstFile ? firstFile : null;
  const canInstall =
    Boolean(onInstall) &&
    transfer?.direction === 'received' &&
    isCompleted &&
    Boolean(singleFile?.name && isInstallablePackageFileName(singleFile.name)) &&
    Boolean(transfer?.savedUri || transfer?.savedPath);

  const handleInstallPress = async () => {
    if (!onInstall || !singleFile || installing) return;
    setInstalling(true);
    setInstallNotice(null);
    try {
      const res = await onInstall({
        savedUri: transfer.savedUri,
        savedPath: transfer.savedPath,
        fileName: singleFile.name || 'package.apk',
      });
      if (!res.ok || res.permissionRequired) {
        setInstallNotice(res.message);
      }
    } finally {
      setInstalling(false);
    }
  };

  return (
    <View style={[styles.card, isFailed && styles.cardFailed]}>
      <View style={styles.headerRow}>
        {folder ? (
          <View style={styles.folderIconWrap}>
            <Folder size={20} color={colors.ink} strokeWidth={1.5} />
          </View>
        ) : null}
        <View style={styles.flex1}>
          <Text style={styles.title} numberOfLines={1}>
            {rowTitle}
          </Text>
          <Text style={styles.meta} numberOfLines={1}>
            <Text style={styles.metaStrong}>{dirLabel}</Text>
            {' · '}
            {peerName}
            {' · '}
            <Text style={isFailed ? styles.metaError : undefined}>{stateLabel}</Text>
          </Text>
          <Text style={styles.metaSub}>
            {formatBytes(totalBytes).full}
            {countText ? ` · ${countText}` : ''}
          </Text>
        </View>

        <Text style={[styles.pct, isFailed && styles.metaError]}>
          {pct}
          <Text style={styles.pctUnit}>%</Text>
        </Text>
      </View>

      {isFailed && transfer.errorMessage ? (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{transfer.errorMessage}</Text>
        </View>
      ) : null}

      {isPaused ? (
        <View style={styles.pausedBox}>
          <Text style={styles.pausedText}>
            Waiting for connection · auto-resumes when reconnected
          </Text>
        </View>
      ) : null}

      <View style={styles.progressTrack}>
        <View
          style={[
            styles.progressFill,
            {
              width: `${pct}%`,
              backgroundColor: isFailed
                ? colors.error
                : isCancelled || isPaused
                ? colors.chipGrey
                : colors.ink,
            },
          ]}
        />
      </View>

      <View style={styles.statsRow}>
        <Text style={styles.statsText}>
          {formatBytes(transferredBytes).full} / {formatBytes(totalBytes).full}
        </Text>
        <Text style={styles.statsText}>
          {isActive
            ? `${formatSpeed(speedBytesPerSec).full} · ${formatEta(etaSeconds)}`
            : isCompleted
            ? 'Done'
            : stateLabel}
        </Text>
      </View>

      {isCompleted && transfer.savedPath ? (
        <View style={styles.savedRow}>
          <Check size={14} color={colors.muted} strokeWidth={1.75} />
          <Text style={styles.savedText} numberOfLines={1}>
            {transfer.savedPath.split('/').pop()}
          </Text>
        </View>
      ) : null}

      {(isActive || isFailed) && (
        <View style={styles.chartWrap}>
          <SpeedWaveChart samples={transfer.speedHistory} active={isActive} failed={isFailed} />
        </View>
      )}

      {installNotice ? (
        <View style={styles.pausedBox}>
          <Text style={styles.pausedText}>{installNotice}</Text>
        </View>
      ) : null}

      {(canInstall || isActive || isQueued || isPaused || isFailed || isCancelled) && (
        <View style={styles.actionsRow}>
          {canInstall && (
            <Pressable
              onPress={() => void handleInstallPress()}
              disabled={installing}
              accessibilityRole="button"
              accessibilityLabel={`Install ${rowTitle}`}
              style={[styles.retryBtn, installing && styles.btnDisabled]}
            >
              <Download size={16} color={colors.onInk} strokeWidth={1.5} />
              <Text style={styles.retryLabel}>
                {installing ? 'Opening…' : 'Install'}
              </Text>
            </Pressable>
          )}
          {(isFailed || isCancelled) && transfer.direction === 'sent' && (
            <Pressable
              onPress={() => onRetry(transfer.id)}
              accessibilityRole="button"
              accessibilityLabel={`Retry ${rowTitle}`}
              style={styles.retryBtn}
            >
              <RotateCcw size={16} color={colors.onInk} strokeWidth={1.5} />
              <Text style={styles.retryLabel}>Retry</Text>
            </Pressable>
          )}
          {(isActive || isQueued || isPaused) && (
            <Pressable
              onPress={() => onCancel(transfer.id)}
              accessibilityRole="button"
              accessibilityLabel={`Cancel ${rowTitle}`}
              style={styles.cancelBtn}
            >
              <X size={16} color={colors.ink} strokeWidth={1.5} />
              <Text style={styles.cancelLabel}>Cancel</Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
});

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    card: {
      flex: 1,
      borderRadius: radius.card,
      backgroundColor: colors.white,
      padding: 16,
      borderWidth: 1,
      borderColor: colors.border,
    },
    cardFailed: {
      borderColor: colors.errorBorder,
    },
    flex1: { flex: 1 },
    headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 },
    folderIconWrap: {
      width: 40,
      height: 40,
      borderRadius: radius.pill,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    title: { fontFamily: fonts.medium, fontSize: 16, color: colors.ink },
    meta: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, marginTop: 2 },
    metaSub: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, marginTop: 2, fontVariant: ['tabular-nums'] },
    metaStrong: { fontFamily: fonts.medium, color: colors.ink },
    metaError: { color: colors.error, fontFamily: fonts.medium },
    pct: { fontFamily: fonts.light, fontSize: 20, color: colors.ink, fontVariant: ['tabular-nums'] },
    pctUnit: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted },
    errorBox: { marginTop: 10, borderRadius: radius.inner, backgroundColor: colors.errorBg, padding: 10 },
    errorText: { fontFamily: fonts.regular, fontSize: 12, color: colors.error },
    pausedBox: { marginTop: 10, borderRadius: radius.inner, backgroundColor: colors.surface, padding: 10 },
    pausedText: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted },
    progressTrack: { marginTop: 12, height: 6, borderRadius: radius.pill, backgroundColor: colors.bg, overflow: 'hidden' },
    progressFill: { height: '100%', borderRadius: radius.pill },
    statsRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 8 },
    statsText: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, fontVariant: ['tabular-nums'] },
    savedRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8 },
    savedText: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted },
    chartWrap: { marginTop: 12 },
    actionsRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
    retryBtn: {
      flex: 1,
      minHeight: TOUCH_TARGET_MIN,
      borderRadius: radius.pill,
      backgroundColor: colors.ink,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
    },
    retryLabel: { fontFamily: fonts.medium, fontSize: 14, color: colors.onInk },
    cancelBtn: {
      flex: 1,
      minHeight: TOUCH_TARGET_MIN,
      borderRadius: radius.pill,
      borderWidth: 1,
      borderColor: colors.borderStrong,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
    },
    cancelLabel: { fontFamily: fonts.regular, fontSize: 14, color: colors.ink },
    btnDisabled: { opacity: 0.7 },
  });
