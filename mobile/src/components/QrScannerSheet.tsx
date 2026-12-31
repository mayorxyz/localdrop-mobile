import React, { useState } from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { X } from 'lucide-react-native';
import { PROTOCOL_PORT } from '../shared/protocol';
import { useLocalDropStore } from '../store/useLocalDropStore';
import { colors, fonts, radius, TOUCH_TARGET_MIN } from '../theme/tokens';

interface Props {
  visible: boolean;
  onClose: () => void;
}

interface LocalDropQrPayload {
  kind?: string;
  ip?: string;
  port?: number;
}

function parseQrPayload(raw: string): { ip: string; port: number } | null {
  try {
    const payload = JSON.parse(raw) as LocalDropQrPayload;
    if (payload.ip) {
      return { ip: payload.ip, port: payload.port ?? PROTOCOL_PORT };
    }
  } catch {}

  try {
    const url = new URL(raw);
    if (url.protocol === 'localdrop:' && url.searchParams.get('ip')) {
      const port = Number(url.searchParams.get('port') ?? PROTOCOL_PORT);
      return { ip: url.searchParams.get('ip') as string, port };
    }
  } catch {}

  return null;
}

export function QrScannerSheet({ visible, onClose }: Props) {
  const [permission, requestPermission] = useCameraPermissions();
  const connectByManualIp = useLocalDropStore((s) => s.connectByManualIp);
  const [scanned, setScanned] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleClose = () => {
    setScanned(false);
    setError(null);
    setLoading(false);
    onClose();
  };

  const handleBarcode = async ({ data }: { data: string }) => {
    if (scanned || loading) return;
    const target = parseQrPayload(data);
    if (!target) {
      setError('This is not a valid LocalDrop QR code.');
      setScanned(false);
      return;
    }

    setScanned(true);
    setLoading(true);
    setError(null);
    const result = await connectByManualIp(target.ip, target.port);
    setLoading(false);
    if (!result.ok) {
      setError(result.error ?? 'Could not connect to this device.');
      setScanned(false);
    } else {
      handleClose();
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={handleClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.handle} />
          <View style={styles.header}>
            <Text style={styles.title}>Scan QR code</Text>
            <Pressable onPress={handleClose} style={styles.closeBtn} accessibilityLabel="Close scanner">
              <X size={20} color={colors.muted} strokeWidth={1.5} />
            </Pressable>
          </View>

          {!permission?.granted ? (
            <View style={styles.permissionCard}>
              <Text style={styles.permissionText}>Camera access is needed to scan a LocalDrop QR code.</Text>
              <Pressable
                style={styles.permissionBtn}
                onPress={() => void requestPermission()}
              >
                <Text style={styles.permissionBtnText}>Allow camera</Text>
              </Pressable>
            </View>
          ) : (
            <View style={styles.cameraFrame}>
              <CameraView
                style={styles.camera}
                facing="back"
                barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                onBarcodeScanned={scanned ? undefined : (event) => void handleBarcode(event)}
              />
              <View style={styles.scanGuide} pointerEvents="none" />
            </View>
          )}

          {loading ? <ActivityIndicator style={styles.status} color={colors.ink} /> : null}
          {error ? <Text style={styles.error}>{error}</Text> : null}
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
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  title: { fontFamily: fonts.medium, fontSize: 19, color: colors.ink },
  closeBtn: { minWidth: TOUCH_TARGET_MIN, minHeight: TOUCH_TARGET_MIN, alignItems: 'center', justifyContent: 'center' },
  cameraFrame: { height: 340, borderRadius: radius.card, overflow: 'hidden', backgroundColor: colors.ink, justifyContent: 'center', alignItems: 'center' },
  camera: { ...StyleSheet.absoluteFillObject },
  scanGuide: { width: 210, height: 210, borderWidth: 2, borderColor: colors.white, borderRadius: 18 },
  permissionCard: { minHeight: 220, borderRadius: radius.card, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center', padding: 24 },
  permissionText: { fontFamily: fonts.regular, fontSize: 14, color: colors.muted, textAlign: 'center', lineHeight: 20 },
  permissionBtn: { marginTop: 16, minHeight: 48, borderRadius: radius.pill, backgroundColor: colors.ink, paddingHorizontal: 22, alignItems: 'center', justifyContent: 'center' },
  permissionBtnText: { fontFamily: fonts.medium, fontSize: 14, color: colors.white },
  status: { marginTop: 12 },
  error: { marginTop: 10, fontFamily: fonts.regular, fontSize: 12, color: colors.error, textAlign: 'center' },
});
