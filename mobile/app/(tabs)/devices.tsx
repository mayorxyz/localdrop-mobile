import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Plus, QrCode, RefreshCw, ScanLine, Wifi } from 'lucide-react-native';
import { DeviceIcon } from '../../src/components/DeviceIcon';
import { ManualIpSheet } from '../../src/components/ManualIpSheet';
import { QrScannerSheet } from '../../src/components/QrScannerSheet';
import { ShowQrSheet } from '../../src/components/ShowQrSheet';
import { TopSCurveHeader } from '../../src/components/TopSCurveHeader';
import { DISCOVERY_PORT, MULTICAST_GROUP, PROTOCOL_PORT } from '../../src/shared/protocol';
import { useLocalDropStore } from '../../src/store/useLocalDropStore';
import { fonts, radius, ThemeColors, TOUCH_TARGET_MIN } from '../../src/theme/tokens';
import { useTheme } from '../../src/theme/useTheme';

export default function DevicesScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const peers = useLocalDropStore((s) => s.peers);
  const discovering = useLocalDropStore((s) => s.discovering);
  const refreshDiscovery = useLocalDropStore((s) => s.refreshDiscovery);
  const refreshLocalIps = useLocalDropStore((s) => s.refreshLocalIps);
  const setSelectedPeerId = useLocalDropStore((s) => s.setSelectedPeerId);
  const localIp = useLocalDropStore((s) => s.localIp);
  const localIps = useLocalDropStore((s) => s.localIps);
  const localPort = useLocalDropStore((s) => s.localPort);
  const localDeviceId = useLocalDropStore((s) => s.localDeviceId);
  const localDeviceName = useLocalDropStore((s) => s.localDeviceName);
  const [ipSheetOpen, setIpSheetOpen] = useState(false);
  const [qrScannerOpen, setQrScannerOpen] = useState(false);
  const [showQrOpen, setShowQrOpen] = useState(false);

  return (
    <View style={styles.root}>
      <TopSCurveHeader title="Devices" />

      <ScrollView contentContainerStyle={styles.scroll}>
        <Pressable
          onPress={() => setIpSheetOpen(true)}
          style={styles.enterIpBtn}
          accessibilityRole="button"
        >
          <Plus size={18} color={colors.ink} strokeWidth={1.5} />
          <Text style={styles.enterIpText}>Enter IP address (port {PROTOCOL_PORT})</Text>
        </Pressable>

        <View style={styles.sectionHeader}>
          <View style={styles.flex1}>
            <Text style={styles.sectionTitle}>Nearby devices</Text>
            <Text style={styles.sectionSub}>
              {MULTICAST_GROUP}:{DISCOVERY_PORT} · {discovering ? 'Listening on Wi-Fi' : 'Discovery stopped'}
            </Text>
          </View>
          <Pressable
            onPress={() => void refreshDiscovery()}
            style={styles.refreshBtn}
            accessibilityRole="button"
            accessibilityLabel="Announce and refresh nearby devices"
          >
            <RefreshCw size={18} color={colors.ink} strokeWidth={1.5} />
          </Pressable>
        </View>

        {peers.length === 0 ? (
          <View style={styles.emptyCard}>
            <View style={styles.emptyIcon}>
              <Wifi size={22} color={colors.muted} strokeWidth={1.5} />
            </View>
            <Text style={styles.emptyTitle}>
              {discovering ? 'Searching for devices' : 'No devices found'}
            </Text>
            <Text style={styles.emptyBody}>
              Open LocalDrop on another phone or computer on the same Wi-Fi or hotspot, or connect by IP above.
            </Text>
          </View>
        ) : (
          <View style={styles.list}>
            {peers.map((peer) => (
              <View key={peer.id} style={styles.peerCard}>
                <View style={styles.peerTop}>
                  <View style={styles.iconWrap}>
                    <DeviceIcon type={peer.type} size={20} />
                  </View>
                  <View style={styles.flex1}>
                    <Text style={styles.peerName}>{peer.name}</Text>
                    <Text style={styles.peerIp}>
                      {peer.ip}:{peer.port}
                    </Text>
                  </View>
                </View>
                <Pressable
                  onPress={() => {
                    setSelectedPeerId(peer.id);
                    router.push('/(tabs)/send');
                  }}
                  style={styles.sendShortcut}
                >
                  <Text style={styles.sendShortcutText}>Send files</Text>
                </Pressable>
              </View>
            ))}
          </View>
        )}

        <View style={styles.connectionActions}>
          <Pressable
            onPress={() => setQrScannerOpen(true)}
            style={styles.connectionAction}
            accessibilityRole="button"
            accessibilityLabel="Scan a QR code"
          >
            <ScanLine size={18} color={colors.ink} strokeWidth={1.5} />
            <Text style={styles.connectionActionText}>Scan QR</Text>
          </Pressable>
          <Pressable
            onPress={() => {
              void refreshLocalIps();
              setShowQrOpen(true);
            }}
            style={styles.connectionAction}
            accessibilityRole="button"
            accessibilityLabel="Show your QR code"
          >
            <QrCode size={18} color={colors.ink} strokeWidth={1.5} />
            <Text style={styles.connectionActionText}>Show QR</Text>
          </Pressable>
        </View>
      </ScrollView>

      <ManualIpSheet visible={ipSheetOpen} onClose={() => setIpSheetOpen(false)} />
      <QrScannerSheet visible={qrScannerOpen} onClose={() => setQrScannerOpen(false)} />
      <ShowQrSheet
        visible={showQrOpen}
        onClose={() => setShowQrOpen(false)}
        localIp={localIp}
        localIps={localIps}
        localPort={localPort}
        localDeviceId={localDeviceId}
        localDeviceName={localDeviceName}
      />
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    scroll: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 100, gap: 16 },
    enterIpBtn: {
      minHeight: TOUCH_TARGET_MIN,
      borderRadius: radius.pill,
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.border,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
    },
    enterIpText: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink },
    sectionHeader: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 2 },
    sectionTitle: { fontFamily: fonts.medium, fontSize: 17, color: colors.ink },
    sectionSub: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, fontVariant: ['tabular-nums'], marginTop: 2 },
    refreshBtn: {
      minWidth: TOUCH_TARGET_MIN,
      minHeight: TOUCH_TARGET_MIN,
      borderRadius: radius.pill,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    emptyCard: {
      borderRadius: radius.card,
      backgroundColor: colors.surface,
      paddingHorizontal: 24,
      paddingVertical: 36,
      alignItems: 'center',
      borderWidth: 1,
      borderColor: colors.border,
    },
    emptyIcon: { width: 48, height: 48, borderRadius: radius.pill, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center' },
    emptyTitle: { fontFamily: fonts.medium, fontSize: 18, color: colors.ink, marginTop: 14 },
    emptyBody: { fontFamily: fonts.regular, fontSize: 14, color: colors.muted, textAlign: 'center', marginTop: 6, lineHeight: 20 },
    list: { gap: 10 },
    peerCard: {
      borderRadius: radius.card,
      backgroundColor: colors.white,
      padding: 16,
      borderWidth: 1,
      borderColor: colors.border,
    },
    peerTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    iconWrap: { width: 46, height: 46, borderRadius: radius.pill, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
    flex1: { flex: 1 },
    peerName: { fontFamily: fonts.medium, fontSize: 16, color: colors.ink },
    peerIp: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, fontVariant: ['tabular-nums'], marginTop: 2 },
    sendShortcut: {
      marginTop: 12,
      minHeight: TOUCH_TARGET_MIN,
      borderRadius: radius.pill,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    sendShortcutText: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink },
    connectionActions: { flexDirection: 'row', gap: 10 },
    connectionAction: {
      flex: 1,
      minHeight: TOUCH_TARGET_MIN,
      borderRadius: radius.pill,
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.border,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
    },
    connectionActionText: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink },
  });
