import React from 'react';
import { Laptop, Monitor, Smartphone, Tablet } from 'lucide-react';
import { DeviceType } from '../shared/protocol';

interface DeviceIconProps {
  type: DeviceType;
  className?: string;
  strokeWidth?: number;
}

export const DeviceIcon: React.FC<DeviceIconProps> = ({
  type,
  className = 'w-5 h-5',
  strokeWidth = 1.5,
}) => {
  switch (type) {
    case 'laptop':
      return <Laptop className={className} strokeWidth={strokeWidth} />;
    case 'desktop':
      return <Monitor className={className} strokeWidth={strokeWidth} />;
    case 'tablet':
      return <Tablet className={className} strokeWidth={strokeWidth} />;
    case 'phone':
    default:
      return <Smartphone className={className} strokeWidth={strokeWidth} />;
  }
};
