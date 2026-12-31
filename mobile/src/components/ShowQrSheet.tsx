import React, { useMemo } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { X } from 'lucide-react-native';
import { buildLocalDropQrPayload } from '../shared/protocol';
import { fonts, radius, ThemeColors, TOUCH_TARGET_MIN } from '../theme/tokens';
import { useTheme } from '../theme/useTheme';

interface Props {
  visible: boolean;
  onClose: () => void;
  localIp: string;
  localIps?: string[];
  localPort: number;
  localDeviceId: string;
  localDeviceName: string;
}

export function ShowQrSheet({
  visible,
  onClose,
  localIp,
  localIps,
  localPort,
  localDeviceId,
  localDeviceName,
}: Props) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const candidateIps =
    localIps && localIps.length > 0
      ? localIps
      : localIp && localIp !== '0.0.0.0'
      ? [localIp]
      : [];
  const qrObject = buildLocalDropQrPayload({
    ips: candidateIps,
    port: localPort,
    id: localDeviceId,
    name: localDeviceName,
  });
  const payload = JSON.stringify(qrObject);
  const canDisplay = qrObject.ips.length > 0 && Boolean(localDeviceId);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.handle} />
          <View style={styles.header}>
            <Text style={styles.title}>Your QR code</Text>
            <Pressable onPress={onClose} style={styles.closeBtn} accessibilityLabel="Close QR code">
              <X size={20} color={colors.muted} strokeWidth={1.5} />
            </Pressable>
          </View>

          {canDisplay ? (
            <View style={styles.qrContent}>
              <View style={styles.qrFrame}>
                <QRCode value={payload} size={220} color={colors.qrFg} backgroundColor={colors.qrBg} />
              </View>
              <Text style={styles.deviceName}>{localDeviceName}</Text>
              <Text style={styles.deviceIp}>
                {qrObject.ips.join(' · ')}:{localPort}
              </Text>
              <Text style={styles.help}>Another device can scan this code to connect without Wi-Fi discovery.</Text>
            </View>
          ) : (
            <View style={styles.unavailable}>
              <Text style={styles.help}>Connect to Wi-Fi or turn on a hotspot so a local address is available.</Text>
            </View>
          )}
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
    qrContent: { alignItems: 'center', paddingTop: 8 },
    qrFrame: { width: 252, height: 252, borderRadius: radius.card, backgroundColor: colors.qrBg, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.border },
    deviceName: { marginTop: 14, fontFamily: fonts.medium, fontSize: 17, color: colors.ink },
    deviceIp: { marginTop: 4, fontFamily: fonts.regular, fontSize: 13, color: colors.muted, fontVariant: ['tabular-nums'] },
    help: { marginTop: 12, fontFamily: fonts.regular, fontSize: 13, color: colors.muted, textAlign: 'center', lineHeight: 18 },
    unavailable: { minHeight: 220, alignItems: 'center', justifyContent: 'center', padding: 24 },
  });
