import { useState } from 'react';
import { ChoiceGroup } from '../../../web/src/shared/ui/ChoiceGroup';
import { DiffAnnotationEditor } from '../../../web/src/shared/ui/DiffAnnotationThread';
import { createRoot } from 'react-dom/client';
import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';

function ChoiceFixture() {
  const [tab, setTab] = useState(0);
  return <>
    <DiffAnnotationEditor filePath="demo.ts" side="right" onCancel={() => {}} onSubmit={() => {}} />
    <ChoiceGroup role="tablist" aria-orientation="vertical" aria-label="请求">
      {[0, 1, 2, 3].map(index => <button key={index} role="tab" aria-selected={tab === index}
        disabled={index === 1} onClick={() => setTab(index)}>{index}</button>)}
    </ChoiceGroup>
    <button>结束</button>
  </>;
}
createRoot(document.getElementById('root')!).render(<ChoiceFixture />);
