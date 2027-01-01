// Runs exclusively in the opaque-origin preview frame, without the preload bridge.
import { mount, type MountedUI } from '@open-intelligent-ui/web';
import '@open-intelligent-ui/web/styles.css';
import '../../../styles/tokens.css';
import './styles/diagram-frame.css';

const root = document.querySelector('main')!;
let diagram: MountedUI | undefined;
let port: MessagePort | undefined;
let invalid = false;

window.addEventListener('message', event => {
  if (port || event.source !== parent || event.data !== 'weave:diagram-connect' || !event.ports[0]) return;
  port = event.ports[0];
  port.onmessage = ({ data }) => {
    const { source, streaming, scheme } = data;
    document.documentElement.style.colorScheme = scheme;
    try {
      invalid = false;
      if (diagram) diagram.update({ source, streaming, scheme });
      else diagram = mount(root, {
        source, streaming, scheme, locale: 'zh-CN',
        allowUrl: () => false, onAction: () => true,
        onDiagnostics: issues => { invalid = issues.some(issue => issue.severity === 'error'); },
      });
      diagram.flush();
      if (!streaming && (invalid || !root.querySelector('svg,canvas,button,input,table,[data-slot]'))) {
        port?.postMessage('incomplete');
      } else port?.postMessage('rendered');
    } catch {
      if (!streaming) port?.postMessage('error');
    }
  };
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) port?.postMessage('close');
});
window.addEventListener('pagehide', () => { diagram?.unmount(); port?.close(); });
parent.postMessage('weave:diagram-ready', '*');
