import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { Folder, FolderOpen, Moon, RotateCcw, Sun } from 'lucide-react-native';
import { TopSCurveHeader } from '../../src/components/TopSCurveHeader';
import { useLocalDropStore } from '../../src/store/useLocalDropStore';
import { fonts, radius, ThemeColors, TOUCH_TARGET_MIN } from '../../src/theme/tokens';
import { useTheme } from '../../src/theme/useTheme';

export default function SettingsScreen() {
  const { colors, isDark, setDarkMode } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const {
    localDeviceName,
    saveLocation,
    saveLocationNotice,
    updateDeviceName,
    chooseCustomSaveFolder,
    resetSaveLocation,
    refreshSaveLocation,
  } = useLocalDropStore();

  const [nameDraft, setNameDraft] = useState(localDeviceName);
  const [nameDirty, setNameDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pickingFolder, setPickingFolder] = useState(false);

  // Sync draft when native phone model name finishes loading, without overwriting active edits.
  useEffect(() => {
    if (!nameDirty) {
      setNameDraft(localDeviceName);
    }
  }, [localDeviceName, nameDirty]);

  // Re-check persisted custom folder validity whenever Settings opens.
  useEffect(() => {
    void refreshSaveLocation();
  }, [refreshSaveLocation]);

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
            Discovery uses UDP on port 45454 and transfers use HTTP on port 45455 over your local Wi-Fi or hotspot. Every incoming transfer requires manual acceptance, uses a random one-time session token, sanitizes filenames, and never overwrites existing files.
          </Text>
        </View>
      </ScrollView>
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
  });
