import React, { useEffect } from 'react';
import { StatusBar } from 'expo-status-bar';
import { Stack } from 'expo-router';
import {
  Outfit_300Light,
  Outfit_400Regular,
  Outfit_500Medium,
  useFonts,
} from '@expo-google-fonts/outfit';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { IncomingRequestSheet } from '../src/components/IncomingRequestSheet';
import { useLocalDropStore } from '../src/store/useLocalDropStore';

export default function RootLayout() {
  const initNative = useLocalDropStore((s) => s.initNative);
  const shutdownNative = useLocalDropStore((s) => s.shutdownNative);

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
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Screen name="(tabs)" />
      </Stack>
      <IncomingRequestSheet />
    </SafeAreaProvider>
  );
}
