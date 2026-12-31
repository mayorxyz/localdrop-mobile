import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';
import { fonts, ThemeColors } from '../theme/tokens';
import { useTheme } from '../theme/useTheme';

interface Props {
  title: string;
}

/**
 * Top band joined seamlessly to the app-name tab
 * with an inverted S-curve rendered via react-native-svg.
 */
export function TopSCurveHeader({ title }: Props) {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  return (
    <View style={[styles.container, { paddingTop: Math.max(insets.top, 12) }]}>
      <View style={styles.topRow}>
        <Text style={styles.subLabel} allowFontScaling>
          Local Wi-Fi
        </Text>
      </View>

      <View style={styles.curveRow}>
        <View style={styles.tab}>
          <Text style={styles.title} numberOfLines={1} allowFontScaling>
            {title}
          </Text>
        </View>

        <Svg width={48} height={46} viewBox="0 0 48 46" style={styles.svg}>
          <Path d="M 0 0 C 18 0, 20 40, 48 40 L 48 46 L 0 46 Z" fill={colors.bg} />
        </Svg>

        <View style={styles.baseline} />
      </View>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    container: {
      backgroundColor: colors.topBar,
    },
    topRow: {
      paddingHorizontal: 16,
      paddingTop: 8,
      paddingBottom: 6,
    },
    subLabel: {
      fontFamily: fonts.regular,
      fontSize: 12,
      color: colors.topBarSub,
    },
    curveRow: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      height: 46,
      backgroundColor: colors.topBar,
    },
    tab: {
      height: 46,
      backgroundColor: colors.bg,
      paddingLeft: 20,
      paddingRight: 16,
      paddingTop: 8,
      justifyContent: 'center',
      borderTopRightRadius: 22,
    },
    title: {
      fontFamily: fonts.medium,
      fontSize: 20,
      color: colors.ink,
    },
    svg: {
      marginLeft: -1,
    },
    baseline: {
      flex: 1,
      height: 6,
      backgroundColor: colors.bg,
      marginLeft: -1,
    },
  });
