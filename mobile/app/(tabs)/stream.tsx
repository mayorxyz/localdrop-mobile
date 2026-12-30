import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Radio } from 'lucide-react-native';
import { TopSCurveHeader } from '../../src/components/TopSCurveHeader';
import { colors, fonts, radius } from '../../src/theme/tokens';

export default function StreamPlaceholderScreen() {
  return (
    <View style={styles.root}>
      <TopSCurveHeader title="Stream" />
      <View style={styles.body}>
        <View style={styles.card}>
          <View style={styles.iconWrap}>
            <Radio size={24} color={colors.ink} strokeWidth={1.5} />
          </View>
          <Text style={styles.kicker}>Stage 7 placeholder</Text>
          <Text style={styles.title}>Local streaming arrives later</Text>
          <Text style={styles.subtitle}>
            Direct audio, video, and screen streaming over Wi-Fi will be added after file transfer milestones are complete.
          </Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  body: { padding: 16 },
  card: {
    borderRadius: radius.card,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: 'rgba(58,58,54,0.12)',
    paddingHorizontal: 24,
    paddingVertical: 40,
    alignItems: 'center',
  },
  iconWrap: { width: 56, height: 56, borderRadius: radius.pill, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center' },
  kicker: { fontFamily: fonts.regular, fontSize: 12, color: colors.muted, marginTop: 14 },
  title: { fontFamily: fonts.medium, fontSize: 20, color: colors.ink, marginTop: 4, textAlign: 'center' },
  subtitle: { fontFamily: fonts.regular, fontSize: 14, color: colors.muted, marginTop: 8, textAlign: 'center', lineHeight: 20 },
});
