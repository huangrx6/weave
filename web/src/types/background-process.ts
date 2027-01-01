/** Local, app-lifetime commands. No PID, raw launch arguments or process handles. */
export type BackgroundProcess = {
  id: string;
  threadId: string;
  title: string;
  status: 'running' | 'stopping' | 'stopped' | 'failed' | 'completed';
  startedAt: number;
  endedAt?: number;
  exitCode?: number;
  reason?: string;
};
