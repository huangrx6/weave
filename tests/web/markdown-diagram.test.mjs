import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveObjectURL } from 'node:buffer';
import { diagramTheme, renderDiagram } from '../../web/src/shared/markdown/markdown-diagram.ts';

async function renderSvg(source, dark = false, variables) {
  const { src, width, height } = await renderDiagram(source, dark, variables);
  try {
    const blob = resolveObjectURL(src);
    assert.equal(blob.type, 'image/svg+xml');
    assert.ok(width > 0 && height > 0);
    return await blob.text();
  } finally {
    URL.revokeObjectURL(src);
  }
}

test('flowcharts inherit neutral surfaces and retain explicit styles and short Chinese labels', async () => {
  const source = 'flowchart TD\n A[依赖满足后解锁后续线程] -->|通过| B[项目经理汇总]\n style B fill:#123abc,stroke:#abc123';
  for (const dark of [false, true]) {
    const tokens = {
      '--surface-hover': dark ? '#313233' : '#eeeff0',
      '--border-hover': dark ? '#626364' : '#b8b9ba',
      '--text': dark ? '#eeeff0' : '#242526',
    };
    const svg = await renderSvg(source, dark, diagramTheme({ getPropertyValue: key => tokens[key] || '' }));
    assert.doesNotMatch(svg, /linearGradient|drop-shadow\(/);
    for (const color of Object.values(tokens)) assert.ok(svg.includes(color), color);
    assert.match(svg, /依赖满足后解锁后续线程/);
    assert.match(svg, /fill="#123abc"/);
    assert.match(svg, /stroke="#abc123"/);
  }
});

test('Mermaid renders Chinese sequence messages and uses the requested theme per diagram', async () => {
  const source = 'sequenceDiagram\nparticipant U as 用户\nparticipant M as 主进程\nU->>M: 发送消息';
  const [light, dark] = await Promise.all([renderSvg(source), renderSvg(source, true)]);
  for (const svg of [light, dark]) {
    assert.match(svg, /<svg\b/);
    assert.match(svg, /发送消息/);
    assert.match(svg, /主进程/);
  }
  assert.notEqual(light, dark);
});

test('different Mermaid diagram types render independently after a malformed fence', async () => {
  await assert.rejects(renderSvg('flowchart TD\nA --> ['));
  for (const source of [
    'flowchart LR\n A[输入] --> B[输出]',
    'classDiagram\n Thread --> Message',
    'stateDiagram-v2\n [*] --> Ready',
    'erDiagram\n THREAD ||--o{ MESSAGE : owns',
    'gantt\n section Plan\n Draft :a, 2026-01-01, 1d',
    'pie\n "Completed": 75\n "Waiting": 25',
    'mindmap\n  root(主题)\n    分支',
  ]) assert.match(await renderSvg(source), /<svg\b/);
});

test('diagrams cannot activate external links and remote image labels', async () => {
  const svg = await renderSvg('flowchart TD\n A@{img: "https://example.invalid/a.png", label: "A"} --> B\n click B "https://example.invalid/"');
  assert.doesNotMatch(svg, /example\.invalid|<script\b|<foreignObject\b/i);
});
