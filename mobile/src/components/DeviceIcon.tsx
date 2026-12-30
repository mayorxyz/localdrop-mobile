import React from 'react';
import { Laptop, Monitor, Smartphone, Tablet } from 'lucide-react-native';
import { DeviceType } from '../shared/protocol';
import { colors } from '../theme/tokens';

interface Props {
  type: DeviceType;
  size?: number;
  color?: string;
}

export function DeviceIcon({ type, size = 20, color = colors.ink }: Props) {
  switch (type) {
    case 'laptop':
      return <Laptop size={size} color={color} strokeWidth={1.5} />;
    case 'desktop':
      return <Monitor size={size} color={color} strokeWidth={1.5} />;
    case 'tablet':
      return <Tablet size={size} color={color} strokeWidth={1.5} />;
    case 'phone':
    default:
      return <Smartphone size={size} color={color} strokeWidth={1.5} />;
  }
}
