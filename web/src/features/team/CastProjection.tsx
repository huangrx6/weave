import { useState } from 'react';
import { projectAngle, ProjectionDial } from 'weave-board';
import { BoardDoodle } from './BoardDoodle';
import './styles/board-projection.css';

const format = (n: number) => String(Number(n.toFixed(3)));
const describe = (angle: number, x: number) => angle + ' 度，余弦值约为 ' + format(x);

// The answer supplies the definition. The dial is a labelled, local
// example and never replaces the cited text or changes model input.
export function CastProjection({ text, interactive }: { text: string; interactive: boolean }) {
  const [degrees, setDegrees] = useState(60);
  const { angle, x } = projectAngle(degrees);
  return <div className="cast-projection nodrag nopan" onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    <div className="projection-lab">
      <ProjectionDial degrees={degrees} label="向量夹角" describe={describe} onChange={interactive ? setDegrees : undefined} />
      <div className="projection-key">
        <div className="projection-guide">
          <BoardDoodle subject="vectors" />
          <div>
            <span>单位向量示例</span>
            <div className="projection-number">cos <b>{angle}°</b> {angle % 60 === 0 || angle === 90 ? '=' : '≈'} <strong>{format(x)}</strong></div>
          </div>
        </div>
        <p>{text}</p>
        {interactive && <div className="projection-presets">
          {[0, 60, 90, 120, 180].map(n => <button type="button" key={n} aria-pressed={angle === n} onClick={() => setDegrees(n)}>{n}°</button>)}
        </div>}
      </div>
    </div>
    {interactive && <div className="projection-hint">拖动蓝色圆点或使用方向键，观察橙色投影</div>}
  </div>;
}
