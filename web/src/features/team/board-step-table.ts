import type { TableRow } from 'mdast';
import { cellText } from './board-entity-table.ts';

const destination = /退回|回到|返回(?!值|码|数据|结果|内容|类型)|回退|继续|接着|接续|重做|重新开始|恢复到|哪一?步|第几步|步骤号|下一步|起点|重走/u;
// A reference in a note or an explicit exemption is not a next action.
export const stepNoteColumn = /不(?:用|必|可|应|要|需|得|能|重复|再)|无[须需]|免做|跳过|避免|禁止|省略|保留|错误做法|待定|示例|备注|提醒|注意/u;
const situation = /情况|情形|问题|异常|错误|场景|状况|遇到|发现|条件|差错|故障|退回原因|出错|返工|触发/u;

// Classify the table from its headings, not the most recently streamed
// row. A route is a correspondence, not a comparison between alternatives.
// A separate number column is only a route if the header names a
// procedure. A generic index could just number the alternatives.
const procedure = /^(?:步骤(?:号|编号|序号)?|步序|步号|第几步|step(?:\s*(?:no\.?|#))?)$/iu;

// A diagnosis keeps all its observations beside its cause. Deciding from
// headers alone keeps the first complete row in place as later rows arrive.
const cause = /^(?:(?:可能的?|常见的?|潜在的?|具体的?|主要的?)?(?:原因|成因|根因|诱因|故障点)|(?:possible )?(?:root )?causes?)$/iu;
const clue = /现象|迹象|机理|机制|症状|表现|特征|线索|辨别|辨认|区分|区别|识别|判断|验证|symptoms?|signs?|clues?|mechanism/iu;

export function sectionTable(rows: TableRow[]) {
  const columns = rows[0]?.children.map(cell => cellText(cell)?.trim() ?? '') ?? [];
  const numbered = procedure.test(columns[0]);
  const reasons = cause.test(columns[0]) && columns.slice(1).some(s => clue.test(s));
  if (columns.length < 2 || columns.length > 4 || rows.length > 33 ||
    (!reasons && !numbered && !(situation.test(columns[0]) && columns.slice(1).some(name => !stepNoteColumn.test(name) && destination.test(name)))) ||
    new Set(columns).size !== columns.length ||
    columns.some(name => !name || name.length > 40 || /示例|举例|假设|误区|错误做法|撤回|预测|待定/u.test(name))) return;
  if (!rows.every(row => row.children.length === columns.length && row.children.every(cell => {
    const text = cellText(cell);
    return text !== undefined && text.length <= 300 && !/https?:\/\//iu.test(text);
  }))) return;
  if (reasons && rows.slice(1).some(row => !cellText(row.children[0])!.trim())) return;
  if (!numbered) return { columns, reasons };
  const numbers = rows.slice(1).map(row => {
    const label = cellText(row.children[0])!.trim();
    if (!cellText(row.children[1])!.trim() || row.children[0].children.some(n => n.type === 'inlineCode')) return NaN;
    return Number(/^(?:第\s*)?([1-9]\d?)\s*步?$/u.exec(label)?.[1]);
  });
  if (numbers.every((n, i) => n === numbers[0] + i)) return { columns, numbers };
}

// Bind only across an adjacent caption or short reminder. A second list,
// procedure, arbitrary chapter, or example is a new scope for step numbers.
export function connectsSteps(gap: string) {
  if (gap.length > 260 || /示例|例子|假设|更正[：:]|撤回|作废|另一|其他流程|另一套|前述无效/u.test(gap)) return false;
  let headings = 0;
  return gap.split(/\r?\n/u).every(line => {
    const s = line.trim();
    if (!s || /^(?:-{3,}|\*{3,}|_{3,})$/u.test(s)) return true;
    if (/^(?:\d+[.)、]|[-+*]\s|[|`~]|\*\*第?\d)/u.test(s)) return false;
    if (s.startsWith('#')) return ++headings === 1 && /处理|问题|异常|差错|错误|情况|退回|返工|继续|场景|速查|怎么办|重做/u.test(s);
    return /^(?:>\s*)?(?:\*\*)?(?:提示|注意|提醒|说明|原则|记住|特别提醒|遇到|常见|处理|如果|碰到|(?:[一二三四五六七八九十0-9]+[、.．]\s*)?(?:异常|例外|问题|出错|返工|情况|差错))/u.test(s);
  });
}
