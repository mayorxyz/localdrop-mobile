import React from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { X } from 'lucide-react-native';
import { colors, fonts, radius, TOUCH_TARGET_MIN } from '../theme/tokens';

interface Props {
  visible: boolean;
  onClose: () => void;
  localIp: string;
  localPort: number;
  localDeviceId: string;
  localDeviceName: string;
}

export function ShowQrSheet({
  visible,
  onClose,
  localIp,
  localPort,
  localDeviceId,
  localDeviceName,
}: Props) {
  const payload = JSON.stringify({
    kind: 'localdrop',
    id: localDeviceId,
    name: localDeviceName,
    ip: localIp,
    port: localPort,
  });
  const canDisplay = Boolean(localIp && localDeviceId);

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
                <QRCode value={payload} size={220} color={colors.ink} backgroundColor={colors.white} />
              </View>
              <Text style={styles.deviceName}>{localDeviceName}</Text>
              <Text style={styles.deviceIp}>{localIp}:{localPort}</Text>
              <Text style={styles.help}>Another phone can scan this code to connect.</Text>
            </View>
          ) : (
            <View style={styles.unavailable}>
              <Text style={styles.help}>Start LocalDrop networking first so a connection address is available.</Text>
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(22,22,22,0.45)' },
  sheet: {
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    backgroundColor: colors.white,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 28,
  },
  handle: { alignSelf: 'center', width: 40, height: 4, borderRadius: radius.pill, backgroundColor: 'rgba(139,140,137,0.5)', marginBottom: 16 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  title: { fontFamily: fonts.medium, fontSize: 19, color: colors.ink },
  closeBtn: { minWidth: TOUCH_TARGET_MIN, minHeight: TOUCH_TARGET_MIN, alignItems: 'center', justifyContent: 'center' },
  qrContent: { alignItems: 'center', paddingTop: 8 },
  qrFrame: { width: 252, height: 252, borderRadius: radius.card, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'rgba(58,58,54,0.12)' },
  deviceName: { marginTop: 14, fontFamily: fonts.medium, fontSize: 17, color: colors.ink },
  deviceIp: { marginTop: 4, fontFamily: fonts.regular, fontSize: 13, color: colors.muted, fontVariant: ['tabular-nums'] },
  help: { marginTop: 12, fontFamily: fonts.regular, fontSize: 13, color: colors.muted, textAlign: 'center', lineHeight: 18 },
  unavailable: { minHeight: 220, alignItems: 'center', justifyContent: 'center', padding: 24 },
});
