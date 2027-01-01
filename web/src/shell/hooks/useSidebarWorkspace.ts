import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PiWorkspace } from '../layout/app-types';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { sidebarProjectKey } from '../sidebar/sidebar-projects';
import { filterSidebarWorkspaces } from '../sidebar/sidebar-filter';
import {
  STORED_UI_KEYS,
  loadStoredSessionOrder,
  loadStoredWorkspaceOrder,
} from '../../shared/lib/stored-ui-state';

type SidebarWorkspaceDependencies = {
  workspaces: PiWorkspace[];
  workspace: string;
};

/** Writes UI state; private-mode storage failures are intentionally ignored. */
function writeStored(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
}

export function useSidebarWorkspace({
  workspaces,
  workspace,
}: SidebarWorkspaceDependencies) {
  const showToast = useSettingsToast();
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [expandedReady, setExpandedReady] = useState(false);
  const expandedHydrated = useRef(false);

  const restoreExpanded = useCallback((keys: string[]) => {
    if (expandedHydrated.current) return;
    expandedHydrated.current = true;
    setExpanded(current => new Set([...keys, ...current]));
    setExpandedReady(true);
  }, []);
  const [workspaceOrder, setWorkspaceOrder] = useState<string[]>(loadStoredWorkspaceOrder);
  const [sessionOrder, setSessionOrder] = useState<Record<string, string[]>>(loadStoredSessionOrder);
  const knownWorkspaces = useRef(workspaces);
  knownWorkspaces.current = workspaces;
  const pendingReveal = useRef('');
  const workspaceOrderRef = useRef(workspaceOrder);
  const sessionOrderRef = useRef(sessionOrder);

  useEffect(() => {
    workspaceOrderRef.current = workspaceOrder;
    writeStored(STORED_UI_KEYS.workspaceOrder, workspaceOrder);
  }, [workspaceOrder]);

  useEffect(() => {
    sessionOrderRef.current = sessionOrder;
    writeStored(STORED_UI_KEYS.sessionOrder, sessionOrder);
  }, [sessionOrder]);

  useEffect(() => {
    if (expandedReady) void window.piApi.saveExpandedProjects([...expanded]).catch(() => showToast('项目展开状态保存失败', 'error'));
  }, [expandedReady, expanded, showToast]);

  const activeWorkspace = useMemo(
    () => workspaces.find((item) => item.cwd === workspace),
    [workspaces, workspace],
  );
  const visibleWorkspaces = useMemo(() => filterSidebarWorkspaces(workspaces, '', 'all'), [workspaces]);

  const expandWorkspace = useCallback((cwd: string) => {
    const item = knownWorkspaces.current.find(entry => entry.cwd === cwd);
    pendingReveal.current = item ? '' : cwd;
    const project = item?.worktree && sidebarProjectKey(item.worktree.projectRoot);
    setExpanded(current => {
      if (current.has(cwd) && (!project || current.has(project))) return current;
      const next = new Set(current);
      next.add(cwd);
      if (project) next.add(project);
      return next;
    });
  }, []);

  useEffect(() => {
    const cwd = pendingReveal.current;
    if (cwd && workspaces.some(item => item.cwd === cwd)) expandWorkspace(cwd);
  }, [workspaces, expandWorkspace]);

  return {
    restoreExpanded,
    setWorkspaceOrder,
    setSessionOrder,
    workspaceOrderRef,
    sessionOrderRef,
    activeWorkspace,
    visibleWorkspaces,
    expandWorkspace,
  };
}
