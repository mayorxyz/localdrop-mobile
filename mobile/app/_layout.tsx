import React, { useEffect, useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Stack, useRouter } from 'expo-router';
import { X } from 'lucide-react-native';
import {
  Outfit_300Light,
  Outfit_400Regular,
  Outfit_500Medium,
  useFonts,
} from '@expo-google-fonts/outfit';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { IncomingRequestSheet } from '../src/components/IncomingRequestSheet';
import { IncomingStreamSheet } from '../src/components/IncomingStreamSheet';
import { PermissionsSheet } from '../src/components/PermissionsSheet';
import { useLocalDropStore } from '../src/store/useLocalDropStore';
import { fonts, radius, ThemeColors } from '../src/theme/tokens';
import { useTheme } from '../src/theme/useTheme';

function StatusNoticeBanner() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const statusBanner = useLocalDropStore((s) => s.statusBanner);
  const statusBannerTone = useLocalDropStore((s) => s.statusBannerTone);
  const setStatusBanner = useLocalDropStore((s) => s.setStatusBanner);

  useEffect(() => {
    if (!statusBanner || statusBannerTone === 'warning') return;
    const timer = setTimeout(() => {
      setStatusBanner(null);
    }, 3500);
    return () => clearTimeout(timer);
  }, [statusBanner, statusBannerTone, setStatusBanner]);

  if (!statusBanner) return null;
  const isWarning = statusBannerTone === 'warning';

  return (
    <View
      pointerEvents="box-none"
      style={[styles.bannerWrap, { top: Math.max(insets.top, 12) + 8 }]}
    >
      <View
        style={[styles.banner, isWarning && styles.bannerWarning]}
        accessibilityRole="alert"
      >
        <Text style={[styles.bannerText, isWarning && styles.bannerTextWarning]}>
          {statusBanner}
        </Text>
        <Pressable
          onPress={() => setStatusBanner(null)}
          style={styles.dismissBtn}
          accessibilityRole="button"
          accessibilityLabel="Dismiss notice"
        >
          <X size={16} color={isWarning ? colors.error : colors.onInk} strokeWidth={1.75} />
        </Pressable>
      </View>
    </View>
  );
}

export default function RootLayout() {
  const router = useRouter();
  const initNative = useLocalDropStore((s) => s.initNative);
  const shutdownNative = useLocalDropStore((s) => s.shutdownNative);
  const sharedIntentSeq = useLocalDropStore((s) => s.sharedIntentSeq);
  const { colors } = useTheme();

  useEffect(() => {
    if (sharedIntentSeq <= 0) return;
    router.push('/(tabs)/send');
  }, [sharedIntentSeq, router]);

  const [fontsLoaded] = useFonts({
    Outfit_300Light,
    Outfit_400Regular,
    Outfit_500Medium,
  });

  useEffect(() => {
    let cleanup: (() => void) | undefined;
    void initNative().then((unsub) => {
      cleanup = unsub;
    });
    return () => {
      cleanup?.();
      void shutdownNative();
    };
  }, [initNative, shutdownNative]);

  if (!fontsLoaded) return null;

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }}>
        <Stack.Screen name="(tabs)" />
      </Stack>
      <StatusNoticeBanner />
      <IncomingRequestSheet />
      <IncomingStreamSheet />
      <PermissionsSheet />
    </SafeAreaProvider>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    bannerWrap: {
      position: 'absolute',
      left: 16,
      right: 16,
      zIndex: 50,
    },
    banner: {
      borderRadius: radius.inner,
      backgroundColor: colors.ink,
      paddingLeft: 14,
      paddingRight: 6,
      paddingVertical: 10,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    bannerWarning: {
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.errorBorder,
    },
    bannerText: {
      flex: 1,
      fontFamily: fonts.medium,
      fontSize: 13,
      color: colors.onInk,
      lineHeight: 18,
    },
    bannerTextWarning: {
      color: colors.error,
    },
    dismissBtn: {
      width: 32,
      height: 32,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
  });
