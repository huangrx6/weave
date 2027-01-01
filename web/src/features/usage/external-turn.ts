import type { TeamThread, TeamThreadEvent } from '../../types/team';
import type { ExternalTurnUsage, RequestEventsPage, RequestEventOutcome } from '../../types/usage-types';
import { ENGINE_META } from '../team/TeamEngineBadge';
import { threadReplyMetrics } from './reply-metrics';

export type ExternalTurn = ExternalTurnUsage & { engine: string };

export function externalTurnLabel(usage: ExternalTurnUsage): ExternalTurn {
  return { ...usage, engine: ENGINE_META[usage.engineId]?.shortName || usage.engineId };
}

// The reply already owns a snapshot. Render it immediately while the main
// process looks up any older ledger entry and the public execution details.
export function externalTurnFromEvent(event: TeamThreadEvent, thread: TeamThread): ExternalTurn | undefined {
  const payload = event.payload;
  const engineId = typeof payload.engineId === 'string' && payload.engineId || thread.engineId;
  if (!engineId || engineId === 'pi-studio' || !event.resolved || event.kind !== 'agent_turn'
    || event.threadId !== thread.id || payload.streaming) return;
  const codex = payload.codexUsage as Pick<ExternalTurnUsage, 'scope' | 'protocol'> | undefined;
  return externalTurnLabel({
    eventId: event.id, threadId: event.threadId, engineId,
    model: typeof payload.model === 'string' ? payload.model : undefined,
    at: Number(payload.startedAt) || event.createdAt,
    durationMs: typeof payload.durationMs === 'number' ? payload.durationMs : undefined,
    metrics: threadReplyMetrics(payload, engineId),
    outcome: payload.stopped || payload.interrupted || payload.cancelled ? 'aborted' : payload.error ? 'failed' : 'done',
    scope: codex?.scope,
    protocol: codex?.protocol,
  });
}

// A request-only response has no external collection. An explicit empty
// collection is authoritative, including after filtering or paging.
export function externalTurnsPage(
  page: Pick<RequestEventsPage, 'externalTurns' | 'externalTotalCount'> | null,
  thread: TeamThread, events: TeamThreadEvent[],
  query: string, outcome: RequestEventOutcome | 'all', offset: number, limit: number,
) {
  if (!page || Array.isArray(page.externalTurns)) {
    const turns = page?.externalTurns?.map(externalTurnLabel) ?? [];
    return { turns, total: page?.externalTotalCount ?? turns.length, local: false };
  }
  // Only trust the engine saved with the answer. The currently selected
  // engine may have changed, and siblings have their own separate histories.
  const needle = query.trim().toLowerCase();
  const matches: ExternalTurn[] = [];
  for (const event of events) {
    if (!event.id || typeof event.payload.engineId !== 'string' || !event.payload.engineId) continue;
    const turn = externalTurnFromEvent(event, thread);
    if (!turn || (outcome !== 'all' && outcome !== turn.outcome)) continue;
    if (needle && ![turn.engineId, turn.engine, turn.model, turn.eventId].some(value => value?.toLowerCase().includes(needle))) continue;
    matches.push(turn);
  }
  matches.sort((a, b) => b.at - a.at || b.eventId.localeCompare(a.eventId));
  return { turns: matches.slice(offset, offset + limit), total: matches.length, local: true };
}
