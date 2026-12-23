import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Pause, Play, RotateCcw, Volume2, VolumeX, X } from 'lucide-react';
import { Markdown } from '../../shared/markdown/Markdown';
import { BlockLayout } from './WhiteboardBlock';
import { BoardDoodle } from './BoardDoodle';
import { CastRoutes } from './CastRoutes';
import { CastDrawing } from './CastDrawing';
import type { Story } from './board-cast';
import { BoardPaper, ActivityStrip, type BoardActions } from './BoardPaper';
import './styles/board-cast.css';

const phases = { question: '提问', progress: '进展', answer: '回答' };
const rates = [1, 1.5, 2];

// Never speak with a remote voice. Only the player which started the current line can cancel it.
let speaking: SpeechSynthesisUtterance | undefined;
function localVoice(text: string) {
  const language = /[\u3400-\u9fff]/u.test(text) ? 'zh' : 'en';
  return window.speechSynthesis?.getVoices().find(v => v.localService && v.lang.toLowerCase().startsWith(language));
}

function useVoice(line: string, enabled: boolean, rate: number, start?: number) {
  const active = useRef(false);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    if (!line || !enabled) return;
    const voice = localVoice(line);
    setUnavailable(!voice);
    if (!voice) return;
    const synth = window.speechSynthesis;
    const utterance = new SpeechSynthesisUtterance(line);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = rate;
    utterance.onend = () => { active.current = false; };
    utterance.onerror = () => {
      active.current = false;
      if (speaking === utterance) setUnavailable(true);
    };
    if (speaking) synth.cancel();
    speaking = utterance;
    active.current = true;
    synth.speak(utterance);
    return () => {
      active.current = false;
      utterance.onend = utterance.onerror = null;
      if (speaking === utterance) {
        speaking = undefined;
        synth.cancel();
      }
    };
  }, [enabled, line, rate, start]);
  return { active, unavailable };
}

function useVisibility() {
  const ref = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  const [reduce, setReduce] = useState(true);
  useLayoutEffect(() => {
    const pref = matchMedia('(prefers-reduced-motion: reduce)');
    const root = document.documentElement;
    const sync = () => setReduce(pref.matches || root.dataset.reducedMotion === 'true');
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['data-reduced-motion'] });
    pref.addEventListener('change', sync);
    let intersects = false;
    const check = () => setVisible(intersects && !document.hidden);
    document.addEventListener('visibilitychange', check);
    const intersection = new IntersectionObserver(([entry]) => { intersects = entry.isIntersecting; check(); });
    intersection.observe(ref.current!);
    return () => {
      pref.removeEventListener('change', sync);
      observer.disconnect();
      intersection.disconnect();
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  return { ref, reduce, visible };
}

// Paper is the default. Only an explicit request on a completed turn starts
// the presentation and subscribes to animation, visibility and speech events.
export function useBoardCast(story: Story | undefined, live: boolean, options: BoardActions = {}, inlinePoints?: readonly string[]) {
  const [start, setStart] = useState<number>();
  const origin = useRef<HTMLButtonElement | null>(null);
  const camera = useContext(BlockLayout);
  useEffect(() => { if (live) setStart(undefined); }, [live]);
  useLayoutEffect(() => {
    if (start !== undefined || !origin.current) return;
    const target = origin.current;
    origin.current = null;
    if (live || !target.isConnected) return;
    target.focus({ preventScroll: true });
    if (camera) camera.reveal(target);
    else target.scrollIntoView({ block: 'nearest' });
  }, [camera, live, start]);
  if (!story?.slides.length) return {};
  const presenting = !live && start !== undefined;
  const explain: BoardActions['explain'] = (part, target) => {
    const index = story.slides.findIndex(slide => slide.beat === part.beat);
    if (index < 0) return;
    origin.current = target;
    setStart(index);
  };
  const { note } = story.sheet;
  const drawings = inlinePoints
    ? story.sheet.drawings.filter(part => !part.direction || !['cluster', 'spotlight'].includes(part.view)
      || !part.nodes.every(node => inlinePoints.includes(node.id)))
    : story.sheet.drawings;
  // The progress drawer owns the live tool log, including failures.
  // A batch of tool calls alone must not insert a row into the answer.
  const paper = drawings.length || note || story.sheet.passages?.length;
  const content = paper || presenting ? <>
    {paper ? <div hidden={presenting}><BoardPaper story={story} drawings={drawings} live={live} {...options} explain={live ? undefined : explain} /></div> : null}
    {presenting && <CastPlayer story={story} {...options} start={start} collapse={() => setStart(undefined)} />}
  </> : undefined;
  const button = live || presenting ? undefined : <button type="button" className="board-version-btn cast-replay nodrag nopan"
    aria-label="播放手绘讲解" onClick={e => { e.stopPropagation(); setStart(0); }}>
    <Play size={12} />播放讲解
  </button>;
  return { content, button };
}

export function BoardCast({ story, live, ...options }: BoardActions & { story: Story; live: boolean }) {
  const { button, content } = useBoardCast(story, live, options);
  return <>{content}{button}</>;
}

function CastPlayer({ story, onSource, passages, ask, start, collapse }: BoardActions & { story: Story; start: number; collapse: () => void }) {
  const { ref, visible, reduce } = useVisibility();
  const camera = useContext(BlockLayout);
  useLayoutEffect(() => {
    const target = ref.current;
    if (!target) return;
    if (camera) camera.reveal(target);
    else target.scrollIntoView({ block: 'nearest' });
    target.querySelector<HTMLButtonElement>('.cast-transport button')?.focus({ preventScroll: true });
  }, [ref]);
  const [cursor, setCursor] = useState(() => ({ time: story.clock.shots[start]?.start ?? 0, playing: true }));
  const [pinned, pin] = useState<string>();
  const [voice, setVoice] = useState(false);
  const [speed, setSpeed] = useState(1);
  const { slides, clock } = story;
  const { time, playing } = cursor;
  const selected = clock.shots.findIndex(s => s.end > time);
  const index = selected < 0 ? slides.length - 1 : selected;
  const slide = slides[index];
  const shot = clock.shots[index];
  const rate = speed;
  const running = playing && visible;
  const line = shot.captions.find(c => time >= c.t0 && time < c.t1);
  const { active, unavailable } = useVoice(line?.text || '', running && voice, speed, line?.t0);
  const limit = line?.t1;
  useEffect(() => {
    if (!running) return;
    let frame = 0;
    let last = performance.now();
    const started = last;
    const tick = (now: number) => {
      const dt = (now - last) * rate / 1000;
      if (now - last >= 1000 / 30) {
        last = now;
        const advance = (t: number) => {
          // As in Drawcast, let a slow speaker finish, with a bounded hold if a device stalls.
          const wait = limit !== undefined && active.current && now - started < Math.max(1500, (limit - (line?.t0 ?? 0)) * 2500 / speed);
          return wait ? Math.min(limit - 0.001, t + dt) : t + dt;
        };
        setCursor(old => {
          if (!old.playing) return old;
          const time = Math.min(clock.duration, advance(old.time));
          return { time, playing: time < clock.duration };
        });
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [running, active, limit, line?.t0, speed, rate, clock.duration]);

  const seek = (time: number, playing = false) => {
    pin(undefined);
    setCursor({ time, playing });
  };
  const finished = time >= clock.duration;
  const label = playing ? '暂停讲解' : finished ? '重新播放讲解' : '继续讲解';
  const soundLabel = voice ? '关闭语音' : '开启本机语音';
  const caption = slide.phase === 'progress' && slide.caption;
  const focus = slide.nodes.find(n => n.id === slide.direction?.focus);
  const source = slide.graph ? undefined : focus?.source ?? (slide.series ? (slide.nodes.find(n => n.id === pinned) || slide.nodes[0]).source
    : slide.view === 'bars' ? slide.nodes.find(n => n.ratio === 1)?.source : undefined);
  const inspect = (id?: string) => { seek(time); pin(id); };
  const chapters = slides.flatMap((s, i) => s.phase === 'answer' && s.nodes.length ? [{
    i, name: s.title || s.nodes.map(n => n.label).join(' · '),
  }] : []);
  const drawingTime = reduce ? shot.end : time;
  const subtitle = line?.text || (playing ? '' : shot.captions.at(-1)?.text || slide.say);
  const list = slide.view === 'steps' || slide.view === 'topics';
  const guide = slide.tasks?.length && slide.tasks.every(t => t.status === 'completed') ? 'cheer'
    : slide.activity?.some(n => n.icon === 'pencil') ? 'write' : 'read';
  return <section ref={ref} className="board-cast" data-phase={slide.phase} data-view={slide.view} aria-label="手绘讲解">
    <div className="cast-picture-stage" key={slide.graph ? 'routes' : slide.beat?.quote || slide.backdrop || slide.key}>
      {slide.phase === 'progress' && slides[0].phase === 'question' && !slide.map && slide.nodes !== slides[0].nodes &&
        <div className="cast-context"><BoardDoodle subject="inspect" /><span>{slides[0].title || slides[0].say}</span></div>}
      {slide.graph ? <CastRoutes graph={slide.graph} slide={slide} shot={shot} time={drawingTime}
        caption={subtitle} selected={pinned} select={inspect}
        ask={ask} onSource={onSource} passages={passages} />
        : <CastDrawing slide={slide} shot={shot} time={drawingTime} selected={pinned} select={inspect} />}
      {slide.tasks ? <ActivityStrip items={slide.tasks} /> : slide.activity?.length && slide.activity !== slide.nodes
        ? <ActivityStrip items={slide.activity} /> : null}
      {slide.beat && !caption && slide.phase === 'progress' && <details className="cast-quote nodrag nopan"
        onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
        <summary>查看原句</summary>
        <Markdown>{slide.beat.quote}</Markdown>
      </details>}
      {caption ? <aside className="board-narration" aria-label="进展旁白" aria-live="polite" aria-atomic="true">
        {(slide.map || !!slide.nodes.length) && <BoardDoodle subject={guide} />}
        <div className="board-narration-text"><Markdown>{caption}</Markdown></div>
      </aside> : !list && slide.nodes.length > 0 && slide.phase === 'answer' && !slide.graph && (!slide.series || playing) && (
        <div className="cast-caption">{subtitle}</div>
      )}
    </div>
    {chapters.length > 1 && <nav className="cast-chapters nodrag nopan" aria-label="回答章节"
      onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}
      onKeyDown={e => { if (e.key !== 'Escape') e.stopPropagation(); }}>
      {chapters.map(({ name, i }) => <button key={i} type="button" aria-current={index === i ? 'step' : undefined}
        onClick={() => seek(clock.shots[i].end - .001)} title={name}><span>{name}</span></button>)}
    </nav>}
    <div className="cast-transport nodrag nopan" onPointerDown={e => e.stopPropagation()}
      onClick={e => e.stopPropagation()} onKeyDown={e => { if (e.key !== 'Escape') e.stopPropagation(); }}>
      <button aria-label={label} title={label} onClick={() => seek(finished ? 0 : time, !playing)}>
        {playing ? <Pause /> : finished ? <RotateCcw /> : <Play />}
      </button>
      <button aria-label="上一幕" disabled={index === 0} onClick={() => seek(clock.shots[index - 1].end - 0.001)}><ChevronLeft /></button>
      <span>{phases[slide.phase]} · {index + 1}/{slides.length}</span>
      <button aria-label="下一幕" disabled={index === slides.length - 1} onClick={() => seek(clock.shots[index + 1].end - 0.001)}><ChevronRight /></button>
      <div className="cast-timeline">
        {clock.shots.map((segment, i) => <span key={i} style={{ flex: segment.end - segment.start }}>
          <i style={{ transform: 'scaleX(' + (finished || i < index ? 1 : i > index ? 0 : (time - segment.start) / (segment.end - segment.start)) + ')' }} />
        </span>)}
        <input aria-label="讲解进度" type="range" min="0" max={clock.duration} step="any"
          value={finished ? clock.duration : time} onChange={e => seek(e.currentTarget.valueAsNumber)} />
      </div>
      {source && onSource && <button onClick={() => onSource(source)} title="查看原文依据">§{source}</button>}
      <button title="切换倍速" aria-label={'讲解速度 ' + speed + ' 倍'} onClick={() => setSpeed(rates[(rates.indexOf(speed) + 1) % rates.length])}>{speed}×</button>
      <button title={soundLabel} aria-label={soundLabel} aria-pressed={voice} onClick={() => {
        setVoice(!voice);
        if (!voice && !playing) seek(shot.start, true);
      }}>{voice ? <Volume2 /> : <VolumeX />}</button>
      <button aria-label="收起讲解" title="回到画板" onClick={collapse}><X /></button>
    </div>
    {voice && unavailable && <small role="status">本机语音不可用，继续显示字幕</small>}
  </section>;
}
