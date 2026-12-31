import React from 'react';
import { Laptop, Monitor, Smartphone, Tablet } from 'lucide-react-native';
import { DeviceType } from '../shared/protocol';
import { useTheme } from '../theme/useTheme';

interface Props {
  type: DeviceType;
  size?: number;
  color?: string;
}

export function DeviceIcon({ type, size = 20, color }: Props) {
  const { colors } = useTheme();
  const iconColor = color ?? colors.ink;
  switch (type) {
    case 'laptop':
      return <Laptop size={size} color={iconColor} strokeWidth={1.5} />;
    case 'desktop':
      return <Monitor size={size} color={iconColor} strokeWidth={1.5} />;
    case 'tablet':
      return <Tablet size={size} color={iconColor} strokeWidth={1.5} />;
    case 'phone':
    default:
      return <Smartphone size={size} color={iconColor} strokeWidth={1.5} />;
  }
}
