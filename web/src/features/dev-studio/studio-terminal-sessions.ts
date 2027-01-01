// Only window-scoped identities and short shell labels are persisted. Shell
// output, commands, paths and environment do not belong in the tab state.
export type Shell = { id: string; number: number; shell?: string; numbered?: boolean };
export type Sessions = { items: Shell[]; selected: string; next: number };
const projectId = /^studio:[0-9a-f-]{36}$/i;
const shortName = /^[\p{L}\p{N}_.+-]{1,64}$/u;

export function shellName(item: Shell) {
  const base = item.shell || '本地';
  return item.numbered || (!item.shell && item.number > 1) ? base + ' (' + item.number + ')' : base;
}

// Remember the actual name so inactive tabs need no PTY connection after a
// navigation. Keep the suffix stable when another session closes.
export function nameShell(sessions: Sessions, id: string, name: string): Sessions {
  const item = sessions.items.find(row => row.id === id);
  const shell = shortName.test(name) && name !== 'shell' ? name : '本地';
  if (!item || item.shell === shell) return sessions;
  const numbered = sessions.items.some(other => other.id !== id && (
    other.shell === shell && (!other.numbered || other.number < item.number) ||
    !other.shell && other.number < item.number
  ));
  return { ...sessions, items: sessions.items.map(row => row === item ? { ...item, shell, numbered } : row) };
}

export function addShell(sessions: Sessions, thread: boolean): Sessions {
  const primary = thread && !sessions.items.some(item => item.id === 'thread');
  const id = primary ? 'thread' : 'studio:' + crypto.randomUUID();
  const item = { id, number: sessions.next };
  return { items: [...sessions.items, item], selected: id, next: sessions.next + 1 };
}

export function dropShell(sessions: Sessions, id: string): Sessions {
  const index = sessions.items.findIndex(item => item.id === id);
  if (index < 0) return sessions;
  const items = sessions.items.filter(item => item.id !== id);
  const selected = sessions.selected !== id ? sessions.selected : (items[index] ?? items[index - 1])?.id ?? '';
  return { ...sessions, items, selected };
}

export function restoreShells(raw: string | null, thread: boolean): Sessions {
  try {
    const data = JSON.parse(raw || 'null') as Sessions | null;
    if (data && Array.isArray(data.items) && data.items.length && Number.isSafeInteger(data.next)) {
      const ids = new Set<string>();
      let previous = 0;
      for (const item of data.items) {
        if (typeof item.id !== 'string' || ids.has(item.id) || (!projectId.test(item.id) && !(thread && item.id === 'thread'))
            || !Number.isSafeInteger(item.number) || item.number <= previous) throw Error();
        ids.add(item.id);
        previous = item.number;
      }
      if (ids.has(data.selected) && data.next > previous) {
        const items = data.items.map(({ id, number, shell, numbered }) =>
          typeof shell === 'string' && shortName.test(shell)
            ? { id, number, shell, numbered: numbered === true } : { id, number });
        return { items, selected: data.selected, next: data.next };
      }
    }
  } catch { /* A corrupt window preference should not prevent opening a shell. */ }
  return addShell({ items: [], selected: '', next: 1 }, thread);
}
