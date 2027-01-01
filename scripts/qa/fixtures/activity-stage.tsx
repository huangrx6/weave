import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ActivityStage } from '../../../web/src/shell/spatial/ActivityStage';
import { ActivityStageProvider, ActivityStageSlot } from '../../../web/src/shared/ui/ActivityStageSlot';
import { PanelProvider, usePanelDock } from '../../../web/src/shared/ui/PanelDock';
import { ToastProvider } from '../../../web/src/shared/ui/Toast';
import { InteractionReceipt } from '../../../web/src/features/conversation/transcript/InteractionReceipt';
import type { ToolWindowState } from '../../../web/src/types/tool-window';
import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';

// Renderer-only fixture. Electron and the real service are covered separately
// by qa-thread-browser and qa-conversation-browser.
const ownerKey = 'thread:local';
const canvas = document.createElement('canvas');
canvas.width = 944;
canvas.height = 580;
const context = canvas.getContext('2d')!;
function frame(name: string) {
  context.fillStyle = '#f5f6fa';
  context.fillRect(0, 0, 944, 580);
  context.fillStyle = '#203144';
  context.font = 'bold 36px system-ui';
  context.fillText(name, 72, 100);
  context.font = '26px system-ui';
  for (const [index, label] of ['需求说明', '评审记录'].entries()) {
    context.fillStyle = '#e3e9ff';
    context.fillRect(72 + index * 416, 156, 380, 218);
    context.fillStyle = '#293774';
    context.fillText(label, 108 + index * 416, 224);
  }
  context.fillStyle = '#284bdd';
  context.fillRect(72, 416, 200, 76);
  context.fillStyle = 'white';
  context.fillText('合并材料', 118, 462);
  return canvas.toDataURL();
}
const web = frame('材料对照');
const app = frame('笔记');
const event = { sessionId: 'fake', ownerKey, runId: '1', windowId: 41, bundleId: 'fixture', appName: '笔记',
  status: 'active', action: '检查两份材料', updatedAt: 300, toolCallId: 'save', staged: true };
let report = (_: unknown) => {};
let error = false;
const calls = [{ id: 'open', kind: 'browser' as const }, { id: 'save', kind: 'desktop' as const }];
const initial: ToolWindowState = {
  key: ownerKey, groups: [], visible: false, detached: false,
  agentPages: [{ id: 'web', kind: 'browser', title: '材料对照', agentOwnerKey: ownerKey }],
  agentTabStates: { web: { toolCallId: 'open', state: 'running', label: '检查选中后的拖动效果', updatedAt: 100,
    action: 'click', step: 1, total: 3, needsYou: '', error: '' } }, agentStageStates: { web: 'parked' },
};
function Demo() {
  const [state, setState] = useState<ToolWindowState | null>(initial);
  const [done, finish] = useState(false);
  const [details, toggle] = useState(false);
  const dock = usePanelDock()!;
  useEffect(() => {
    if (!dock.open) setState(value => value && { ...value, agentStageStates: { web: 'parked' } });
  }, [dock.open]);
  Object.assign(window, { piApi: {
    agentBrowserPreview: async () => error ? null : web,
    openToolWindow: async () => {
      dock.setOpen(true);
      setState({ ...initial, agentStageStates: { web: 'slot' } });
    },
    browserControlPause: async () => ({ pausedTabs: [] }),
    desktopControlPreviewCapture: async () => error ? {ok: false, error: '暂时未收到图像'} : {ok: true, imageDataUrl: app},
    onDesktopControlPreview(listener: typeof report) { report = listener; return () => { report = () => {}; }; },
    async desktopControlHandoff({action}: {action: string}) {
      report({ ...event, control: action === 'take' ? 'manual' : action === 'stop' ? 'stopped' : 'running' });
      return { ok: true };
    },
  }, qa: {
    desktop: () => report({ ...event, imageDataUrl: frame('保存前') }),
    cursor: () => report({ ...event, updatedAt: 301, cursor: { normX: 500, normY: 500 } }),
    liveFrame: app,
    fail: (v: boolean) => error = v,
    finish: () => { setState(null); finish(true); report({ ...event, status: 'closed' }); },
  } });
  return <div style={{ display: 'flex', width: '100%', height: '100vh' }}>
    <section style={{ flex: 1, minWidth: 0, padding: 20, position: 'relative' }}>
      <div style={{maxWidth: 736, margin: 'auto'}}>
        <p>我会核对两份材料，检查拖动和保存是否正常。</p>
        <ActivityStageSlot ownerKey="thread:other" />
        <div className="answer">
          <ActivityStageSlot ownerKey={ownerKey} turnId="reply" calls={calls} />
          {done && <InteractionReceipt history={{calls, title:'已检查拖动与保存', source:'应用内浏览器 · 电脑操控', thumbnail:web}}
            failed={0} controls="details" expanded={details} onToggle={() => toggle(!details)}/>}
          {details && <p id="details">操作记录</p>}
        </div>
        <ActivityStageSlot ownerKey={ownerKey} />
      </div>
      <ActivityStage ownerKey={ownerKey} state={state} />
    </section>
    <div hidden={!dock.open} style={{width: '45%', position: 'relative'}} ref={dock.setBodyHost} />
  </div>;
}
createRoot(document.getElementById('root')!).render(<ToastProvider><PanelProvider><ActivityStageProvider>
  <Demo />
</ActivityStageProvider></PanelProvider></ToastProvider>);
