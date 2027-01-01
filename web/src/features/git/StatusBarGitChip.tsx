import { readPopoverSpacing } from '../../shared/ui/spacing';
import { Suspense, lazy, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  FileDiff,
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpFromLine,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudDownload,
  Copy,
  Folder,
  FolderGit2,
  FolderOpen,
  GitBranchPlus,
  GitMerge,
  GitPullRequest,
  History,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Trash2,
  X,
} from 'lucide-react';
import { BranchIcon } from '../../shared/ui/studio-icons';
import type {
  GitBranchRef,
  GitBranches,
  GitCheckout,
  GitCheckoutAction,
  GitWorkspacePage,
  GitCommit,
  GitWorkspaceStatus,
} from '../../types/git-types';
import { ActionMenu, type ActionMenuBounds, type MenuAction } from '../../shared/ui/ActionMenu';
import {
  computeAnchoredPopoverPlacement,
  PopoverSurface,
  resolveContentCanvasBounds,
} from '../../shared/ui/PopoverSurface';
import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { TabIndicator } from '../../shared/ui/TabIndicator';
import { isComposingKey, menuFocusIndex } from '../../shared/lib/keyboard-navigation';
import { errorText } from '../../shared/lib/error-text';
import { useToast } from '../../shared/ui/Toast';
import { useStatusBarPopover } from '../../shared/ui/useStatusBarPopover';
import { GitRepositoryPicker } from './GitRepositoryPicker';
import { worktreeAvailability, worktreeName } from './worktree-label';
import { StatusBarGitHistory } from './StatusBarGitHistory';
import { splitBranchDirectory } from './git-branch-directory';
import { branchNameProblem } from './git-names';
import { gitChangedEvent, type useWorkspaceRepositories } from './useWorkspaceRepositories';
import './styles/statusbar-git-chip.css';

const gitViews = [
  { id: 'branches', label: '分支' },
  { id: 'history', label: '提交历史' },
] as const;
type GitView = typeof gitViews[number]['id'];

const WorktreesDialog = lazy(() => import('./WorktreesDialog'));
const GitCommitDiffDialog = lazy(() => import('./GitCommitDiffDialog'));

type StatusBarGitChipProps = {
  cwd: string;
  status: GitWorkspaceStatus;
  repositories: ReturnType<typeof useWorkspaceRepositories>;
  onRefresh: () => void | Promise<unknown>;
  onOpenWorktree: (cwd: string) => void | Promise<void>;
  onOpenWorkspace: (page: GitWorkspacePage) => void;
  onOpenGitSettings: () => void;
  topLayer?: boolean;
};

type InlinePrompt =
  | { kind: 'create'; startPoint?: string; label: string; value: string }
  | { kind: 'rename'; oldName: string; value: string }
  | { kind: 'delete'; name: string; force: boolean }
  | { kind: 'merge'; name: string; remoteBranch: boolean }
  | { kind: 'rebase'; name: string; remoteBranch: boolean }
  | { kind: 'stash'; value: string };

type BranchMenuState = {
  branch: GitBranchRef;
  anchor: HTMLButtonElement;
  x: number;
  y: number;
  align: 'start' | 'end';
  bounds: ActionMenuBounds;
};

function BranchName({ name, query }: { name: string; query: string }) {
  const match = query ? name.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (match >= 0) {
    const end = match + query.length;
    return <span className="statusbar-git-row-name">
      {match > 0 && <span className="git-name-start">{name.slice(0, match)}</span>}
      <mark>{name.slice(match, end)}</mark>
      {end < name.length && <span className="git-name-end">{name.slice(end)}</span>}
    </span>;
  }
  // Preserve the distinguishing suffix of similarly named branches, including
  // backup hashes. Split on code points so an emoji never becomes two glyphs.
  const prefix = name.slice(0, name.lastIndexOf('/') + 1);
  const rest = name.slice(prefix.length);
  const tail = Array.from(name).length > 24 ? Array.from(rest).slice(-10).join('') : '';
  return <span className="statusbar-git-row-name">
    <span className="git-name-start">{prefix && <span className="git-name-prefix">{prefix}</span>}{rest.slice(0, rest.length - tail.length)}</span>
    {tail && <span className="git-name-tail">{tail}</span>}
  </span>;
}

function BranchFolderContent({ id, open, children }: {
  id: string;
  open: boolean;
  children: () => React.ReactNode;
}) {
  // Keep the outer box at zero height between visits. Only mount the rows
  // while open or fading out, and make exiting rows inert immediately.
  const { surface, rendered } = useStatusBarPopover(open ? true : undefined);
  return (
    <div id={id} ref={rendered ? surface : null} className="statusbar-git-folder-content">
      {rendered && <div className="statusbar-git-folder-branches">{children()}</div>}
    </div>
  );
}

export function StatusBarGitChip({
  cwd,
  status,
  repositories,
  onRefresh,
  onOpenWorktree,
  onOpenGitSettings,
  onOpenWorkspace,
  topLayer = false,
}: StatusBarGitChipProps) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<GitView>('branches');
  const [historyBranchFilter, setHistoryBranchFilter] = useState<string>('__current__');
  const [selectedCommitHash, setSelectedCommitHash] = useState('');
  const [historyRefreshSeq, setHistoryRefreshSeq] = useState(0);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [commitDiff, setCommitDiff] = useState<{ commit: GitCommit; filePath?: string } | null>(null);
  const [worktreesOpen, setWorktreesOpen] = useState(false);
  const [branchesData, setBranchesData] = useState<GitBranches | null>(null);
  const [loadingBranches, setLoadingBranches] = useState(false);
  const [busyAction, setBusyAction] = useState('');
  const [query, setQuery] = useState('');
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set());
  const [collapsed, setCollapsed] = useState({ local: false, remote: false });
  const [showChanges, setShowChanges] = useState(false);
  const [prompt, setPrompt] = useState<InlinePrompt | null>(null);
  const [branchMenu, setBranchMenu] = useState<BranchMenuState | null>(null);
  const [placement, setPlacement] = useState<{
    below: boolean;
    maxHeight: number;
    left?: number;
    bottom?: number;
    top?: number;
  }>({ below: false, maxHeight: 500 });

  const hostRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const branchListRef = useRef<HTMLDivElement>(null);
  const branchMenuRef = useRef<BranchMenuState | null>(null);
  branchMenuRef.current = branchMenu;
  const promptRef = useRef<InlinePrompt | null>(null);
  promptRef.current = prompt;
  const selectedCommitHashRef = useRef('');
  selectedCommitHashRef.current = selectedCommitHash;
  const diffOpener = useRef<HTMLButtonElement | null>(null);

  const panelId = useId();

  const repoId = repositories.selected?.id || '.';
  const currentBranch = status.branch || (open ? branchesData?.branch : '') || '';
  const branchLabel = currentBranch || (status.commit ? status.commit.slice(0, 7) : 'HEAD');
  const dirtyCount = status.dirty?.total ?? 0;
  const ahead = status.upstream?.ahead ?? 0;
  const behind = status.upstream?.behind ?? 0;
  const worktreeCount = status.worktrees?.length ?? 0;

  const loadBranches = useCallback(async () => {
    if (!cwd || !window.piApi?.gitBranches) return;
    setLoadingBranches(true);
    try {
      const next = await window.piApi.gitBranches(cwd, repoId);
      setBranchesData(next);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setLoadingBranches(false);
    }
  }, [cwd, repoId, toast]);

  useEffect(() => {
    setBranchesData(null);
    diffOpener.current = null;
    setCollapsed({ local: false, remote: false });
    setShowChanges(false);
    setSelectedCommitHash('');
    setHistoryBranchFilter('__current__');
    setCommitDiff(null);
  }, [cwd, repoId]);

  useEffect(() => {
    if (!open) {
      setBranchMenu(null);
      setPrompt(null);
      if (!diffOpener.current) setSelectedCommitHash('');
      return;
    }
    setQuery('');
    setExpandedFolders(new Set());
    setPrompt(null);
    setBranchMenu(null);
    void loadBranches();
    if (activeTab === 'history' && !diffOpener.current) {
      setHistoryRefreshSeq((n) => n + 1);
    }
  }, [open, loadBranches]);

  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      if (!triggerRef.current) return;
      if (topLayer) {
        const rect = triggerRef.current.getBoundingClientRect();
        const { gap, inset } = readPopoverSpacing();
        const panelWidth = panelRef.current?.offsetWidth || 396;
        const left = Math.max(inset, Math.min(rect.left, window.innerWidth - panelWidth - inset));
        const above = Math.max(180, Math.floor(rect.top - gap - inset));
        const below = Math.max(180, Math.floor(window.innerHeight - rect.bottom - gap - inset));
        const useBelow = above < 280 && below > above;
        setPlacement({
          below: useBelow,
          maxHeight: Math.min(520, useBelow ? below : above),
          left,
          top: useBelow ? Math.round(rect.bottom + gap) : undefined,
          bottom: useBelow ? undefined : Math.round(window.innerHeight - rect.top + gap),
        });
        return;
      }
      setPlacement(computeAnchoredPopoverPlacement(triggerRef.current, {
        prefer: 'above',
        maxHeight: 520,
        minPreferredHeight: 280,
      }));
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, topLayer]);

  useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => {
      const file = diffOpener.current;
      diffOpener.current = null;
      if (file?.isConnected) file.focus({ preventScroll: true });
      else searchRef.current?.focus({ preventScroll: true });
    });
    const onOutside = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (hostRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      if (target?.closest?.('.git-action-menu, .action-menu, .detail-overlay')) return;
      setBranchMenu(null);
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isComposingKey(event)) {
        if (branchMenuRef.current || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        if (promptRef.current) {
          setPrompt(null);
          searchRef.current?.focus({ preventScroll: true });
          return;
        }
        if (searchRef.current?.value) {
          clearSearch();
          return;
        }
        if (selectedCommitHashRef.current) {
          setSelectedCommitHash('');
          return;
        }
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener('pointerdown', onOutside);
    document.addEventListener('keydown', onKey);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener('pointerdown', onOutside);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const { localBranches, remoteBranches } = useMemo(() => {
    const raw = branchesData?.branches ?? [];
    const needle = query.trim().toLowerCase();
    const matches = needle
      ? raw.filter((item) => item.name.toLowerCase().includes(needle))
      : raw;
    const rank = (name: string) => {
      if (needle && name.toLowerCase() === needle) return -1;
      if (name === currentBranch) return 0;
      return name === 'main' || name === 'master' ? 1 : 2;
    };
    const local = matches
      .filter((item) => !item.remote)
      .sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
    const remote = matches
      .filter((item) => item.remote)
      .sort((a, b) => a.name.localeCompare(b.name));
    return { localBranches: local, remoteBranches: remote };
  }, [branchesData, query, currentBranch]);

  const runCheckoutAction = useCallback(async (
    payload: GitCheckoutAction,
    options: { closeOnSuccess?: boolean; successText?: string; labelKey?: string } = {},
  ) => {
    if (!branchesData || busyAction) return false;
    setBusyAction(options.labelKey || payload.kind);
    setBranchMenu(null);
    try {
      await window.piApi.gitCheckout(cwd, {
        ...payload,
        repository: repoId,
        head: branchesData.head,
        branch: branchesData.branch,
      } as GitCheckout);
      window.dispatchEvent(new CustomEvent(gitChangedEvent, { detail: { cwd, repository: repoId } }));
      await onRefresh();
      if (options.closeOnSuccess) {
        setBranchesData(null);
        setOpen(false);
      } else {
        await loadBranches();
      }
      if (options.successText) {
        toast.success(options.successText);
      }
      return true;
    } catch (cause) {
      toast.error(errorText(cause));
      return false;
    } finally {
      setBusyAction('');
    }
  }, [branchesData, busyAction, cwd, repoId, onRefresh, loadBranches, toast]);

  const handleOpenWorktreePath = useCallback(async (targetPath: string) => {
    if (!targetPath || busyAction) return;
    setBusyAction(targetPath);
    setBranchMenu(null);
    try {
      const opened = await window.piApi.gitWorktree(cwd, {
        repository: repoId,
        kind: 'open',
        path: targetPath,
      });
      setOpen(false);
      await onOpenWorktree(opened);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }, [busyAction, cwd, repoId, onOpenWorktree, toast]);

  const openBranchSubmenu = (branch: GitBranchRef, event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget;
    const rect = target.getBoundingClientRect();
    const bounds = resolveContentCanvasBounds(target);
    const panelRect = panelRef.current?.getBoundingClientRect() ?? rect;
    const menuWidth = 240;
    if (event.type === 'contextmenu') {
      const openLeft = event.clientX + menuWidth > bounds.right && event.clientX - menuWidth >= bounds.left;
      setBranchMenu({ branch, anchor: target, x: event.clientX, y: event.clientY, align: openLeft ? 'end' : 'start', bounds });
      return;
    }
    const { menuGap: gap } = readPopoverSpacing();
    if (panelRect.right + gap + menuWidth <= bounds.right) {
      setBranchMenu({ branch, anchor: target, x: panelRect.right + gap, y: rect.top, align: 'start', bounds });
    } else if (panelRect.left - gap - menuWidth >= bounds.left) {
      setBranchMenu({ branch, anchor: target, x: panelRect.left - gap, y: rect.top, align: 'end', bounds });
    } else {
      setBranchMenu({ branch, anchor: target, x: rect.right, y: rect.top, align: 'end', bounds });
    }
  };

  const openWorkspace = (page: GitWorkspacePage) => {
    setBranchMenu(null);
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
    onOpenWorkspace(page);
  };

  const buildBranchMenuItems = (branch: GitBranchRef): MenuAction[] => {
    const isCurrent = !branch.remote && branch.name === currentBranch;
    const occupied = Boolean(branch.worktree) && !isCurrent;
    const startPoint = branch.remote ? `refs/remotes/${branch.name}` : branch.name;
    const busy = Boolean(busyAction);
    const items: MenuAction[] = [];

    if (!isCurrent) {
      if (occupied && branch.worktree) {
        items.push({
          label: '打开所在工作树',
          icon: FolderGit2,
          description: worktreeName(branch.worktree, status.worktree.mainPath),
          disabled: busy,
          run: () => {
            void handleOpenWorktreePath(branch.worktree);
          },
        });
      }
      items.push({
        label: branch.remote ? '检出为本地分支' : '切换到此分支',
        icon: BranchIcon,
        ...(occupied ? { description: '该分支已在其他工作树检出' } : {}),
        disabled: busy || occupied,
        run: () => {
          void runCheckoutAction(
            { kind: 'switch', name: branch.name, remoteBranch: branch.remote },
            { closeOnSuccess: true, successText: `已切换到分支 ${branch.name}`, labelKey: branch.name },
          );
        },
      });
      if (dirtyCount > 0 && !occupied) {
        items.push({
          label: '携带更改切换',
          icon: Archive,
          description: '先贮藏，切换后再恢复更改',
          disabled: busy,
          run: () => {
            void runCheckoutAction(
              { kind: 'smartSwitch', name: branch.name, remoteBranch: branch.remote },
              { closeOnSuccess: true, successText: `已携带更改切换到 ${branch.name}`, labelKey: branch.name },
            );
          },
        });
      }
    } else {
      items.push(
        {
          label: '拉取当前分支',
          icon: ArrowDownToLine,
          disabled: busy,
          run: () => { openWorkspace('pull'); },
        },
        {
          label: '推送当前分支',
          icon: ArrowUpFromLine,
          disabled: busy,
          run: () => { openWorkspace('push'); },
        },
      );
    }

    items.push({
      label: '查看提交历史',
      icon: History,
      dividerBefore: true,
      run: () => {
        setBranchMenu(null);
        setPrompt(null);
        setSelectedCommitHash('');
        setHistoryBranchFilter(branch.name);
        setActiveTab('history');
      },
    });

    items.push({
      label: '基于此分支新建…',
      icon: GitBranchPlus,
      disabled: busy,
      run: () => {
        setBranchMenu(null);
        setPrompt({ kind: 'create', startPoint, label: `基于 ${branch.name} 新建分支`, value: '' });
      },
    });

    if (!isCurrent && currentBranch) {
      items.push(
        {
          label: '合并到当前分支…',
          icon: GitMerge,
          dividerBefore: true,
          disabled: busy,
          run: () => setPrompt({ kind: 'merge', name: branch.name, remoteBranch: branch.remote }),
        },
        {
          label: '将当前分支变基到此处…',
          icon: GitPullRequest,
          disabled: busy,
          run: () => setPrompt({ kind: 'rebase', name: branch.name, remoteBranch: branch.remote }),
        },
      );
    }

    if (!branch.remote) {
      items.push({
        label: '重命名分支…',
        icon: Pencil,
        dividerBefore: true,
        disabled: busy || occupied,
        run: () => {
          setBranchMenu(null);
          setPrompt({ kind: 'rename', oldName: branch.name, value: branch.name });
        },
      });
      if (!isCurrent) {
        items.push({
          label: '删除分支…',
          icon: Trash2,
          destructive: true,
          disabled: busy || occupied,
          run: () => {
            setBranchMenu(null);
            setPrompt({ kind: 'delete', name: branch.name, force: false });
          },
        });
      }
    }

    items.push({
      label: '复制分支名',
      icon: Copy,
      dividerBefore: true,
      run: async () => {
        setBranchMenu(null);
        try {
          await navigator.clipboard.writeText(branch.name);
          toast.success(`已复制 ${branch.name}`);
        } catch {
          toast.error('无法复制分支名');
        }
      },
    });

    return items;
  };

  const branchDraft = prompt?.kind === 'create' || prompt?.kind === 'rename' ? prompt.value.trim() : '';
  const unchanged = prompt?.kind === 'rename' && branchDraft === prompt.oldName;
  const nameError = unchanged ? '' : branchNameProblem(branchDraft, branchesData?.branches ?? []);
  const invalidDraft = (prompt?.kind === 'create' || prompt?.kind === 'rename') && (!branchDraft || unchanged || !!nameError);
  const cancelPrompt = () => {
    setPrompt(null);
    searchRef.current?.focus({ preventScroll: true });
  };
  const submitPrompt = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!prompt || busyAction || invalidDraft) return;
    if (prompt.kind === 'merge' || prompt.kind === 'rebase') {
      const ok = await runCheckoutAction(prompt, {
        successText: prompt.kind === 'merge' ? `已将 ${prompt.name} 合并到 ${currentBranch}` : `已将 ${currentBranch} 变基到 ${prompt.name}`,
      });
      if (ok) cancelPrompt();
      else {
        const state = await window.piApi.gitWorkspaceRead(cwd, { kind: 'state', repository: repoId }).catch(() => null);
        if (state?.files.some(file => file.conflict)) {
          cancelPrompt();
          openWorkspace('changes');
          void onRefresh();
        }
      }
      return;
    }
    if (prompt.kind === 'create') {
      const name = branchDraft;
      const ok = await runCheckoutAction(
        { kind: 'create', name, startPoint: prompt.startPoint },
        { closeOnSuccess: true, successText: `已新建并切换到分支 ${name}` },
      );
      if (ok) setPrompt(null);
      return;
    }
    if (prompt.kind === 'rename') {
      const newName = branchDraft;
      const ok = await runCheckoutAction(
        { kind: 'branchRename', oldName: prompt.oldName, newName },
        { successText: `已重命名为 ${newName}` },
      );
      if (ok) cancelPrompt();
      return;
    }
    if (prompt.kind === 'delete') {
      const ok = await runCheckoutAction(
        { kind: 'branchDelete', name: prompt.name, force: prompt.force },
        { successText: `已删除分支 ${prompt.name}` },
      );
      if (ok) cancelPrompt();
      return;
    }
    if (prompt.kind === 'stash') {
      const ok = await runCheckoutAction(
        { kind: 'stashPush', message: prompt.value.trim() || undefined },
        { successText: '已贮藏更改' },
      );
      if (ok) cancelPrompt();
    }
  };

  const trimmedQuery = query.trim();
  function clearSearch() {
    setQuery('');
    branchListRef.current?.scrollTo(0, 0);
    searchRef.current?.focus({ preventScroll: true });
  }
  const canQuickCreateFromQuery = Boolean(
    !prompt
    && trimmedQuery
    && branchesData
    && !localBranches.length && !remoteBranches.length,
  );

  const emptyRepository = !status.commit && !branchesData?.branches.length;
  const panelSize = emptyRepository ? 'empty' : branchesData && branchesData.branches.length <= 4 ? 'compact' : 'regular';
  const scopeLabel = status.worktree?.isWorktree ? '工作树' : '项目主目录';
  const tooltipParts = [
    `${scopeLabel} · 当前分支：${branchLabel}`,
    status.worktree?.path || cwd,
    status.statusReadFailed ? '未能读取工作区状态' : dirtyCount > 0 ? `${dirtyCount} 项未提交改动` : '工作区干净',
    ahead > 0 ? `领先 ${ahead}` : '',
    behind > 0 ? `落后 ${behind}` : '',
    worktreeCount > 1 ? `${worktreeCount} 个工作树` : '',
  ].filter(Boolean);

  const selectView = (view: GitView) => {
    if (view === activeTab) return;
    setBranchMenu(null);
    setPrompt(null);
    setSelectedCommitHash('');
    setActiveTab(view);
  };

  const navigateViews = (event: React.KeyboardEvent) => {
    if (isComposingKey(event.nativeEvent) || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 'branches' : event.key === 'End' ? 'history'
      : activeTab === 'branches' ? 'history' : 'branches';
    selectView(next);
    document.getElementById(`${panelId}-${next}`)?.focus();
  };

  const navigateBranches = (event: React.KeyboardEvent) => {
    if (isComposingKey(event.nativeEvent) || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const fromSearch = event.target === searchRef.current;
    if (fromSearch && event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Enter') return;
    const rows = Array.from(branchListRef.current?.querySelectorAll<HTMLButtonElement>('.statusbar-git-row:enabled:not([inert] *)') ?? []);
    if (fromSearch && event.key === 'Enter') {
      event.preventDefault();
      rows[0]?.focus();
      rows[0]?.click();
      return;
    }
    const current = rows.indexOf(event.target as HTMLButtonElement);
    if (!fromSearch && current < 0) return;
    if (!fromSearch && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
      const row = rows[current];
      const folder = row.classList.contains('statusbar-git-folder-toggle');
      const expanded = row.getAttribute('aria-expanded') === 'true';
      const right = event.key === 'ArrowRight';
      if (right && !folder) return;
      event.preventDefault();
      if (folder && expanded !== right) row.click();
      else if (right) rows[current + 1]?.focus();
      else row.closest('.statusbar-git-folder-content')?.parentElement
        ?.querySelector<HTMLButtonElement>('.statusbar-git-folder-toggle')?.focus();
      return;
    }
    if (current === 0 && event.key === 'ArrowUp') {
      event.preventDefault();
      searchRef.current?.focus();
      return;
    }
    const index = menuFocusIndex(event.key, current, rows.length);
    if (index === null) return;
    event.preventDefault();
    rows[index].focus();
  };

  const renderBranch = (branch: GitBranchRef, prefix: string) => {
    const isCurrent = !branch.remote && branch.name === currentBranch;
    const occupied = Boolean(branch.worktree) && !isCurrent;
    const isSwitching = busyAction === branch.name;
    const tree = occupied ? status.worktrees.find((item) => item.path === branch.worktree) : undefined;
    const owner = occupied ? worktreeName(branch.worktree, status.worktree.mainPath) : '';
    const occupancy = tree && tree.unavailable ? worktreeAvailability(tree) : '工作树';
    const isMenuTarget = branchMenu?.branch.name === branch.name && branchMenu.branch.remote === branch.remote;
    const upstream = isCurrent && status.upstream ? status.upstream.name
      : branch.upstreamBranch && branch.upstreamRemote ? `${branch.upstreamRemote}/${branch.upstreamBranch}` : '';
    // The branch list omits tracking distances. The workspace status
    // already includes them for HEAD without walking every branch.
    const up = isCurrent ? ahead : branch.ahead;
    const down = isCurrent ? behind : branch.behind;
    const details = [
      occupied && `工作树 · ${branch.worktree}`,
      upstream && `上游 · ${upstream}`,
      branch.gone && '上游已删除',
      !!up && `领先 ${up} 个提交`,
      !!down && `落后 ${down} 个提交`,
    ].filter(Boolean).join('\n');
    return (
      <button
        key={`${branch.remote ? 'remote:' : 'local:'}${branch.name}`}
        type="button"
        role="option"
        aria-label={branch.name}
        aria-description={details || undefined}
        aria-selected={isCurrent}
        aria-current={isCurrent ? 'true' : undefined}
        aria-haspopup="menu"
        aria-expanded={isMenuTarget || undefined}
        className={`statusbar-git-row${isCurrent ? ' is-current' : ''}${isMenuTarget ? ' is-menu-open' : ''}`}
        disabled={Boolean(busyAction)}
        title={details ? `${branch.name}\n${details}` : branch.name}
        onClick={(event) => openBranchSubmenu(branch, event)}
        onContextMenu={(event) => openBranchSubmenu(branch, event)}
      >
        <BranchName name={branch.name.slice(prefix.length)} query={trimmedQuery} />
        {occupied && <span className="statusbar-git-tag" title={owner}>{occupancy}</span>}
        {branch.gone ? <span className="git-tracking is-gone">上游已删除</span>
          : up || down ? (
            <span className="git-tracking">
              {!!up && <><ArrowUp aria-hidden />{up}</>}
              {!!down && <><ArrowDown aria-hidden />{down}</>}
            </span>
          ) : isCurrent && upstream ? <span className="git-tracking">{upstream}</span> : null}
        {isSwitching ? <LoadingIndicator /> : isCurrent
          ? <Check className="statusbar-git-check" aria-hidden="true" />
          : <ChevronRight className="statusbar-git-row-arrow" size={12} aria-hidden="true" />}
      </button>
    );
  };

  const toggleFolder = (id: string) => {
    setExpandedFolders(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const renderBranchSection = (label: string, items: GitBranchRef[], remote: boolean) => {
    if (!items.length) return null;
    const GroupIcon = remote ? Cloud : BranchIcon;
    const group = remote ? 'remote' : 'local';
    const expanded = Boolean(trimmedQuery) || !collapsed[group];
    const groupId = `${panelId}-${group}`;

    function renderLevel(refs: GitBranchRef[], prefix = ''): React.ReactNode {
      const { branches, folders } = trimmedQuery
        ? { branches: refs, folders: [] }
        : splitBranchDirectory(refs, currentBranch, prefix);
      return (
        <>
          {branches.length > 0 && (
            <div role="listbox" aria-label={prefix ? prefix.slice(0, -1) : label}>
              {branches.map(branch => renderBranch(branch, prefix))}
            </div>
          )}
          {folders.map(({ path, children }) => {
            const id = `${groupId}-folder-${path}`;
            const isOpen = expandedFolders.has(id);
            const FolderIcon = isOpen ? FolderOpen : Folder;
            const name = path.slice(0, -1);
            return (
              <div key={path} className="statusbar-git-folder">
                <button type="button" className="statusbar-git-row statusbar-git-folder-toggle"
                  aria-label={name} aria-description={`${children.length} 个分支`} title={name}
                  aria-expanded={isOpen} aria-controls={id} disabled={Boolean(busyAction)}
                  onClick={() => toggleFolder(id)}>
                  <FolderIcon aria-hidden />
                  <span className="statusbar-git-folder-name">{path.slice(prefix.length, -1)}</span>
                  <span className="statusbar-git-folder-count">{children.length}</span>
                  <ChevronRight aria-hidden />
                </button>
                <BranchFolderContent id={id} open={isOpen}>
                  {() => renderLevel(children, path)}
                </BranchFolderContent>
              </div>
            );
          })}
        </>
      );
    }

    return (
      <section className="statusbar-git-group" key={label}>
        <button type="button" className="statusbar-git-group-title"
          aria-expanded={expanded} aria-controls={groupId} disabled={Boolean(trimmedQuery)}
          onClick={() => setCollapsed(prev => ({ ...prev, [group]: !prev[group] }))}>
          <GroupIcon aria-hidden="true" />
          {label}
          <span>{items.length}</span>
          {!trimmedQuery && (expanded ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />)}
        </button>
        <div id={groupId} hidden={!expanded}>
          {expanded && renderLevel(items)}
        </div>
      </section>
    );
  };

  return (
    <div className="statusbar-git" ref={hostRef}>
      <button
        ref={triggerRef}
        type="button"
        className="statusbar-git-trigger"
        aria-label={`Git 分支与工作树，${scopeLabel}，${branchLabel}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={tooltipParts.join(' · ')}
        onClick={() => setOpen((prev) => !prev)}
      >
        {status.worktree?.isWorktree ? (
          <FolderGit2 aria-hidden="true" />
        ) : (
          <BranchIcon aria-hidden="true" />
        )}
        <span className="statusbar-git-branch">{branchLabel}</span>
      </button>

      {/* A docked diff must own Escape. Keep history mounted to retain scroll and the opener. */}
      {(open || commitDiff) && (
        <PopoverSurface
          ref={panelRef}
          topLayer={topLayer && open}
          hidden={!open}
          id={panelId}
          className={`statusbar-git-panel${placement.below ? ' is-below' : ''}${topLayer ? ' is-top-layer' : ''}`}
          data-status-popover={open ? 'open' : undefined}
          data-size={panelSize}
          style={topLayer ? {
            maxHeight: placement.maxHeight,
            left: placement.left,
            top: placement.top,
            bottom: placement.bottom,
          } : { maxHeight: placement.maxHeight }}
          role="dialog"
          aria-label="Git 分支与工作树"
          heading={
            <>
              <div className="statusbar-git-tabs" role="tablist" aria-label="Git 面板视图" onKeyDown={navigateViews}>
                {gitViews.map(({ id, label }) => (
                  <button
                    key={id}
                    id={`${panelId}-${id}`}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === id}
                    aria-controls={`${panelId}-view`}
                    tabIndex={activeTab === id ? 0 : -1}
                    onClick={() => selectView(id)}
                  >
                    {label}
                  </button>
                ))}
                <TabIndicator />
              </div>
              <button
                type="button"
                className="popover-close statusbar-git-refresh"
                aria-label={activeTab === 'history' ? '刷新提交历史' : '刷新分支'}
                title={activeTab === 'history' ? '刷新提交历史' : '刷新分支'}
                disabled={activeTab === 'history' ? loadingHistory : loadingBranches}
                onClick={() => {
                  void onRefresh();
                  if (activeTab === 'history') {
                    setHistoryRefreshSeq((n) => n + 1);
                  } else {
                    void loadBranches();
                  }
                }}
              >
                <RefreshCw size={12} />
              </button>
            </>
          }
          closeLabel="关闭 Git 面板"
          onClose={() => {
            setBranchMenu(null);
            setOpen(false);
            triggerRef.current?.focus({ preventScroll: true });
          }}
        >
          {repositories.repositories.length > 1 && (
            <div className="statusbar-git-repo-row">
              <GitRepositoryPicker label="切换 Git 仓库" />
            </div>
          )}

          <div className="statusbar-git-view" role="tabpanel" id={`${panelId}-view`} aria-labelledby={`${panelId}-${activeTab}`}>
            {activeTab === 'history' ? (
              <StatusBarGitHistory
                cwd={cwd}
                repository={repoId}
                branchFilter={historyBranchFilter}
                refreshSeq={historyRefreshSeq}
                selectedHash={selectedCommitHash}
                onBranchFilterChange={(next) => {
                  setSelectedCommitHash('');
                  setHistoryBranchFilter(next);
                }}
                onSelectHash={setSelectedCommitHash}
                onOpenCommitDiff={(commit, filePath, opener) => {
                  diffOpener.current = opener;
                  setCommitDiff({ commit, filePath });
                  setOpen(false);
                }}
                onLoadingChange={setLoadingHistory}
              />
            ) : (
              <>
                <div className="search-field statusbar-git-search">
                  <Search aria-hidden="true" />
                  <input
                    ref={searchRef}
                    type="search"
                    value={query}
                    placeholder="搜索本地或远程分支"
                    aria-label="筛选分支"
                    onChange={event => {
                      setQuery(event.target.value);
                      branchListRef.current?.scrollTo(0, 0);
                    }}
                    onKeyDown={navigateBranches}
                  />
                  <button type="button" className="window-nav-btn" aria-label="清除分支筛选"
                    title="清除筛选 (Esc)" disabled={!query} onClick={clearSearch}><X aria-hidden /></button>
                </div>
                <div className="statusbar-git-quick-actions" role="toolbar" aria-label="快捷 Git 操作">
                  <button
                    type="button"
                    title="获取远程更新 (Fetch All)"
                    disabled={!branchesData || Boolean(busyAction) || loadingBranches}
                    onClick={() => void runCheckoutAction({ kind: 'fetch' }, { successText: '已获取远程更新' })}
                  >
                    {busyAction === 'fetch' ? <RefreshCw className="spin" aria-hidden="true" /> : <CloudDownload aria-hidden="true" />}
                    <span>获取</span>
                  </button>
                  <button
                    type="button"
                    title={behind > 0 ? `拉取更新（落后 ${behind} 个提交）` : '拉取更新 (Pull)'}
                    disabled={!branchesData || Boolean(busyAction) || loadingBranches || !currentBranch}
                    onClick={() => openWorkspace('pull')}
                  >
                    <ArrowDownToLine size={12} aria-hidden="true" />
                    <span>拉取</span>
                    {behind > 0 && <em className="statusbar-git-quick-badge">{behind}</em>}
                  </button>
                  <button
                    type="button"
                    title={ahead > 0 ? `推送更新（领先 ${ahead} 个提交）` : '推送更新 (Push)'}
                    disabled={!branchesData || Boolean(busyAction) || loadingBranches || !currentBranch}
                    onClick={() => openWorkspace('push')}
                  >
                    <ArrowUpFromLine size={12} aria-hidden="true" />
                    <span>推送</span>
                    {ahead > 0 && <em className="statusbar-git-quick-badge">{ahead}</em>}
                  </button>
                  <button
                    type="button"
                    title="从当前 HEAD 新建分支"
                    className="statusbar-git-new-btn"
                    aria-expanded={prompt?.kind === 'create' && !prompt.startPoint}
                    disabled={!branchesData || Boolean(busyAction) || loadingBranches}
                    onClick={() => setPrompt((prev) => (prev?.kind === 'create' && !prev.startPoint
                      ? null
                      : { kind: 'create', label: `基于 ${branchLabel} 新建分支`, value: trimmedQuery }))}
                  >
                    <Plus size={12} aria-hidden="true" />
                    <span>新建分支</span>
                  </button>
                </div>

                {prompt && (
                  <form key={prompt.kind} className="statusbar-git-inline-prompt" onSubmit={(event) => void submitPrompt(event)}>
                    {prompt.kind === 'merge' || prompt.kind === 'rebase' ? (
                      <>
                        {prompt.kind === 'merge'
                          ? <p>将 <code>{prompt.name}</code> 合并到 <code>{currentBranch}</code>？</p>
                          : <><p>将 <code>{currentBranch}</code> 变基到 <code>{prompt.name}</code>？</p>
                            <span>变基会重写当前分支上的提交。</span></>}
                        <div className="statusbar-git-inline-actions">
                          <button type="button" className="secondary-button" autoFocus onClick={cancelPrompt}>取消</button>
                          <button type="submit" className="primary-button" disabled={Boolean(busyAction)}>
                            {prompt.kind === 'merge' ? '确认合并' : '确认变基'}
                          </button>
                        </div>
                      </>
                    ) : prompt.kind === 'delete' ? (
                      <>
                        <p>确认删除本地分支 <code>{prompt.name}</code>？</p>
                        <label className="statusbar-git-inline-check">
                          <input
                            type="checkbox"
                            checked={prompt.force}
                            onChange={(event) => setPrompt({ ...prompt, force: event.target.checked })}
                          />
                          <span>强制删除（即使尚未合并）</span>
                        </label>
                        <div className="statusbar-git-inline-actions">
                          <button type="button" className="secondary-button" autoFocus onClick={cancelPrompt}>取消</button>
                          <button type="submit" className="primary-button danger-button" disabled={Boolean(busyAction)}>删除</button>
                        </div>
                      </>
                    ) : (
                      <>
                        <label className="statusbar-git-inline-field">
                          <span>
                            {prompt.kind === 'create'
                              ? prompt.label
                              : prompt.kind === 'rename'
                                ? `重命名 ${prompt.oldName}`
                                : '贮藏说明（可选）'}
                          </span>
                          <input
                            type="text"
                            className="statusbar-git-create-input"
                            autoFocus
                            placeholder={prompt.kind === 'stash' ? '如：切分支前临时保存' : '输入分支名，如 feat/xxx'}
                            value={prompt.value}
                            disabled={Boolean(busyAction)}
                            maxLength={prompt.kind === 'stash' ? 200 : undefined}
                            aria-invalid={!!nameError || undefined}
                            aria-describedby={nameError || prompt.kind === 'stash' ? panelId + '-hint' : undefined}
                            onChange={(event) => setPrompt({ ...prompt, value: event.target.value })}
                          />
                        </label>
                        {nameError && <span id={panelId + '-hint'} className="git-name-error" role="status">{nameError}</span>}
                        {prompt.kind === 'stash' && <span id={panelId + '-hint'}>
                          将收起已暂存、未暂存和未跟踪的更改，保留被忽略的文件。
                        </span>}
                        <div className="statusbar-git-inline-actions">
                          <button type="button" className="secondary-button" onClick={cancelPrompt}>取消</button>
                          <button
                            type="submit"
                            className="primary-button"
                            disabled={Boolean(busyAction) || invalidDraft}
                          >
                            {prompt.kind === 'create' ? '创建并切换' : prompt.kind === 'rename' ? '保存' : '贮藏'}
                          </button>
                        </div>
                      </>
                    )}
                  </form>
                )}

                <div ref={branchListRef} className="statusbar-git-list" role="group" aria-label="分支列表" onKeyDown={navigateBranches}>
                  {loadingBranches && !branchesData ? (
                    <div className="statusbar-git-empty">
                      <LoadingIndicator />
                      <span>正在读取分支…</span>
                    </div>
                  ) : localBranches.length === 0 && remoteBranches.length === 0 ? (
                    <div className="statusbar-git-empty">
                      {!branchesData ? '未能读取分支，请刷新重试' : trimmedQuery ? '没有匹配的分支'
                        : emptyRepository ? '首次提交后，分支会显示在这里' : '暂无分支'}
                    </div>
                  ) : (
                    <>
                      {renderBranchSection('本地分支', localBranches, false)}
                      {renderBranchSection('远程分支', remoteBranches, true)}
                    </>
                  )}
                  {canQuickCreateFromQuery && (
                    <button
                      type="button"
                      className="statusbar-git-quick-create"
                      disabled={Boolean(busyAction)}
                      onClick={() => setPrompt({ kind: 'create', label: `基于 ${branchLabel} 新建分支`, value: trimmedQuery })}
                    >
                      <Plus size={12} aria-hidden="true" />
                      <span>新建分支 <b>{trimmedQuery}</b>…</span>
                    </button>
                  )}
                </div>

                {dirtyCount > 0 && (
                  <div className="statusbar-git-dirty-bar">
                    <button type="button" className="statusbar-git-changes" aria-expanded={showChanges}
                      onClick={() => setShowChanges(value => !value)}>
                      <i className="statusbar-git-dot" aria-hidden="true" />
                      <span>{status.groupedUntracked ? `至少 ${dirtyCount}` : dirtyCount} 项未提交更改</span>
                      {showChanges ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
                    </button>
                    <button
                      type="button"
                      className="statusbar-git-dirty-stash"
                      title={branchesData?.head ? '贮藏当前更改' : '首次提交后可以贮藏更改'}
                      disabled={!branchesData?.head || Boolean(busyAction) || loadingBranches}
                      onClick={() => setPrompt({ kind: 'stash', value: '' })}
                    >
                      <Archive size={12} aria-hidden="true" />
                      <span>贮藏</span>
                    </button>
                    {showChanges && <div className="statusbar-git-change-counts">
                      <span>已暂存 <b>{status.dirty.staged}</b></span>
                      <span>未暂存 <b>{status.dirty.unstaged}</b></span>
                      <span>未跟踪 <b>{status.groupedUntracked && '至少 '}{status.dirty.untracked}</b></span>
                    </div>}
                  </div>
                )}
              </>
            )}
          </div>
          <footer className="statusbar-git-footer">
            <button type="button" className="statusbar-git-footer-btn" disabled={Boolean(busyAction)}
              onClick={() => openWorkspace('changes')}>
              <FileDiff size={13} aria-hidden="true" />
              <span>变更</span>
            </button>
            <button
              type="button"
              className="statusbar-git-footer-btn"
              onClick={() => {
                setBranchMenu(null);
                setOpen(false);
                setWorktreesOpen(true);
              }}
            >
              <FolderGit2 size={13} aria-hidden="true" />
              <span>管理工作树{worktreeCount > 1 ? ` (${worktreeCount})` : ''}</span>
            </button>
            <button
              type="button"
              className="statusbar-git-footer-btn"
              onClick={() => {
                setBranchMenu(null);
                setOpen(false);
                onOpenGitSettings();
              }}
            >
              <Settings2 size={13} aria-hidden="true" />
              <span>Git 设置</span>
            </button>
          </footer>
        </PopoverSurface>
      )}

      {open && branchMenu && (
        <ActionMenu
          anchor={branchMenu.anchor}
          x={branchMenu.x}
          y={branchMenu.y}
          align={branchMenu.align}
          bounds={branchMenu.bounds}
          topLayer
          className="git-action-menu"
          hint={`${branchMenu.branch.remote ? '远程' : branchMenu.branch.name === currentBranch ? '当前' : '本地'} · ${branchMenu.branch.name}`}
          label={`${branchMenu.branch.name} 分支操作`}
          items={buildBranchMenuItems(branchMenu.branch)}
          onClose={() => setBranchMenu(null)}
        />
      )}

      {commitDiff && (
        <Suspense fallback={null}>
          <GitCommitDiffDialog
            cwd={cwd}
            repository={repoId}
            commit={commitDiff.commit}
            initialFilePath={commitDiff.filePath}
            onClose={() => {
              setCommitDiff(null);
              if (diffOpener.current?.isConnected) setOpen(true);
            }}
          />
        </Suspense>
      )}

      {worktreesOpen && (
        <Suspense fallback={null}>
          <WorktreesDialog
            cwd={cwd}
            repository={repoId}
            activeCwd={cwd}
            title={repositories.selected?.name ? `管理工作树 · ${repositories.selected.name}` : '管理工作树'}
            onOpen={async (targetPath) => {
              setWorktreesOpen(false);
              await onOpenWorktree(targetPath);
            }}
            onClose={() => {
              setWorktreesOpen(false);
              void onRefresh();
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
