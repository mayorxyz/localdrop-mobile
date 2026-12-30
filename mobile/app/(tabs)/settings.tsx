import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Check, Folder } from 'lucide-react-native';
import { TopSCurveHeader } from '../../src/components/TopSCurveHeader';
import { SAVE_FOLDER_OPTIONS, useLocalDropStore } from '../../src/store/useLocalDropStore';
import { colors, fonts, radius, TOUCH_TARGET_MIN } from '../../src/theme/tokens';

export default function SettingsScreen() {
  const {
    localDeviceName,
    saveFolderId,
    updateDeviceName,
    setSaveFolderId,
  } = useLocalDropStore();

  const [nameDraft, setNameDraft] = useState(localDeviceName);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const onSaveName = async () => {
    const res = await updateDeviceName(nameDraft);
    if (!res.ok) {
      setError(res.error ?? 'Invalid name');
      setSaved(false);
    } else {
      setError(null);
      setSaved(true);
      setTimeout(() => setSaved(false), 1800);
    }
  };

  return (
    <View style={styles.root}>
      <TopSCurveHeader title="Settings" />
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.card}>
          <Text style={styles.title}>Device name</Text>
          <View style={styles.nameRow}>
            <TextInput
              value={nameDraft}
              onChangeText={(v) => {
                setNameDraft(v);
                setError(null);
                setSaved(false);
              }}
              style={styles.input}
              maxLength={32}
            />
            <Pressable onPress={() => void onSaveName()} style={styles.saveBtn}>
              <Text style={styles.saveText}>{saved ? 'Saved' : 'Save'}</Text>
            </Pressable>
          </View>
          {error ? <Text style={styles.error}>{error}</Text> : null}
        </View>

        <View style={styles.card}>
          <Text style={styles.title}>Save folder</Text>
          <Text style={styles.subtitle}>Incoming files never overwrite existing names.</Text>
          <View style={styles.folderList}>
            {SAVE_FOLDER_OPTIONS.map((folder) => {
              const active = saveFolderId === folder.id;
              return (
                <Pressable
                  key={folder.id}
                  onPress={() => void setSaveFolderId(folder.id)}
                  style={[styles.folderRow, active && styles.folderRowActive]}
                >
                  <Folder size={16} color={colors.muted} strokeWidth={1.5} />
                  <Text style={styles.folderLabel}>{folder.label}</Text>
                  {active && <Check size={16} color={colors.ink} strokeWidth={1.75} />}
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.noteCard}>
          <Text style={styles.title}>Transport security note</Text>
          <Text style={styles.noteBody}>
            Stage 2 uses plain HTTP on port 53318 for local Wi-Fi testing against desktop. Every transfer still requires manual acceptance, a SecureRandom session token, sanitized filenames, and non-overwriting writes. Stage 6 adds HTTPS and PIN pairing.
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  scroll: { padding: 16, gap: 14, paddingBottom: 28 },
  card: {
    borderRadius: radius.card,
    backgroundColor: colors.white,
    padding: 16,
    borderWidth: 1,
    borderColor: 'rgba(58,58,54,0.12)',
  },
  title: { fontFamily: fonts.medium, fontSize: 16, color: colors.ink },
  subtitle: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted, marginTop: 2 },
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
  saveText: { fontFamily: fonts.medium, fontSize: 14, color: colors.white },
  error: { fontFamily: fonts.regular, fontSize: 12, color: colors.error, marginTop: 8 },
  folderList: { gap: 6, marginTop: 12 },
  folderRow: {
    minHeight: TOUCH_TARGET_MIN,
    borderRadius: 18,
    backgroundColor: colors.surface,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  folderRowActive: { borderWidth: 1, borderColor: 'rgba(22,22,22,0.28)' },
  folderLabel: { flex: 1, fontFamily: fonts.medium, fontSize: 14, color: colors.ink },
  noteCard: {
    borderRadius: radius.card,
    backgroundColor: colors.surface,
    padding: 16,
    borderWidth: 1,
    borderColor: 'rgba(58,58,54,0.12)',
  },
  noteBody: { fontFamily: fonts.regular, fontSize: 13, color: colors.muted, marginTop: 6, lineHeight: 19 },
});
