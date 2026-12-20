import { useEffect, useState } from 'react';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import type { FloatingWorkspacePreferences, ToolWindowState } from '../../types/tool-window';

const DEFAULT_PREFS: FloatingWorkspacePreferences = {
  enabled: true,
  launcherPosition: 'statusbar',
  defaultTerminalCwd: '~',
  terminalCwdPolicy: 'workspace-first',
  emptyPanelAction: 'picker',
  defaultWindowMode: 'embedded',
  rememberPlacement: true,
  alwaysOnTop: false,
  scopeMode: 'global',
  autoHideOnDialog: true,
  quitPolicy: 'ask',
};

let cachedPrefs: FloatingWorkspacePreferences = DEFAULT_PREFS;
let loadedOnce = false;
const prefListeners = new Set<(next: FloatingWorkspacePreferences) => void>();

export function publishFloatingWorkspacePrefs(next: FloatingWorkspacePreferences) {
  cachedPrefs = next;
  for (const listener of prefListeners) listener(next);
}

type ToolWindowVisibility = 'hidden' | 'embedded';
let cachedVisibility: ToolWindowVisibility | undefined;
let visibilitySubscribed = false;
const visibilityListeners = new Set<(next: ToolWindowVisibility) => void>();

function publishVisibility(next: ToolWindowVisibility) {
  cachedVisibility = next;
  for (const listener of visibilityListeners) listener(next);
}

let cachedHostState: ToolWindowState | null = null;
let hostStateSubscribed = false;
const hostStateListeners = new Set<(next: ToolWindowState | null) => void>();

function publishHostState(next: ToolWindowState | null) {
  cachedHostState = next;
  for (const listener of hostStateListeners) listener(next);
}

export function useFloatingWorkspacePrefs(): FloatingWorkspacePreferences {
  const [prefs, setPrefs] = useState<FloatingWorkspacePreferences>(() => cachedPrefs);
  useEffect(() => {
    prefListeners.add(setPrefs);
    const off = window.piApi?.onFloatingWorkspaceChanged?.((next) => {
      if (next) publishFloatingWorkspacePrefs(next);
    });
    if (!loadedOnce && window.piApi?.floatingWorkspaceSettings) {
      loadedOnce = true;
      void window.piApi.floatingWorkspaceSettings().then((next) => {
        if (next) publishFloatingWorkspacePrefs(next);
      }).catch(() => {
        loadedOnce = false;
      });
    }
    return () => {
      prefListeners.delete(setPrefs);
      off?.();
    };
  }, []);
  return prefs;
}

export function useToolWindowVisibility() {
  const [visible, setVisible] = useState(() => cachedVisibility);
  const toast = useSettingsToast();
  useEffect(() => {
    visibilityListeners.add(setVisible);
    if (cachedVisibility !== undefined) setVisible(cachedVisibility);
    if (!visibilitySubscribed) {
      visibilitySubscribed = true;
      let received = false;
      window.piApi.onToolWindowVisibility((value, overlayVisible) => {
        received = true;
        publishVisibility(value && overlayVisible ? 'embedded' : 'hidden');
      });
      void window.piApi.toolWindowVisible()
        .then((value) => {
          if (!received) publishVisibility(value ? 'embedded' : 'hidden');
        })
        .catch((error) => {
          if (received) return;
          publishVisibility('hidden');
          toast(errorText(error), 'error');
        });
    }
    return () => {
      visibilityListeners.delete(setVisible);
    };
  }, [toast]);
  return visible;
}

export function useToolWindowHostState(): ToolWindowState | null {
  const [state, setState] = useState<ToolWindowState | null>(() => cachedHostState);
  useEffect(() => {
    hostStateListeners.add(setState);
    if (cachedHostState) setState(cachedHostState);
    if (!hostStateSubscribed && window.piApi?.onToolWindowState && window.piApi?.toolWindowState) {
      hostStateSubscribed = true;
      let received = false;
      window.piApi.onToolWindowState((next) => {
        received = true;
        publishHostState(next);
      });
      void window.piApi.toolWindowState()
        .then((next) => {
          if (!received && next) publishHostState(next);
        })
        .catch(() => {
          hostStateSubscribed = false;
        });
    }
    return () => {
      hostStateListeners.delete(setState);
    };
  }, []);
  return state;
}
