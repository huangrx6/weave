import { createContext, useContext, useId, type ReactNode } from 'react';
import { Bot, ChevronDown } from 'lucide-react';
import { Disclosure } from '../../shared/ui/useDisclosure';
import { STATUS_LABEL } from '../subagents/subagent-display';
import { SubagentAvatar } from '../subagents/SubagentAvatar';
import { assignmentEvents, assignments, isSubagentStep, type AgentTool, type DirectAgent } from './direct-subagent-run';
import type { RoomWorkRun } from './room-progress';
import './styles/direct-subagent-run.css';

type Scope = { items: readonly DirectAgent[]; onSelect: (id: string) => void };
const Agents = createContext<Scope | null>(null);

export function DirectSubagentScope({ items, sessionId, onSelect, children }: Scope & {
  sessionId?: string; children: ReactNode;
}) {
  const owned = sessionId && items.length ? items.filter(item => item.sessionId === sessionId) : [];
  return <Agents.Provider value={owned.length ? { items: owned, onSelect } : null}>{children}</Agents.Provider>;
}

function Icon({ agent }: { agent?: DirectAgent }) {
  return agent ? <SubagentAvatar id={agent.child.avatarId} name={agent.name} /> : <Bot aria-hidden="true" />;
}

export function DirectSubagentRun({ steps, open, onToggle, isStreaming, renderTool }: {
  steps: RoomWorkRun['steps'];
  open: boolean;
  onToggle: () => void;
  isStreaming: boolean;
  renderTool: (step: AgentTool) => ReactNode;
}) {
  const scope = useContext(Agents);
  const listId = useId();
  const calls = steps.filter((step): step is AgentTool => isSubagentStep(step));
  const groups = calls.map(step => ({ step, rows: assignments(step, scope?.items ?? [], isStreaming) }));
  const rows = groups.flatMap(group => group.rows);
  const names = rows.map(row => row.name).filter(Boolean);
  const label = names.length && names.length === rows.length
    ? names.length > 2 ? names.slice(0, 2).join('、') + ' 等 ' + rows.length + ' 个子智能体' : names.join(' 和 ')
    : rows.length > 1 ? rows.length + ' 个子智能体' : '子智能体';
  const failed = rows.filter(row => row.status === 'failed').length;
  const callFailed = calls.some(step => step.status === 'failed');
  const active = isStreaming && calls.some(step => step.status === 'running');
  const same = rows[0]?.status && rows.every(row => row.status === rows[0].status) ? rows[0].status : undefined;
  const completed = rows.filter(row => row.status === 'completed').length;
  const status = callFailed ? '调用失败'
    : same ? STATUS_LABEL[same]
    : failed ? failed + ' 个失败'
    : rows.some(row => row.status === 'waiting') ? '等待回复'
    : active ? '正在协作'
    : completed ? completed + ' 个已完成'
    : calls.every(step => step.status === 'completed') ? '调用已返回' : '';
  return <div className="narrative-group direct-agent-run">
    <div className="narrative-stream-summary">
      <button type="button" className="narrative-group-trigger" onClick={onToggle} data-active={active || undefined}
        aria-expanded={open} aria-controls={listId}>
        <span className="direct-agent-icons" aria-hidden="true">
          {rows.length && rows.every(row => row.agent)
            ? rows.slice(0, 2).map((row, index) => <Icon key={index} agent={row.agent} />) : <Icon />}
        </span>
        <span className="direct-agent-name" title={label}>{label}</span>
        {status && <span className={failed || callFailed ? 'narrative-failure' : 'direct-agent-status'}>{status}</span>}
        <ChevronDown className="narrative-chevron" aria-hidden="true" />
      </button>
    </div>
    <Disclosure open={open} id={listId}>{() => <div className="narrative-branch">
      {groups.map(({ step, rows }) => <ol key={step.id} className="narrative-step-list">
        {assignmentEvents(rows).map((row, index) => {
          const { agent, name } = row;
          if (!name || (!row.status && rows.length === 1 && !agent)) return null;
          const state = row.start ? '开始工作' : row.status && STATUS_LABEL[row.status];
          const content = <><span className="direct-agent-icons" aria-hidden="true"><Icon agent={agent} /></span>
            <span className="direct-agent-name">{name}</span>
            {state && <span className={!row.start && row.status === 'failed' ? 'narrative-failure' : 'direct-agent-status'}>{state}</span>}
          </>;
          return <li className="narrative-step" key={index}>
            {agent && scope
              ? <button type="button" className="narrative-step-trigger" onClick={() => scope.onSelect(agent.id)}
                  title={'查看 ' + name + ' 的对话'}>{content}</button>
              : <span className="narrative-step-trigger">{content}</span>}
          </li>;
        })}
        {(!step.subagents?.length || step.output || step.summary || Object.keys(step.arguments ?? {}).length > 0)
          && renderTool(step)}
      </ol>)}
    </div>}</Disclosure>
  </div>;
}
