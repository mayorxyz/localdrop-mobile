import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Film, Music, Play } from 'lucide-react-native';
import { formatBytes } from '../shared/protocol';
import { useLocalDropStore } from '../store/useLocalDropStore';
import { fonts, radius, ThemeColors } from '../theme/tokens';
import { useTheme } from '../theme/useTheme';
import { DeviceIcon } from './DeviceIcon';

export function IncomingStreamSheet() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const incomingStream = useLocalDropStore((s) => s.incomingStream);
  const peers = useLocalDropStore((s) => s.peers);
  const acceptIncomingStream = useLocalDropStore((s) => s.acceptIncomingStream);
  const declineIncomingStream = useLocalDropStore((s) => s.declineIncomingStream);
  const [secondsLeft, setSecondsLeft] = useState(30);

  useEffect(() => {
    if (!incomingStream) return;
    const updateRemaining = () => {
      const remainingMs = incomingStream.expiresAtMs - Date.now();
      const secs = Math.max(0, Math.ceil(remainingMs / 1000));
      setSecondsLeft(secs);
      if (secs <= 0) {
        void declineIncomingStream('Stream request expired');
      }
    };
    updateRemaining();
    const timer = setInterval(updateRemaining, 500);
    return () => clearInterval(timer);
  }, [incomingStream, declineIncomingStream]);

  if (!incomingStream) return null;

  const isAudio = incomingStream.mime.toLowerCase().startsWith('audio/');
  const senderType = peers.find((p) => p.id === incomingStream.id)?.type ?? 'desktop';

  return (
    <Modal
      visible
      transparent
      animationType="slide"
      onRequestClose={() => void declineIncomingStream('Declined by user')}
    >
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.handle} />

          <View style={styles.header}>
            <View style={styles.iconCircle}>
              <DeviceIcon type={senderType} size={22} />
            </View>
            <View style={styles.flex1}>
              <Text style={styles.kicker}>Incoming stream</Text>
              <Text style={styles.title} numberOfLines={1}>
                {incomingStream.name}
              </Text>
              <Text style={styles.ip}>{incomingStream.senderIp}</Text>
            </View>
            <Text style={styles.countdown}>{secondsLeft}s</Text>
          </View>

          <View style={styles.mediaCard}>
            <View style={styles.mediaIconWrap}>
              {isAudio ? (
                <Music size={20} color={colors.ink} strokeWidth={1.6} />
              ) : (
                <Film size={20} color={colors.ink} strokeWidth={1.6} />
              )}
            </View>
            <View style={styles.flex1}>
              <Text style={styles.fileName} numberOfLines={2}>
                {incomingStream.fileName}
              </Text>
              <Text style={styles.fileMeta}>
                {formatBytes(incomingStream.size).full} · {incomingStream.mime}
              </Text>
            </View>
          </View>

          <Text style={styles.hint}>
            Opens in your device’s default media player over local Wi-Fi.
          </Text>

          <View style={styles.actions}>
            <Pressable
              onPress={() => void declineIncomingStream('Declined by user')}
              accessibilityRole="button"
              style={styles.declineBtn}
            >
              <Text style={styles.declineText}>Decline</Text>
            </Pressable>
            <Pressable
              onPress={() => void acceptIncomingStream()}
              accessibilityRole="button"
              style={styles.acceptBtn}
            >
              <Play size={16} color={colors.onInk} strokeWidth={1.75} />
              <Text style={styles.acceptText}>Accept</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: colors.backdrop },
    sheet: {
      borderTopLeftRadius: radius.sheet,
      borderTopRightRadius: radius.sheet,
      backgroundColor: colors.white,
      paddingHorizontal: 20,
      paddingTop: 12,
      paddingBottom: 28,
    },
    handle: {
      alignSelf: 'center',
      width: 40,
      height: 4,
      borderRadius: radius.pill,
      backgroundColor: colors.handle,
      marginBottom: 16,
    },
    header: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    flex1: { flex: 1 },
    iconCircle: {
      width: 48,
      height: 48,
      borderRadius: radius.pill,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    kicker: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted },
    title: { fontFamily: fonts.medium, fontSize: 19, color: colors.ink },
    ip: {
      fontFamily: fonts.regular,
      fontSize: 12,
      color: colors.muted,
      fontVariant: ['tabular-nums'],
    },
    countdown: {
      fontFamily: fonts.medium,
      fontSize: 14,
      color: colors.muted,
      fontVariant: ['tabular-nums'],
    },
    mediaCard: {
      marginTop: 16,
      borderRadius: radius.inner,
      backgroundColor: colors.surface,
      paddingHorizontal: 14,
      paddingVertical: 14,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    mediaIconWrap: {
      width: 40,
      height: 40,
      borderRadius: radius.pill,
      backgroundColor: colors.white,
      alignItems: 'center',
      justifyContent: 'center',
    },
    fileName: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink },
    fileMeta: {
      marginTop: 2,
      fontFamily: fonts.regular,
      fontSize: 12,
      color: colors.muted,
      fontVariant: ['tabular-nums'],
    },
    hint: {
      marginTop: 12,
      fontFamily: fonts.regular,
      fontSize: 12,
      color: colors.muted,
      lineHeight: 17,
    },
    actions: { flexDirection: 'row', gap: 10, marginTop: 18 },
    declineBtn: {
      flex: 1,
      minHeight: 52,
      borderRadius: radius.pill,
      borderWidth: 1,
      borderColor: colors.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
    },
    declineText: { fontFamily: fonts.medium, fontSize: 15, color: colors.ink },
    acceptBtn: {
      flex: 1,
      minHeight: 52,
      borderRadius: radius.pill,
      backgroundColor: colors.ink,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
    },
    acceptText: { fontFamily: fonts.medium, fontSize: 15, color: colors.onInk },
  });
