import React, { useMemo, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { X } from 'lucide-react-native';
import { PROTOCOL_PORT } from '../shared/protocol';
import { useLocalDropStore } from '../store/useLocalDropStore';
import { fonts, radius, ThemeColors, TOUCH_TARGET_MIN } from '../theme/tokens';
import { useTheme } from '../theme/useTheme';

interface Props {
  visible: boolean;
  onClose: () => void;
}

export function ManualIpSheet({ visible, onClose }: Props) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const connectByManualIp = useLocalDropStore((s) => s.connectByManualIp);
  const [ip, setIp] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleConnect = async () => {
    setLoading(true);
    setError(null);
    const res = await connectByManualIp(ip, PROTOCOL_PORT);
    setLoading(false);
    if (!res.ok) {
      setError(res.error ?? 'Could not reach device');
    } else {
      setIp('');
      onClose();
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.handle} />
          <View style={styles.header}>
            <Text style={styles.title}>Enter IP address</Text>
            <Pressable onPress={onClose} style={styles.closeBtn} accessibilityLabel="Close">
              <X size={20} color={colors.muted} strokeWidth={1.5} />
            </Pressable>
          </View>
          <Text style={styles.subtitle}>
            Connects to GET /info on port {PROTOCOL_PORT}.
          </Text>

          <TextInput
            value={ip}
            onChangeText={(v) => {
              setIp(v);
              setError(null);
            }}
            keyboardType="decimal-pad"
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="IPv4 address"
            placeholderTextColor={colors.muted}
            style={styles.input}
          />
          {error ? <Text style={styles.error}>{error}</Text> : null}

          <Pressable
            onPress={() => void handleConnect()}
            disabled={loading}
            style={styles.connectBtn}
          >
            {loading ? (
              <ActivityIndicator color={colors.onInk} />
            ) : (
              <Text style={styles.connectText}>Connect</Text>
            )}
          </Pressable>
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
    handle: { alignSelf: 'center', width: 40, height: 4, borderRadius: radius.pill, backgroundColor: colors.handle, marginBottom: 16 },
    header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    title: { fontFamily: fonts.medium, fontSize: 19, color: colors.ink },
    closeBtn: { minWidth: TOUCH_TARGET_MIN, minHeight: TOUCH_TARGET_MIN, alignItems: 'center', justifyContent: 'center' },
    subtitle: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted, marginTop: 2 },
    input: {
      marginTop: 16,
      minHeight: 52,
      borderRadius: radius.pill,
      backgroundColor: colors.surface,
      paddingHorizontal: 20,
      fontFamily: fonts.regular,
      fontSize: 16,
      color: colors.ink,
      fontVariant: ['tabular-nums'],
    },
    error: { marginTop: 8, paddingHorizontal: 8, fontFamily: fonts.regular, fontSize: 12, color: colors.error },
    connectBtn: {
      marginTop: 16,
      minHeight: 52,
      borderRadius: radius.pill,
      backgroundColor: colors.ink,
      alignItems: 'center',
      justifyContent: 'center',
    },
    connectText: { fontFamily: fonts.medium, fontSize: 15, color: colors.onInk },
  });
