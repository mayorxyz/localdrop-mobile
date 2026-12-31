import { useLocalDropStore } from '../store/useLocalDropStore';
import { darkColors, lightColors, ThemeColors } from './tokens';

export interface ThemeValue {
  isDark: boolean;
  colors: ThemeColors;
  setDarkMode: (enabled: boolean) => void;
}

export function useTheme(): ThemeValue {
  const isDark = useLocalDropStore((s) => s.darkMode);
  const setDarkMode = useLocalDropStore((s) => s.setDarkMode);
  return {
    isDark,
    colors: isDark ? darkColors : lightColors,
    setDarkMode,
  };
}
