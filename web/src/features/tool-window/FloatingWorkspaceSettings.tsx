import { useCallback, useEffect, useRef, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { PreferenceGroup, PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { SegmentedControl } from '../../shared/settings/SegmentedControl';
import { publishFloatingWorkspacePrefs } from '../../shell/hooks/useToolHost';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { PageLoading } from '../../shared/ui/PageLoading';
import { useDeferredEnter } from '../../shared/ui/useDeferredEnter';
import { errorText } from '../../shared/lib/error-text';
import type {
  FloatingWorkspacePreferences,
  FloatingWorkspaceQuitPolicy,
  FloatingWorkspaceScopeMode,
  FloatingWorkspaceTerminalCwdPolicy,
} from '../../types/tool-window';
import './styles/floating-workspace-settings.css';

const CWD_POLICY_OPTIONS: ReadonlyArray<{ value: FloatingWorkspaceTerminalCwdPolicy; label: string }> = [
  { value: 'workspace-first', label: '优先当前项目' },
  { value: 'always-default', label: '始终默认目录' },
];

const SCOPE_OPTIONS: ReadonlyArray<{ value: FloatingWorkspaceScopeMode; label: string }> = [
  { value: 'global', label: '全局统一' },
  { value: 'per-session', label: '按会话独立' },
];

const QUIT_POLICY_OPTIONS: ReadonlyArray<{ value: FloatingWorkspaceQuitPolicy; label: string }> = [
  { value: 'ask', label: '弹窗确认' },
  { value: 'keep', label: '直接保留' },
  { value: 'clear', label: '退出并清空' },
];

let cachedFloatingWorkspacePrefs: FloatingWorkspacePreferences | null = null;

function useWorkspaceSettings() {
  const showToast = useSettingsToast();
  const [prefs, setPrefs] = useState<FloatingWorkspacePreferences | null>(cachedFloatingWorkspacePrefs);
  const [cwdDraft, setCwdDraft] = useState(cachedFloatingWorkspacePrefs?.defaultTerminalCwd || '~');
  const [busy, setBusy] = useState(cachedFloatingWorkspacePrefs ? '' : 'load');
  const generation = useRef(0);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  const load = useCallback(async () => {
    const id = ++generation.current;
    if (!cachedFloatingWorkspacePrefs) setBusy('load');
    try {
      const next = await window.piApi.floatingWorkspaceSettings();
      if (id !== generation.current) return;
      cachedFloatingWorkspacePrefs = next;
      setPrefs(next);
      setCwdDraft(next.defaultTerminalCwd || '~');
    } catch (cause) {
      if (id === generation.current && !cachedFloatingWorkspacePrefs) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }, [showToast]);

  useEffect(() => {
    void load();
    const off = window.piApi.onFloatingWorkspaceChanged?.((next) => {
      if (!next) return;
      const previousCwd = cachedFloatingWorkspacePrefs?.defaultTerminalCwd || '~';
      cachedFloatingWorkspacePrefs = next;
      setPrefs(next);
      setCwdDraft(draft => draft === previousCwd ? next.defaultTerminalCwd : draft);
    });
    return () => { off?.(); };
  }, [load]);

  async function patch(update: Partial<FloatingWorkspacePreferences>, message?: string) {
    const current = prefsRef.current;
    const id = ++generation.current;
    if (current) {
      const optimistic: FloatingWorkspacePreferences = { ...current, ...update };
      cachedFloatingWorkspacePrefs = optimistic;
      prefsRef.current = optimistic;
      setPrefs(optimistic);
      publishFloatingWorkspacePrefs(optimistic);
    }
    try {
      const next = await window.piApi.floatingWorkspaceSetSettings(update);
      if (id !== generation.current) return;
      cachedFloatingWorkspacePrefs = next;
      prefsRef.current = next;
      setPrefs(next);
      publishFloatingWorkspacePrefs(next);
      if (update.defaultTerminalCwd !== undefined) setCwdDraft(next.defaultTerminalCwd);
      if (message) showToast(message);
    } catch (cause) {
      if (id !== generation.current) return;
      if (current) {
        cachedFloatingWorkspacePrefs = current;
        prefsRef.current = current;
        setPrefs(current);
        publishFloatingWorkspacePrefs(current);
      }
      showToast(errorText(cause), 'error');
    }
  }

  async function saveTerminalCwd() {
    const trimmed = cwdDraft.trim() || '~';
    await patch({ defaultTerminalCwd: trimmed }, '已保存默认终端目录');
  }

  async function pickDirectory() {
    const id = ++generation.current;
    setBusy('pick');
    try {
      const result = await window.piApi.floatingWorkspacePickDirectory();
      if (id !== generation.current || result?.cancelled) return;
      if (result?.preferences) {
        setPrefs(result.preferences);
        setCwdDraft(result.preferences.defaultTerminalCwd || '~');
      }
      showToast('已更新默认终端目录');
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  const disabled = Boolean(busy);
  const cwdDirty = (cwdDraft.trim() || '~') !== (prefs?.defaultTerminalCwd || '~');

  return { prefs, busy, disabled, load, patch, cwdDraft, setCwdDraft, cwdDirty, saveTerminalCwd, pickDirectory };
}

export function TerminalDirectorySettings() {
  const { prefs, disabled, patch, cwdDraft, setCwdDraft, cwdDirty, saveTerminalCwd, pickDirectory } = useWorkspaceSettings();
  if (!prefs) return null;
  return (
    <PreferenceGroup title="工作目录">
      <PreferenceRow
        title="默认终端目录"
        description="支持 ~ 表示主目录。"
        controlClassName="preference-field-control"
        control={(
          <form
            className="fw-dir-form"
            onSubmit={(event) => {
              event.preventDefault();
              void saveTerminalCwd();
            }}
          >
            <input
              className="fw-dir-input"
              value={cwdDraft}
              disabled={disabled}
              placeholder="~"
              aria-label="默认终端目录"
              spellCheck={false}
              onChange={(event) => setCwdDraft(event.target.value)}
            />
            <button
              type="button"
              className="fw-icon-outline"
              disabled={disabled}
              aria-label="选择文件夹"
              title="选择文件夹"
              onClick={() => void pickDirectory()}
            >
              <FolderOpen aria-hidden="true" />
            </button>
            <button type="submit" className="settings-outline" disabled={disabled || !cwdDirty}>
              保存
            </button>
          </form>
        )}
      />
      <PreferenceRow
        title="终端目录策略"
        control={(
          <SegmentedControl
            label="终端目录策略"
            value={prefs.terminalCwdPolicy}
            options={CWD_POLICY_OPTIONS}
            disabled={disabled}
            onChange={(value) => void patch({ terminalCwdPolicy: value })}
          />
        )}
      />
    </PreferenceGroup>
  );
}

export function FloatingWorkspaceSettings() {
  const { prefs, busy, disabled, load, patch } = useWorkspaceSettings();
  const groupsReveal = useDeferredEnter(Boolean(prefs));
  return (
    <div className="settings-preference-page preference-controls-aligned fw-settings">
      <SettingsPageHeader title="控制中心" actions={
        <button type="button" className="settings-outline" onClick={() => window.dispatchEvent(new CustomEvent('weave:control-center'))}>打开控制中心</button>
      } />

      {!prefs && busy && (
        <PageLoading>正在读取控制中心设置…</PageLoading>
      )}
      {!prefs && !busy && (
        <div className="settings-load-error">
          <p role="alert">无法读取控制中心设置，请重试。</p>
          <button type="button" className="settings-outline" onClick={() => void load()}>重新加载</button>
        </div>
      )}

      {prefs && (
        <div className={`settings-preference-groups${groupsReveal ? ' settings-async-ready' : ''}`}>
          <PreferenceGroup title="控制中心与右侧工作区">
            <PreferenceRow
              title="启用内置工具"
              description="在控制中心启用终端和浏览器，同时启用对话右侧工作区。"
              control={(
                <Toggle
                  checked={prefs.enabled}
                  disabled={disabled}
                  label="启用内置工具"
                  onChange={(checked) => void patch({ enabled: checked }, checked ? '已启用内置工具' : '已停用内置工具')}
                />
              )}
            />
            <PreferenceRow
              title="对话标签页作用域"
              description="终端和插件可共享布局。浏览器标签和登录状态始终跟随对话，控制中心的悬浮窗单独运行。"
              control={(
                <SegmentedControl
                  label="对话标签页作用域"
                  value={prefs.scopeMode}
                  options={SCOPE_OPTIONS}
                  disabled={disabled}
                  onChange={(value) => void patch(
                    { scopeMode: value },
                    value === 'global' ? '已切换为全局统一模式' : '已切换为按会话独立模式',
                  )}
                />
              )}
            />
          </PreferenceGroup>

          <PreferenceGroup title="运行与退出保护">
            <PreferenceRow
              title="退出时存在运行中终端"
              description="同时适用于运行中的隧道。"
              control={(
                <SegmentedControl
                  label="退出时存在运行中终端"
                  value={prefs.quitPolicy}
                  options={QUIT_POLICY_OPTIONS}
                  disabled={disabled}
                  onChange={(value) => void patch({ quitPolicy: value })}
                />
              )}
            />
          </PreferenceGroup>
        </div>
      )}
    </div>
  );
}

function Toggle({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      className={`switch ${checked ? 'is-on' : ''}`}
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      aria-label={label}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  );
}
