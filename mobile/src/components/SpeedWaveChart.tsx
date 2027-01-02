import React, { useMemo, useState } from 'react';
import { LayoutChangeEvent, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Path } from 'react-native-svg';
import { SpeedSample } from '../shared/protocol';
import { fonts, radius, ThemeColors } from '../theme/tokens';
import { useTheme } from '../theme/useTheme';

interface Props {
  samples: SpeedSample[];
  active: boolean;
  failed?: boolean;
}

export const SpeedWaveChart = React.memo(function SpeedWaveChart({
  samples,
  active,
  failed = false,
}: Props) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [width, setWidth] = useState(260);
  const safeWidth = Number.isFinite(width) && width > 20 ? width : 260;
  const height = 74;
  const padTop = 18;
  const padBottom = 6;

  const safeSamples = useMemo(() => {
    const cleaned = Array.isArray(samples)
      ? samples.map((s) => ({
          label: typeof s?.label === 'string' && s.label.length > 0 ? s.label : '0s',
          mbps: typeof s?.mbps === 'number' && Number.isFinite(s.mbps) && s.mbps >= 0 ? s.mbps : 0,
        }))
      : [];
    if (cleaned.length >= 2) return cleaned;
    const val = cleaned[0]?.mbps ?? 0;
    return [
      { label: '0s', mbps: val },
      { label: 'Now', mbps: val },
    ];
  }, [samples]);

  const { linePath, areaPath, lastPt } = useMemo(() => {
    const maxVal = Math.max(50, ...safeSamples.map((s) => s.mbps)) * 1.12;
    const usableW = Math.max(10, safeWidth - 8);
    const usableH = height - padTop - padBottom;

    const pts = safeSamples.map((s, idx) => ({
      x: 4 + (idx / Math.max(1, safeSamples.length - 1)) * usableW,
      y: padTop + usableH - (s.mbps / maxVal) * usableH,
      mbps: s.mbps,
    }));

    let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const midX = (p0.x + p1.x) / 2;
      d += ` C ${midX.toFixed(1)} ${p0.y.toFixed(1)}, ${midX.toFixed(1)} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
    }
    const last = pts[pts.length - 1];
    return {
      linePath: d,
      areaPath: `${d} L ${last.x.toFixed(1)} ${height} L ${pts[0].x.toFixed(1)} ${height} Z`,
      lastPt: last,
    };
  }, [safeSamples, safeWidth]);

  const onLayout = (e: LayoutChangeEvent) => {
    const measured = e.nativeEvent?.layout?.width;
    if (typeof measured === 'number' && Number.isFinite(measured)) {
      setWidth(Math.max(120, Math.round(measured)));
    }
  };

  const fillColor = active ? colors.accent : failed ? colors.error : colors.chipGrey;
  const fillOpacity = active ? 0.92 : failed ? 0.14 : 0.18;
  const strokeColor = failed ? colors.error : active ? colors.onAccent : colors.ink;

  return (
    <View style={styles.wrap} onLayout={onLayout} accessibilityLabel={`Speed ${lastPt.mbps.toFixed(1)} MB per second`}>
      <View style={styles.tooltip}>
        <Text style={styles.tooltipText}>{lastPt.mbps.toFixed(1)} MB/s</Text>
      </View>

      <Svg width={safeWidth} height={height}>
        <Line x1={0} y1={height - 6} x2={safeWidth} y2={height - 6} stroke={colors.line} strokeOpacity={0.22} strokeWidth={1} />
        <Path d={areaPath} fill={fillColor} fillOpacity={fillOpacity} />
        <Path d={linePath} fill="none" stroke={strokeColor} strokeWidth={1.5} />
        <Circle cx={lastPt.x} cy={lastPt.y} r={4} fill={active ? colors.accent : colors.white} stroke={strokeColor} strokeWidth={1.5} />
      </Svg>
    </View>
  );
});

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    wrap: {
      borderRadius: radius.inner,
      backgroundColor: colors.surface,
      overflow: 'hidden',
      paddingTop: 8,
    },
    tooltip: {
      position: 'absolute',
      top: 8,
      right: 10,
      zIndex: 2,
      borderRadius: radius.pill,
      backgroundColor: colors.ink,
      paddingHorizontal: 10,
      paddingVertical: 2,
    },
    tooltipText: {
      fontFamily: fonts.medium,
      fontSize: 11,
      color: colors.onInk,
      fontVariant: ['tabular-nums'],
    },
  });
