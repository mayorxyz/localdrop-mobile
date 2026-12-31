export interface ThemeColors {
  bg: string;
  surface: string;
  white: string;
  topBar: string;
  topBarSub: string;
  chipGrey: string;
  ink: string;
  onInk: string;
  muted: string;
  accent: string;
  onAccent: string;
  line: string;
  border: string;
  borderStrong: string;
  divider: string;
  spineLine: string;
  error: string;
  errorBg: string;
  errorBorder: string;
  backdrop: string;
  handle: string;
  qrBg: string;
  qrFg: string;
  cameraBg: string;
  cameraGuide: string;
}

export const lightColors: ThemeColors = {
  bg: '#E0E0D8',
  surface: '#EAEAE3',
  white: '#FFFFFF',
  topBar: '#5F605C',
  topBarSub: 'rgba(255,255,255,0.75)',
  chipGrey: '#8B8C89',
  ink: '#161616',
  onInk: '#FFFFFF',
  muted: '#5E5F5A',
  accent: '#EFFF4F',
  onAccent: '#161616',
  line: '#3A3A36',
  border: 'rgba(58,58,54,0.12)',
  borderStrong: 'rgba(58,58,54,0.25)',
  divider: 'rgba(58,58,54,0.10)',
  spineLine: 'rgba(58,58,54,0.28)',
  error: '#A8382D',
  errorBg: 'rgba(168,56,45,0.08)',
  errorBorder: 'rgba(168,56,45,0.45)',
  backdrop: 'rgba(22,22,22,0.45)',
  handle: 'rgba(139,140,137,0.5)',
  qrBg: '#FFFFFF',
  qrFg: '#161616',
  cameraBg: '#161616',
  cameraGuide: '#FFFFFF',
};

export const darkColors: ThemeColors = {
  bg: '#161614',
  surface: '#232320',
  white: '#2C2C28',
  topBar: '#10100E',
  topBarSub: 'rgba(242,242,236,0.62)',
  chipGrey: '#6B6C67',
  ink: '#F2F2EC',
  onInk: '#161616',
  muted: '#A3A49D',
  accent: '#EFFF4F',
  onAccent: '#161616',
  line: '#4A4A44',
  border: 'rgba(242,242,236,0.12)',
  borderStrong: 'rgba(242,242,236,0.24)',
  divider: 'rgba(242,242,236,0.10)',
  spineLine: 'rgba(242,242,236,0.22)',
  error: '#E06C61',
  errorBg: 'rgba(224,108,97,0.16)',
  errorBorder: 'rgba(224,108,97,0.45)',
  backdrop: 'rgba(0,0,0,0.68)',
  handle: 'rgba(242,242,236,0.28)',
  qrBg: '#FFFFFF',
  qrFg: '#161616',
  cameraBg: '#161616',
  cameraGuide: '#FFFFFF',
};

export const colors = lightColors;

export const radius = {
  pill: 999,
  card: 24,
  sheet: 28,
  inner: 16,
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  screen: 16,
  lg: 20,
  xl: 24,
} as const;

export const fonts = {
  light: 'Outfit_300Light',
  regular: 'Outfit_400Regular',
  medium: 'Outfit_500Medium',
} as const;

export const TOUCH_TARGET_MIN = 48;
