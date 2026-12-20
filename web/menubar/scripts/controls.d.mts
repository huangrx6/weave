export type ControlState = {
  awake?: {
    status: string;
    short: string;
    detail: string;
    busy: boolean;
    on: boolean;
    progress: number;
    choices: { label: string; action: string }[];
  };
  apps: { id: string; title: string; icon?: string; open: boolean }[];
  services: { count: number | null; ports: number[] };
};
export type ControlAction = { kind: 'app' | 'awake' | 'settings' | 'services' | 'refresh-services'; id: string };
export function createControls(root: HTMLElement, send: (event: ControlAction) => void, tray?: boolean): (state: ControlState) => void;
