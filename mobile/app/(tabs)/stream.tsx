import React, { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Radio, MonitorPlay, Wifi } from 'lucide-react-native';
import { useRouter } from 'expo-router';
import { TopSCurveHeader } from '../../src/components/TopSCurveHeader';
import { fonts, radius, ThemeColors, TOUCH_TARGET_MIN } from '../../src/theme/tokens';
import { useTheme } from '../../src/theme/useTheme';

export default function StreamScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  return (
    <View style={styles.root}>
      <TopSCurveHeader title="Stream" />
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.hero}>
          <View style={styles.iconWrap}>
            <Radio size={24} color={colors.ink} strokeWidth={1.5} />
          </View>
          <Text style={styles.kicker}>Local streaming</Text>
          <Text style={styles.title}>Stream to nearby devices</Text>
          <Text style={styles.body}>
            Share audio, video, or screen playback directly over the local Wi-Fi network.
          </Text>
          <Pressable
            style={styles.backBtn}
            onPress={() => router.replace('/(tabs)')}
            accessibilityRole="button"
          >
            <Text style={styles.backText}>Back to Transfers</Text>
          </Pressable>
        </View>

        <View style={styles.featureCard}>
          <View style={styles.featureRow}>
            <View style={styles.featureIcon}><MonitorPlay size={16} color={colors.ink} strokeWidth={1.5} /></View>
            <View style={styles.featureCopy}>
              <Text style={styles.featureTitle}>Direct media playback</Text>
              <Text style={styles.featureBody}>Play media on a nearby device without copying it first.</Text>
            </View>
          </View>
          <View style={styles.divider} />
          <View style={styles.featureRow}>
            <View style={styles.featureIcon}><Wifi size={16} color={colors.ink} strokeWidth={1.5} /></View>
            <View style={styles.featureCopy}>
              <Text style={styles.featureTitle}>Same-network only</Text>
              <Text style={styles.featureBody}>Uses the same private LocalDrop Wi-Fi connection.</Text>
            </View>
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    scroll: { padding: 16, gap: 14, paddingBottom: 100 },
    hero: {
      borderRadius: radius.card,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: 24,
      paddingVertical: 36,
      alignItems: 'center',
    },
    iconWrap: { width: 56, height: 56, borderRadius: radius.pill, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center' },
    kicker: { marginTop: 14, fontFamily: fonts.regular, fontSize: 12, color: colors.muted },
    title: { marginTop: 4, fontFamily: fonts.medium, fontSize: 22, color: colors.ink, textAlign: 'center' },
    body: { marginTop: 10, maxWidth: 280, fontFamily: fonts.regular, fontSize: 14, color: colors.muted, textAlign: 'center', lineHeight: 20 },
    backBtn: { marginTop: 24, minHeight: TOUCH_TARGET_MIN, borderRadius: radius.pill, backgroundColor: colors.ink, paddingHorizontal: 20, alignItems: 'center', justifyContent: 'center' },
    backText: { fontFamily: fonts.medium, fontSize: 14, color: colors.onInk },
    featureCard: { borderRadius: radius.card, backgroundColor: colors.white, borderWidth: 1, borderColor: colors.border, padding: 16, gap: 12 },
    featureRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
    featureIcon: { width: 36, height: 36, borderRadius: radius.pill, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
    featureCopy: { flex: 1 },
    featureTitle: { fontFamily: fonts.medium, fontSize: 14, color: colors.ink },
    featureBody: { marginTop: 2, fontFamily: fonts.regular, fontSize: 13, color: colors.muted, lineHeight: 18 },
    divider: { height: 1, backgroundColor: colors.divider },
  });
