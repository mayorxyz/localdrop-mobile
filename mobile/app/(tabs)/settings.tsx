import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import {
  AlertTriangle,
  Folder,
  FolderOpen,
  Moon,
  RotateCcw,
  ShieldCheck,
  Sun,
  Trash2,
} from 'lucide-react-native';
import { DeviceIcon } from '../../src/components/DeviceIcon';
import { TopSCurveHeader } from '../../src/components/TopSCurveHeader';
import { AutoReceiveMode } from '../../src/shared/protocol';
import { useLocalDropStore } from '../../src/store/useLocalDropStore';
import { fonts, radius, ThemeColors, TOUCH_TARGET_MIN } from '../../src/theme/tokens';
import { useTheme } from '../../src/theme/useTheme';

const AUTO_RECEIVE_OPTIONS: Array<{
  mode: AutoReceiveMode;
  title: string;
  subtitle: string;
}> = [
  {
    mode: 'off',
    title: 'Off',
    subtitle: 'Ask before accepting every file or text message.',
  },
  {
    mode: 'trusted',
    title: 'Trusted devices only',
    subtitle: 'Auto-accept only from devices verified with their saved secret token.',
  },
  {
    mode: 'everyone',
    title: 'Everyone',
    subtitle: 'Auto-accept files and text from any device on your Wi-Fi or hotspot.',
  },
];

function formatPairedDate(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return 'Paired';
  try {
    return `Paired ${new Date(ms).toLocaleDateString()}`;
  } catch {
    return 'Paired';
  }
}

export default function SettingsScreen() {
  const { colors, isDark, setDarkMode } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const {
    localDeviceName,
    saveLocation,
    saveLocationNotice,
    autoReceiveMode,
    trustedDevices,
    updateDeviceName,
    chooseCustomSaveFolder,
    resetSaveLocation,
    refreshSaveLocation,
    refreshTrustedDevices,
    setAutoReceiveMode,
    removeTrustedPeer,
  } = useLocalDropStore();

  const [nameDraft, setNameDraft] = useState(localDeviceName);
  const [nameDirty, setNameDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pickingFolder, setPickingFolder] = useState(false);
  const [everyoneWarnOpen, setEveryoneWarnOpen] = useState(false);

  // Sync draft when native phone model name finishes loading, without overwriting active edits.
  useEffect(() => {
    if (!nameDirty) {
      setNameDraft(localDeviceName);
    }
  }, [localDeviceName, nameDirty]);

  // Re-check persisted custom folder validity and trusted devices whenever Settings opens.
  useEffect(() => {
    void refreshSaveLocation();
    void refreshTrustedDevices();
  }, [refreshSaveLocation, refreshTrustedDevices]);

  const onSelectAutoReceive = (mode: AutoReceiveMode) => {
    if (mode === 'everyone' && autoReceiveMode !== 'everyone') {
      setEveryoneWarnOpen(true);
      return;
    }
    void setAutoReceiveMode(mode);
  };

  const onConfirmEveryone = () => {
    setEveryoneWarnOpen(false);
    void setAutoReceiveMode('everyone');
  };

  const onSaveName = async () => {
    const trimmed = nameDraft.trim();
    if (!trimmed) {
      setError('Device name cannot be empty');
      setSaved(false);
      return;
    }
    const res = await updateDeviceName(trimmed.slice(0, 32));
    if (!res.ok) {
      setError(res.error ?? 'Invalid name');
      setSaved(false);
    } else {
      setNameDraft(trimmed.slice(0, 32));
      setNameDirty(false);
      setError(null);
      setSaved(true);
      setTimeout(() => setSaved(false), 1800);
    }
  };

  const onChooseFolder = async () => {
    if (pickingFolder) return;
    setPickingFolder(true);
    try {
      await chooseCustomSaveFolder();
    } finally {
      setPickingFolder(false);
    }
  };

  const isCustomFolder = saveLocation.mode === 'saf';

  return (
    <View style={styles.root}>
      <TopSCurveHeader title="Settings" />
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.card}>
          <Text style={styles.title}>Appearance</Text>
          <View style={styles.toggleRow}>
            <View style={styles.toggleIcon}>
              {isDark ? (
                <Moon size={18} color={colors.ink} strokeWidth={1.5} />
              ) : (
                <Sun size={18} color={colors.ink} strokeWidth={1.5} />
              )}
            </View>
            <View style={styles.toggleCopy}>
              <Text style={styles.toggleLabel}>Dark mode</Text>
              <Text style={styles.subtitle}>
                {isDark ? 'Using dark colors across localdrop' : 'Using light colors across localdrop'}
              </Text>
            </View>
            <Switch
              value={isDark}
              onValueChange={setDarkMode}
              trackColor={{ false: colors.chipGrey, true: colors.accent }}
              thumbColor={isDark ? colors.onAccent : colors.white}
              accessibilityRole="switch"
              accessibilityLabel="Dark mode"
            />
          </View>
        </View>

        <View style={styles.card}>
          <View style={styles.cardHeaderRow}>
            <Text style={styles.title}>Device name</Text>
            <Text style={styles.counter}>{nameDraft.length}/32</Text>
          </View>
          <Text style={styles.subtitle}>
            Shown to nearby devices during discovery and transfers.
          </Text>
          <View style={styles.nameRow}>
            <TextInput
              value={nameDraft}
              onChangeText={(v) => {
                setNameDraft(v.slice(0, 32));
                setNameDirty(true);
                setError(null);
                setSaved(false);
              }}
              onSubmitEditing={() => void onSaveName()}
              returnKeyType="done"
              placeholder="Device name"
              placeholderTextColor={colors.muted}
              style={styles.input}
              maxLength={32}
              accessibilityLabel="Device name"
            />
            <Pressable
              onPress={() => void onSaveName()}
              style={styles.saveBtn}
              accessibilityRole="button"
              accessibilityLabel="Save device name"
            >
              <Text style={styles.saveText}>{saved ? 'Saved' : 'Save'}</Text>
            </Pressable>
          </View>
          {error ? <Text style={styles.error}>{error}</Text> : null}
        </View>

        <View style={styles.card}>
          <Text style={styles.title}>Auto-receive</Text>
          <Text style={styles.subtitle}>
            Choose when incoming files and text are accepted without a prompt. APKs are never auto-installed, files are never auto-opened, and streaming still asks first.
          </Text>
          <View style={styles.optionList}>
            {AUTO_RECEIVE_OPTIONS.map((option) => {
              const selected = autoReceiveMode === option.mode;
              return (
                <Pressable
                  key={option.mode}
                  onPress={() => onSelectAutoReceive(option.mode)}
                  style={[styles.optionRow, selected && styles.optionRowSelected]}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  accessibilityLabel={`Auto-receive ${option.title}`}
                >
                  <View style={[styles.radioOuter, selected && styles.radioOuterSelected]}>
                    {selected ? <View style={styles.radioInner} /> : null}
                  </View>
                  <View style={styles.optionCopy}>
                    <Text style={styles.optionTitle}>{option.title}</Text>
                    <Text style={styles.optionSubtitle}>{option.subtitle}</Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.card}>
          <View style={styles.cardHeaderRow}>
            <Text style={styles.title}>Trusted devices</Text>
            <Text style={styles.counter}>{trustedDevices.length}</Text>
          </View>
          <Text style={styles.subtitle}>
            Devices you marked &quot;Always accept&quot;. Verified by a secret token saved at pairing, not just device ID or name.
          </Text>

          {trustedDevices.length === 0 ? (
            <View style={styles.emptyTrustedBox}>
              <ShieldCheck size={18} color={colors.muted} strokeWidth={1.5} />
              <Text style={styles.emptyTrustedText}>
                No trusted devices yet. Turn on &quot;Always accept from this device&quot; when accepting a transfer.
              </Text>
            </View>
          ) : (
            <View style={styles.trustedList}>
              {trustedDevices.map((device) => (
                <View key={device.id} style={styles.trustedRow}>
                  <View style={styles.trustedIconWrap}>
                    <DeviceIcon type={device.type} size={18} />
                  </View>
                  <View style={styles.trustedCopy}>
                    <Text style={styles.trustedName} numberOfLines={1}>
                      {device.name}
                    </Text>
                    <Text style={styles.trustedMeta} numberOfLines={1}>
                      {formatPairedDate(device.pairedAtMs)} · Secret token verified
                    </Text>
                  </View>
                  <Pressable
                    onPress={() => removeTrustedPeer(device.id)}
                    style={styles.removeBtn}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${device.name} from trusted devices`}
                  >
                    <Trash2 size={14} color={colors.error} strokeWidth={1.75} />
                    <Text style={styles.removeBtnText}>Remove</Text>
                  </Pressable>
                </View>
              ))}
            </View>
          )}
        </View>

        <View style={styles.card}>
          <Text style={styles.title}>Save location</Text>
          <Text style={styles.subtitle}>
            Received files are saved here without moving older files or overwriting existing names.
          </Text>

          <View style={styles.currentFolderBox}>
            <View style={styles.folderIconWrap}>
              <Folder size={18} color={colors.ink} strokeWidth={1.5} />
            </View>
            <View style={styles.folderCopy}>
              <Text style={styles.folderLabel} numberOfLines={2}>
                {saveLocation.label}
              </Text>
              <Text style={styles.folderPath} numberOfLines={2}>
                {saveLocation.displayPath}
              </Text>
            </View>
          </View>

          {saveLocationNotice ? (
            <View style={styles.noticeBox} accessibilityRole="alert">
              <Text style={styles.noticeText}>{saveLocationNotice}</Text>
            </View>
          ) : null}

          <View style={styles.folderActions}>
            <Pressable
              onPress={() => void onChooseFolder()}
              disabled={pickingFolder}
              style={[styles.chooseBtn, pickingFolder && styles.btnDisabled]}
              accessibilityRole="button"
              accessibilityLabel="Choose save folder"
            >
              <FolderOpen size={16} color={colors.onInk} strokeWidth={1.75} />
              <Text style={styles.chooseBtnText}>
                {pickingFolder ? 'Opening…' : 'Choose folder'}
              </Text>
            </Pressable>

            {isCustomFolder ? (
              <Pressable
                onPress={() => void resetSaveLocation()}
                style={styles.resetBtn}
                accessibilityRole="button"
                accessibilityLabel="Use default Downloads LocalDrop folder"
              >
                <RotateCcw size={15} color={colors.ink} strokeWidth={1.5} />
                <Text style={styles.resetBtnText}>Use default</Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        <View style={styles.noteCard}>
          <Text style={styles.title}>Transport security note</Text>
          <Text style={styles.noteBody}>
            Discovery uses UDP on port 45454 and transfers use HTTP on port 45455 over your local Wi-Fi or hotspot. Every transfer checks free storage, uses a random one-time session token, sanitizes filenames, and never overwrites existing files. Trusted auto-receive verifies senders with a saved 256-bit pairing token, APKs never auto-install, files never auto-open, and streaming always requires Accept or Decline.
          </Text>
        </View>
      </ScrollView>

      <Modal
        visible={everyoneWarnOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setEveryoneWarnOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalIconWrap}>
              <AlertTriangle size={22} color={colors.error} strokeWidth={1.8} />
            </View>
            <Text style={styles.modalTitle}>Enable Auto-receive for everyone?</Text>
            <Text style={styles.modalBody}>
              Any device on your Wi-Fi or hotspot will be able to send files and text messages to this phone without asking first.
            </Text>
            <Text style={styles.modalBody}>
              Free storage is still checked, names are sanitized, and existing files are never overwritten. APKs are never auto-installed, files are never auto-opened, and streaming still asks first.
            </Text>
            <View style={styles.modalActions}>
              <Pressable
                onPress={() => setEveryoneWarnOpen(false)}
                style={styles.modalCancelBtn}
                accessibilityRole="button"
                accessibilityLabel="Cancel enabling auto-receive for everyone"
              >
                <Text style={styles.modalCancelText}>Cancel</Text>
              </Pressable>
              <Pressable
                onPress={onConfirmEveryone}
                style={styles.modalConfirmBtn}
                accessibilityRole="button"
                accessibilityLabel="Enable auto-receive for everyone"
              >
                <Text style={styles.modalConfirmText}>Enable Everyone</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    scroll: { padding: 16, gap: 14, paddingBottom: 100 },
    card: {
      borderRadius: radius.card,
      backgroundColor: colors.white,
      padding: 16,
      borderWidth: 1,
      borderColor: colors.border,
    },
    cardHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    counter: {
      fontFamily: fonts.regular,
      fontSize: 12,
      color: colors.muted,
      fontVariant: ['tabular-nums'],
    },
    title: { fontFamily: fonts.medium, fontSize: 16, color: colors.ink },
    subtitle: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted, marginTop: 2, lineHeight: 18 },
    toggleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      marginTop: 12,
      minHeight: TOUCH_TARGET_MIN,
    },
    toggleIcon: {
      width: 40,
      height: 40,
      borderRadius: radius.pill,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    toggleCopy: { flex: 1 },
    toggleLabel: { fontFamily: fonts.medium, fontSize: 15, color: colors.ink },
    nameRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
    input: {
      flex: 1,
      minHeight: TOUCH_TARGET_MIN,
      borderRadius: radius.pill,
      backgroundColor: colors.surface,
      paddingHorizontal: 16,
      fontFamily: fonts.regular,
      fontSize: 15,
      color: colors.ink,
    },
    saveBtn: {
      minHeight: TOUCH_TARGET_MIN,
      paddingHorizontal: 20,
      borderRadius: radius.pill,
      backgroundColor: colors.ink,
      justifyContent: 'center',
    },
    saveText: { fontFamily: fonts.medium, fontSize: 14, color: colors.onInk },
    error: { fontFamily: fonts.regular, fontSize: 12, color: colors.error, marginTop: 8 },
    optionList: { gap: 8, marginTop: 12 },
    optionRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 12,
      padding: 12,
      borderRadius: radius.inner,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      minHeight: TOUCH_TARGET_MIN,
    },
    optionRowSelected: {
      borderColor: colors.ink,
      backgroundColor: colors.white,
    },
    radioOuter: {
      width: 20,
      height: 20,
      borderRadius: radius.pill,
      borderWidth: 2,
      borderColor: colors.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 1,
    },
    radioOuterSelected: {
      borderColor: colors.ink,
    },
    radioInner: {
      width: 10,
      height: 10,
      borderRadius: radius.pill,
      backgroundColor: colors.ink,
    },
    optionCopy: { flex: 1 },
    optionTitle: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink },
    optionSubtitle: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, marginTop: 2, lineHeight: 17 },
    emptyTrustedBox: {
      marginTop: 12,
      borderRadius: radius.inner,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 14,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    emptyTrustedText: {
      flex: 1,
      fontFamily: fonts.regular,
      fontSize: 12,
      color: colors.muted,
      lineHeight: 17,
    },
    trustedList: { marginTop: 12, gap: 8 },
    trustedRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      padding: 12,
      borderRadius: radius.inner,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      minHeight: TOUCH_TARGET_MIN,
    },
    trustedIconWrap: {
      width: 38,
      height: 38,
      borderRadius: radius.pill,
      backgroundColor: colors.white,
      alignItems: 'center',
      justifyContent: 'center',
    },
    trustedCopy: { flex: 1 },
    trustedName: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink },
    trustedMeta: { fontFamily: fonts.regular, fontSize: 11, color: colors.muted, marginTop: 2 },
    removeBtn: {
      minHeight: 36,
      paddingHorizontal: 10,
      borderRadius: radius.pill,
      backgroundColor: colors.errorBg,
      borderWidth: 1,
      borderColor: colors.errorBorder,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
    },
    removeBtnText: { fontFamily: fonts.medium, fontSize: 12, color: colors.error },
    currentFolderBox: {
      marginTop: 12,
      borderRadius: radius.inner,
      backgroundColor: colors.surface,
      padding: 12,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      borderWidth: 1,
      borderColor: colors.border,
    },
    folderIconWrap: {
      width: 40,
      height: 40,
      borderRadius: radius.pill,
      backgroundColor: colors.white,
      alignItems: 'center',
      justifyContent: 'center',
    },
    folderCopy: { flex: 1 },
    folderLabel: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink },
    folderPath: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, marginTop: 2 },
    noticeBox: {
      marginTop: 10,
      borderRadius: radius.inner,
      backgroundColor: colors.errorBg,
      borderWidth: 1,
      borderColor: colors.errorBorder,
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    noticeText: {
      fontFamily: fonts.regular,
      fontSize: 12,
      color: colors.error,
      lineHeight: 17,
    },
    folderActions: {
      flexDirection: 'row',
      gap: 8,
      marginTop: 12,
    },
    chooseBtn: {
      flex: 1,
      minHeight: TOUCH_TARGET_MIN,
      borderRadius: radius.pill,
      backgroundColor: colors.ink,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      paddingHorizontal: 16,
    },
    chooseBtnText: { fontFamily: fonts.medium, fontSize: 14, color: colors.onInk },
    resetBtn: {
      minHeight: TOUCH_TARGET_MIN,
      borderRadius: radius.pill,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.borderStrong,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingHorizontal: 16,
    },
    resetBtnText: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink },
    btnDisabled: { opacity: 0.65 },
    noteCard: {
      borderRadius: radius.card,
      backgroundColor: colors.surface,
      padding: 16,
      borderWidth: 1,
      borderColor: colors.border,
    },
    noteBody: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted, marginTop: 6, lineHeight: 19 },
    modalBackdrop: {
      flex: 1,
      backgroundColor: colors.backdrop,
      justifyContent: 'center',
      padding: 20,
    },
    modalCard: {
      borderRadius: radius.card,
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 20,
    },
    modalIconWrap: {
      width: 44,
      height: 44,
      borderRadius: radius.pill,
      backgroundColor: colors.errorBg,
      borderWidth: 1,
      borderColor: colors.errorBorder,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 12,
    },
    modalTitle: { fontFamily: fonts.medium, fontSize: 18, color: colors.ink },
    modalBody: {
      fontFamily: fonts.regular,
      fontSize: 13,
      color: colors.muted,
      marginTop: 8,
      lineHeight: 19,
    },
    modalActions: {
      flexDirection: 'row',
      gap: 10,
      marginTop: 20,
    },
    modalCancelBtn: {
      flex: 1,
      minHeight: TOUCH_TARGET_MIN,
      borderRadius: radius.pill,
      borderWidth: 1,
      borderColor: colors.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
    },
    modalCancelText: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink },
    modalConfirmBtn: {
      flex: 1,
      minHeight: TOUCH_TARGET_MIN,
      borderRadius: radius.pill,
      backgroundColor: colors.errorBg,
      borderWidth: 1,
      borderColor: colors.errorBorder,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 12,
    },
    modalConfirmText: { fontFamily: fonts.medium, fontSize: 14, color: colors.error },
  });
