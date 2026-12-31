import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import {
  AlertCircle,
  Check,
  ExternalLink,
  Film,
  Music,
  Play,
  Radio,
  Square,
  Trash2,
} from 'lucide-react-native';
import { DeviceIcon } from '../../src/components/DeviceIcon';
import { TopSCurveHeader } from '../../src/components/TopSCurveHeader';
import {
  formatBytes,
  inferMediaMimeType,
  sanitizeFileName,
} from '../../src/shared/protocol';
import { useLocalDropStore } from '../../src/store/useLocalDropStore';
import { fonts, radius, ThemeColors, TOUCH_TARGET_MIN } from '../../src/theme/tokens';
import { useTheme } from '../../src/theme/useTheme';

export default function StreamScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const peers = useLocalDropStore((s) => s.peers);
  const selectedPeerId = useLocalDropStore((s) => s.selectedPeerId);
  const setSelectedPeerId = useLocalDropStore((s) => s.setSelectedPeerId);
  const selectedStreamMedia = useLocalDropStore((s) => s.selectedStreamMedia);
  const setSelectedStreamMedia = useLocalDropStore((s) => s.setSelectedStreamMedia);
  const activeOutgoingStream = useLocalDropStore((s) => s.activeOutgoingStream);
  const activeIncomingStream = useLocalDropStore((s) => s.activeIncomingStream);
  const streamNotice = useLocalDropStore((s) => s.streamNotice);
  const clearStreamNotice = useLocalDropStore((s) => s.clearStreamNotice);
  const startStreamToPeer = useLocalDropStore((s) => s.startStreamToPeer);
  const stopOutgoingStream = useLocalDropStore((s) => s.stopOutgoingStream);
  const stopIncomingStream = useLocalDropStore((s) => s.stopIncomingStream);
  const reopenIncomingStreamPlayer = useLocalDropStore((s) => s.reopenIncomingStreamPlayer);

  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pickMedia = async () => {
    setError(null);
    clearStreamNotice();
    const result = await DocumentPicker.getDocumentAsync({
      type: ['video/*', 'audio/*'],
      multiple: false,
      // Keep false so large videos stream straight from disk without copying into app cache.
      copyToCacheDirectory: false,
    });
    if (result.canceled || !result.assets?.[0]) return;
    const asset = result.assets[0];
    const safeName = sanitizeFileName(asset.name);
    const mime = inferMediaMimeType(safeName, asset.mimeType ?? '');
    if (!mime.startsWith('video/') && !mime.startsWith('audio/')) {
      setError('Pick a video or audio file to stream.');
      return;
    }
    setSelectedStreamMedia({
      uri: asset.uri,
      name: safeName,
      size: asset.size ?? 0,
      mime,
    });
  };

  const handleStartStream = async () => {
    if (starting) return;
    if (!selectedStreamMedia) {
      setError('Pick a video or audio file first.');
      return;
    }
    const targetId = selectedPeerId ?? peers[0]?.id ?? null;
    if (!targetId) {
      setError('Choose a nearby device first.');
      return;
    }
    setError(null);
    setStarting(true);
    try {
      const res = await startStreamToPeer(targetId);
      if (!res.ok) {
        setError(res.error ?? 'Could not start stream');
      }
    } finally {
      setStarting(false);
    }
  };

  const isSelectedAudio = selectedStreamMedia?.mime.startsWith('audio/') ?? false;
  const activePeerId = selectedPeerId ?? peers[0]?.id ?? null;

  return (
    <View style={styles.root}>
      <TopSCurveHeader title="Stream" />
      <ScrollView contentContainerStyle={styles.scroll}>
        {activeOutgoingStream ? (
          <View style={styles.activeCard}>
            <View style={styles.activeHeader}>
              <View style={styles.activeIconWrap}>
                <Radio size={18} color={colors.ink} strokeWidth={1.7} />
              </View>
              <View style={styles.flex1}>
                <Text style={styles.activeKicker}>
                  {activeOutgoingStream.status === 'waiting'
                    ? `Waiting for ${activeOutgoingStream.peerName}…`
                    : `Streaming to ${activeOutgoingStream.peerName}`}
                </Text>
                <Text style={styles.activeTitle} numberOfLines={1}>
                  {activeOutgoingStream.fileName}
                </Text>
                <Text style={styles.activeMeta}>
                  {formatBytes(activeOutgoingStream.size).full} · {activeOutgoingStream.mime}
                </Text>
              </View>
            </View>
            <Text style={styles.activeHint}>
              {activeOutgoingStream.status === 'waiting'
                ? 'Request expires in 30 seconds if not accepted.'
                : 'Serving directly from disk over local Wi-Fi. Keeps playing with the screen off.'}
            </Text>
            <Pressable
              onPress={() => void stopOutgoingStream()}
              accessibilityRole="button"
              style={styles.stopBtn}
            >
              <Square size={14} color={colors.error} fill={colors.error} strokeWidth={1.5} />
              <Text style={styles.stopText}>Stop</Text>
            </Pressable>
          </View>
        ) : null}

        {activeIncomingStream ? (
          <View style={styles.activeCard}>
            <View style={styles.activeHeader}>
              <View style={styles.activeIconWrap}>
                {activeIncomingStream.mime.startsWith('audio/') ? (
                  <Music size={18} color={colors.ink} strokeWidth={1.7} />
                ) : (
                  <Film size={18} color={colors.ink} strokeWidth={1.7} />
                )}
              </View>
              <View style={styles.flex1}>
                <Text style={styles.activeKicker}>
                  Playing from {activeIncomingStream.peerName}
                </Text>
                <Text style={styles.activeTitle} numberOfLines={1}>
                  {activeIncomingStream.fileName}
                </Text>
                <Text style={styles.activeMeta}>
                  {formatBytes(activeIncomingStream.size).full} · {activeIncomingStream.mime}
                </Text>
              </View>
            </View>

            {activeIncomingStream.noPlayerMessage ? (
              <View style={styles.alertBox}>
                <AlertCircle size={16} color={colors.error} strokeWidth={1.7} />
                <Text style={styles.alertText}>{activeIncomingStream.noPlayerMessage}</Text>
              </View>
            ) : null}

            <View style={styles.activeActionsRow}>
              <Pressable
                onPress={() => void reopenIncomingStreamPlayer()}
                accessibilityRole="button"
                style={styles.secondaryBtn}
              >
                <ExternalLink size={15} color={colors.ink} strokeWidth={1.7} />
                <Text style={styles.secondaryBtnText}>Open in player</Text>
              </Pressable>
              <Pressable
                onPress={() => void stopIncomingStream()}
                accessibilityRole="button"
                style={[styles.stopBtn, styles.flex1]}
              >
                <Square size={14} color={colors.error} fill={colors.error} strokeWidth={1.5} />
                <Text style={styles.stopText}>Stop</Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        <Text style={styles.sectionTitle}>Media file</Text>
        <Pressable
          onPress={() => void pickMedia()}
          accessibilityRole="button"
          style={styles.pickBtn}
        >
          <Film size={18} color={colors.ink} strokeWidth={1.6} />
          <Text style={styles.pickText}>
            {selectedStreamMedia ? 'Choose a different video or audio' : 'Pick video or audio file'}
          </Text>
        </Pressable>

        {selectedStreamMedia ? (
          <View style={styles.mediaRow}>
            <View style={styles.mediaIconWrap}>
              {isSelectedAudio ? (
                <Music size={18} color={colors.ink} strokeWidth={1.6} />
              ) : (
                <Film size={18} color={colors.ink} strokeWidth={1.6} />
              )}
            </View>
            <View style={styles.flex1}>
              <Text style={styles.fileName} numberOfLines={1}>
                {selectedStreamMedia.name}
              </Text>
              <Text style={styles.fileMeta}>
                {selectedStreamMedia.size > 0
                  ? `${formatBytes(selectedStreamMedia.size).full} · `
                  : ''}
                {selectedStreamMedia.mime}
              </Text>
            </View>
            <Pressable
              onPress={() => setSelectedStreamMedia(null)}
              style={styles.removeBtn}
              accessibilityLabel={`Remove ${selectedStreamMedia.name}`}
            >
              <Trash2 size={16} color={colors.muted} strokeWidth={1.5} />
            </Pressable>
          </View>
        ) : null}

        <Text style={styles.sectionTitle}>Choose device</Text>
        {peers.length === 0 ? (
          <Pressable
            onPress={() => router.push('/(tabs)/devices')}
            style={styles.noPeersCard}
            accessibilityRole="button"
          >
            <Text style={styles.noPeersText}>
              No devices found yet. Tap to open Devices or scan a QR code.
            </Text>
          </Pressable>
        ) : (
          <View style={styles.peersList}>
            {peers.map((peer) => {
              const active = activePeerId === peer.id;
              return (
                <Pressable
                  key={peer.id}
                  onPress={() => {
                    setSelectedPeerId(peer.id);
                    setError(null);
                  }}
                  style={[styles.peerRow, active && styles.peerRowActive]}
                >
                  <DeviceIcon type={peer.type} size={20} />
                  <View style={styles.flex1}>
                    <Text style={styles.peerName} numberOfLines={1}>
                      {peer.name}
                    </Text>
                    <Text style={styles.peerIp}>{peer.ip}</Text>
                  </View>
                  <View style={[styles.radio, active && styles.radioActive]}>
                    {active ? <Check size={14} color={colors.onInk} strokeWidth={2} /> : null}
                  </View>
                </Pressable>
              );
            })}
          </View>
        )}

        {error ? <Text style={styles.errorText}>{error}</Text> : null}
        {!error && streamNotice && !activeOutgoingStream && !activeIncomingStream ? (
          <Text style={styles.noticeText}>{streamNotice}</Text>
        ) : null}

        <Pressable
          onPress={() => void handleStartStream()}
          disabled={starting}
          style={[styles.streamBtn, starting && styles.streamBtnDisabled]}
          accessibilityRole="button"
        >
          <Play size={18} color={colors.onAccent} strokeWidth={1.8} />
          <Text style={styles.streamBtnText}>
            {starting ? 'Waiting for receiver…' : 'Start stream'}
          </Text>
        </Pressable>

        <Text style={styles.footnote}>
          Plays in the receiving device’s own media player (VLC, default player, etc.) with full seeking.
        </Text>
      </ScrollView>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    scroll: { padding: 16, gap: 12, paddingBottom: 100 },
    sectionTitle: {
      fontFamily: fonts.medium,
      fontSize: 16,
      color: colors.ink,
      marginTop: 4,
    },
    activeCard: {
      borderRadius: radius.card,
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.borderStrong,
      padding: 16,
      gap: 12,
    },
    activeHeader: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    activeIconWrap: {
      width: 42,
      height: 42,
      borderRadius: radius.pill,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    activeKicker: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted },
    activeTitle: { fontFamily: fonts.medium, fontSize: 15, color: colors.ink },
    activeMeta: {
      marginTop: 1,
      fontFamily: fonts.regular,
      fontSize: 12,
      color: colors.muted,
      fontVariant: ['tabular-nums'],
    },
    activeHint: {
      fontFamily: fonts.regular,
      fontSize: 12,
      color: colors.muted,
      lineHeight: 17,
    },
    activeActionsRow: { flexDirection: 'row', gap: 10 },
    alertBox: {
      borderRadius: radius.inner,
      backgroundColor: colors.errorBg,
      borderWidth: 1,
      borderColor: colors.errorBorder,
      paddingHorizontal: 12,
      paddingVertical: 10,
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 8,
    },
    alertText: {
      flex: 1,
      fontFamily: fonts.medium,
      fontSize: 12,
      color: colors.error,
      lineHeight: 17,
    },
    secondaryBtn: {
      flex: 1,
      minHeight: TOUCH_TARGET_MIN,
      borderRadius: radius.pill,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.borderStrong,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingHorizontal: 14,
    },
    secondaryBtnText: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink },
    stopBtn: {
      minHeight: TOUCH_TARGET_MIN,
      borderRadius: radius.pill,
      backgroundColor: colors.errorBg,
      borderWidth: 1,
      borderColor: colors.errorBorder,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingHorizontal: 16,
    },
    stopText: { fontFamily: fonts.medium, fontSize: 14, color: colors.error },
    pickBtn: {
      minHeight: 54,
      borderRadius: radius.card,
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.border,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      paddingHorizontal: 16,
    },
    pickText: { fontFamily: fonts.medium, fontSize: 15, color: colors.ink },
    mediaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.surface,
      borderRadius: radius.inner,
      borderWidth: 1,
      borderColor: colors.border,
      paddingLeft: 12,
      paddingRight: 4,
      paddingVertical: 10,
      gap: 10,
    },
    mediaIconWrap: {
      width: 38,
      height: 38,
      borderRadius: radius.pill,
      backgroundColor: colors.white,
      alignItems: 'center',
      justifyContent: 'center',
    },
    flex1: { flex: 1 },
    fileName: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink },
    fileMeta: {
      fontFamily: fonts.regular,
      fontSize: 12,
      color: colors.muted,
      fontVariant: ['tabular-nums'],
    },
    removeBtn: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
    noPeersCard: { borderRadius: radius.card, backgroundColor: colors.surface, padding: 18 },
    noPeersText: {
      fontFamily: fonts.regular,
      fontSize: 14,
      color: colors.muted,
      textAlign: 'center',
      lineHeight: 20,
    },
    peersList: { gap: 8 },
    peerRow: {
      minHeight: 64,
      borderRadius: radius.card,
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.border,
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 14,
      gap: 12,
    },
    peerRowActive: { borderColor: colors.ink },
    peerName: { fontFamily: fonts.medium, fontSize: 15, color: colors.ink },
    peerIp: {
      fontFamily: fonts.regular,
      fontSize: 12,
      color: colors.muted,
      fontVariant: ['tabular-nums'],
    },
    radio: {
      width: 24,
      height: 24,
      borderRadius: radius.pill,
      borderWidth: 1,
      borderColor: colors.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
    },
    radioActive: { backgroundColor: colors.ink, borderColor: colors.ink },
    errorText: { fontFamily: fonts.medium, fontSize: 13, color: colors.error },
    noticeText: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted },
    streamBtn: {
      marginTop: 4,
      minHeight: 54,
      borderRadius: radius.pill,
      backgroundColor: colors.accent,
      borderWidth: 1,
      borderColor: colors.line,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
    },
    streamBtnDisabled: { opacity: 0.65 },
    streamBtnText: { fontFamily: fonts.medium, fontSize: 16, color: colors.onAccent },
    footnote: {
      marginTop: 2,
      fontFamily: fonts.regular,
      fontSize: 12,
      color: colors.muted,
      textAlign: 'center',
      lineHeight: 17,
    },
  });
