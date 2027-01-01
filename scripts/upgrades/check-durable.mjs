#!/usr/bin/env node
/**
 * 检查 Pi Durable 家族是否有新版本，并打印从锁定版本到最新版本之间的
 * CHANGELOG 条目。
 *
 *   node scripts/upgrades/check-durable.mjs           # 只报告
 *   node scripts/upgrades/check-durable.mjs --check   # 有更新时退出码 1，检查不完整时 2
 *   node scripts/upgrades/check-durable.mjs --json    # 机器可读
 *
 * 上游按周发版且 minor 带破坏性变更，所以升级前必须先读这份摘要，再检查运行时集成与回归测试。
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PACKAGE_PREFIX = '@earendil-works/';
const run = promisify(execFile);
const HELP = `用法  node scripts/upgrades/check-durable.mjs [--check] [--json]
  --check    无更新时退出码为 0，有更新时为 1，任一版本无法确认时为 2
  --json     输出版本、更新数和无法确认的包数
  -h, --help 显示帮助并退出`;

function readPinnedVersions() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const pinned = {};
  for (const field of ['dependencies', 'devDependencies']) {
    for (const [name, range] of Object.entries(pkg[field] || {})) {
      if (!name.startsWith(PACKAGE_PREFIX)) continue;
      pinned[name] = String(range).replace(/^[^\d]*/, '');
    }
  }
  return pinned;
}

async function latestVersion(name, cache, exec) {
  try {
    // A fresh metadata cache prevents npm falling back to stale tags offline.
    const { stdout } = await exec('npm', [
      'view', name, 'dist-tags', '--json', '--fetch-retries=0', '--fetch-timeout=5000', '--cache', cache,
    ], { timeout: 8000, killSignal: 'SIGKILL' });
    const { latest } = JSON.parse(stdout);
    if (typeof latest === 'string' && /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(latest)) return latest;
  } catch {
    // Raw npm errors can include private registry URLs and local paths.
  }
  return null;
}

function compareVersions(left, right) {
  const a = String(left).split('.').map((part) => Number.parseInt(part, 10) || 0);
  const b = String(right).split('.').map((part) => Number.parseInt(part, 10) || 0);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const diff = (a[index] || 0) - (b[index] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

/** 把 CHANGELOG 切成 `## [x.y.z]` 开头的段落。 */
function splitChangelog(text) {
  const sections = [];
  let current;
  for (const line of text.split(/\r?\n/)) {
    const match = /^##\s+\[([^\]]+)\]/.exec(line);
    if (match) {
      if (current) sections.push(current);
      current = { version: match[1], lines: [line] };
      continue;
    }
    if (current) current.lines.push(line);
  }
  if (current) sections.push(current);
  return sections;
}

async function readChangelog(name, version, exec) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-upgrade-'));
  try {
    await exec('npm', ['pack', `${name}@${version}`, '--pack-destination', directory,
      '--ignore-scripts', '--fetch-retries=0', '--fetch-timeout=10000'], { timeout: 15000, killSignal: 'SIGKILL' });
    const tarball = fs.readdirSync(directory).find((file) => file.endsWith('.tgz'));
    if (!tarball) return undefined;
    const { stdout } = await exec('tar', ['-xOzf', path.join(directory, tarball), 'package/CHANGELOG.md'],
      { timeout: 5000, maxBuffer: 4 * 1024 * 1024 });
    return stdout;
  } catch {
    return undefined;
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function summarize(name, pinned, latest, exec) {
  const entry = {
    package: name,
    pinned,
    latest,
    updated: false,
    sections: [],
    notes: [],
  };
  if (latest === null) {
    entry.notes.push('未取得有效的 npm latest 版本，请检查网络和 registry 配置后重试');
    return entry;
  }
  if (compareVersions(latest, pinned) <= 0) return entry;

  entry.updated = true;
  const changelog = await readChangelog(name, latest, exec);
  if (changelog === undefined) {
    entry.notes.push('无法读取包内 CHANGELOG.md');
    return entry;
  }
  for (const section of splitChangelog(changelog)) {
    if (compareVersions(section.version, pinned) > 0
      && compareVersions(section.version, latest) <= 0) {
      entry.sections.push({ version: section.version, text: section.lines.join('\n').trimEnd() });
    }
  }
  if (entry.sections.length === 0) entry.notes.push('CHANGELOG 中没有对应版本的条目');
  return entry;
}

function printReport(results, updated, unknownCount, log) {
  log('Pi Durable 家族版本检查\n');
  for (const entry of results) {
    const state = entry.latest === null ? '无法确认'
      : entry.updated ? `→ ${entry.latest}（有新版本）` : '已是最新';
    log(`  ${entry.package.padEnd(34)} ${String(entry.pinned).padEnd(10)} ${state}`);
    for (const note of entry.notes) log(`      ! ${note}`);
  }

  if (unknownCount) log(`\n${unknownCount} 个包的最新版本无法确认，检查结果不完整。`);
  if (updated.length === 0) {
    if (!unknownCount) log('\n没有需要处理的更新。');
  } else {
    log(`\n${updated.length} 个包有更新。以下是 CHANGELOG 摘要：\n`);
    for (const entry of updated) {
      log('='.repeat(72));
      log(`${entry.package}  ${entry.pinned} → ${entry.latest}`);
      log('='.repeat(72));
      for (const section of entry.sections) {
        log(`\n${section.text}\n`);
      }
    }
    log('='.repeat(72));
    log('\n请核对变更记录与本地运行时的调用点，先在隔离副本中验证兼容性。');
  }
}

export async function checkDurable(args, { exec = run, log = console.log } = {}) {
  if (args.includes('--help') || args.includes('-h')) {
    log(HELP);
    return 0;
  }
  const pinned = readPinnedVersions();
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-upgrade-cache-'));
  let results;
  try {
    results = await Promise.all(Object.keys(pinned).sort().map(async name =>
      summarize(name, pinned[name], await latestVersion(name, cache, exec), exec)));
  } finally {
    fs.rmSync(cache, { recursive: true, force: true });
  }
  const updated = results.filter(entry => entry.updated);
  const unknownCount = results.filter(entry => entry.latest === null).length;
  if (args.includes('--json')) {
    log(JSON.stringify({ results, updatedCount: updated.length, unknownCount }, null, 2));
  } else {
    printReport(results, updated, unknownCount, log);
  }
  if (!args.includes('--check')) return 0;
  return unknownCount ? 2 : updated.length ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await checkDurable(process.argv.slice(2));
