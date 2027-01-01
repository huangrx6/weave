// The component cases complement the full Electron flows in qa-dialog-layout.mjs.
import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';
import '../../../web/src/features/remote-hosts/styles/remote-hosts.css';
import '../../../web/src/features/team/styles/team-settings.css';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ToastProvider } from '../../../web/src/shared/ui/Toast';
import { cases as forms } from './dialog-forms';
import { cases as details } from './dialog-details';
import { cases as special } from './dialog-special';

const cases = { ...forms, ...details, ...special };
const root = createRoot(document.getElementById('root'));
window.dialogIds = Object.keys(cases);
window.showDialog = id => {
  const item = cases[id];
  flushSync(() => root.render(null));
  window.piApi = { ...item.api };
  const Example = item.render;
  flushSync(() => root.render(<ToastProvider key={id}><Example /></ToastProvider>));
  return [item.open || []].flat();
};
