import { useEffect, useState } from 'react';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { Select } from '../../shared/ui/Select';
import { errorText } from '../../shared/lib/error-text';
import { guideExcerpt, guideFieldText, type GuideField } from '../conversation/outline/guide-model';
import type { TemporaryChatSummary } from '../../types/chat-types';
import { useChatSpace } from './chat-space-context';
import { createTemporaryGuide, visibleFields } from './conversation-guide';
import { appendTemporaryReference, canReferenceChat, peekTemporary } from './temporary-chat-store';

export type ReferenceSource = { chat: TemporaryChatSummary; destination: string };
type Choice = { label: string; value: string; field: GuideField };

// Only project a selected conversation, and only when the reader asks to
// quote it. Nothing is transferred on navigation or cancellation.
async function readSource({ chat }: ReferenceSource) {
  const saved = await window.piApi.temporaryRead(chat.id);
  if (!saved) throw new Error('这段聊天已删除。');
  const { messages } = saved;
  const { rows } = createTemporaryGuide(chat.id)({ messages, busy: false, run: 0, error: '' });
  const choices = rows.flatMap(row => visibleFields(row).map(field => ({
    label: '第 ' + row.number + ' 轮 · ' + (field.kind === 'question' ? '我' : field.speaker?.name || saved.botName || '助手')
      + ' · ' + guideExcerpt(field.text).slice(0, 48), value: field.eventId, field,
  }))).reverse();
  const initial = choices[0]?.value;
  if (!initial) throw new Error('这段聊天没有可引用的消息。');
  return { choices, initial };
}

export function ChatReferenceDialog({ source, canQuote, onClose }: { source: ReferenceSource; canQuote: boolean; onClose: () => void }) {
  const { history, bot, botLabel, library } = useChatSpace();
  const [choices, setChoices] = useState<Choice[]>([]);
  const [current, setCurrent] = useState('');
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const field = choices.find(option => option.value === current)?.field;
  const excerpt = edits[current] ?? (field ? '参考资料《' + source.chat.title + '》\n' + guideFieldText(field) : '');
  const destination = history.current?.group ? '房间「' + history.current.title + '」'
    : bot ? botLabel(bot) : '普通聊天';

  useEffect(() => {
    let live = true;
    readSource(source).then(({ choices, initial }) => {
      if (live) { setChoices(choices); setCurrent(initial); }
    }).catch(reason => { if (live) setError(errorText(reason)); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [source]);

  const missing = !history.allHistory.some(chat => chat.id === source.chat.id);
  const unavailable = '当前草稿暂时无法编辑，请先返回聊天确认状态。';
  return <SettingsDialog title="引用到当前聊天" action="放入草稿"
    description={'仅把下方文字追加到' + destination + '的草稿中。附件和记忆不会带入，确认后仍需手动发送。'}
    dirty={!!Object.keys(edits).length} confirmDiscard={{ title: '放弃修改的摘录？' }}
    busy={false} loading={false} unavailable={missing || !canQuote || !excerpt.trim() || loading}
    error={missing ? '来源聊天已删除。' : !canQuote ? unavailable : error || null} onClose={onClose}
    onSubmit={dismiss => {
      const state = peekTemporary(source.destination);
      if (history.activeId !== source.destination || !canReferenceChat(state, { current: history.current, bot, library })) {
        setError(unavailable);
        return;
      }
      const text = excerpt.trim();
      if (text.length + state.draft.length + 2 > 100_000) {
        setError('合并后超过 10 万字，请缩短摘录。');
        return;
      }
      appendTemporaryReference(source.destination, text);
      void dismiss(onClose);
    }}>
    {loading ? <p role="status">正在读取原文…</p> : field && <>
      <div className="settings-field"><span>{source.chat.title}</span>
        <Select label="选择原消息" options={choices} value={current} onChange={setCurrent} />
      </div>
      <label className="settings-field"><span>参考内容</span>
        <textarea aria-label="参考内容" rows={9} value={excerpt}
          onChange={event => setEdits({ ...edits, [current]: event.target.value })} />
      </label>
    </>}
  </SettingsDialog>;
}
