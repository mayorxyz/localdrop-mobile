import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Plus, QrCode, RefreshCw, ScanLine, ShieldAlert, Wifi } from 'lucide-react-native';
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
  const multicastLockHeld = useLocalDropStore((s) => s.multicastLockHeld);
  const permissionsState = useLocalDropStore((s) => s.permissionsState);
  const setPermissionsPromptOpen = useLocalDropStore((s) => s.setPermissionsPromptOpen);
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
  const [refreshing, setRefreshing] = useState(false);

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await refreshDiscovery();
    } finally {
      setRefreshing(false);
    }
  };

  const hasLanIp = localIps.length > 0 && localIps[0] !== '0.0.0.0';
  const showPermissionWarning =
    !permissionsState.allGranted && permissionsState.items.length > 0;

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

        {showPermissionWarning && (
          <Pressable
            onPress={() => setPermissionsPromptOpen(true)}
            style={styles.permissionBanner}
            accessibilityRole="button"
          >
            <ShieldAlert size={18} color={colors.ink} strokeWidth={1.6} />
            <View style={styles.flex1}>
              <Text style={styles.permissionBannerTitle}>Permissions recommended</Text>
              <Text style={styles.permissionBannerSub}>
                Allow Nearby Wi-Fi devices and Notifications for reliable phone-to-phone discovery.
              </Text>
            </View>
            <Text style={styles.permissionBannerAction}>Review</Text>
          </Pressable>
        )}

        <View style={styles.sectionHeader}>
          <View style={styles.flex1}>
            <Text style={styles.sectionTitle}>Nearby devices</Text>
            <Text style={styles.sectionSub}>
              {MULTICAST_GROUP}:{DISCOVERY_PORT} ·{' '}
              {discovering
                ? multicastLockHeld
                  ? 'Listening on Wi-Fi / hotspot'
                  : 'Listening on LAN'
                : 'Discovery stopped'}
            </Text>
          </View>
          <Pressable
            onPress={() => void handleRefresh()}
            style={styles.refreshBtn}
            accessibilityRole="button"
            accessibilityLabel="Refresh nearby devices"
          >
            <RefreshCw size={18} color={colors.ink} strokeWidth={1.5} />
          </Pressable>
        </View>

        {peers.length === 0 ? (
          <View style={styles.emptyCard}>
            <View style={styles.emptyIcon}>
              <Wifi size={22} color={colors.muted} strokeWidth={1.5} />
            </View>
            <Text style={styles.emptyTitle}>No devices found</Text>
            <Text style={styles.emptyBody}>
              {hasLanIp
                ? `Open LocalDrop on another phone or PC on the same Wi-Fi or mobile hotspot. If this network blocks multicast, scan the other device's QR code.`
                : `Connect both phones to the same Wi-Fi or turn on a mobile hotspot, then tap Refresh or Scan QR.`}
            </Text>
            {hasLanIp && (
              <Text style={styles.emptyIpHint}>
                Your address: {localIps.join(' · ')}
              </Text>
            )}

            <View style={styles.emptyActions}>
              <Pressable
                onPress={() => void handleRefresh()}
                style={({ pressed }) => [styles.emptyPrimaryBtn, pressed && { opacity: 0.85 }]}
                accessibilityRole="button"
                accessibilityLabel="Refresh discovery"
              >
                <RefreshCw size={16} color={colors.onInk} strokeWidth={1.75} />
                <Text style={styles.emptyPrimaryText}>
                  {refreshing ? 'Refreshing…' : 'Refresh'}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setQrScannerOpen(true)}
                style={({ pressed }) => [styles.emptySecondaryBtn, pressed && { opacity: 0.85 }]}
                accessibilityRole="button"
                accessibilityLabel="Scan QR code"
              >
                <ScanLine size={16} color={colors.ink} strokeWidth={1.75} />
                <Text style={styles.emptySecondaryText}>Scan QR</Text>
              </Pressable>
            </View>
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
    permissionBanner: {
      borderRadius: radius.inner,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.borderStrong,
      paddingHorizontal: 14,
      paddingVertical: 12,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    permissionBannerTitle: { fontFamily: fonts.medium, fontSize: 13, color: colors.ink },
    permissionBannerSub: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, marginTop: 2, lineHeight: 16 },
    permissionBannerAction: { fontFamily: fonts.medium, fontSize: 13, color: colors.ink },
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
      paddingHorizontal: 22,
      paddingVertical: 30,
      alignItems: 'center',
      borderWidth: 1,
      borderColor: colors.border,
    },
    emptyIcon: { width: 48, height: 48, borderRadius: radius.pill, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center' },
    emptyTitle: { fontFamily: fonts.medium, fontSize: 18, color: colors.ink, marginTop: 14 },
    emptyBody: { fontFamily: fonts.regular, fontSize: 14, color: colors.muted, textAlign: 'center', marginTop: 6, lineHeight: 20 },
    emptyIpHint: {
      fontFamily: fonts.regular,
      fontSize: 12,
      color: colors.ink,
      fontVariant: ['tabular-nums'],
      textAlign: 'center',
      marginTop: 10,
    },
    emptyActions: {
      flexDirection: 'row',
      gap: 10,
      marginTop: 18,
      width: '100%',
    },
    emptyPrimaryBtn: {
      flex: 1,
      minHeight: TOUCH_TARGET_MIN,
      borderRadius: radius.pill,
      backgroundColor: colors.ink,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      paddingHorizontal: 12,
    },
    emptyPrimaryText: { fontFamily: fonts.medium, fontSize: 14, color: colors.onInk },
    emptySecondaryBtn: {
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
      paddingHorizontal: 12,
    },
    emptySecondaryText: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink },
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
