import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as events from '../../web/src/features/usage/request-events-presentation.ts';
import * as usage from '../../web/src/features/usage/usage-presentation.ts';

const require = createRequire(import.meta.url);
const serverReact = { ...React, useLayoutEffect: React.useEffect };
function compile(file, dependencies = {}) {
  const source = fs.readFileSync(new URL('../../web/src/' + file, import.meta.url), 'utf8');
  const context = { exports: {}, require(id) {
    if (id === 'react') return serverReact;
    if (id.endsWith('.css')) return {};
    return dependencies[id] ?? require(id);
  } };
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context);
  return context.exports;
}
const { UsageTrend } = compile('features/usage/UsageTrend.tsx', {
  './usage-presentation': usage,
  './request-events-presentation': events,
});
const row = { day: '2026-04-01', totalTokens: 2000, requests: 1, cost: 0, pricedRequests: 0, cacheHitRatio: null };
const render = (daily, options = {}) => renderToStaticMarkup(React.createElement(UsageTrend, {
  daily, sinceDay: row.day, untilDay: '2026-04-07', currency: 'USD', fxRate: 7, ...options,
}));
const cell = (html, day) => html.match(new RegExp('<button [^>]*data-date="' + day + '"[^>]*>'))?.[0];

test('yearly calendar uses Monday columns and one tab stop, without a second metric selector', () => {
  const html = render([row], { untilDay: '2027-03-31' });
  assert.match(html, /data-metric="tokens" data-layout="weeks"/);
  assert.equal(html.match(/<button /g).length, 365);
  assert.equal(html.match(/tabindex="0"/g).length, 1);
  assert.match(cell(html, row.day), /grid-row-start:3/);
  assert.match(cell(html, row.day), /data-level="4"/);
  assert.match(html, /usage-trend-months/);
  assert.match(html, /usage-legend-scale/);
  assert.doesNotMatch(html, /usage-trend-bar|settings-segments/);
});

test('short ranges use a daily strip and show all known metrics together', () => {
  const active = { ...row, requests: 5, cacheHitRatio: .8 };
  for (const days of [7, 30]) {
    const html = render([active], { untilDay: '2026-04-' + String(days).padStart(2, '0'), metric: 'requests' });
    assert.match(html, /data-metric="requests" data-layout="strip"/);
    assert.equal(html.match(/data-date=/g).length, days);
    assert.match(html, /2026-04-01，2,000 Token，命中率 80.0%，5 次调用/);
    assert.match(html, /<time dateTime="2026-04-01">2026-04-01<\/time>/i);
    assert.match(html, /data-field="tokens">2,000 Token/);
    assert.match(html, /data-field="cache">命中率 80.0%/);
    assert.match(html, /data-field="requests">5 次调用/);
    assert.doesNotMatch(html, /usage-trend-weekdays/);
  }
});

test('cache heat keeps a fixed 100% scale and distinguishes missing, inactive and zero-hit days', () => {
  const html = render([row, { ...row, day: '2026-04-03', cacheHitRatio: 0 },
    { ...row, day: '2026-04-04', cacheHitRatio: .4 }], { metric: 'cache' });
  assert.match(cell(html, row.day), /命中率 未提供.*data-unknown="true"/);
  assert.match(cell(html, '2026-04-02'), /无调用/);
  assert.doesNotMatch(cell(html, '2026-04-02'), /data-level|data-unknown/);
  assert.match(cell(html, '2026-04-03'), /命中率 0%.*data-level="0"/);
  assert.match(cell(html, '2026-04-04'), /命中率 40.0%.*data-level="2"/);
  assert.match(html, /100%/);
  assert.match(render([row], { metric: 'cache' }), /未提供缓存命中率/);
});

test('cost uses the displayed currency, retaining native CNY and distinguishing unknown from reported zero', () => {
  const html = render([row, { ...row, day: '2026-04-02', pricedRequests: 1 },
    { ...row, day: '2026-04-03', requests: 2, pricedRequests: 1, cost: 1, nativeCny: 3, nativeUsd: .5 }],
    { metric: 'cost', currency: 'CNY' });
  assert.match(cell(html, row.day), /费用未提供.*data-unknown="true"/);
  assert.match(cell(html, '2026-04-02'), /¥0.*data-level="0"/);
  assert.match(cell(html, '2026-04-03'), /¥6\.50（部分）.*data-level="4"/);
  assert.match(html, /data-field="cost">¥6\.50（部分）/);
  const covered = render([{ ...row, plans: 1 }, { ...row, day: '2026-04-02', free: 1 }]);
  assert.match(cell(covered, row.day), /套餐内/);
  assert.match(cell(covered, '2026-04-02'), /免费/);
  assert.doesNotMatch(covered, /费用未提供/);
});

test('all days remain inspectable in place, without duplicating the request list on the usage page', () => {
  const external = { ...row, internalRequests: 0 };
  const historical = { ...row, internalRequests: 1, detailRequests: 0 };
  for (const day of [row, external, historical]) {
    const html = render([day], { untilDay: '2026-06-29' });
    assert.equal(html.match(/data-date=/g).length, 90);
    assert.match(cell(html, row.day), /aria-pressed="true"/);
    assert.doesNotMatch(html, /查看调用记录|查看当日调用记录/);
    assert.equal(render([day], { untilDay: row.day }), '');
  }
  assert.equal(render([]), '');
});

test('unreported tokens stay unknown and an excessive range cannot create an unbounded calendar', () => {
  const missing = { ...row, missingTokens: 1, totalTokens: 0 };
  assert.match(render([missing]), /未提供 Token 用量/);
  const partial = { ...row, day: '2026-04-02', requests: 2, missingTokens: 1 };
  const html = render([missing, partial], { sinceDay: '1900-01-01', untilDay: partial.day });
  assert.equal(html.match(/data-date=/g).length, 3660);
  assert.match(cell(html, row.day), /Token 未提供/);
  assert.match(cell(html, partial.day), /2,000 Token（部分）/);
});

const { UsageInsights } = compile('features/usage/UsageInsights.tsx', {
  './usage-presentation': usage,
  './request-events-presentation': events,
});
function insights(range, daily = []) {
  return renderToStaticMarkup(React.createElement(UsageInsights, {
    snapshot: { range, daily, untilDay: '2026-01-09' },
  }));
}

test('token shares use reported totals, keep real zeroes and preserve external totals without inventing cache data', () => {
  const range = { requests: 4, internalRequests: 3, missingTokens: 0, totalTokens: 1000,
    cacheRead: 800, cacheWrite: 0, input: 100, output: 50, cacheHitRatio: 800 / 900 };
  const html = insights(range);
  assert.match(html, /缓存读取<\/dt><dd>800<\/dd><dd>80%/);
  assert.match(html, /缓存写入<\/dt><dd>0<\/dd><dd>0%/);
  assert.match(html, /未分类<\/dt><dd>50<\/dd><dd>5%/);
  const totalOnly = { requests: 1, internalRequests: 0, missingTokens: 0, totalTokens: 1000 };
  assert.match(insights(totalOnly), /未分类<\/dt><dd>1,000/);
  assert.doesNotMatch(insights(totalOnly), /缓存读取|缓存写入|未命中输入/);
  const partial = insights({ ...range, missingTokens: 1 });
  assert.match(partial, /部分上报/);
  assert.doesNotMatch(partial, /%|未分类|usage-composition-bar/);
  assert.equal(insights({ ...totalOnly, missingTokens: 1, totalTokens: 0 }), '');
});

test('recent days show the latest seven daily rates inline, preserving missing and zero values', () => {
  const daily = Array.from({ length: 8 }, (_, i) => ({
    ...row, day: '2026-01-0' + (i + 1), missingTokens: 0, detailRequests: 0,
  }));
  daily[7] = { ...daily[7], detailRequests: 1, cacheHitRatio: .942 };
  daily[6] = { ...daily[6], cacheHitRatio: 0 };
  daily[5] = { ...daily[5], missingTokens: 1, totalTokens: 0 };
  assert.doesNotMatch(insights(row, daily.slice(0, 1)), /usage-active-days/);
  const html = insights(row, daily);
  assert.deepEqual([...html.matchAll(/data-date="(.*?)"/g)].map(m => m[1]), daily.slice(1).reverse().map(d => d.day));
  assert.doesNotMatch(html, /<button /);
  assert.match(html, /2026-01-08 · 2,000 Token · 缓存命中率 94.2%/);
  assert.match(html, /2026-01-07 · 2,000 Token · 缓存命中率 0%/);
  assert.match(html, /2026-01-06 · 未提供 Token · 缓存命中率 —/);
});

const chartDependencies = { './usage-presentation': usage, './request-events-presentation': events };
const charts = compile('features/usage/UsageBreakdownCharts.tsx', chartDependencies);
const { UsageBreakdown } = compile('features/usage/UsageBreakdown.tsx', {
  ...chartDependencies, './UsageBreakdownCharts': charts,
  '../../shared/ui/useDisclosure': { Disclosure: ({ open, children }) => open ? children() : null },
});
const pricing = { currency: 'USD', fxRate: 7 };
const reported = { ...row, key: '', label: '演示', internalRequests: 1, missingTokens: 0, historicalRequests: 0,
  plans: 1, free: 0, input: 900, cacheRead: 100, output: 1000, cacheWrite: 0, eligibleRead: 100, eligibleInput: 1000,
  nativeUsd: 0, nativeCny: 0, cacheHitRatio: .1 };
const daily = [reported, { ...reported, day: '2026-04-03' }];

test('usage shows all five comparisons together without five copies of the calendar or links to request history', () => {
  const dimensions = ['model', 'project', 'agent', 'provider', 'engine'];
  const groups = Object.fromEntries(dimensions.map(key => [key, [{ ...reported, daily: key === 'model' ? daily : undefined }]]));
  const snapshot = { sinceDay: row.day, untilDay: '2026-04-04', range: reported, groups, daily };
  const html = renderToStaticMarkup(React.createElement(UsageBreakdown, { snapshot, pricing, metric: 'tokens' }));
  assert.deepEqual([...html.matchAll(/data-dimension="(.*?)"/g)].map(m => m[1]), dimensions);
  assert.deepEqual([...html.matchAll(/data-chart="(.*?)"/g)].map(m => m[1]), ['trend', 'bar', 'dot', 'ring', 'stack']);
  assert.equal(html.match(/settings-preference-card usage-dimension/g).length, 5);
  assert.equal(html.match(/usage-source-row/g).length, 2);
  assert.equal(html.match(/aria-expanded="false"/g).length, 5);
  assert.equal(html.match(/usage-col-totalTokens/g).length, 6);
  assert.doesNotMatch(html, /usage-col-cost|usage-trend-calendar|调用记录|查看趋势|收起趋势|统计维度/);
});

test('multi-source comparisons keep aligned tables and omit redundant header summaries', () => {
  const range = { ...reported, totalTokens: 5000, requests: 7, missingTokens: 1 };
  const rows = [2000, 1250, 750, 500, 300, 200, 0].map((totalTokens, i) => ({
    ...reported, label: '模型 ' + i, key: String(i), totalTokens, missingTokens: i === 6 ? 1 : 0,
  }));
  const groups = { model: rows, project: [reported], agent: [reported], provider: rows, engine: [reported] };
  const html = renderToStaticMarkup(React.createElement(UsageBreakdown, {
    snapshot: { range, groups, daily }, pricing, metric: 'tokens',
  }));
  assert.match(html, /查看全部 7 项/);
  assert.equal(html.match(/usage-column-labels/g).length, 5);
  assert.doesNotMatch(html, /usage-source-row|占已上报 Token 的|占 Token 总量的/);
});

test('model intervals share dates, preserve gaps and distinguish unavailable, zero and partial readings', () => {
  const intervals = usage.modelIntervals({ daily });
  const data = { daily: [{ ...daily[1], requests: 2, missingTokens: 1, totalTokens: 0 }, { ...reported, missingTokens: 1 }] };
  const points = charts.modelTrend(intervals, data, 'tokens', pricing);
  assert.equal(points.length, 3);
  assert.equal(points[0].label, '未提供');
  assert.equal(points[0].unknown, true);
  assert.equal(points[1].label, '无调用');
  assert.equal(points[2].value, 0);
  assert.equal(points[2].label, '0 Token（部分）');
  assert.equal(usage.modelIntervals({ daily: [reported], sinceDay: row.day, untilDay: row.day }).length, 0);
  assert.equal(usage.reportedAverage({ ...reported, requests: 3, missingTokens: 1 }), 1000);
  assert.equal(usage.reportedAverage({ ...reported, missingTokens: 1 }), null);
});

test('long model trends use bounded, input-weighted intervals and respect native currency', () => {
  const intervals = usage.modelIntervals({ daily: [reported, { ...reported, day: '2027-03-31' }] });
  const data = { daily: [{ ...reported, day: '2026-04-02', eligibleInput: 200, eligibleRead: 200, pricedRequests: 1, nativeCny: 2, nativeUsd: 1 }, reported] };
  assert.ok(intervals.length <= 31);
  assert.equal(intervals.at(-1).end, '2027-03-31');
  assert.equal(charts.modelTrend(intervals, data, 'cache', pricing)[0].value, .25);
  assert.equal(charts.modelTrend(intervals, data, 'requests', pricing)[0].value, 2);
  assert.equal(charts.modelTrend(intervals, data, 'cost', { ...pricing, currency: 'CNY' })[0].label, '¥9.00（部分）');
});
