import type { ReactNode, Ref } from 'react';
import {
  TeamRichComposer,
  type TeamComposerSubmitPayload,
  type TeamRichComposerHandle,
} from './TeamRichComposer';

export type BoardDockProps = {
  scope?: string;
  cwd?: string;
  context?: ReactNode;
  input?: Ref<TeamRichComposerHandle>;
  draft: string;
  onDraft: (text: string) => void;
  busy: boolean;
  ready?: boolean;
  running?: boolean;
  steering?: boolean;
  chooseBranch?: boolean;
  runningCount?: number;
  runningLabel?: string;
  onStop?: () => Promise<void> | void;
  onSend: (payload: TeamComposerSubmitPayload) => Promise<boolean>;
  rightTools?: ReactNode;
  children?: ReactNode;
};

export function BoardDock({
  scope = 'board',
  cwd,
  input,
  draft,
  onDraft,
  busy,
  ready = true,
  running = false,
  steering = false,
  chooseBranch = false,
  runningCount = 0,
  runningLabel,
  onStop,
  onSend,
  rightTools,
  children,
  context,
}: BoardDockProps) {
  const collapsedPlaceholder = chooseBranch ? '点选分支后补充…' : steering
    ? (runningCount > 1 ? '补充到所选分支…' : '补充到本轮…')
    : '补充要求或继续提问…';

  const expandedPlaceholder = steering
    ? '补充到本轮…（Enter 发送，Shift + Enter 换行）'
    : '补充要求或继续提问（@ 文件 · $ 技能/MCP/插件 · Shift + Enter 换行）';

  return (
    <TeamRichComposer
      ref={input}
      scope={scope}
      cwd={cwd}
      value={draft}
      onChange={onDraft}
      placeholder={expandedPlaceholder}
      collapsedPlaceholder={collapsedPlaceholder}
      ariaLabel="画板追问与指令"
      submitAriaLabel={steering ? "发送补充" : "发送"}
      disabled={busy}
      canSubmit={ready}
      submitting={busy}
      running={running}
      runningCount={runningCount}
      runningLabel={runningLabel}
      collapsible
      showDictation
      variant="board"
      header={context}
      tools={children}
      footerExtra={rightTools}
      onStop={onStop}
      onSubmit={onSend}
    />
  );
}
