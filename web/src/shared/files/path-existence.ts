/**
 * Disk-backed existence for local paths mentioned in rendered chat markdown.
 *
 * The text detector in file-path-links.ts only nominates candidates: `/eval`
 * and `/etc/hosts` have the same shape, and a deliverable may have been moved
 * since the model wrote it. A candidate becomes a link only after the main
 * process confirms it exists, so prose never shows a link that fails on click.
 *
 * Candidates raised in the same tick are batched into one IPC call per
 * workspace. Results are cached and served stale while re-checking, so a
 * confirmed link never flickers; misses expire quickly so files the model
 * creates mid-turn start linking on a later render.
 */
import { useCallback, useSyncExternalStore } from 'react';
import type { PathInspectRequest, PathInspectResult } from '../../types/workspace';

export type PathExistence =
  | { state: 'unknown' }
  | { state: 'missing' }
  | { state: 'exists'; kind: 'file' | 'directory'; matchedPath?: string };

export type PathInspectTransport = (payload: PathInspectRequest) => Promise<PathInspectResult[]>;

/** Mirrors PATH_INSPECT_LIMIT in electron/main/domains/workspace/ipc.cjs. */
export const PATH_INSPECT_BATCH = 64;
const MAX_CACHE_ENTRIES = 2_000;
const MISSING_TTL_MS = 15_000;
const EXISTS_TTL_MS = 5 * 60_000;
const FAILED_TTL_MS = 3_000;

const UNKNOWN: PathExistence = { state: 'unknown' };
const MISSING: PathExistence = { state: 'missing' };
const EXISTS_FILE: PathExistence = { state: 'exists', kind: 'file' };
const EXISTS_DIRECTORY: PathExistence = { state: 'exists', kind: 'directory' };

type Entry = { expiresAt: number; value: PathExistence };
const cache = new Map<string, Entry>();
const subscribers = new Map<string, Set<() => void>>();
const pending = new Map<string, { cwd?: string; target: string; matchSuffix: boolean }>();
const inflight = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;
let transport: PathInspectTransport = (payload) => window.piApi.pathInspect(payload);

// Composer references require an exact match even when Markdown has resolved the same name.
const keyFor = (cwd: string | undefined, target: string, matchSuffix: boolean) => `${matchSuffix}\0${cwd ?? ''}\0${target}`;

function ttlFor(value: PathExistence) {
  if (value.state === 'exists') return value.matchedPath ? MISSING_TTL_MS : EXISTS_TTL_MS;
  if (value.state === 'missing') return MISSING_TTL_MS;
  return FAILED_TTL_MS;
}

function isStale(key: string) {
  const entry = cache.get(key);
  return !entry || Date.now() >= entry.expiresAt;
}

function valueFor(result: PathInspectResult | undefined): PathExistence {
  if (!result?.exists) return MISSING;
  if (result.matchedPath && result.kind) return { state: 'exists', kind: result.kind, matchedPath: result.matchedPath };
  return result.kind === 'directory' ? EXISTS_DIRECTORY : EXISTS_FILE;
}

function publish(key: string, value: PathExistence, ttlMs = ttlFor(value)) {
  cache.delete(key);
  cache.set(key, { expiresAt: Date.now() + ttlMs, value });
  if (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  for (const notify of [...(subscribers.get(key) ?? [])]) notify();
}

function schedule() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    void flush();
  }, 0);
}

async function flush() {
  const groups = new Map<string, PathInspectRequest>();
  for (const { cwd, target, matchSuffix } of pending.values()) {
    const id = keyFor(cwd, '', matchSuffix);
    const group = groups.get(id) ?? { cwd, paths: [], ...(matchSuffix && { matchSuffix }) };
    group.paths.push(target);
    groups.set(id, group);
  }
  pending.clear();
  await Promise.all([...groups.values()].flatMap(group => {
    const chunks: string[][] = [];
    for (let index = 0; index < group.paths.length; index += PATH_INSPECT_BATCH) {
      chunks.push(group.paths.slice(index, index + PATH_INSPECT_BATCH));
    }
    return chunks.map(async paths => {
      const keys = paths.map(target => keyFor(group.cwd, target, !!group.matchSuffix));
      keys.forEach(key => inflight.add(key));
      try {
        const results = await transport({ ...group, paths });
        keys.forEach((key, index) => publish(key, valueFor(results?.[index])));
      } catch {
        // Keep the current rendering as-is; the short failure TTL lets a later render retry.
        keys.forEach(key => {
          const existing = cache.get(key)?.value ?? UNKNOWN;
          publish(key, existing, FAILED_TTL_MS);
        });
      } finally {
        keys.forEach(key => inflight.delete(key));
      }
    });
  }));
}

export function subscribePathExistence(cwd: string | undefined, target: string, notify: () => void, matchSuffix = false) {
  if (!target) return () => {};
  const key = keyFor(cwd, target, matchSuffix);
  let set = subscribers.get(key);
  if (!set) {
    set = new Set();
    subscribers.set(key, set);
  }
  set.add(notify);
  if (isStale(key) && !pending.has(key) && !inflight.has(key)) {
    pending.set(key, { cwd, target, matchSuffix });
    schedule();
  }
  return () => {
    const current = subscribers.get(key);
    current?.delete(notify);
    if (current?.size === 0) {
      subscribers.delete(key);
      // Nobody is waiting for this candidate any more; skip the request unless it already left.
      if (!inflight.has(key)) pending.delete(key);
    }
  };
}

export function getPathExistence(cwd: string | undefined, target: string, matchSuffix = false): PathExistence {
  if (!target) return MISSING;
  return cache.get(keyFor(cwd, target, matchSuffix))?.value ?? UNKNOWN;
}

const serverSnapshot = () => UNKNOWN;

export function usePathExistence(cwd: string | undefined, target: string, matchSuffix = false): PathExistence {
  const subscribe = useCallback((notify: () => void) => subscribePathExistence(cwd, target, notify, matchSuffix), [cwd, target, matchSuffix]);
  const getSnapshot = useCallback(() => getPathExistence(cwd, target, matchSuffix), [cwd, target, matchSuffix]);
  return useSyncExternalStore(subscribe, getSnapshot, serverSnapshot);
}

/** Tests inject a fake main process and reset module state between cases. */
export function setPathInspectTransport(next: PathInspectTransport) {
  transport = next;
}

export function resetPathExistence() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  cache.clear();
  subscribers.clear();
  pending.clear();
  inflight.clear();
}
