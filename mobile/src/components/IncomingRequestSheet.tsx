import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { Check, ShieldCheck } from 'lucide-react-native';
import { formatBytes, isTextTransferFile } from '../shared/protocol';
import { useLocalDropStore } from '../store/useLocalDropStore';
import { fonts, radius, ThemeColors, TOUCH_TARGET_MIN } from '../theme/tokens';
import { useTheme } from '../theme/useTheme';
import { DeviceIcon } from './DeviceIcon';

export function IncomingRequestSheet() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const incoming = useLocalDropStore((s) => s.incoming);
  const acceptIncoming = useLocalDropStore((s) => s.acceptIncoming);
  const declineIncoming = useLocalDropStore((s) => s.declineIncoming);
  const [alwaysAccept, setAlwaysAccept] = useState(false);

  const requestId = incoming?.requestId;
  useEffect(() => {
    setAlwaysAccept(false);
  }, [requestId]);

  if (!incoming) return null;

  const isTextOnly =
    incoming.payload.files.length > 0 &&
    incoming.payload.files.every((file) => isTextTransferFile(file));
  const isVerified = incoming.payload.trustedVerified === true;

  return (
    <Modal visible transparent animationType="slide" onRequestClose={() => void declineIncoming()}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.handle} />

          <View style={styles.header}>
            <View style={styles.iconCircle}>
              <DeviceIcon type={incoming.payload.sender.type} size={22} />
            </View>
            <View style={styles.flex1}>
              <Text style={styles.kicker}>
                {isTextOnly ? 'Incoming message' : 'Incoming transfer'}
              </Text>
              <Text style={styles.title} numberOfLines={1}>
                {incoming.payload.sender.name}
              </Text>
              <View style={styles.metaRow}>
                <Text style={styles.ip}>{incoming.senderIp}</Text>
                {isVerified ? (
                  <View style={styles.verifiedTag}>
                    <ShieldCheck size={12} color={colors.ink} strokeWidth={2} />
                    <Text style={styles.verifiedText}>Trusted</Text>
                  </View>
                ) : null}
              </View>
            </View>
            <Text style={styles.total}>{formatBytes(incoming.payload.totalSize).full}</Text>
          </View>

          <ScrollView style={styles.list}>
            {incoming.payload.files.map((file) => (
              <View key={file.id} style={styles.fileRow}>
                <Text style={styles.fileName} numberOfLines={1}>
                  {isTextTransferFile(file) ? 'Text message' : file.name}
                </Text>
                <Text style={styles.fileSize}>{formatBytes(file.size).full}</Text>
              </View>
            ))}
          </ScrollView>

          <Pressable
            onPress={() => setAlwaysAccept((prev) => !prev)}
            accessibilityRole="switch"
            accessibilityState={{ checked: alwaysAccept }}
            accessibilityLabel="Always accept from this device"
            style={styles.trustRow}
          >
            <View style={styles.flex1}>
              <Text style={styles.trustTitle}>Always accept from this device</Text>
              <Text style={styles.trustSub}>
                Saves a secret pairing token so future files and text can auto-receive.
              </Text>
            </View>
            <Switch
              value={alwaysAccept}
              onValueChange={setAlwaysAccept}
              trackColor={{ false: colors.chipGrey, true: colors.accent }}
              thumbColor={alwaysAccept ? colors.onAccent : colors.white}
            />
          </Pressable>

          <View style={styles.actions}>
            <Pressable
              onPress={() => void declineIncoming()}
              accessibilityRole="button"
              style={styles.declineBtn}
            >
              <Text style={styles.declineText}>Decline</Text>
            </Pressable>
            <Pressable
              onPress={() => void acceptIncoming({ alwaysAccept })}
              accessibilityRole="button"
              style={styles.acceptBtn}
            >
              <Check size={16} color={colors.onInk} strokeWidth={1.75} />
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
    handle: { alignSelf: 'center', width: 40, height: 4, borderRadius: radius.pill, backgroundColor: colors.handle, marginBottom: 16 },
    header: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    flex1: { flex: 1 },
    iconCircle: { width: 48, height: 48, borderRadius: radius.pill, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
    kicker: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted },
    title: { fontFamily: fonts.medium, fontSize: 19, color: colors.ink },
    metaRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 1 },
    ip: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, fontVariant: ['tabular-nums'] },
    verifiedTag: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    verifiedText: { fontFamily: fonts.medium, fontSize: 11, color: colors.ink },
    total: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink, fontVariant: ['tabular-nums'] },
    list: { marginTop: 16, maxHeight: 190 },
    fileRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      borderRadius: radius.inner,
      backgroundColor: colors.surface,
      paddingHorizontal: 14,
      paddingVertical: 12,
      marginBottom: 8,
      gap: 10,
    },
    fileName: { flex: 1, fontFamily: fonts.medium, fontSize: 13, color: colors.ink },
    fileSize: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, fontVariant: ['tabular-nums'] },
    trustRow: {
      marginTop: 12,
      borderRadius: radius.inner,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: 14,
      paddingVertical: 10,
      minHeight: TOUCH_TARGET_MIN,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    trustTitle: { fontFamily: fonts.medium, fontSize: 13, color: colors.ink },
    trustSub: { fontFamily: fonts.regular, fontSize: 11, color: colors.muted, marginTop: 2, lineHeight: 15 },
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
