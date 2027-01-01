import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import { ArrowUp, Check, File as FileIcon, Trash2 } from 'lucide-react-native';
import { DeviceIcon } from '../../src/components/DeviceIcon';
import { TopSCurveHeader } from '../../src/components/TopSCurveHeader';
import { classifyFileCategory, formatBytes, sanitizeFileName } from '../../src/shared/protocol';
import { useLocalDropStore } from '../../src/store/useLocalDropStore';
import { getPendingSharedIntent, subscribeToSharedIntents } from '../../src/services/transport';
import { fonts, radius, ThemeColors } from '../../src/theme/tokens';
import { useTheme } from '../../src/theme/useTheme';

export default function SendScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const {
    peers,
    selectedFiles,
    selectedPeerId,
    addSelectedFiles,
    removeSelectedFile,
    setSelectedPeerId,
    sendSelectedFiles,
  } = useLocalDropStore();
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    const handleItems = (items: Array<{ uriString: string; fileName: string; size: number; mimeType: string }>) => {
      if (!items || items.length === 0) return;
      const mapped = items.map((item, i) => {
        const cleanName = sanitizeFileName(item.fileName);
        return {
          id: `shared_${Date.now()}_${i}`,
          name: cleanName,
          size: item.size,
          mimeType: item.mimeType,
          category: classifyFileCategory(cleanName, item.mimeType),
          uri: item.uriString,
        };
      });
      addSelectedFiles(mapped);
      setError(null);
    };

    void getPendingSharedIntent().then(handleItems);
    const unsubscribe = subscribeToSharedIntents(handleItems);
    return () => unsubscribe();
  }, [addSelectedFiles]);

  const pickFiles = async () => {
    const result = await DocumentPicker.getDocumentAsync({
      multiple: true,
      // Cache copies keep content available for the native Kotlin uploader,
      // retries, and long transfers even if the picker grant is short-lived.
      copyToCacheDirectory: true,
    });
    if (result.canceled) return;
    const mapped = result.assets.map((asset, i) => {
      const cleanName = sanitizeFileName(asset.name);
      return {
        id: `file_${Date.now()}_${i}`,
        name: cleanName,
        size: asset.size ?? 0,
        mimeType: asset.mimeType ?? 'application/octet-stream',
        category: classifyFileCategory(cleanName, asset.mimeType ?? ''),
        uri: asset.uri,
      };
    });
    addSelectedFiles(mapped);
    setError(null);
  };

  const handleSend = async () => {
    if (sending) return;
    setSending(true);
    try {
      const res = await sendSelectedFiles();
      if (!res.ok) {
        setError(res.error ?? 'Could not send files');
        return;
      }
      setError(null);
      router.push('/(tabs)');
    } finally {
      setSending(false);
    }
  };

  const totalBytes = selectedFiles.reduce((acc, f) => acc + f.size, 0);

  return (
    <View style={styles.root}>
      <TopSCurveHeader title="Send" />

      <ScrollView contentContainerStyle={styles.scroll}>
        <Pressable onPress={() => void pickFiles()} style={styles.pickBtn}>
          <FileIcon size={18} color={colors.ink} strokeWidth={1.5} />
          <Text style={styles.pickText}>Pick files from device</Text>
        </Pressable>

        {selectedFiles.length > 0 && (
          <View style={styles.queueCard}>
            <Text style={styles.queueTitle}>
              {selectedFiles.length} {selectedFiles.length === 1 ? 'file' : 'files'} ·{' '}
              {formatBytes(totalBytes).full}
            </Text>
            {selectedFiles.map((file) => (
              <View key={file.id} style={styles.fileRow}>
                <View style={styles.flex1}>
                  <Text style={styles.fileName} numberOfLines={1}>
                    {file.name}
                  </Text>
                  <Text style={styles.fileSize}>{formatBytes(file.size).full}</Text>
                </View>
                <Pressable
                  onPress={() => removeSelectedFile(file.id)}
                  style={styles.removeBtn}
                  accessibilityLabel={`Remove ${file.name}`}
                >
                  <Trash2 size={16} color={colors.muted} strokeWidth={1.5} />
                </Pressable>
              </View>
            ))}
          </View>
        )}

        <Text style={styles.sectionTitle}>Choose recipient</Text>
        {peers.length === 0 ? (
          <Pressable
            onPress={() => router.push('/(tabs)/devices')}
            style={styles.noPeersCard}
          >
            <Text style={styles.noPeersText}>No devices found yet. Tap to discover nearby phones or connect by QR / IP.</Text>
          </Pressable>
        ) : (
          <View style={styles.peersList}>
            {peers.map((peer) => {
              const active = selectedPeerId === peer.id;
              return (
                <Pressable
                  key={peer.id}
                  onPress={() => setSelectedPeerId(peer.id)}
                  style={[styles.peerRow, active && styles.peerRowActive]}
                >
                  <DeviceIcon type={peer.type} size={20} />
                  <View style={styles.flex1}>
                    <Text style={styles.peerName}>{peer.name}</Text>
                    <Text style={styles.peerIp}>{peer.ip}</Text>
                  </View>
                  <View style={[styles.radio, active && styles.radioActive]}>
                    {active && <Check size={14} color={colors.onInk} strokeWidth={2} />}
                  </View>
                </Pressable>
              );
            })}
          </View>
        )}

        {error ? <Text style={styles.errorText}>{error}</Text> : null}

        <Pressable
          onPress={() => void handleSend()}
          disabled={sending}
          style={[styles.sendBtn, sending && styles.sendBtnDisabled]}
        >
          <ArrowUp size={20} color={colors.onAccent} strokeWidth={1.75} />
          <Text style={styles.sendText}>
            {sending
              ? 'Waiting for recipient…'
              : selectedFiles.length > 0
              ? `Send ${selectedFiles.length} (${formatBytes(totalBytes).full})`
              : 'Send files'}
          </Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    scroll: { padding: 16, gap: 14, paddingBottom: 28 },
    pickBtn: {
      minHeight: 56,
      borderRadius: radius.card,
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.border,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
    },
    pickText: { fontFamily: fonts.medium, fontSize: 15, color: colors.ink },
    queueCard: {
      borderRadius: radius.card,
      backgroundColor: colors.surface,
      padding: 14,
      gap: 8,
    },
    queueTitle: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink, fontVariant: ['tabular-nums'] },
    fileRow: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.white,
      borderRadius: radius.inner,
      paddingLeft: 14,
      paddingRight: 4,
      paddingVertical: 6,
    },
    flex1: { flex: 1 },
    fileName: { fontFamily: fonts.medium, fontSize: 13, color: colors.ink },
    fileSize: { fontFamily: fonts.regular, fontSize: 11, color: colors.muted, fontVariant: ['tabular-nums'] },
    removeBtn: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
    sectionTitle: { fontFamily: fonts.medium, fontSize: 16, color: colors.ink, marginTop: 4 },
    noPeersCard: { borderRadius: radius.card, backgroundColor: colors.surface, padding: 18 },
    noPeersText: { fontFamily: fonts.regular, fontSize: 14, color: colors.muted, textAlign: 'center' },
    peersList: { gap: 8 },
    peerRow: {
      minHeight: 64,
      borderRadius: radius.card,
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.border,
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 14,
      gap: 12,
    },
    peerRowActive: { borderColor: colors.ink },
    peerName: { fontFamily: fonts.medium, fontSize: 15, color: colors.ink },
    peerIp: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, fontVariant: ['tabular-nums'] },
    radio: { width: 24, height: 24, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.borderStrong, alignItems: 'center', justifyContent: 'center' },
    radioActive: { backgroundColor: colors.ink, borderColor: colors.ink },
    errorText: { fontFamily: fonts.medium, fontSize: 13, color: colors.error },
    sendBtn: {
      marginTop: 4,
      minHeight: 54,
      borderRadius: radius.pill,
      backgroundColor: colors.accent,
      borderWidth: 1,
      borderColor: colors.line,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
    },
    sendBtnDisabled: { opacity: 0.65 },
    sendText: { fontFamily: fonts.medium, fontSize: 16, color: colors.onAccent },
  });
