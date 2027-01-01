import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { errorText } from '../../shared/lib/error-text';
import { Select } from '../../shared/ui/Select';
import type { TeamBot, TeamEngineInfo, TeamSettings, TeamThreadCreateInput } from '../../types/team';
import { isCliRole } from './engine-selection';
import { rolePortrait } from './member-identity';
import { pendingQuestion, projectQuestionInput, sendProjectQuestion, type ProjectDrafts } from './project-question';
import { roomChoices } from './room-choices';
import { TeamBotAvatar } from './TeamBotAvatar';
import { TeamRichComposer, type TeamRichComposerHandle } from './TeamRichComposer';

type Props = {
  cwd: string;
  bots: TeamBot[];
  drafts: ProjectDrafts;
  excerpts: Map<string, string>;
  requestChat?: boolean;
  onChatFocused: () => void;
  onCreate: (input: TeamThreadCreateInput) => Promise<void>;
};

export function ProjectQuestion({ cwd, bots, drafts, excerpts, requestChat, onChatFocused, onCreate }: Props) {
  const composer = useRef<TeamRichComposerHandle>(null);
  const [excerpt, setExcerpt] = useState(() => excerpts.has(cwd));
  const source = excerpt ? excerpts : drafts;
  const draft = excerpt ? undefined : drafts.forQuestion(cwd);
  const [value, setValue] = useState(() => source.get(cwd) ?? '');
  const [recipient, setRecipient] = useState(() => draft?.recipient ?? '');
  const [sending, setSending] = useState(() => pendingQuestion(source, cwd));
  const [error, setError] = useState('');
  const external = bots.some(bot => bot.engineId && bot.engineId !== 'pi-studio'
    && (!bot.executionHostId || bot.executionHostId === 'local'));
  const [catalog, setCatalog] = useState<{ engines: TeamEngineInfo[]; settings: TeamSettings }>();
  useEffect(() => {
    if (!external) return;
    let live = true;
    void Promise.all([window.piApi.teamEngines(), window.piApi.teamSettings()]).then(([engines, settings]) => {
      if (live) setCatalog({ engines, settings });
    }, () => { if (live) setError('暂时无法读取其他执行方式，仍可选择内置 Bot。'); });
    return () => { live = false; };
  }, [external, cwd]);
  const roles = catalog ? roomChoices(bots, catalog.engines, catalog.settings)
    : roomChoices(bots.filter(bot => !bot.engineId || bot.engineId === 'pi-studio'), []);
  const choice = roles.find(role => role.bot.id === recipient);
  const missing = !!recipient && !choice;
  const blocked = missing ? '接收人已不可用，请重新选择。' : choice?.bot.roomRoleIssue?.message;

  useLayoutEffect(() => {
    if (!requestChat) return;
    const hasExcerpt = excerpts.has(cwd);
    const requested = hasExcerpt ? excerpts : drafts;
    setExcerpt(hasExcerpt);
    setValue(requested.get(cwd) ?? '');
    setSending(pendingQuestion(requested, cwd));
    setError('');
    if (hasExcerpt !== excerpt) setRecipient(hasExcerpt ? '' : drafts.forQuestion(cwd).recipient);
    composer.current?.focus();
    onChatFocused();
  }, [requestChat, cwd, drafts, excerpts, excerpt, onChatFocused]);

  function returnToProjectDraft() {
    excerpts.delete(cwd);
    setExcerpt(false);
    setValue(drafts.get(cwd) ?? '');
    setRecipient(drafts.forQuestion(cwd).recipient);
    setError('');
    setSending(pendingQuestion(drafts, cwd));
    composer.current?.focus();
  }

  useEffect(() => {
    if (!sending) return;
    let active = true;
    void sending.then(() => {
      if (!active) return;
      setSending(undefined);
      setRecipient(excerpts.has(cwd) ? '' : drafts.forQuestion(cwd).recipient);
      setExcerpt(excerpts.has(cwd));
      setValue((excerpts.has(cwd) ? excerpts : drafts).get(cwd) ?? '');
    }, cause => {
      if (!active) return;
      setError(errorText(cause));
      setSending(undefined);
      composer.current?.focus();
    });
    return () => { active = false; };
  }, [sending, cwd, drafts, excerpts]);

  return <div className="gallery-question">
    {excerpt && <div className="gallery-handoff">
      <span>来自聊天空间 · 只发送下方文字{drafts.has(cwd) && '，原项目草稿已保留'}</span>
      <button type="button" className="dialog-text-action" disabled={!!sending} onClick={returnToProjectDraft}>取消转交</button>
    </div>}
    <TeamRichComposer ref={composer} scope={(excerpt ? 'project-excerpt:' : 'project-question:') + cwd}
      value={value} cwd={cwd} ariaLabel="项目新聊天" placeholder="想在这个项目里做什么？"
      submitAriaLabel="发送并开始项目对话" disabled={!!sending} submitting={!!sending} canSubmit={!blocked}
      textOnly={excerpt} attachmentDraft={draft} cliRole={isCliRole(choice?.input, choice?.bot)}
      onAttachmentBlocked={() => setError('转交只支持文字，请在发送后再添加附件。')}
      tools={<Select value={recipient} label="选择项目对话接收人" disabled={!!sending}
        placeholder="重新选择接收人" options={[
          { value: '', label: '项目经理', icon: <TeamBotAvatar id={rolePortrait()} name="项目经理" /> },
          ...roles.map(({ bot, label }) => ({ value: bot.id, label, description: bot.roomRoleIssue?.message || bot.title,
            disabled: !!bot.roomRoleIssue,
            icon: <TeamBotAvatar id={rolePortrait(bot)} name={label} /> })),
        ]} onChange={id => {
          if (draft) draft.recipient = id;
          setRecipient(id);
          setError('');
          window.requestAnimationFrame(() => composer.current?.focus());
        }} />}
      onChange={(next, reason) => {
        if (reason === 'sent') return;
        if (excerpt) excerpts.set(cwd, next);
        else drafts.edit(cwd, next);
        setValue(next);
        setError('');
      }}
      onSubmit={async question => {
        if (sending || blocked) return false;
        const request = sendProjectQuestion(source, cwd, () =>
          onCreate(projectQuestionInput(question, recipient, roles, excerpt)));
        setSending(request);
        return request.then(() => true, () => false);
      }} />
    {(error || blocked) && <span className="gallery-question-error" role="alert">
      {blocked || error}
    </span>}
  </div>;
}
