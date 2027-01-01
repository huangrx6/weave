import { canResolve, type ReaderDocument, type ReaderMaterial } from '../reader/material.ts';
import type { SourceBody, SourceSummary } from './board-contract.ts';
import { materialIssue } from './materials.ts';
import { readerSections } from './reader-markdown.ts';
import { sourceSummary, visiblePassages } from './source-selection.ts';

// Each visible slice gets a distinct reader block. Mapping back to the
// immutable version is essential when two excerpts are from the same block.
export function readerSource(body: SourceBody) {
  const visible = visiblePassages(body);
  const passages: ReturnType<typeof readerSections> = visible.filter(block => block.role !== 'question').flatMap(block =>
    body.ranges || body.status !== 'complete' ? [block] : readerSections(block));
  const document: ReaderDocument = {
    scopeKey: body.roomId, sourceId: body.sourceId, versionId: body.versionId,
    question: body.kind === 'explanation' ? undefined : visible.filter(block => block.role === 'question').map(block => block.text).join('\n'),
    blocks: passages.map(({ id, text, offset, stable, markdown, spans }) => ({
      blockId: JSON.stringify([id, offset]), text, stable, markdown,
      selectionBreaks: spans?.slice(1).map(span => span.start),
    })),
    streaming: ['running', 'queued', 'stopping'].includes(body.status), unavailable: body.status === 'unavailable',
  };

  function resolve(material: ReaderMaterial): SourceSummary {
    if (materialIssue(body) || !canResolve(document, material)) throw Error('材料版本或范围已失效，请重新选择');
    const summary = sourceSummary(body);
    const ranges = material.ranges.map(range => {
      const passage = passages[document.blocks.findIndex(block => block.blockId === range.blockId)];
      const span = passage.spans?.find(item => range.start >= item.start && range.end <= item.end);
      if (passage.spans && !span) throw Error('无法核对选段，请重新选择');
      const offset = span ? span.offset - span.start : passage.offset;
      return { blockId: passage.id, start: offset + range.start, end: offset + range.end };
    });
    const { part, ...source } = summary;
    const value = visiblePassages({ ...body, ranges }).map(block => block.text).join('\n');
    if (!value.trim()) throw Error('所选材料没有可用原文');
    return { ...source, ranges, excerpt: value };
  }
  return { document, resolve };
}
