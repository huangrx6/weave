import type { editor } from 'monaco-editor/editor';
import type { CodeLocation, CodeQuery, CodeQueryResult } from '../../types/workspace';

export type SourceMarkers = {
  points: { line: number; verified: boolean }[];
  changes: { start: number; end: number }[];
  paused?: number;
  hints?: { line: number; text: string; active: boolean }[];
  toggle: (line: number) => void;
  onPosition: (line: number, column: number) => void;
};

export type SourceNavigation = {
  supportsSide?: boolean;
  query: (kind: CodeQuery['kind'], line?: number, column?: number) => Promise<CodeQueryResult>;
  open: (origin: CodeLocation, target: CodeLocation, side: boolean) => void;
  back: () => void;
};
export type SourceView = {
  documentId: string; viewId: string; navigation?: SourceNavigation;
  initialLine?: number; initialColumn?: number; jump?: number; scroll?: number;
  markers?: SourceMarkers;
  onScroll?: (top: number) => void;
};

type ViewState = { editor?: editor.ICodeEditorViewState | null; mode?: 'source' | 'preview'; editing?: boolean; lineNumbers?: boolean; jump?: number };
const views = new Map<string, ViewState>();
export function editorView(id: string) {
  let view = views.get(id);
  if (!view) {
    view = {};
    if (views.size >= 256) views.delete(views.keys().next().value!);
    views.set(id, view);
  }
  return view;
}
export function forgetEditorView(id: string) { views.delete(id); }
