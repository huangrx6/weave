import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  getActivePreferences,
  requestPreferenceUpdate,
  resolveTheme,
  subscribeActivePreferences,
  type Preferences,
} from '../../shared/lib/preferences';
import type { TerminalAppearance, TerminalBehavior } from './TerminalPanel';
import { resolveEffectiveTerminalThemeId } from './terminal-themes';

function useLivePreferences(): Preferences {
  const [prefs, setPrefs] = useState<Preferences>(() => getActivePreferences());
  useEffect(() => {
    const sync = () => setPrefs(getActivePreferences());
    const off = subscribeActivePreferences(sync);
    const mq = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null;
    mq?.addEventListener?.('change', sync);
    return () => {
      off();
      mq?.removeEventListener?.('change', sync);
    };
  }, []);
  return prefs;
}

export function useTerminalPreferences() {
  const p = useLivePreferences();
  const handleFontSizeChange = useCallback((size: number) => {
    requestPreferenceUpdate('terminalFontSize', size);
  }, []);

  const effectiveThemeId = resolveEffectiveTerminalThemeId({
    themeMode: p.terminalThemeMode,
    darkTheme: p.terminalDarkTheme,
    lightTheme: p.terminalLightTheme,
    legacyTheme: p.terminalTheme,
    appTone: resolveTheme(p.theme),
  });

  const appearance = useMemo<TerminalAppearance>(() => ({
    fontSize: p.terminalFontSize,
    fontFamily: p.terminalFontFamily,
    lineHeight: p.terminalLineHeight,
    letterSpacing: p.terminalLetterSpacing,
    cursorStyle: p.terminalCursorStyle,
    cursorBlink: p.terminalCursorBlink,
    padding: p.terminalPadding,
    themeId: effectiveThemeId,
    customThemes: p.terminalCustomThemes,
    backgroundMode: p.terminalBackgroundMode,
    customBackground: p.terminalCustomBackground,
    gpuAcceleration: p.terminalGpuAcceleration,
    contrastMode: p.terminalContrastMode,
    contrastRatio: p.terminalContrastRatio,
    fontLigatures: p.terminalFontLigatures,
  }), [
    effectiveThemeId,
    p.terminalBackgroundMode,
    p.terminalContrastMode,
    p.terminalContrastRatio,
    p.terminalCursorBlink,
    p.terminalCursorStyle,
    p.terminalCustomBackground,
    p.terminalCustomThemes,
    p.terminalFontFamily,
    p.terminalFontLigatures,
    p.terminalFontSize,
    p.terminalGpuAcceleration,
    p.terminalLetterSpacing,
    p.terminalLineHeight,
    p.terminalPadding,
  ]);

  const behavior = useMemo<TerminalBehavior>(() => ({
    copyOnSelect: p.terminalCopyOnSelect,
    rightClickBehavior: p.terminalRightClickBehavior,
    macOptionIsMeta: p.terminalMacOptionIsMeta,
    macOptionMode: p.terminalMacOptionMode,
    confirmMultiLinePaste: p.terminalConfirmMultiLinePaste,
    scrollback: p.terminalScrollback,
    scrollSensitivity: p.terminalScrollSensitivity,
    fastScrollSensitivity: p.terminalFastScrollSensitivity,
    smoothScrollDuration: p.terminalSmoothScrollDuration,
    scrollOnUserInput: p.terminalScrollOnUserInput,
    focusFollowsMouse: p.terminalFocusFollowsMouse,
    allowOsc52Clipboard: p.terminalAllowOsc52Clipboard,
    wordSeparator: p.terminalWordSeparator,
    bellStyle: p.terminalBellStyle,
    shellPath: p.terminalShellPath,
    shellArgs: p.terminalShellArgs,
    envVars: p.terminalEnvVars,
  }), [
    p.terminalAllowOsc52Clipboard,
    p.terminalBellStyle,
    p.terminalConfirmMultiLinePaste,
    p.terminalCopyOnSelect,
    p.terminalEnvVars,
    p.terminalFastScrollSensitivity,
    p.terminalFocusFollowsMouse,
    p.terminalMacOptionIsMeta,
    p.terminalMacOptionMode,
    p.terminalRightClickBehavior,
    p.terminalScrollOnUserInput,
    p.terminalScrollSensitivity,
    p.terminalScrollback,
    p.terminalShellArgs,
    p.terminalShellPath,
    p.terminalSmoothScrollDuration,
    p.terminalWordSeparator,
  ]);

  return { appearance, behavior, shellIntegration: p.terminalShellIntegration, onFontSizeChange: handleFontSizeChange };
}
