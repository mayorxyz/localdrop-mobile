import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { ArrowLeftRight, ArrowUp, Radio, Settings, Wifi } from 'lucide-react-native';
import { useLocalDropStore } from '../store/useLocalDropStore';
import { fonts, radius, ThemeColors } from '../theme/tokens';
import { useTheme } from '../theme/useTheme';

export function FloatingPillNav({ state, navigation }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useTheme();
  const styles = useMemo(() => createStyles(colors, isDark), [colors, isDark]);
  const transfers = useLocalDropStore((s) => s.transfers);

  const hasActiveTransfer = useMemo(
    () =>
      transfers.some(
        (t) => t.status === 'sending' || t.status === 'receiving' || t.status === 'queued'
      ),
    [transfers]
  );

  const items = [
    { name: 'index', label: 'Transfers', Icon: ArrowLeftRight },
    { name: 'devices', label: 'Devices', Icon: Wifi },
    { name: 'send', label: 'Send', Icon: ArrowUp },
    { name: 'stream', label: 'Stream', Icon: Radio },
    { name: 'settings', label: 'Settings', Icon: Settings },
  ];

  return (
    <View style={[styles.wrap, { paddingBottom: Math.max(insets.bottom, 12) }]}>
      <View style={styles.pill} accessibilityRole="tablist">
        {items.map((item) => {
          const routeIndex = state.routes.findIndex((r) => r.name === item.name);
          const isFocused = state.index === routeIndex;
          const isSend = item.name === 'send';
          const Icon = item.Icon;

          const onPress = () => {
            if (routeIndex === -1) return;
            const route = state.routes[routeIndex];
            const event = navigation.emit({
              type: 'tabPress',
              target: route.key,
              canPreventDefault: true,
            });
            if (!isFocused && !event.defaultPrevented) {
              navigation.navigate(route.name);
            }
          };

          return (
            <Pressable
              key={item.name}
              onPress={onPress}
              accessibilityRole="tab"
              accessibilityLabel={item.label}
              accessibilityState={{ selected: isFocused }}
              style={({ pressed }) => [
                styles.tabBtn,
                pressed && styles.tabBtnPressed,
              ]}
            >
              {/* Active pill background for non-Send tabs */}
              {!isSend && isFocused ? <View style={styles.activeBg} /> : null}

              {/* Permanent lime-yellow highlight pill for Send */}
              {isSend ? <View style={styles.sendBg} /> : null}

              {/* Icon + active transfer dot */}
              <View style={[styles.iconWrap, isFocused && styles.iconWrapActive]}>
                <Icon
                  size={20}
                  color={
                    isSend
                      ? colors.onAccent
                      : isFocused
                      ? colors.ink
                      : isDark
                      ? colors.muted
                      : '#777872'
                  }
                  strokeWidth={isFocused ? 2 : 1.6}
                />
                {item.name === 'index' && hasActiveTransfer ? (
                  <View style={styles.activeDot} />
                ) : null}
              </View>

              {/* Label */}
              <Text
                style={[
                  styles.tabLabel,
                  isFocused ? styles.tabLabelActive : styles.tabLabelIdle,
                  isSend && styles.sendLabelColor,
                ]}
                numberOfLines={1}
                allowFontScaling={false}
              >
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const createStyles = (colors: ThemeColors, isDark: boolean) =>
  StyleSheet.create({
    wrap: {
      paddingHorizontal: 16,
      paddingTop: 12,
      backgroundColor: colors.bg,
    },
    pill: {
      flexDirection: 'row',
      alignItems: 'center',
      alignSelf: 'center',
      width: '100%',
      maxWidth: 440,
      height: 62,
      paddingHorizontal: 6,
      borderRadius: radius.pill,
      backgroundColor: isDark ? colors.white : 'rgba(255, 255, 255, 0.95)',
      borderWidth: 1,
      borderColor: isDark ? colors.border : 'rgba(22, 22, 22, 0.08)',
      shadowColor: '#000000',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: isDark ? 0.25 : 0.08,
      shadowRadius: 12,
      elevation: 6,
    },
    tabBtn: {
      flex: 1,
      height: 50,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 5,
      position: 'relative',
    },
    tabBtnPressed: {
      transform: [{ scale: 0.94 }],
    },
    activeBg: {
      position: 'absolute',
      left: 4,
      right: 4,
      top: 0,
      bottom: 0,
      borderRadius: radius.pill,
      backgroundColor: isDark ? colors.surface : '#F0F0EB',
    },
    sendBg: {
      position: 'absolute',
      left: 4,
      right: 4,
      top: 0,
      bottom: 0,
      borderRadius: radius.pill,
      backgroundColor: colors.accent,
    },
    iconWrap: {
      position: 'relative',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 1,
    },
    iconWrapActive: {
      transform: [{ scale: 1.05 }],
    },
    activeDot: {
      position: 'absolute',
      right: -4,
      top: -2,
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: '#B9D52A',
      borderWidth: 1.5,
      borderColor: isDark ? colors.white : '#FFFFFF',
    },
    tabLabel: {
      position: 'relative',
      zIndex: 1,
      fontSize: 10,
      lineHeight: 11,
      letterSpacing: -0.2,
    },
    tabLabelActive: {
      fontFamily: fonts.medium,
      fontWeight: '600',
      color: colors.ink,
    },
    tabLabelIdle: {
      fontFamily: fonts.medium,
      color: isDark ? colors.muted : '#777872',
    },
    sendLabelColor: {
      color: colors.onAccent,
    },
  });
