import { useMemo, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { parseSimulation, replay, type Simulation } from './simulation';

function Playback({ graph }: { graph: Simulation }) {
  const [choices, setChoices] = useState<number[]>([]);
  const { state, events } = replay(graph, choices);
  return <>
    <p>假设 · {graph.assumption}</p>
    <div className="reader-simulation-grid">
      <div aria-live="polite"><strong>当前状态</strong><p>{state.text}</p></div>
      <div className="reader-actions">
        {state.steps.map((step, index) => <button type="button" className="secondary-button is-compact"
          key={step.label} onClick={() => setChoices([...choices, index])}>{step.label}</button>)}
        <button type="button" className="text-button" disabled={!choices.length} onClick={() => setChoices([])}>
          <RotateCcw aria-hidden />重置
        </button>
      </div>
    </div>
    {!!events.length && <details><summary>查看模拟过程</summary>
      <ol>{events.map((event, i) => <li key={i}>{event}</li>)}</ol>
    </details>}
  </>;
}

export function ReaderSimulation({ text }: { text: string }) {
  const graph = useMemo(() => {
    if (text.length > 65536) return;
    const fenced = /^`{3}(?:json)?\s*([\s\S]*?)\s*`{3}$/i.exec(text.trim());
    try { return parseSimulation(JSON.parse(fenced?.[1] ?? text)); }
    catch { return; }
  }, [text]);
  return <section className="reader-simulation" aria-label="模拟演示">
    <strong>模拟演示</strong>
    {graph ? <Playback graph={graph} /> : <>
      <p role="status">演示描述无效，已改为文字步骤。</p>
      <div className="reader-plain">{text}</div>
    </>}
  </section>;
}
