import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Stack, useRouter } from 'expo-router';
import { Check, Copy, X } from 'lucide-react-native';
import {
  Outfit_300Light,
  Outfit_400Regular,
  Outfit_500Medium,
  useFonts,
} from '@expo-google-fonts/outfit';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppErrorBoundary, formatCapturedUiError } from '../src/components/AppErrorBoundary';
import { IncomingRequestSheet } from '../src/components/IncomingRequestSheet';
import { IncomingStreamSheet } from '../src/components/IncomingStreamSheet';
import { PermissionsSheet } from '../src/components/PermissionsSheet';
import { copyTextToClipboard } from '../src/services/transport';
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

function RecoveredUiErrorNotice() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const lastUiError = useLocalDropStore((s) => s.lastUiError);
  const clearCapturedUiError = useLocalDropStore((s) => s.clearCapturedUiError);
  const [copied, setCopied] = useState(false);

  if (!lastUiError) return null;

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(formatCapturedUiError(lastUiError));
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <View
      pointerEvents="box-none"
      style={[styles.bannerWrap, { top: Math.max(insets.top, 12) + 8, zIndex: 60 }]}
    >
      <View style={[styles.banner, styles.bannerWarning]} accessibilityRole="alert">
        <View style={styles.recoveryCopyCol}>
          <Text style={[styles.bannerText, styles.bannerTextWarning]} numberOfLines={2}>
            Screen reloaded after UI error: {lastUiError.message}
          </Text>
        </View>
        <Pressable
          onPress={() => void handleCopy()}
          style={styles.recoveryCopyBtn}
          accessibilityRole="button"
          accessibilityLabel="Copy captured UI error"
        >
          {copied ? (
            <Check size={14} color={colors.error} strokeWidth={2} />
          ) : (
            <Copy size={14} color={colors.error} strokeWidth={1.75} />
          )}
          <Text style={styles.recoveryCopyText}>{copied ? 'Copied' : 'Copy'}</Text>
        </Pressable>
        <Pressable
          onPress={clearCapturedUiError}
          style={styles.dismissBtn}
          accessibilityRole="button"
          accessibilityLabel="Dismiss UI error notice"
        >
          <X size={16} color={colors.error} strokeWidth={1.75} />
        </Pressable>
      </View>
    </View>
  );
}

export default function RootLayout() {
  const router = useRouter();
  const initNative = useLocalDropStore((s) => s.initNative);
  const shutdownNative = useLocalDropStore((s) => s.shutdownNative);
  const restoreActiveTransfers = useLocalDropStore((s) => s.restoreActiveTransfers);
  const sharedIntentSeq = useLocalDropStore((s) => s.sharedIntentSeq);
  const { colors } = useTheme();
  const [remountKey, setRemountKey] = useState(0);
  const [fontTimeoutElapsed, setFontTimeoutElapsed] = useState(false);

  useEffect(() => {
    if (sharedIntentSeq <= 0) return;
    router.push('/(tabs)/send');
  }, [sharedIntentSeq, router]);

  const [fontsLoaded, fontError] = useFonts({
    Outfit_300Light,
    Outfit_400Regular,
    Outfit_500Medium,
  });

  useEffect(() => {
    if (fontsLoaded || fontError) return;
    const timer = setTimeout(() => setFontTimeoutElapsed(true), 1200);
    return () => clearTimeout(timer);
  }, [fontsLoaded, fontError]);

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

  const handleBoundaryReload = useCallback(() => {
    setRemountKey((k) => k + 1);
    void restoreActiveTransfers();
  }, [restoreActiveTransfers]);

  if (!fontsLoaded && !fontError && !fontTimeoutElapsed) {
    return <View style={{ flex: 1, backgroundColor: colors.bg }} />;
  }

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <AppErrorBoundary onReload={handleBoundaryReload}>
        <React.Fragment key={remountKey}>
          <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }}>
            <Stack.Screen name="(tabs)" />
          </Stack>
          <StatusNoticeBanner />
          <RecoveredUiErrorNotice />
          <IncomingRequestSheet />
          <IncomingStreamSheet />
          <PermissionsSheet />
        </React.Fragment>
      </AppErrorBoundary>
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
    recoveryCopyCol: {
      flex: 1,
    },
    recoveryCopyBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: radius.pill,
      backgroundColor: colors.errorBg,
    },
    recoveryCopyText: {
      fontFamily: fonts.medium,
      fontSize: 12,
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
