import {
  Activity, Archive, ArrowLeftRight, Bell, Bot, Box, Calendar, ChartNoAxesColumn,
  Clock3, Code, Command, Contrast, FileSearch, Folder, Globe, HardDrive, Hexagon, Info, Key,
  Layers2, LayoutTemplate, ListCheck, Mic, Monitor, MonitorSmartphone, Network, PanelTop,
  PanelsTopLeft, PenLine, Plug, ScanLine, ScrollText, Server, Settings2, Shield, ShieldCheck,
  Smartphone, SquareTerminal, Terminal, UserRound, Workflow, Wrench, createLucideIcon, type LucideIcon,
} from 'lucide-react';

// A 16-unit stem keeps the visible mark close to the branch name's cap height.
export const BranchIcon = createLucideIcon('Branch', [
  ['path', { d: 'M8 4v16M8 15C8 11 16 12 16 7', key: 'branch' }],
]);

export const SummaryIcon = createLucideIcon('Summary', [
  ['circle', { cx: '6', cy: '7', r: '3', key: 'top' }],
  ['circle', { cx: '6', cy: '17', r: '3', key: 'bottom' }],
  ['path', { d: 'M13 7h8M13 17h8', key: 'lines' }],
]);

// One fold per side keeps the brain legible in compact toolbar buttons.
export const MemoryIcon = createLucideIcon('Memory', [
  ['path', {
    d: 'M12 6a3.5 3.5 0 0 0-7 0v.5a5 5 0 0 0-1.5 8A4.5 4.5 0 0 0 12 18a4.5 4.5 0 0 0 8.5-3.5 5 5 0 0 0-1.5-8V6a3.5 3.5 0 0 0-7 0v12',
    key: 'outline',
  }],
  ['path', { d: 'M3.5 14.5Q5 12 7.5 12M20.5 14.5Q19 12 16.5 12', key: 'folds' }],
]);

// Navigation, page titles and empty states share the same outline for each destination.
export const studioIcons = {
  plugins: Box, mcp: Plug, skills: Code, extensions: Layers2,
  schedule: Calendar, plans: ListCheck, runs: Clock3,
  hosts: Server, files: Folder, ports: ArrowLeftRight, jobs: SquareTerminal,
  pairing: ScanLine, devices: MonitorSmartphone, relay: Network,

  general: Settings2, appearance: Contrast, notifications: Bell, shortcuts: Command, speech: Mic,
  models: Hexagon, usage: ChartNoAxesColumn, 'request-events': Activity,
  agents: Terminal, 'agent-profiles': Shield, 'agent-roles': UserRound, secrets: Key,
  'floating-workspace': PanelsTopLeft, terminal: SquareTerminal, browser: PanelTop,
  'desktop-control': Monitor, git: BranchIcon, mobile: Smartphone,
  network: Globe, archives: Archive, storage: HardDrive, about: Info,

  bots: Bot, templates: LayoutTemplate, subagents: Workflow, tools: Wrench,
  downloads: Folder, history: Clock3, permissions: ShieldCheck, harness: ScrollText, search: FileSearch,
  activity: Activity, apps: PanelsTopLeft, scratchpad: PenLine,
} satisfies Record<string, LucideIcon>;
