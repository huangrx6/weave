'use strict';

const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { METRICS_EXTENSION_ID } = require('./runtime.cjs');
const { readUsageCurrencySettings } = require('./request-events.cjs');
const { resolveUsageWindow, localDay } = require('./usage-analytics.cjs');

const text = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const tokens = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

function recordExternalEngineUsage(usage, { database = getStudioDatabase() } = {}) {
  const engine = text(usage?.engine, 160);
  const requestId = text(usage?.requestId, 320);
  if (!engine || engine === 'pi-studio' || !requestId || database.getExtension(METRICS_EXTENSION_ID)?.enabled === false) return false;
  const input = tokens(usage.input), output = tokens(usage.output);
  const cacheRead = tokens(usage.cacheRead), cacheWrite = tokens(usage.cacheWrite);
  const parts = [input, output, cacheRead, cacheWrite];
  const sum = parts.reduce((n, value) => n + (value ?? 0), 0);
  const totalTokens = tokens(usage.totalTokens) ?? (input !== null && output !== null ? tokens(sum) : null);
  const costUsd = Number.isFinite(usage.costUsd) && usage.costUsd >= 0 ? usage.costUsd : null;
  if (totalTokens === null && costUsd === null && parts.every(n => n === null)) return false;
  // Prefer the reported total if a protocol returns contradictory or overlapping components.
  const coherent = totalTokens === null || sum <= totalTokens;
  return database.recordExternalUsage({
    requestId, at: usage.at, workspace: text(usage.workspace, 4096),
    engine, engineName: text(usage.engineName, 160) || engine, modelId: text(usage.modelId, 240),
    agent: text(usage.agent, 160), agentName: text(usage.agentName, 160),
    totalTokens, costUsd, input: coherent ? input : null, output: coherent ? output : null,
    cacheRead: coherent ? cacheRead : null, cacheWrite: coherent ? cacheWrite : null,
  });
}

function totals() {
  return { requests: 0, internalRequests: 0, detailRequests: 0, historicalRequests: 0, pricedRequests: 0, plans: 0, free: 0, missingTokens: 0,
    cost: 0, nativeCny: 0, nativeUsd: 0, totalTokens: 0, input: null, output: null, cacheRead: null, cacheWrite: null,
    eligibleInput: 0, eligibleRead: 0 };
}

const fields = Object.keys(totals());
function add(target, row) {
  for (const field of fields) {
    if (row[field] != null) target[field] = (target[field] ?? 0) + row[field];
  }
}

function finish(row) {
  row.cost = Math.round(row.cost * 1e6) / 1e6;
  row.cacheHitRatio = row.eligibleInput > 0 ? row.eligibleRead / row.eligibleInput : null;
  return row;
}

function group(map, key, label, row, meta) {
  if (!map.has(key)) map.set(key, { key, label, ...meta, ...totals() });
  const target = map.get(key);
  add(target, row);
  return target;
}

function fillAgentNames(agents, db) {
  const unnamed = [...agents.values()].filter(agent => !agent.label);
  if (!unnamed.length) return;
  // Unified team bindings keep only the role ID. Read the same database's
  // profile library once, without triggering any team migrations.
  const { listSubagentProfiles } = require('../subagents/index.cjs');
  const names = new Map(listSubagentProfiles(db).map(role => [role.id, text(role.name, 160)]));
  let anonymous = 0;
  for (const agent of unnamed.sort((a, b) => a.key.localeCompare(b.key))) {
    agent.label = names.get(agent.key) || `未命名智能体 ${++anonymous}`;
  }
}

function internalTotals(row, cacheKnown) {
  const totalInput = row.input + row.cacheRead + row.cacheWrite;
  return {
    ...row, totalTokens: totalInput + row.output, internalRequests: row.requests, detailRequests: row.requests,
    eligibleInput: cacheKnown ? totalInput : 0, eligibleRead: cacheKnown ? row.cacheRead : 0,
    pricedRequests: row.requests - row.unpriced - row.plans - row.free,
  };
}

const bucket = row => JSON.stringify([row.workspace, row.day, row.provider, row.model]);

// Use the durable daily aggregates as the authority. Retained event metadata
// only enriches them; never add request-event tokens to daily tokens again.
function usageDashboard(options = {}) {
  const db = options.database || getStudioDatabase();
  const now = options.now ?? Date.now();
  const window = resolveUsageWindow(options, now);
  const projectIndex = db.usageProjectIndex();
  const scope = { projectIndex, workspace: options.workspace, includeRemoved: options.includeRemoved,
    sinceDay: window.sinceDay, untilDay: window.untilDay || localDay(new Date(now)) };
  const { projects } = projectIndex;
  const providers = new Map(db.listProviders().map(p => [p.id, p.name]));
  const models = new Map(db.listModels().map(m => [m.providerId + '/' + m.modelId, m.name]));
  const { native, external, requests } = db.usageBreakdown(scope);
  const details = new Map();
  for (const entry of requests) {
    const key = bucket(entry);
    if (!details.has(key)) details.set(key, []);
    details.get(key).push(entry);
  }
  const daily = new Map(), range = totals();
  const groups = { model: new Map(), provider: new Map(), project: new Map(), engine: new Map(), agent: new Map() };

  function accumulate(row) {
    add(range, row);
    if (!daily.has(row.day)) daily.set(row.day, { day: row.day, ...totals() });
    add(daily.get(row.day), row);
    const engine = row.engine || 'pi-studio';
    const provider = row.engine ? 'external:' + engine : row.provider;
    const providerName = row.engineName || providers.get(provider) || provider;
    const model = (!row.engine && models.get(provider + '/' + row.model)) || row.model || '未提供模型';
    const source = row.engine ? {} : { providerId: provider };
    const modelGroup = group(groups.model, JSON.stringify([provider, row.model]), model, row,
      { ...source, subtitle: providerName, modelId: row.model });
    modelGroup.daily ??= new Map();
    if (!modelGroup.daily.has(row.day)) modelGroup.daily.set(row.day, { day: row.day, ...totals() });
    add(modelGroup.daily.get(row.day), row);
    group(groups.provider, provider, providerName, row, source);
    group(groups.engine, engine, row.engineName || 'Weave', row);
    const workspace = projectIndex.resolve(row.workspace);
    group(groups.project, workspace, projectIndex.name(workspace), row, { workspace });
  }
  function addAgent(row) {
    const agent = group(groups.agent, row.agent || '', row.agent ? '' : '未归属智能体', row);
    agent.label ||= text(row.agentName, 160);
  }

  for (const row of native) {
    const entries = details.get(bucket(row)) || [];
    const meta = totals();
    for (const entry of entries) add(meta, internalTotals(entry, row.cacheKnown));
    // A pruned day still owns its full usage and USD cost. Only use the
    // surviving events for billing and currency when they fit the aggregate.
    const keys = ['requests', 'input', 'output', 'cacheRead', 'cacheWrite'];
    const complete = keys.every(key => meta[key] === row[key]) && Math.abs(meta.cost - row.cost) < 1e-6;
    const subset = complete || (meta.requests < row.requests && keys.every(key => meta[key] <= row[key])
      && meta.cost <= row.cost + 1e-6);
    const billing = subset ? meta : totals();
    const combined = {
      ...row, totalTokens: row.input + row.output + row.cacheRead + row.cacheWrite,
      eligibleInput: row.cacheKnown ? row.input + row.cacheRead + row.cacheWrite : 0,
      eligibleRead: row.cacheKnown ? row.cacheRead : 0,
      internalRequests: row.requests, detailRequests: meta.requests,
      historicalRequests: row.requests - billing.requests,
      plans: billing.plans, free: billing.free, pricedRequests: billing.pricedRequests,
      nativeCny: billing.nativeCny, nativeUsd: billing.nativeUsd + Math.max(0, row.cost - billing.cost),
      missingTokens: billing.missingTokens,
    };
    if (complete) {
      for (const entry of entries) addAgent(internalTotals(entry, row.cacheKnown));
    } else {
      addAgent(combined);
    }
    accumulate(combined);
  }
  for (const row of external) {
    row.pricedRequests = row.requests - row.unpriced;
    row.nativeUsd = row.cost;
    addAgent(row);
    accumulate(row);
  }
  fillAgentNames(groups.agent, db);
  for (const model of groups.model.values()) {
    model.daily = [...model.daily.values()].map(finish);
  }
  const days = [...daily.values()].map(finish).sort((a, b) => a.day.localeCompare(b.day));
  return {
    generatedAt: now, sinceDay: scope.sinceDay || days[0]?.day || scope.untilDay, untilDay: scope.untilDay,
    collection: { enabled: db.getExtension(METRICS_EXTENSION_ID)?.enabled !== false },
    projects, currency: readUsageCurrencySettings(db), range: finish(range), daily: days,
    groups: Object.fromEntries(Object.entries(groups).map(([key, map]) => [key, [...map.values()].map(finish)])),
  };
}

module.exports = { usageDashboard, recordExternalEngineUsage };
