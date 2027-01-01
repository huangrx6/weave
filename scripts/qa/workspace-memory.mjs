import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

// Sum RSS for the launched Electron tree only. Shared pages can count more than once.
function processTree(root) {
  if (process.platform === 'win32') return {};
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8' });
  const children = new Map();
  const rss = new Map();
  for (const line of rows.trim().split(/\r?\n/)) {
    const [pid, parent, kib] = line.trim().split(/\s+/).map(Number);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(pid);
    rss.set(pid, kib);
  }
  assert.ok(rss.has(root), '未找到本次启动的 Electron 进程');
  const pids = new Set([root]);
  let total = 0;
  for (const pid of pids) {
    total += rss.get(pid);
    for (const child of children.get(pid) ?? []) pids.add(child);
  }
  return { processes: pids.size, rssMiB: Math.round(total / 1024) };
}

// Compare samples at the same UI state. Short post-GC runs do not establish a leak bound.
export async function sampleWorkspaceMemory(page, pid, cycle) {
  const cdp = await page.context().newCDPSession(page);
  const samples = [];
  try {
    for (let round = 0; round <= 6; round++) {
      if (round) await cycle();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await cdp.send('HeapProfiler.collectGarbage');
      const { usedSize } = await cdp.send('Runtime.getHeapUsage');
      const { documents, nodes, jsEventListeners } = await cdp.send('Memory.getDOMCounters');
      assert.ok(usedSize > 0 && documents > 0 && nodes > 0, '未获得有效的渲染进程采样');
      samples.push({ round, ...processTree(pid), heapMiB: Math.round(usedSize / 1048576), documents, nodes, jsEventListeners });
    }
  } finally {
    await cdp.detach();
    console.table(samples);
  }
}
