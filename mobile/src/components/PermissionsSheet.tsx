import React, { useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Bell, Check, FolderDown, ShieldCheck, Wifi, X } from 'lucide-react-native';
import { openAppPermissionSettings } from '../services/permissions';
import { useLocalDropStore } from '../store/useLocalDropStore';
import { fonts, radius, ThemeColors, TOUCH_TARGET_MIN } from '../theme/tokens';
import { useTheme } from '../theme/useTheme';

function renderPermissionIcon(title: string, colors: ThemeColors) {
  const lower = title.toLowerCase();
  if (lower.includes('notif')) {
    return <Bell size={18} color={colors.ink} strokeWidth={1.6} />;
  }
  if (lower.includes('storage')) {
    return <FolderDown size={18} color={colors.ink} strokeWidth={1.6} />;
  }
  return <Wifi size={18} color={colors.ink} strokeWidth={1.6} />;
}

export function PermissionsSheet() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const visible = useLocalDropStore((s) => s.permissionsPromptOpen);
  const permissionsState = useLocalDropStore((s) => s.permissionsState);
  const setPermissionsPromptOpen = useLocalDropStore((s) => s.setPermissionsPromptOpen);
  const requestAndroidPermissions = useLocalDropStore((s) => s.requestAndroidPermissions);
  const [requesting, setRequesting] = useState(false);

  const pendingItems = permissionsState.items;
  const anyBlockedPermanently = permissionsState.anyBlockedPermanently;

  const handleRequest = async () => {
    if (requesting) return;
    setRequesting(true);
    try {
      const next = await requestAndroidPermissions();
      if (next.allGranted) {
        setPermissionsPromptOpen(false);
      }
    } finally {
      setRequesting(false);
    }
  };

  return (
    <Modal
      visible={visible && pendingItems.length > 0}
      transparent
      animationType="slide"
      onRequestClose={() => setPermissionsPromptOpen(false)}
    >
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.handle} />
          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <View style={styles.badge}>
                <ShieldCheck size={18} color={colors.ink} strokeWidth={1.6} />
              </View>
              <Text style={styles.title}>Permissions for LocalDrop</Text>
            </View>
            <Pressable
              onPress={() => setPermissionsPromptOpen(false)}
              style={styles.closeBtn}
              accessibilityRole="button"
              accessibilityLabel="Close permissions dialog"
            >
              <X size={20} color={colors.muted} strokeWidth={1.5} />
            </Pressable>
          </View>

          <Text style={styles.subtitle}>
            LocalDrop discovers nearby phones over Wi-Fi and mobile hotspots without internet or GPS location. Allow these permissions so discovery and background transfers keep working reliably.
          </Text>

          <ScrollView style={styles.listScroll} contentContainerStyle={styles.listContent}>
            {pendingItems.map((item) => (
              <View key={item.key} style={styles.itemCard}>
                <View style={styles.itemIcon}>{renderPermissionIcon(item.title, colors)}</View>
                <View style={styles.itemBody}>
                  <View style={styles.itemTopRow}>
                    <Text style={styles.itemTitle}>{item.title}</Text>
                    <View style={[styles.statusBadge, item.granted && styles.statusBadgeGranted]}>
                      {item.granted ? (
                        <Check size={12} color={colors.ink} strokeWidth={2.2} />
                      ) : null}
                      <Text style={styles.statusText}>
                        {item.granted
                          ? 'Allowed'
                          : !item.canAskAgain
                          ? 'Blocked in Settings'
                          : 'Needed'}
                      </Text>
                    </View>
                  </View>
                  <Text style={styles.itemReason}>{item.reason}</Text>
                </View>
              </View>
            ))}
          </ScrollView>

          <View style={styles.actions}>
            {!permissionsState.allGranted && (
              <Pressable
                onPress={() => void handleRequest()}
                disabled={requesting}
                style={({ pressed }) => [styles.primaryBtn, pressed && { opacity: 0.85 }]}
                accessibilityRole="button"
              >
                <Text style={styles.primaryText}>
                  {requesting ? 'Requesting…' : 'Allow permissions'}
                </Text>
              </Pressable>
            )}

            {anyBlockedPermanently && (
              <Pressable
                onPress={() => {
                  setPermissionsPromptOpen(false);
                  void openAppPermissionSettings();
                }}
                style={styles.secondaryBtn}
                accessibilityRole="button"
              >
                <Text style={styles.secondaryText}>Open App Settings</Text>
              </Pressable>
            )}

            <Pressable
              onPress={() => setPermissionsPromptOpen(false)}
              style={styles.ghostBtn}
              accessibilityRole="button"
            >
              <Text style={styles.ghostText}>
                {permissionsState.allGranted ? 'Done' : 'Not now'}
              </Text>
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
      maxHeight: '85%',
    },
    handle: {
      alignSelf: 'center',
      width: 40,
      height: 4,
      borderRadius: radius.pill,
      backgroundColor: colors.handle,
      marginBottom: 14,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
    },
    headerLeft: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    badge: {
      width: 36,
      height: 36,
      borderRadius: radius.pill,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    title: {
      flex: 1,
      fontFamily: fonts.medium,
      fontSize: 19,
      color: colors.ink,
    },
    closeBtn: {
      minWidth: TOUCH_TARGET_MIN,
      minHeight: TOUCH_TARGET_MIN,
      alignItems: 'center',
      justifyContent: 'center',
    },
    subtitle: {
      fontFamily: fonts.regular,
      fontSize: 13,
      color: colors.muted,
      lineHeight: 19,
      marginTop: 8,
    },
    listScroll: {
      marginTop: 14,
      maxHeight: 280,
    },
    listContent: {
      gap: 10,
    },
    itemCard: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 12,
      borderRadius: radius.inner,
      backgroundColor: colors.surface,
      padding: 14,
      borderWidth: 1,
      borderColor: colors.border,
    },
    itemIcon: {
      width: 38,
      height: 38,
      borderRadius: radius.pill,
      backgroundColor: colors.white,
      alignItems: 'center',
      justifyContent: 'center',
    },
    itemBody: {
      flex: 1,
    },
    itemTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    itemTitle: {
      fontFamily: fonts.medium,
      fontSize: 15,
      color: colors.ink,
    },
    statusBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: radius.pill,
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.border,
    },
    statusBadgeGranted: {
      backgroundColor: colors.accent,
      borderColor: colors.accent,
    },
    statusText: {
      fontFamily: fonts.medium,
      fontSize: 11,
      color: colors.ink,
    },
    itemReason: {
      fontFamily: fonts.regular,
      fontSize: 12,
      color: colors.muted,
      lineHeight: 17,
      marginTop: 4,
    },
    actions: {
      marginTop: 18,
      gap: 8,
    },
    primaryBtn: {
      minHeight: TOUCH_TARGET_MIN,
      borderRadius: radius.pill,
      backgroundColor: colors.ink,
      alignItems: 'center',
      justifyContent: 'center',
    },
    primaryText: {
      fontFamily: fonts.medium,
      fontSize: 15,
      color: colors.onInk,
    },
    secondaryBtn: {
      minHeight: TOUCH_TARGET_MIN,
      borderRadius: radius.pill,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    secondaryText: {
      fontFamily: fonts.medium,
      fontSize: 14,
      color: colors.ink,
    },
    ghostBtn: {
      minHeight: 42,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    ghostText: {
      fontFamily: fonts.medium,
      fontSize: 14,
      color: colors.muted,
    },
  });
