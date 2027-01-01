import { ArrowRight, ShieldAlert, Terminal } from 'lucide-react';
import { BranchIcon } from '../../shared/ui/studio-icons';
import { useState } from 'react';
import { errorText } from '../../shared/lib/error-text';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { useToast } from '../../shared/ui/Toast';
import type { TeamThread, TeamThreadDiff, WorktreeSetupStatus } from '../../types/team';

type Props = {
  thread: TeamThread;
  diff: TeamThreadDiff | null;
  worktreeSetup?: WorktreeSetupStatus | null;
  onRefreshSetup?: () => Promise<void> | void;
  scriptsOnly?: boolean;
};

export function TeamDiffEnvironment({ thread, diff, worktreeSetup: setup, onRefreshSetup, scriptsOnly }: Props) {
  const confirmation = useActionConfirmation();
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const branch = diff?.branchName || thread.branchName;
  const base = diff?.baseBranch || thread.baseBranch;
  const canTrust = setup?.exists && setup.hasCommands && !setup.trusted && !setup.parseError && !thread.groupMerged;
  const parseError = setup?.parseError;
  if (scriptsOnly && !canTrust && !parseError) return null;

  async function reviewScripts() {
    if (!canTrust || !setup || saving) return;
    const { setupCommand, devCommand, verifyCommand, teardownCommand } = setup.config;
    const lines = [
      ['初始化', setupCommand], ['开发', devCommand], ['验证', verifyCommand], ['清理', teardownCommand],
    ].filter(([, command]) => command).map(([name, command]) => `${name}　${command}`);
    const accepted = await confirmation.confirm({
      kind: 'risk',
      title: '信任此项目的脚本？',
      description: [
        thread.workspace, '', ...lines, '',
        '信任后，Weave 可在相应操作中执行以上命令。配置文件修改后需要重新确认。',
      ].join('\n'),
      confirmLabel: '信任脚本',
    });
    if (!accepted) return;
    setSaving(true);
    try {
      const current = await window.piApi.teamWorktreeSetupStatus(thread.workspace);
      if (!current.exists || current.parseError || current.contentHash !== setup.contentHash) {
        toast.error('项目脚本已变更，请重新查看并确认。');
      } else if (!current.trusted) {
        await window.piApi.teamTrustWorktreeSetup(thread.workspace, true);
        toast.success('已信任此项目的脚本');
      }
      await onRefreshSetup?.();
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setSaving(false);
    }
  }

  return <div className="t2-diff-environment">
    {!scriptsOnly && <>
      <span title={thread.workspace}>{thread.isolation === 'worktree' ? '独立工作树' : '当前目录'}</span>
      {(branch || base) && <span className="t2-diff-branch-meta">
        <BranchIcon size={13} aria-hidden="true" />
        {branch && <span title={`当前分支　${branch}`}>{branch}</span>}
        {base && base !== branch && <>
          {branch && <ArrowRight size={12} aria-hidden="true" />}
          <span className="t2-diff-base" title={`基准分支　${base}`}>{!branch && '基准 '}{base}</span>
        </>}
      </span>}
      {diff && !diff.inspectionError && diff.changedFiles > 0 && (
        <span className="t2-diff-viewer-stats" aria-label="全部文件行数变化">
          <span className="t2-diff-add">+{diff.totalAdded}</span>
          <span className="t2-diff-del">−{diff.totalRemoved}</span>
        </span>
      )}
    </>}
    {parseError ? (
      <span className="t2-diff-script is-warning" title={parseError}>
        <ShieldAlert size={13} aria-hidden="true" />项目脚本配置解析失败
      </span>
    ) : canTrust ? (
      <button type="button" className="t2-diff-script is-warning" disabled={saving}
        onClick={() => void reviewScripts()} aria-haspopup="dialog">
        <ShieldAlert size={13} aria-hidden="true" />
        {saving ? '正在保存…' : '查看并信任脚本'}
      </button>
    ) : setup?.trusted && setup.config.verifyCommand && !thread.groupMerged && (
      <span className="t2-diff-script" title={`验证命令　${setup.config.verifyCommand}`}>
        <Terminal size={13} aria-hidden="true" />
        <code>{setup.config.verifyCommand}</code>
      </span>
    )}
    {confirmation.dialog}
  </div>;
}
