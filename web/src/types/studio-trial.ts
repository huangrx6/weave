export type TrialParam = {
  name: string;
  kind: 'number' | 'boolean' | 'string' | 'json';
  initial: unknown;
};
export type TrialFunction = { name: string; line: number; endLine: number; params: TrialParam[] };
export type TrialStep = {
  line: number;
  kind: 'call' | 'assign' | 'branch' | 'return' | 'throw' | 'stop';
  label: string;
  value: string;
  locals: Record<string, string>;
};
export type TrialResult = { steps: TrialStep[]; value: string; stopped?: boolean; thrown?: boolean };
export type CapturedParam = { name: string; type: string; value?: unknown; missing?: string };
export type PauseCapture = {
  owner: string; method: string; descriptor: string; thread: string;
  params: CapturedParam[]; entry?: CapturedParam[]; locals: CapturedParam[];
};
export type PauseSnapshot = Pick<PauseCapture, 'method' | 'owner' | 'descriptor' | 'params'> & {
  id: string; runId: string; path: string; line: number; pauseId: number;
  frame: number; fromEntry: boolean; source: string;
};
export type ReplayNeed = { key: string; label: string; type: string };
export type ReplayStub = ReplayNeed & { value: string };
export type ReplayCase = { need?: ReplayNeed; value: string; thrown: boolean; calls: string[] };
export type ReplayPlan = {
  auto?: boolean; beans?: string[]; interfaces?: string[]; edges?: string[]; stubs?: ReplayStub[];
  token: string; main: string; owner: string; method: string; descriptor: string;
  name: string; config: string; entries: number; modules: string[]; origin: string;
};
export type TrialRequest = {
  cwd: string;
  path: string;
  source: string;
  name?: string;
  args?: unknown[];
  baseline?: string;
} | {
  cwd: string; action: 'entry' | 'capture'; id: string; pauseId: number; path: string;
  frame: number; targetId?: string; fromEntry?: boolean;
} | {
  cwd: string; snapshotId: string;
} & ({ action: 'compare' | 'plan'; args: unknown[]; stubs?: { key: string; value: string }[] } | { action: 'replay'; token: string } | { action: 'drop' });
export type TrialResponse = {
  snapshot?: PauseSnapshot;
  armed?: boolean;
  plan?: ReplayPlan;
  replay?: { auto?: boolean; base: ReplayCase; current: ReplayCase };
  functions?: TrialFunction[];
  error?: string;
  current?: TrialResult;
  base?: TrialResult;
  baseLabel?: string;
  note?: string;
};
