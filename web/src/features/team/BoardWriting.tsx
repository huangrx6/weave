import { readDrawing } from './board-ink-source';
import { characterPaper, characterStroke } from './board-character-drawing';
import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import { Markdown } from '../../shared/markdown/Markdown';
import { inkBlock, markdownBlocks, visibleText } from './board-local';

// Only a closed GFM header gives the current pen stroke a column.
// Keep unfinished cells out of both the diagram and its source offsets.
function lastHeader(paper: string) {
  if (!paper || !paper.slice(paper.lastIndexOf('\n') + 1).includes('|')) return;
  const table = markdownBlocks(paper).at(-1);
  if (table?.type !== 'table' || table.position?.end.offset !== paper.length) return;
  const names = table.children[0].children.map(cell => visibleText(cell).trim());
  // Comparison tables often leave the corner above the row labels blank.
  if (names.length >= 2 && names.length <= 10 &&
    names.every((name, i) => (i === 0 || name) && name.length <= 32)) return names;
}

function currentCell(headers: string[] | undefined, text: string) {
  if (!headers || !text.startsWith('|') || text.includes('\n')) return;
  const values = text.slice(1).split(/(?<!\\)\|/u);
  // Keep the last populated cell in view while its delimiter arrives.
  let column = values.length - 1;
  while (column > 0 && !values[column].trim()) column--;
  if (column >= headers.length) return;
  const row = values[0].trim().replace(/^\*\*([^*]+)\*\*$/u, '$1');
  const subject = column > 0 && row.length <= 32 && !/[`_*<>[\]\\]/u.test(row) ? row : '';
  return { column, subject, name: headers[column], value: values[column].trim().replace(/\\\|/gu, '|') };
}

// Keep the in-progress pen on the latest public words. Structural tokens
// live in the exact source disclosure, not in the reader's caption.
function graphHeader(paper: string) {
  if (!paper || !/^ {0,3}(?:\x60{3,}|~{3,})(?:weave|mermaid|text|plain|plaintext|ascii|md|markdown)?[ \t]*$/imu.test(paper)) return;
  const block = markdownBlocks(paper).at(-1);
  if (block?.type !== 'code') return;
  if (characterPaper(block)) return 'character';
  if (inkBlock(block)) return { sheet: readDrawing(block.value) };
  if (block.lang?.toLowerCase() !== 'mermaid') return;
  return block.value.trimStart().split(/\s+/u, 1)[0];
}

function graphStroke(header: ReturnType<typeof graphHeader>, text: string) {
  if (typeof header === 'object') {
    if (/^ {0,3}(?:`+|~+)$/.test(text)) return '';
    // Never register a partial name. Expand only references from committed rows.
    const words = text.split(/(\[[^\]]*\]?|【[^】]*】?|\{[^}]*\}?|<->|--?>|→|↔|[:：]|\s+[+＋]\s+)/u);
    let result = '';
    for (const [i, word] of words.entries()) {
      if (word === ':' || word === '：') return result + words.slice(i).join('');
      if (/^[\[【{]/u.test(word)) result += word.replace(/^[\[【{]|[\]】}]$/gu, '');
      else if (!/^[\[【{]/u.test(words[i+1] ?? '')) {
        const id = word.trim();
        const ref = !header.sheet?.conflicts.includes(id) && header.sheet?.points.find(p => p.code === id);
        result += ref ? ref.name : word;
      }
    }
    return result || '正在描线';
  }
  if (header === 'character') {
    return characterStroke(text) || '正在描线';
  }
  if (header === 'flowchart' || header === 'graph') {
    const name = text.match(/.*(?:\[|\{|\()([^\[\]{}()]*)[\])}]*\s*$/u)?.[1];
    return name?.replace(/<br\s*\/?>/giu, ' ').replace(/^"|"$/gu, '').trim() || '正在连接流程节点';
  }
  if (header === 'erDiagram') {
    if (/[|}]/u.test(text)) return text.split(/[:：]/u)[1]?.replace(/"/gu, '').trim() || '正在标注关系';
    return text.replace(/[{}]/gu, '').trim() || '正在整理实体';
  }
}

// Use a bounded baseline for the pen. Updating a word must not reflow the
// chapter above it. Long fragments scroll locally until the row closes.
export const BoardWriting = memo(function BoardWriting({ text, literal, paper }: { text: string; literal?: boolean; paper: string }) {
  const line = useRef<HTMLDivElement>(null);
  const prefix = !literal && text.startsWith('|') ? paper : '';
  const code = literal ? paper : '';
  const header = useMemo(() => graphHeader(code), [code]);
  const graph = graphStroke(header, text);
  const headers = useMemo(() => lastHeader(prefix), [prefix]);
  const cell = currentCell(headers, text);
  const phrase = cell?.value ?? text;
  // Close paired emphasis only in the transient preview. The original
  // characters stay untouched for Markdown parsing on the paper.
  const marks = phrase.match(/\*\*/gu);
  const visible = marks && marks.length % 2 && !phrase.includes('`')
    ? phrase.replace(/\*\*([^*]*)$/u, '$1') : phrase;
  useLayoutEffect(() => {
    const el = line.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [text]);
  return <aside className="board-writing" aria-label="正在书写">
    <svg viewBox="0 0 34 34" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
      <path d="M5 28L8 19L23 4Q26 1 30 6L30 9L14 25Z" fill="var(--wb-peach)" />
      <path d="M9 19L14 24M20 8L26 13M4 30Q13 28 29 30" />
    </svg>
    {cell?.name && <span className="writing-field" data-column={cell.column}>
      {cell.subject && <span>{cell.subject}</span>}
      <span>{cell.name}</span>
    </span>}
    <div ref={line}>{graph ?? (literal ? <code>{text}</code> : visible && <Markdown streaming codeChrome={false}>{visible}</Markdown>)}</div>
  </aside>;
});
