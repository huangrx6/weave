import { memo, useContext, useLayoutEffect, useRef, type ReactNode } from 'react';
import type { CastField, Slide } from './board-cast';
import { Markdown } from '../../shared/markdown/Markdown';
import { markdownBlocks, visibleText } from './board-local';
import { readingAnchor, restoreReading, watchReadingTarget } from './board-reading-anchor';
import { BlockLayout } from './WhiteboardBlock';

const numbers = '零一二三四五六七八九';
function ordinal(value: string) {
  if (/^\d+$/u.test(value)) return Number(value);
  const [tens, units] = value.split('十');
  return units == null ? numbers.indexOf(tens) : 10 * (numbers.indexOf(tens) || 1) + numbers.indexOf(units);
}

// A link is scoped to a single ordered list. Later rows cannot change the
// interpretation of an earlier one, even if another list starts at one.
const numeral = /[一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九]|\d+/u;
const excluded = /(?:不(?:要|用|必|能|可|需|需要|应|应该|会|得)?|无[须需]|没(?:有必要|有|必要)?|别|禁止|避免|并非|是否|能否|而非|不建议|不允许)(?:再|重新|直接|反复|重复)*\s*$/u;

const stepNumber = new RegExp(String.raw`(?:第\s*(${numeral.source})\s*步|步骤\s*(${numeral.source})(?![\d一二三四五六七八九十]|\.\d))`, 'gu');
const reference = new RegExp(String.raw`(?:返回到?|回到|退回到?|转回|回|重做|重走|再做)\s*[：:]?\s*${stepNumber.source}`, 'gu');
// Bare numbers require both a step column and a movement verb, an
// arrow, or a standalone ordinal. Never link quantities such as “2 件”.
const tableNumber = new RegExp(stepNumber.source + String.raw`|(?<![\d.])([1-9]\d?)(?![\d.])`, 'gu');
function* destinations(text: string, pattern = reference) {
  // Keep offsets intact and ignore only the quoted speech, not a valid
  // return condition on the following line.
  const unquoted = text.replace(/“[^”]*”|「[^」]*」|"[^"]*"/gu, quote => '·'.repeat(quote.length));
  // Invalidating a label or ticket is itself an instruction. Only a
  // correction of the procedure invalidates its destinations.
  const withdrawn = /(?:作废|撤回|更正)[：:]|(?:步骤|流程|规定|前文|操作单)(?:已|全部)?(?:作废|撤回)|撤回(?:上述|前面|之前)/u;
  const references = /[“”「」？?"]|示例|假设/u.test(unquoted) || withdrawn.test(unquoted) ? [] : unquoted.matchAll(pattern);
  // A list of ordinals does not imply a direction. Accept separators
  // only in a whole numeric field, not between quantities in free text.
  const ordinals = /^\s*(?:[1-9]\d?\s*(?:、|，|,|和|及|→|->)\s*)+[1-9]\d?\s*$/u.test(unquoted);
  for (const match of references) {
    if (match[3] && !ordinals) {
      const prefix = unquoted.slice(0, match.index).trimEnd();
      const rest = unquoted.slice(match.index + match[0].length).trimStart();
      const movement = /(?:从|回到?|退回到?|返回到?|继续|再走|重做|执行|转到|接着|→)$/u;
      const sequence = /^(?:→|->)/u.test(rest) || /(?:然后|之后|再|最后|完成后|补齐后|处理后|确认后|更正后)$/u.test(prefix);
      if ((prefix && !movement.test(prefix) && !sequence) ||
        /^(?:[年月日时分秒个张件轮次页号盒枚人本天元组份行列套项倍%％]|小时|分钟|[a-z])/iu.test(rest)) continue;
    }
    const to = ordinal(match[1] || match[2] || match[3]);
    const clause = unquoted.slice(0, match.index).split(/[，,。；;！？\n→]/u).at(-1)!;
    const after = unquoted.slice(match.index + match[0].length).split(/[，,。；;！？\n→]/u, 1)[0];
    if (/(?:不用|无须|不必|无需|不需|不能|禁止|切勿|避免|不可|不应|不要)(?:要|再|重新|反复|重复|另外|单独)*(?:做|执行|重复|重做|重走|重来|再走|返回|回到|退回|补做)|可以跳过|可跳过|作废/u.test(after)
      || excluded.test(clause)
      || /不得|不许|不准|不应|不可|不要|不能|不必|不用|不需|无需|无须|严禁|禁止|切勿|避免|不允许|不建议/u.test(clause)) continue;
    yield { match, to };
  }
}

// A table cell keeps its original emphasis and code. Only the step's
// explicit number is interactive. Never attach a destination to code.
export function StepTableCell({ field, steps }: { field: CastField; steps?: Slide }) {
  const text = field.text;
  let cursor = 0;
  const runs = (field.runs ?? [{ text }]).map(run => {
    const from = cursor;
    cursor += run.text.length;
    return { ...run, from, end: cursor };
  });
  function slice(a: number, b: number) {
    return runs.map(({ from, end, code, bold, italic }) => {
      if (from >= b || end <= a) return null;
      const part = text.slice(Math.max(a, from), Math.min(b, end));
      const value = code ? <code>{part}</code> : part;
      const styled = italic ? <em>{value}</em> : value;
      return bold ? <strong key={from}>{styled}</strong> : <span key={from}>{styled}</span>;
    });
  }
  const chunks: ReactNode[] = [];
  cursor = 0;
  if (steps?.beat) {
    const pattern = /步|接续|接着做/u.test(field.name) ? tableNumber : stepNumber;
    for (const { match, to } of destinations(text, pattern)) {
      const end = match.index + match[0].length;
      const node = steps.nodes.find(item => item.ordinal === to);
      if (!node || runs.some(run => run.code && run.end > match.index && run.from < end)) continue;
      // Give isolated numbers a readable, larger target. Only repeat
      // an exact short heading from the referenced step, never infer it.
      const alone = !text.slice(0, match.index).trim() && /^(?:\s*$|\s*[（(])/u.test(text.slice(end));
      const caption = alone && node.label.length <= 14 && !/[。！？；\n]/u.test(node.label);
      chunks.push(slice(cursor, match.index));
      chunks.push(<ReturnLink key={match.index} to={to} source={steps.beat.start}
        title={'定位到第 ' + to + ' 步 · ' + node.label}>
        {slice(match.index, end)}
        {caption && <span className="case-target">{node.label}</span>}
      </ReturnLink>);
      cursor = end;
    }
  }
  return <span className="cast-response">{chunks}{slice(cursor, text.length)}</span>;
}

function targetOf(button: HTMLElement, ordinal: number, source?: number) {
  const list = source == null ? button.closest('ol.cast-walk')
    : button.closest('.paper-illustrations')?.querySelector('ol.cast-walk[data-step-source="' + source + '"]');
  return list?.querySelector<HTMLElement>(
    ':scope > li[data-step="' + ordinal + '"] > .cast-entry-text > strong');
}

function ReturnLink({ to, children, source, title }: {
  to: number; children: ReactNode; source?: number; title?: string;
}) {
  const camera = useContext(BlockLayout);
  const release = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => () => release.current?.(), []);
  return <button type="button" className="cast-return nodrag nopan" data-return={to} title={title}
    onPointerDown={event => event.stopPropagation()}
    onClick={event => {
      event.stopPropagation();
      const target = targetOf(event.currentTarget, to, source);
      if (!target) return;
      target.tabIndex = -1;
      const host = target.closest<HTMLElement>('.turn-content-scroll');
      if (camera) camera.reveal(target);
      else if (host) {
        const box = host.getBoundingClientRect();
        const row = target.getBoundingClientRect();
        if (box.height && (row.top < box.top + 48 || row.bottom > box.bottom - 24)) {
          host.scrollTop += (row.top - box.top) * host.offsetHeight / box.height - 64;
        }
      } else target.scrollIntoView({ block: 'nearest' });
      target.focus({ preventScroll: true });
      release.current?.();
      if (host && !camera && target.closest('.board-reading[data-live]')) {
        const anchor = readingAnchor(host, target);
        release.current = watchReadingTarget(host, target, () => {
          if (document.activeElement === target) restoreReading(host, anchor);
          else release.current?.();
        });
      }
    }}>
    {source == null && <svg viewBox="0 0 24 20" aria-hidden="true"><path d="M9 2L3 8L10 13M4 8Q22 5 21 13Q21 18 14 18"/></svg>}
    {children}
  </button>;
}

export const StepLine = memo(function StepLine({ source, start, current }: {
  source: string; start: number; current: number;
}) {
  // Some answers put the Markdown break marker on the next line. Limit
  // repair to a lone marker before prose. The source quote is unchanged.
  const display = source.includes('`') ? source : source.replace(/\r?\n[ \t]*\\[ \t]+(?=\p{Script=Han})/gu, '  \n');
  const fallback = <Markdown>{display}</Markdown>;
  if (!/→|(?:回到?|重做|重走|再做)[\s*_：:]*(?:第|步骤)/u.test(source)) return fallback;
  const blocks = markdownBlocks(display);
  const p = blocks[0];
  if (blocks.length !== 1 || p.type !== 'paragraph' || !p.children.every(n => n.type === 'text' || n.type === 'break' ||
    (n.type === 'strong' || n.type === 'emphasis') && n.children.every(child => child.type === 'text'))) return fallback;
  const text = p.children.map(n => n.type === 'break' ? '\n' : visibleText(n)).join('');
  const chunks: ReactNode[] = [];
  let cursor = 0;
  const runs = p.children.map(n => {
    const from = cursor;
    cursor += n.type === 'break' ? 1 : visibleText(n).length;
    return { from, end: cursor, type: n.type };
  });
  function slice(a: number, b: number) {
    return runs.map(({ from, end, type }) => {
      if (from >= b || end <= a) return null;
      if (type === 'break') return <br key={from} />;
      const value = text.slice(Math.max(a, from), Math.min(b, end)).split(/(→)/u)
        .map((part, i) => part === '→' ? <span key={i} className="cast-next">{part}</span> : part);
      return type === 'strong' ? <strong key={from}>{value}</strong> : type === 'emphasis' ? <em key={from}>{value}</em> : value;
    });
  }
  cursor = 0;
  for (const { match, to } of destinations(text)) {
    if (to < start || to > current) continue;
    chunks.push(slice(cursor, match.index));
    cursor = match.index + match[0].length;
    chunks.push(<ReturnLink key={match.index} to={to}>{slice(match.index, cursor)}</ReturnLink>);
  }
  if (!chunks.length && !text.includes('→')) return fallback;
  chunks.push(slice(cursor, text.length));
  return <div className="cast-directions">{chunks}</div>;
});

// Draw in the landmark's local coordinates, independent of board zoom.
// Keep the gutter fixed and redraw only on row resize or a new route.
export function useStepRoutes(source: string) {
  const walk = useRef<HTMLOListElement>(null);
  useLayoutEffect(() => {
    const list = walk.current!;
    if (!list.hasAttribute('data-stacked')) return;
    const rows = Array.from(list.children);
    const routes = rows.flatMap(row => {
      const links = Array.from(row.querySelectorAll<HTMLElement>('.cast-return'));
      const path = row.querySelector<SVGPathElement>('.cast-loop path');
      if (!links.length || !path) {
        path?.removeAttribute('d');
        return [];
      }
      const origin = path.closest<HTMLElement>('.cast-landmark')!;
      return [{ links, path, origin, from: Number(row.getAttribute('data-step')) }];
    });
    if (!routes.length) return;
    const draw = () => {
      const selected = list.querySelector('.cast-return:hover') || list.querySelector('.cast-return:focus');
      const occupied = new Set<number>();
      // Reserve the selected path first. Unrelated arrows stay in place.
      const active = routes.find(route => route.links.some(link => link === selected));
      const ordered = active ? [active, ...routes.filter(route => route !== active)] : routes;
      const paths = ordered.map(({ links, origin, from, path }) => {
        const link = links.find(el => el === selected) ?? links[0];
        const to = Number(link.dataset.return);
        const target = rows[to - list.start]?.querySelector<HTMLElement>('.cast-landmark');
        const box = origin.getBoundingClientRect();
        let d = '';
        if (target && box.height) {
          const y = (target.getBoundingClientRect().top - box.top) * origin.offsetHeight / box.height;
          const crossed = Array.from({ length: from - to }, (_, i) => to + i);
          if (from === to) d = 'M4 10C-25 23 -24 -25 1 -8M-7 -8L1 -8L-1 -16';
          else if (y < 0 && !crossed.some(n => occupied.has(n))) {
            d = `M2 -6Q-22 -6 -22 -23V${y + 24}Q-22 ${y + 6} 0 ${y + 6}l-7 -5m7 5l-7 5`;
            crossed.forEach(n => occupied.add(n));
          }
        }
        return { path, d };
      });
      for (const { path, d } of paths) {
        if (path.getAttribute('d') !== d) path.setAttribute('d', d);
      }
    };
    const observer = new ResizeObserver(draw);
    for (const row of rows) observer.observe(row);
    draw();
    const events = ['focusin', 'focusout', 'pointerenter', 'pointerleave'];
    const links = routes.flatMap(route => route.links);
    for (const link of links) for (const name of events) link.addEventListener(name, draw);
    return () => {
      observer.disconnect();
      for (const link of links) for (const name of events) link.removeEventListener(name, draw);
    };
  }, [source]);
  return walk;
}
