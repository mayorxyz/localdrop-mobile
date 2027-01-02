import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AlertTriangle, Check, Copy, RotateCcw } from 'lucide-react-native';
import { copyTextToClipboard } from '../services/transport';
import { CapturedUiError, useLocalDropStore } from '../store/useLocalDropStore';
import { fonts, radius, ThemeColors, TOUCH_TARGET_MIN } from '../theme/tokens';
import { useTheme } from '../theme/useTheme';

const AUTO_RELOAD_WINDOW_MS = 10_000;
const MAX_AUTO_RELOADS_IN_WINDOW = 2;

interface ErrorDetails {
  source: string;
  message: string;
  stack: string;
  componentStack?: string;
  timestampMs: number;
}

interface InnerBoundaryProps {
  children: React.ReactNode;
  onCaptureError: (details: ErrorDetails) => void;
}

class ErrorCatcher extends React.Component<InnerBoundaryProps, { hasError: boolean }> {
  state = { hasError: false };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    const err = error instanceof Error ? error : new Error(String(error ?? 'Unknown error'));
    this.props.onCaptureError({
      source: 'ReactBoundary',
      message: `${err.name}: ${err.message}`,
      stack: err.stack || '',
      componentStack: info?.componentStack || undefined,
      timestampMs: Date.now(),
    });
  }

  render() {
    if (this.state.hasError) {
      return null;
    }
    return this.props.children;
  }
}

interface ErrorUtilsLike {
  getGlobalHandler?: () => ((error: unknown, isFatal?: boolean) => void) | undefined;
  setGlobalHandler?: (handler: (error: unknown, isFatal?: boolean) => void) => void;
}

export function formatCapturedUiError(errorDetails: Pick<CapturedUiError, 'message' | 'stack' | 'componentStack'>): string {
  return [
    errorDetails.message,
    errorDetails.stack ? `\nStack:\n${errorDetails.stack}` : '',
    errorDetails.componentStack ? `\nComponent stack:${errorDetails.componentStack}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export interface AppErrorBoundaryProps {
  children: React.ReactNode;
  onReload?: () => void;
}

export function AppErrorBoundary({ children, onReload }: AppErrorBoundaryProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const captureUiError = useLocalDropStore((s) => s.captureUiError);
  const [errorDetails, setErrorDetails] = useState<ErrorDetails | null>(null);
  const [copied, setCopied] = useState(false);
  const [boundaryKey, setBoundaryKey] = useState(0);
  const autoReloadTimestampsRef = useRef<number[]>([]);
  const autoReloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onReloadRef = useRef(onReload);
  onReloadRef.current = onReload;

  const handleCapturedFailure = useCallback(
    (details: ErrorDetails) => {
      captureUiError(details);
      const now = Date.now();
      autoReloadTimestampsRef.current = autoReloadTimestampsRef.current.filter(
        (ts) => now - ts < AUTO_RELOAD_WINDOW_MS
      );

      if (autoReloadTimestampsRef.current.length < MAX_AUTO_RELOADS_IN_WINDOW) {
        autoReloadTimestampsRef.current.push(now);
        if (autoReloadTimerRef.current) {
          clearTimeout(autoReloadTimerRef.current);
        }
        // Automatically reload the UI on the next frame while keeping native transfers alive.
        autoReloadTimerRef.current = setTimeout(() => {
          autoReloadTimerRef.current = null;
          setErrorDetails(null);
          setBoundaryKey((k) => k + 1);
          onReloadRef.current?.();
        }, 0);
        return;
      }

      setErrorDetails(details);
    },
    [captureUiError]
  );

  useEffect(() => {
    return () => {
      if (autoReloadTimerRef.current) {
        clearTimeout(autoReloadTimerRef.current);
        autoReloadTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const errorUtils = (globalThis as { ErrorUtils?: ErrorUtilsLike }).ErrorUtils;
    if (!errorUtils?.setGlobalHandler) return;
    const prevHandler = errorUtils.getGlobalHandler?.();

    const nextHandler = (error: unknown, isFatal?: boolean) => {
      const err = error instanceof Error ? error : new Error(String(error ?? 'Unexpected JS error'));
      handleCapturedFailure({
        source: isFatal ? 'FatalGlobalJS' : 'GlobalJS',
        message: `${err.name}: ${err.message}`,
        stack: err.stack || '',
        timestampMs: Date.now(),
      });
      if (!isFatal && prevHandler) {
        try {
          prevHandler(error, isFatal);
        } catch {
          // Ignore secondary failures in chained handler.
        }
      }
    };

    errorUtils.setGlobalHandler(nextHandler);
    return () => {
      if (prevHandler) {
        errorUtils.setGlobalHandler?.(prevHandler);
      }
    };
  }, [handleCapturedFailure]);

  const fullReport = useMemo(() => {
    if (!errorDetails) return '';
    return formatCapturedUiError(errorDetails);
  }, [errorDetails]);

  const handleCopy = async () => {
    if (!fullReport) return;
    const ok = await copyTextToClipboard(fullReport);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  const handleReload = () => {
    autoReloadTimestampsRef.current = [];
    setCopied(false);
    setErrorDetails(null);
    setBoundaryKey((k) => k + 1);
    onReload?.();
  };

  if (errorDetails) {
    return (
      <View style={styles.screen} accessibilityRole="alert">
        <View style={styles.card}>
          <View style={styles.iconWrap}>
            <AlertTriangle size={24} color={colors.error} strokeWidth={1.75} />
          </View>
          <Text style={styles.title}>Something went wrong</Text>
          <Text style={styles.subtitle}>
            Active background transfers continue running. Copy the details below or reload the screen.
          </Text>

          <ScrollView style={styles.codeBox} contentContainerStyle={styles.codeContent}>
            <Text selectable style={styles.codeText}>
              {fullReport}
            </Text>
          </ScrollView>

          <View style={styles.actions}>
            <Pressable
              onPress={() => void handleCopy()}
              style={styles.secondaryBtn}
              accessibilityRole="button"
              accessibilityLabel="Copy error details"
            >
              {copied ? (
                <Check size={16} color={colors.ink} strokeWidth={2} />
              ) : (
                <Copy size={16} color={colors.ink} strokeWidth={1.75} />
              )}
              <Text style={styles.secondaryText}>{copied ? 'Copied' : 'Copy'}</Text>
            </Pressable>
            <Pressable
              onPress={handleReload}
              style={styles.primaryBtn}
              accessibilityRole="button"
              accessibilityLabel="Reload screen"
            >
              <RotateCcw size={16} color={colors.onInk} strokeWidth={1.75} />
              <Text style={styles.primaryText}>Reload</Text>
            </Pressable>
          </View>
        </View>
      </View>
    );
  }

  return (
    <ErrorCatcher
      key={boundaryKey}
      onCaptureError={handleCapturedFailure}
    >
      {children}
    </ErrorCatcher>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    screen: {
      flex: 1,
      backgroundColor: colors.bg,
      justifyContent: 'center',
      padding: 20,
    },
    card: {
      borderRadius: radius.card,
      backgroundColor: colors.white,
      borderWidth: 1,
      borderColor: colors.errorBorder,
      padding: 20,
      gap: 12,
      maxHeight: '85%',
    },
    iconWrap: {
      width: 48,
      height: 48,
      borderRadius: radius.pill,
      backgroundColor: colors.errorBg,
      alignItems: 'center',
      justifyContent: 'center',
    },
    title: {
      fontFamily: fonts.medium,
      fontSize: 19,
      color: colors.ink,
    },
    subtitle: {
      fontFamily: fonts.regular,
      fontSize: 13,
      color: colors.muted,
      lineHeight: 19,
    },
    codeBox: {
      maxHeight: 240,
      borderRadius: radius.inner,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    codeContent: {
      padding: 12,
    },
    codeText: {
      fontFamily: fonts.regular,
      fontSize: 12,
      color: colors.error,
      lineHeight: 17,
    },
    actions: {
      flexDirection: 'row',
      gap: 10,
      marginTop: 4,
    },
    secondaryBtn: {
      flex: 1,
      minHeight: TOUCH_TARGET_MIN,
      borderRadius: radius.pill,
      borderWidth: 1,
      borderColor: colors.borderStrong,
      backgroundColor: colors.surface,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
    },
    secondaryText: {
      fontFamily: fonts.medium,
      fontSize: 14,
      color: colors.ink,
    },
    primaryBtn: {
      flex: 1,
      minHeight: TOUCH_TARGET_MIN,
      borderRadius: radius.pill,
      backgroundColor: colors.ink,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
    },
    primaryText: {
      fontFamily: fonts.medium,
      fontSize: 14,
      color: colors.onInk,
    },
  });
