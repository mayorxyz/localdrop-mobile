import React from 'react';
import { Tabs } from 'expo-router';
import { FloatingPillNav } from '../../src/components/FloatingPillNav';

export default function TabsLayout() {
  return (
    <Tabs
      screenOptions={{ headerShown: false }}
      tabBar={(props) => <FloatingPillNav {...props} />}
    >
      <Tabs.Screen name="index" options={{ title: 'Transfers' }} />
      <Tabs.Screen name="devices" options={{ title: 'Devices' }} />
      <Tabs.Screen name="send" options={{ title: 'Send' }} />
      <Tabs.Screen name="stream" options={{ title: 'Stream' }} />
      <Tabs.Screen name="settings" options={{ title: 'Settings' }} />
    </Tabs>
  );
}
