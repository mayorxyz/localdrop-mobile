import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { ArrowLeftRight, ArrowUp, Radio, Settings, Wifi } from 'lucide-react-native';
import { fonts, radius, ThemeColors, TOUCH_TARGET_MIN } from '../theme/tokens';
import { useTheme } from '../theme/useTheme';

export function FloatingPillNav({ state, navigation }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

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

          if (isSend) {
            return (
              <Pressable
                key={item.name}
                onPress={onPress}
                accessibilityRole="tab"
                accessibilityLabel="Send files"
                accessibilityState={{ selected: isFocused }}
                style={styles.sendBtn}
              >
                <Icon size={22} color={colors.onAccent} strokeWidth={1.75} />
                <Text style={styles.sendLabel} allowFontScaling={false}>
                  Send
                </Text>
              </Pressable>
            );
          }

          return (
            <Pressable
              key={item.name}
              onPress={onPress}
              accessibilityRole="tab"
              accessibilityLabel={item.label}
              accessibilityState={{ selected: isFocused }}
              style={[styles.tabBtn, isFocused && styles.tabBtnActive]}
            >
              <Icon
                size={20}
                color={isFocused ? colors.ink : colors.muted}
                strokeWidth={isFocused ? 1.8 : 1.5}
              />
              <Text
                style={[styles.tabLabel, isFocused && styles.tabLabelActive]}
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

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    wrap: {
      paddingHorizontal: 12,
      paddingTop: 8,
      backgroundColor: colors.bg,
    },
    pill: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      height: 64,
      paddingHorizontal: 8,
      borderRadius: radius.pill,
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.borderStrong,
    },
    tabBtn: {
      flex: 1,
      minHeight: TOUCH_TARGET_MIN,
      minWidth: TOUCH_TARGET_MIN,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    tabBtnActive: {
      backgroundColor: colors.surface,
    },
    tabLabel: {
      fontFamily: fonts.regular,
      fontSize: 10,
      color: colors.muted,
      marginTop: 3,
    },
    tabLabelActive: {
      fontFamily: fonts.medium,
      color: colors.ink,
    },
    sendBtn: {
      minWidth: 56,
      minHeight: 52,
      marginTop: -12,
      borderRadius: radius.pill,
      backgroundColor: colors.accent,
      borderWidth: 1,
      borderColor: colors.line,
      alignItems: 'center',
      justifyContent: 'center',
    },
    sendLabel: {
      fontFamily: fonts.medium,
      fontSize: 10,
      color: colors.onAccent,
      marginTop: 1,
    },
  });
