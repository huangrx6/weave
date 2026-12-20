import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

export type PanelEntry = {
  id: string;
  label: string;
  title: string;
  icon?: LucideIcon;
  closeDisabled?: boolean;
  canClose?: () => boolean | Promise<boolean>;
  commitClose?: () => void;
  dismiss?: () => void;
};

type OutletLayout = { source: string; railOpen: boolean };

type Dock = {
  open: boolean;
  setOpen: (next: boolean | ((prev: boolean) => boolean)) => void;
  toggleOpen: () => void;
  fullscreen: boolean;
  setFullscreen: (next: boolean | ((prev: boolean) => boolean)) => void;
  showSource: boolean;
  setShowSource: (next: boolean) => void;
  activeTabId: string | null;
  activateTab: (tabId: string | null, options?: { open?: boolean }) => void;
  sourceActions: HTMLElement | null;
  setSourceActions: (target: HTMLElement | null) => void;
  layout: OutletLayout;
  setLayout: (layout: OutletLayout) => void;
  host: HTMLElement | null;
  setHost: (host: HTMLElement | null) => void;
  bodyHost: HTMLElement | null;
  setBodyHost: (host: HTMLElement | null) => void;
  entries: PanelEntry[];
  register: (entry: PanelEntry) => () => void;
  update: (id: string, patch: Partial<Pick<PanelEntry, 'title' | 'icon' | 'closeDisabled'>>) => void;
  activate: (entry: PanelEntry) => void;
  closeEntry: (id: string) => void;
};

const Context = createContext<Dock | null>(null);

/**
 * Unified right workbench dock: holds multiple open tabs simultaneously (both
 * React SideDrawer panels and embedded Tool tabs). Distinct panel types coexist
 * as separate tabs; opening a panel with the same `label` reuses that slot.
 */
export function PanelProvider({ children }: { children: ReactNode }) {
  const [open, setOpenState] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [sourceActions, setSourceActions] = useState<HTMLElement | null>(null);
  const [layout, setLayout] = useState<OutletLayout>({ source: '工作区', railOpen: false });
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [bodyHost, setBodyHost] = useState<HTMLElement | null>(null);
  const [entries, setEntries] = useState<PanelEntry[]>([]);
  const entriesRef = useRef<PanelEntry[]>([]);
  const activeTabRef = useRef<string | null>(null);
  activeTabRef.current = activeTabId;

  const setOpen = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setOpenState(prev => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      if (!resolved) {
        setShowSource(false);
        setFullscreen(false);
      }
      return resolved;
    });
  }, []);

  const toggleOpen = useCallback(() => {
    setOpenState(prev => {
      const next = !prev;
      if (!next) {
        setShowSource(false);
        setFullscreen(false);
      } else if (!activeTabRef.current) {
        const lastEntry = entriesRef.current.at(-1);
        setActiveTabId(lastEntry?.id ?? null);
      }
      return next;
    });
  }, []);

  const activateTab = useCallback((tabId: string | null, options?: { open?: boolean }) => {
    setActiveTabId(tabId);
    setShowSource(false);
    if (options?.open !== false) setOpenState(true);
  }, []);

  const activate = useCallback((entry: PanelEntry) => {
    setActiveTabId(entry.id);
    setShowSource(false);
    setOpenState(true);
  }, []);

  const register = useCallback((entry: PanelEntry) => {
    let disposed = false;
    const previous = entriesRef.current.find(item => item.id !== entry.id && item.label === entry.label);
    const install = (accepted: boolean) => {
      if (disposed) return;
      const occupant = entriesRef.current.find(item => item.label === entry.label);
      if (!accepted || (occupant && occupant.id !== previous?.id && occupant.id !== entry.id)) {
        entry.commitClose?.();
        return;
      }
      const nextList = occupant
        ? entriesRef.current.map(item => item.id === occupant.id ? entry : item)
        : [...entriesRef.current, entry];
      entriesRef.current = nextList;
      setEntries(nextList);
      setActiveTabId(entry.id);
      setShowSource(false);
      setOpenState(true);
      if (occupant && previous) previous.commitClose?.();
    };
    // Keep the original tab and its form mounted until replacement is approved.
    if (previous) void canLeavePanels([previous]).then(install, () => install(false));
    else install(true);
    return () => {
      disposed = true;
      if (!entriesRef.current.some(item => item.id === entry.id)) return;
      const remaining = entriesRef.current.filter(item => item.id !== entry.id);
      entriesRef.current = remaining;
      setEntries(remaining);
      if (activeTabRef.current === entry.id) {
        const fallback = remaining.at(-1);
        setActiveTabId(fallback ? fallback.id : null);
      }
    };
  }, []);

  const update = useCallback((id: string, patch: Partial<Pick<PanelEntry, 'title' | 'icon' | 'closeDisabled'>>) => {
    const current = entriesRef.current.find(item => item.id === id);
    if (!current) return;
    if (
      (patch.title === undefined || patch.title === current.title)
      && (patch.icon === undefined || patch.icon === current.icon)
      && (patch.closeDisabled === undefined || patch.closeDisabled === current.closeDisabled)
    ) {
      return;
    }
    const nextList = entriesRef.current.map(item => (item.id === id ? { ...item, ...patch } : item));
    entriesRef.current = nextList;
    setEntries(nextList);
  }, []);

  const closeEntry = useCallback((id: string) => {
    const target = entriesRef.current.find(item => item.id === id);
    if (!target?.closeDisabled) target?.dismiss?.();
  }, []);

  return (
    <Context.Provider
      value={{
        open,
        setOpen,
        toggleOpen,
        fullscreen,
        setFullscreen,
        showSource,
        setShowSource,
        activeTabId,
        activateTab,
        layout,
        setLayout,
        sourceActions,
        setSourceActions,
        host,
        setHost,
        bodyHost,
        setBodyHost,
        entries,
        register,
        update,
        activate,
        closeEntry,
      }}
    >
      {children}
    </Context.Provider>
  );
}

export function PanelOutlet({ source, railOpen, children }: OutletLayout & { children?: ReactNode }) {
  const dock = useContext(Context);
  // Some inspectors mount outside the shell. Publish both values before paint.
  const setLayout = dock?.setLayout;
  useLayoutEffect(() => { setLayout?.({ source, railOpen }); }, [source, railOpen, setLayout]);
  return <div className="studio-panel-outlet" ref={dock?.setHost}>{children}</div>;
}

export function usePanelDock() {
  return useContext(Context);
}

export function usePanelNavigation() {
  const dock = useContext(Context);
  const activeEntry = dock?.open ? dock.entries.find(entry => entry.id === dock.activeTabId) : undefined;
  const activate = useCallback((label: string) => {
    const item = dock?.entries.find(entry => entry.label === label);
    if (item) dock?.activate(item);
  }, [dock]);
  return {
    open: Boolean(dock?.open),
    setOpen: dock?.setOpen,
    toggleOpen: dock?.toggleOpen,
    fullscreen: Boolean(dock?.fullscreen),
    activeTabId: dock?.activeTabId ?? null,
    activateTab: dock?.activateTab,
    sourceActions: dock?.sourceActions,
    activeLabel: activeEntry?.label,
    entries: dock?.entries ?? [],
    dismissActive: activeEntry?.dismiss,
    activate,
  };
}

export async function canLeavePanels(entries: readonly PanelEntry[]) {
  for (const entry of entries) {
    if (entry.closeDisabled || (entry.canClose && !await entry.canClose())) return false;
  }
  return true;
}

export function usePanelEntry(
  label: string,
  enabled = true,
  itemKey?: string,
  onDismiss?: PanelEntry['dismiss'],
  meta?: Pick<PanelEntry, 'canClose' | 'commitClose'> & { title?: string; icon?: LucideIcon; closeDisabled?: boolean },
) {
  const id = useId();
  const dock = useContext(Context);
  const register = dock?.register;
  const update = dock?.update;
  const metaRef = useRef(meta);
  metaRef.current = meta;
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  const title = meta?.title ?? label;
  const icon = meta?.icon;
  const closeDisabled = meta?.closeDisabled;

  useLayoutEffect(() => {
    if (!enabled) return;
    return register?.({
      id,
      label,
      title,
      icon,
      closeDisabled,
      canClose: () => !metaRef.current?.closeDisabled && (metaRef.current?.canClose?.() ?? true),
      commitClose: () => metaRef.current?.commitClose?.(),
      dismiss: () => dismissRef.current?.(),
    });
  // Keep registration stable across title/icon/closeDisabled updates.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, label, enabled, register]);

  useLayoutEffect(() => {
    if (!enabled) return;
    update?.(id, { title, icon, closeDisabled });
  }, [enabled, id, title, icon, closeDisabled, update]);

  const current = dock?.entries.find(item => item.id === id);
  const active = !dock || (enabled && dock.open && dock.activeTabId === id);
  const previousKey = useRef(itemKey);
  const activateEntry = dock?.activate;
  useLayoutEffect(() => {
    if (enabled && current && previousKey.current !== itemKey) activateEntry?.(current);
    previousKey.current = itemKey;
  }, [itemKey, enabled, current, activateEntry]);

  return {
    id,
    active,
    docked: Boolean(dock),
    open: Boolean(dock?.open),
    fullscreen: Boolean(dock?.fullscreen),
    showSource: Boolean(dock?.showSource),
    source: dock?.layout.source,
    railOpen: dock?.layout.railOpen,
    setSourceActions: dock?.setSourceActions,
    host: dock?.host,
    bodyHost: dock?.bodyHost,
    activate: () => current && dock?.activate(current),
  };
}
