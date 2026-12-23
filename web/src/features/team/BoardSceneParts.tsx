import { createContext, useContext, useId, useLayoutEffect, useMemo, useRef, type KeyboardEvent, type MouseEvent } from 'react';
import {
  Atom, BadgeCheck, Bird, BookOpen, Brain, Calculator, Camera, Castle, ChartNoAxesCombined,
  Clock, Cloud, CloudRain, Code2, Coins, Compass, Cpu, Crown, Database,
  Dna, Factory, Feather, FileText, Fish, Flag, Flame, FlaskConical, Flower2,
  Footprints, GitBranch, Globe, GraduationCap, Heart, History, House, Image, Landmark,
  Layers, Leaf, Lightbulb, LockKeyhole, Magnet, Map as MapIcon, Microscope, Moon, Mountain,
  Music, Network, Orbit, Package, Palette, PanelsTopLeft, Rocket, Scale, ScrollText,
  Server, Ship, SquareTerminal, Star, Store, Sun, Target, Telescope, Tent,
  TreePine, TriangleAlert, Trophy, UserRound, Users, Wallet, Waves, Wind, Zap,
} from 'lucide-react';
import { stroke as pencilStroke } from 'weave-ink';

export type SceneInteraction = {
  selectedId?: string;
  onSelect?: (id: string, label: string) => void;
  images?: Record<string, string>;
};
export const SceneContext = createContext<SceneInteraction & { sketch: boolean }>({ sketch: false });

export const icons = {
  browser: PanelsTopLeft, terminal: SquareTerminal, server: Server, database: Database, file: FileText,
  cloud: Cloud, user: UserRound, lock: LockKeyhole, code: Code2, package: Package, clock: Clock,
  check: BadgeCheck, alert: TriangleAlert, image: Image, lightbulb: Lightbulb, network: Network,
  calculator: Calculator, 'git-branch': GitBranch,
  book: BookOpen, crown: Crown, mountain: Mountain, sun: Sun, moon: Moon, leaf: Leaf, tree: TreePine,
  compass: Compass, map: MapIcon, flag: Flag, heart: Heart, star: Star, users: Users, globe: Globe, atom: Atom,
  flask: FlaskConical, brain: Brain, chart: ChartNoAxesCombined, coins: Coins, wallet: Wallet, scale: Scale,
  rocket: Rocket, lightning: Zap, history: History, feather: Feather, scroll: ScrollText, castle: Castle, waves: Waves,
  flame: Flame, landmark: Landmark, home: House, tent: Tent, ship: Ship,
  footprints: Footprints, bird: Bird, flower: Flower2, fish: Fish, rain: CloudRain,
  wind: Wind, orbit: Orbit, telescope: Telescope, microscope: Microscope, dna: Dna,
  magnet: Magnet, music: Music, palette: Palette, camera: Camera, graduation: GraduationCap,
  target: Target, trophy: Trophy, factory: Factory, store: Store, cpu: Cpu,
  layers: Layers,
} satisfies Record<string, typeof Atom>;

export function useTarget(id: string, label: string) {
  const { selectedId, onSelect } = useContext(SceneContext);
  const select = (e: KeyboardEvent | MouseEvent) => {
    e.stopPropagation();
    onSelect?.(id, label);
  };
  return {
    'data-scene-element': id,
    'data-scene-label': label,
    'aria-label': label,
    ...(onSelect && {
      role: 'button', tabIndex: 0, 'aria-pressed': selectedId === id, onClick: select,
      onKeyDown: (e: KeyboardEvent) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        if (!e.repeat) select(e);
      },
    }),
  };
}

export type InkTier = 'primary' | 'secondary' | 'zone' | 'arrow';
const INK_PROFILES: Record<InkTier, number> = { primary: .72, secondary: .58, zone: .48, arrow: .54 };

const MAX_INK_CACHE = 800;
const inkPathCache = new Map<string, string>();

/** The ID fixes the ink across pan, zoom and rerenders. */
export function Ink({ id, d, className, width = 1.6, tier = 'secondary', hachure = false }: {
  id: string; d: string; className?: string; width?: number; tier?: InkTier; hachure?: boolean;
}) {
  const { sketch } = useContext(SceneContext);
  const clipId = useId();
  const stroke = useMemo(() => {
    if (!sketch) return d;
    const cacheKey = `${id}|${tier}|${d}`;
    const cached = inkPathCache.get(cacheKey);
    if (cached) return cached;
    const seed = Array.from(id).reduce((hash, ch) => (hash * 31 + ch.charCodeAt(0)) & 0x7fffffff, 17);
    const result = pencilStroke(d, seed, INK_PROFILES[tier]);
    if (inkPathCache.size >= MAX_INK_CACHE) {
      const firstKey = inkPathCache.keys().next().value;
      if (firstKey !== undefined) inkPathCache.delete(firstKey);
    }
    inkPathCache.set(cacheKey, result);
    return result;
  }, [sketch, id, d, tier]);
  return <>
    {sketch && hachure && <>
      <defs>
        <pattern id={clipId} patternUnits="userSpaceOnUse" width="11" height="11">
          <path className="bcv-hachure" d="M0 11L11 0" stroke="currentColor" strokeWidth={.85} fill="none" />
        </pattern>
      </defs>
      <path d={stroke} fill={`url(#${clipId})`} stroke="none" pointerEvents="none" />
    </>}
    <path className={className ? `bcv-ink ${className}` : 'bcv-ink'} d={stroke} stroke="currentColor" strokeWidth={width}
      fill="none" strokeLinecap="round" strokeLinejoin="round" pathLength={1} pointerEvents="none" />
  </>;
}

export function useImageSource(assetId: string) {
  const { images } = useContext(SceneContext);
  const src = images?.[assetId];
  // Only image bytes resolved by the host, never a model-provided URL or SVG.
  return src && /^data:image\/(png|jpe?g|webp|gif|avif);base64,/i.test(src) ? src : undefined;
}

/** Chromium supports native MathML. No HTML strings, styles, network fonts or trusted macros. */
export function Formula({ tex }: { tex: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = ref.current!;
    const formula = document.createElement('span');
    const fallback = () => { box.replaceChildren(tex); box.classList.add('is-text'); };
    let disposed = false;
    const fit = () => {
      if (!box.clientWidth || !formula.hasChildNodes()) return;
      box.classList.remove('is-text');
      box.replaceChildren(formula);
      formula.style.fontSize = '';
      const ratio = box.clientWidth / Math.max(1, formula.offsetWidth);
      if (ratio < .53) fallback();
      else if (ratio < 1) formula.style.fontSize = Math.floor(ratio * 99) + '%';
    };
    // Keep the math typesetter off the initial workspace load.
    fallback();
    void import('katex').then(({ default: katex }) => {
      if (disposed) return;
      katex.render(tex, formula, { output: 'mathml', displayMode: true, trust: false,
        throwOnError: true, maxSize: 8, maxExpand: 100, strict: 'ignore' });
      fit();
    }).catch(() => { if (!disposed) fallback(); });
    let width = box.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === box.clientWidth) return;
      width = box.clientWidth; fit();
    });
    observer.observe(box);
    return () => { disposed = true; observer.disconnect(); };
  }, [tex]);
  return <div className="bcv-math" ref={ref} />;
}
