import {
  Bot, FileText, Globe, Image, Layers2, ListChecks, Monitor, Pencil, Search, Sparkle, SquareTerminal, Wrench, type LucideIcon,
} from 'lucide-react';
import type { StepIconKind } from './narrative-stream-model.ts';

export type StepGlyphKind = StepIconKind | 'summary';

const stepIcons = {
  command: SquareTerminal,
  thinking: Sparkle,
  task: ListChecks,
  search: Search,
  edit: Pencil,
  read: FileText,
  web: Globe,
  desktop: Monitor,
  verify: Image,
  agent: Bot,
  summary: Layers2,
  other: Wrench,
} satisfies Record<StepGlyphKind, LucideIcon>;

export function StepGlyph({ kind }: { kind: StepGlyphKind }) {
  const Icon = stepIcons[kind];
  return <Icon className="step-glyph" aria-hidden="true" />;
}
