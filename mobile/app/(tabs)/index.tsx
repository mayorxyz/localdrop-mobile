import React, { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { FolderOpen, Smartphone } from 'lucide-react-native';
import { TopSCurveHeader } from '../../src/components/TopSCurveHeader';
import { TransferCard } from '../../src/components/TransferCard';
import { formatSpeed } from '../../src/shared/protocol';
import { TimelineFilter, useLocalDropStore } from '../../src/store/useLocalDropStore';
import { fonts, radius, ThemeColors, TOUCH_TARGET_MIN } from '../../src/theme/tokens';
import { useTheme } from '../../src/theme/useTheme';

const FILTERS: Array<{ id: TimelineFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'sending', label: 'Sending' },
  { id: 'received', label: 'Received' },
  { id: 'video', label: 'Video' },
  { id: 'images', label: 'Images' },
  { id: 'documents', label: 'Documents' },
  { id: 'other', label: 'Other' },
];

export default function TransfersHomeScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const {
    localDeviceName,
    localIp,
    localPort,
    serverRunning,
    peers,
    transfers,
    filter,
    setFilter,
    cancelTransfer,
    retryTransfer,
    installReceivedFile,
    clearCompleted,
  } = useLocalDropStore();

  const stats = useMemo(() => {
    const activeSpeed = transfers.reduce(
      (acc, t) =>
        t.status === 'sending' || t.status === 'receiving' ? acc + t.speedBytesPerSec : acc,
      0
    );
    return {
      speed: formatSpeed(activeSpeed),
      devices: peers.filter((p) => p.online).length,
    };
  }, [transfers, peers]);

  const hasCompleted = useMemo(
    () => transfers.some((t) => t.status === 'completed' || t.status === 'cancelled'),
    [transfers]
  );

  const filtered = useMemo(() => {
    return transfers.filter((t) => {
      if (filter === 'all') return true;
      if (filter === 'sending') {
        return t.status === 'queued' || t.status === 'sending' || t.direction === 'sent';
      }
      if (filter === 'received') {
        return t.status === 'receiving' || t.direction === 'received';
      }
      return t.files.some((f) => f.category === filter);
    });
  }, [transfers, filter]);

  return (
    <View style={styles.root}>
      <TopSCurveHeader title="LocalDrop" />

      <ScrollView contentContainerStyle={styles.scroll}>
        {/* Device card */}
        <View style={styles.deviceCard}>
          <View style={styles.avatar}>
            <Smartphone size={20} color={colors.ink} strokeWidth={1.5} />
          </View>
          <View style={styles.flex1}>
            <View style={styles.nameRow}>
              <Text style={styles.deviceName} numberOfLines={1}>
                {localDeviceName}
              </Text>
              <View style={[styles.dot, { backgroundColor: serverRunning ? colors.ink : colors.chipGrey }]} />
            </View>
            <Text style={styles.deviceIp}>
              {localIp
                ? `${localIp}:${localPort} · ${serverRunning ? 'Listening' : 'Starting...'}`
                : 'Waiting for Wi-Fi'}
            </Text>
          </View>
        </View>

        {/* Stats row: Speed and Devices online */}
        <View style={styles.statsRow}>
          <View style={styles.statCard}>
            <Text style={styles.statLabel}>Speed</Text>
            <Text style={styles.statValue}>
              {stats.speed.value} <Text style={styles.statUnit}>{stats.speed.unit}</Text>
            </Text>
          </View>
          <Pressable style={styles.statCard} onPress={() => router.push('/(tabs)/devices')}>
            <Text style={styles.statLabel}>Devices online</Text>
            <Text style={styles.statValue}>
              {stats.devices} <Text style={styles.statUnit}>online</Text>
            </Text>
          </Pressable>
        </View>

        {/* Filter pills */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
          {FILTERS.map((f) => {
            const active = filter === f.id;
            return (
              <Pressable
                key={f.id}
                onPress={() => setFilter(f.id)}
                style={[styles.filterPill, active && styles.filterPillActive]}
              >
                <Text style={[styles.filterText, active && styles.filterTextActive]}>
                  {f.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {/* Current session header + Clear completed */}
        <View style={styles.sessionHeader}>
          <View style={styles.sessionLeft}>
            <View style={styles.sessionDot} />
            <Text style={styles.sessionTitle}>Current session</Text>
          </View>
          {hasCompleted && (
            <Pressable
              onPress={clearCompleted}
              style={styles.clearBtn}
              accessibilityRole="button"
              accessibilityLabel="Clear completed transfers"
            >
              <Text style={styles.clearBtnText}>Clear completed</Text>
            </Pressable>
          )}
        </View>

        {/* Single-column timeline */}
        {filtered.length === 0 ? (
          <View style={styles.emptyCard}>
            <View style={styles.emptyIcon}>
              <FolderOpen size={22} color={colors.muted} strokeWidth={1.5} />
            </View>
            <Text style={styles.emptyTitle}>No transfers in this session</Text>
            <Text style={styles.emptyBody}>
              This list clears when you close the app. Send a file or folder to get started.
            </Text>
            <Pressable
              onPress={() => router.push('/(tabs)/devices')}
              style={styles.emptyCta}
            >
              <Text style={styles.emptyCtaText}>View devices</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.timeline}>
            {filtered.map((transfer, idx) => {
              const isLatest =
                idx === 0 ||
                transfer.status === 'sending' ||
                transfer.status === 'receiving' ||
                transfer.status === 'queued';
              return (
                <View key={transfer.id} style={styles.timelineRow}>
                  <View style={styles.spineCol}>
                    <View
                      style={[
                        styles.node,
                        isLatest ? styles.nodeAccent : styles.nodeDefault,
                      ]}
                    />
                    <View style={styles.spineLine} />
                  </View>
                  <TransferCard
                    transfer={transfer}
                    onCancel={(id) => void cancelTransfer(id)}
                    onRetry={(id) => void retryTransfer(id)}
                    onInstall={(params) => installReceivedFile(params)}
                  />
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    scroll: { padding: 16, gap: 14, paddingBottom: 28 },
    deviceCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      borderRadius: radius.card,
      backgroundColor: colors.surface,
      padding: 14,
      borderWidth: 1,
      borderColor: colors.border,
    },
    avatar: {
      width: 48,
      height: 48,
      borderRadius: radius.pill,
      backgroundColor: colors.white,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: colors.border,
    },
    flex1: { flex: 1 },
    nameRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    deviceName: { fontFamily: fonts.medium, fontSize: 17, color: colors.ink },
    dot: { width: 8, height: 8, borderRadius: radius.pill },
    deviceIp: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted, marginTop: 2, fontVariant: ['tabular-nums'] },
    statsRow: { flexDirection: 'row', gap: 10 },
    statCard: {
      flex: 1,
      borderRadius: radius.card,
      backgroundColor: colors.white,
      paddingHorizontal: 16,
      paddingVertical: 14,
      borderWidth: 1,
      borderColor: colors.border,
    },
    statLabel: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted },
    statValue: { fontFamily: fonts.light, fontSize: 28, color: colors.ink, marginTop: 4, fontVariant: ['tabular-nums'] },
    statUnit: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted },
    filterRow: { gap: 8, paddingVertical: 2 },
    filterPill: {
      minHeight: 40,
      paddingHorizontal: 16,
      borderRadius: radius.pill,
      backgroundColor: colors.surface,
      justifyContent: 'center',
    },
    filterPillActive: { backgroundColor: colors.ink },
    filterText: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted },
    filterTextActive: { fontFamily: fonts.medium, color: colors.onInk },
    sessionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 2 },
    sessionLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    sessionDot: { width: 8, height: 8, borderRadius: radius.pill, backgroundColor: colors.chipGrey, marginLeft: 6 },
    sessionTitle: { fontFamily: fonts.medium, fontSize: 13, color: colors.muted },
    clearBtn: {
      minHeight: 36,
      paddingHorizontal: 12,
      borderRadius: radius.pill,
      backgroundColor: colors.surface,
      justifyContent: 'center',
    },
    clearBtnText: { fontFamily: fonts.medium, fontSize: 12, color: colors.ink },
    emptyCard: {
      borderRadius: radius.card,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: 24,
      paddingVertical: 36,
      alignItems: 'center',
    },
    emptyIcon: { width: 48, height: 48, borderRadius: radius.pill, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center' },
    emptyTitle: { fontFamily: fonts.medium, fontSize: 18, color: colors.ink, marginTop: 14 },
    emptyBody: { fontFamily: fonts.regular, fontSize: 14, color: colors.muted, textAlign: 'center', marginTop: 6, lineHeight: 20 },
    emptyCta: { marginTop: 18, minHeight: TOUCH_TARGET_MIN, paddingHorizontal: 20, borderRadius: radius.pill, backgroundColor: colors.ink, justifyContent: 'center' },
    emptyCtaText: { fontFamily: fonts.medium, fontSize: 14, color: colors.onInk },
    timeline: { gap: 12 },
    timelineRow: { flexDirection: 'row', gap: 10 },
    spineCol: { width: 20, alignItems: 'center', paddingTop: 20 },
    node: { width: 10, height: 10, borderRadius: radius.pill, zIndex: 2 },
    nodeAccent: { width: 14, height: 14, backgroundColor: colors.accent, borderWidth: 1, borderColor: colors.line },
    nodeDefault: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
    spineLine: { flex: 1, width: 1, backgroundColor: colors.spineLine, marginTop: 4 },
  });
