import type { Companion } from './suites';
import type { Pose } from './actors';
import { abs, clamp, exp, naturalBlink, phase, PI, pulse, rnd, sat, sin } from './brush.ts';
import type { SceneProps } from './suites';
import { ReplyMotion } from './reply-motion.ts';
import { TypingMotion } from './typing-motion.ts';
import type { EditKind } from './typing-events';

const defaultStops = [0, 0.25, 0.5, 0.75, 1];
type Footstep = { x: number; t: number; d: number; stop: boolean };

// Each mounted surface has its own clock. Model rank and physical position can differ
// (e.g. a low/medium/high model puts "high" at the very end of the rail).
export class Frame {
  readonly choice: Companion;
  readonly rail: boolean;
  readonly reply: ReplyMotion;
  readonly typing = new TypingMotion();
  props: SceneProps;
  stops: readonly number[] = defaultStops;
  active = true;
  dark = false;
  time = 0;
  level = 0;
  grade = 0;
  ratio = 0.5;
  trailing = 0.5;
  pos = 0.5;
  v = 0;
  face = 1;
  dir = 1;
  beat = 0;
  run = 0;
  cast = -20;
  grand = false;
  pending = false;
  dashFrom = -1;
  nap = -1;
  sleep = 0;
  turn = -20;
  moved = -20;
  energy = 0;
  hover = -1;
  hold = false;
  changed = -20;
  stars: Footstep[] = [];
  private step = -1;
  private look = 0;
  private shade = 0;
  private tap = -20;
  private nuzzle = -20;
  private blinkAt = 1.92;
  private lap = -20;
  private wake = 0;
  private pressed = -1;
  private grab?: { start: number; dest: number; at: number; drag: boolean };

  constructor(props: SceneProps, seed?: number) {
    this.props = props;
    this.choice = props.suite;
    this.reply = new ReplyMotion(this.choice, seed);
    this.rail = props.variant === 'rail';
    this.level = clamp(props.rank ?? 2, 0, 4);
    this.shade = +(this.level >= 2);
    this.grade = this.level;
    this.stops = props.stops ?? defaultStops;
    this.ratio = this.trailing = props.position ?? this.level / 4;
    this.pos = this.rail ? this.ratio : 0.5;
    this.dir = this.face = this.pos >= 0.5 ? -1 : 1;
    this.pending = this.rail || props.variant === 'actor';
    if (props.action) this.perform(props.action);
  }

  private awaken() {
    this.nap = -1;
    this.wake = this.time;
    this.lap = -20;
  }
  perform(action: SceneProps['action'] = 'cast') {
    const asleep = this.nap >= 0;
    this.awaken();
    this.typing.reset();
    this.pending = false;
    this.cast = -20;
    this.grand = false;
    switch (action) {
      case 'run':
        this.lap = this.time;
        break;
      case 'sleep':
        if (!asleep) this.nap = this.time;
        break;
      case 'blink':
        this.nuzzle = this.tap = this.time;
        break;
      case 'cast':
        this.dashFrom = this.pos;
        this.pending = true;
        break;
    }
  }
  update(props: SceneProps) {
    const prev = this.props;
    this.props = props;
    this.stops = props.stops ?? defaultStops;
    const level = clamp(props.rank ?? 2, 0, 4);
    const dest = sat(props.position ?? level / 4);
    const changed = level !== this.level || prev.replay !== props.replay || prev.action !== props.action;
    const released = this.hold && !props.dragging;
    const charged = released && this.pressed >= 0 && this.time - this.pressed >= 0.53;
    this.level = level;
    this.hold = !!props.dragging;
    if (this.hold && level === 4 && dest >= 0.949) {
      if (this.pressed < 0) this.pressed = this.time;
    } else this.pressed = -1;
    if (prev.typing !== props.typing || prev.focused !== props.focused) {
      this.awaken();
      if (prev.focused && !props.focused) this.typing.leave();
      if (props.focused && !prev.focused) this.tap = this.time;
    }
    if (props.variant === 'corner' && (prev.busy || props.busy)) {
      if (Boolean(prev.busy) !== Boolean(props.busy)) {
        this.awaken();
        this.typing.leave();
        this.cast = -20;
        this.pending = this.grand = false;
      }
    } else if (changed || released || (this.rail && !this.hold && dest !== this.ratio)) {
      this.changed = this.time;
      this.perform(props.action);
      this.grand = charged && level === 4;
    } else if (props.dragging && dest !== this.ratio) {
      this.awaken();
      this.cast = -20;
      this.pending = true;
    }
    this.ratio = dest;
  }

  input(kind: EditKind, at: number) {
    if (!this.active || this.props.variant !== 'corner' || this.props.busy || this.grab) return;
    this.awaken();
    this.typing.input(kind, at);
  }

  start(x: number) {
    this.awaken();
    this.typing.reset();
    this.pending = false;
    this.cast = -20;
    this.grab = { start: x, dest: this.pos, at: this.time, drag: false };
  }
  move(x: number) {
    this.hover = x;
    if (!this.grab) return;
    if (abs(this.grab.start - x) > 0.035) this.grab.drag = true;
    if (this.grab.drag) this.grab.dest = x;
  }
  end(cancel = false) {
    const g = this.grab;
    this.grab = undefined;
    this.hover = -1;
    if (cancel || !g) return;
    const duration = this.time - g.at;
    if (g.drag || duration > 0.34) {
      this.perform('cast');
      this.grand = duration > 0.65;
    } else this.perform('blink');
  }

  advance(dt: number) {
    if (!this.active) {
      if (this.reply.visible) this.reply.reset();
      this.typing.reset();
      this.pos = this.rail ? this.ratio : 0.5;
      this.face = this.pos >= 0.5 ? -1 : 1;
      this.v = this.run = this.energy = 0;
      this.grade = this.level;
      this.trailing = this.ratio;
      this.cast = -20;
      this.grand = this.pending = false;
      this.stars = [];
      this.sleep = +(this.level === 0);
      return;
    }
    const t = (this.time += dt),
      { level, hold, rail, props, grab } = this;
    if (props.variant === 'corner') {
      this.reply.advance(dt, !!props.busy, !!props.streaming);
      this.typing.advance(dt);
    }
    if (t > this.blinkAt + 0.35) this.blinkAt = t + 1.95 + rnd(t) * 2.65;
    if (hold || props.busy || this.reply.visible || grab || (level === 0 && this.typing.visible)) this.wake = t;
    const lap = t - this.lap;
    let aim = rail ? this.ratio : 0.5;
    if (!rail) {
      if (lap < 2.12) aim = lap < 0.55 ? 0.92 : lap < 1.48 ? 0.06 : 0.5;
      else if (grab) aim = grab.dest;
    }
    this.grade += (level - this.grade) * (1 - exp(-dt * 10));
    this.trailing += (this.ratio - this.trailing) * (1 - exp(-dt * 8));
    this.follow(aim, dt);
    if (
      this.pending &&
      this.run < 0.19 &&
      abs(aim - this.pos) < 0.025 &&
      (!hold || (level < 4 && t - this.changed > 0.12))
    ) {
      this.pending = false;
      this.cast = t;
      this.nap = -1;
      this.wake = t;
      this.stars.push({ x: this.pos, t, d: this.dir, stop: true });
    }
    const gaze = this.hover < 0 ? this.pos + 0.11 * sin(t * 1.25) : this.hover;
    this.look += (clamp((gaze - this.pos) * 4, -1, 1) - this.look) * (1 - exp(-dt * 9));
    const sleepAfter = level ? (rail ? Infinity : 12) : 0.18;
    if (t - this.wake > sleepAfter && this.nap < 0 && !this.pending && t - this.nuzzle > 1.5 && lap > 2.2) this.nap = t;
    const goal = this.nap >= 0 ? phase(t - this.nap, 0.56, 1.56) : 0;
    this.sleep += (goal - this.sleep) * (1 - exp(-dt * (goal > this.sleep ? 13 : 6)));
    const charge =
      this.pressed >= 0 ? phase(t - this.pressed, 0.04, 0.58) : grab && !grab.drag ? phase(t - grab.at, 0.1, 0.68) : 0;
    this.energy += (charge - this.energy) * (1 - exp(-dt * 15));
    this.shade += ((level >= 2 ? 1 : 0) - this.shade) * (1 - exp(-dt * 6));
  }

  private follow(aim: number, dt: number) {
    const { time: t, rail: track, choice, level, hold, face } = this;
    const s = this,
      prev = s.pos;
    const d = aim - s.pos;
    const haste = choice === 'pikachu' && level === 3 && track && !hold;
    const wanted = haste ? clamp(d * 22, -3.18, 3.18) : clamp(d * 15, -1.97, 1.97);
    s.v += (wanted - s.v) * (1 - exp(-dt * 24));
    s.pos = sat(s.pos + s.v * dt);
    if ((aim - s.pos) * d < 0 || (abs(d) < 0.0006 && abs(s.v) < 0.044)) {
      s.pos = aim;
      s.v = 0;
    }
    const distance = abs(s.pos - prev);
    s.beat += distance * (track ? 27 : 21) + dt * 5 * s.run;
    const moving = sat(abs(s.v) * 4 + abs(d) * 8);
    s.run += (moving - s.run) * (1 - exp(-dt * (moving > s.run ? 29 : 19)));
    if (moving > 0.12) {
      const next = s.v < 0 ? -1 : 1;
      if (s.dir !== next) {
        s.turn = t;
        s.dir = next;
      }
      s.moved = t;
      s.face = s.dir;
      const step = Math.floor(s.beat / PI);
      if (step !== s.step) {
        s.step = step;
        s.stars.push({ x: s.pos, t, d: s.dir, stop: false });
      }
      if (track)
        for (const x of this.stops)
          if ((prev - x) * (s.pos - x) <= 0 && prev !== s.pos) s.stars.push({ x, t, d: s.dir, stop: true });
    } else if (t - s.moved > 0.08) s.face = s.pos >= 0.5 ? -1 : 1;
    s.stars = s.stars.filter((x) => t - x.t < 0.72);

    if (this.face !== face) this.turn = t;
  }
  pose(): Pose {
    const a = this,
      { time: t, face: d, level, choice } = this,
      age = t - a.cast,
      n = a.nap >= 0 ? t - a.nap : -5;
    if (!this.active)
      return {
        t: 0,
        rank: level,
        castAge: 8,
        nap: +(level === 0),
        up: +(level > 1),
        beat: 0,
        run: 0,
        pet: 0,
        yawn: 0,
        tilt: 0,
        look: 0,
        land: 0,
        blink: 0,
        load: 0,
        fire: 0,
      };
    const r = sat(a.run),
      rest = 1 - r;
    const yawn = pulse(n, 0.08, 0.51, 0.69, 1.12);
    const cheer = pulse(t - a.nuzzle, 0, 0.18, 0.75, 1.09);
    const beats =
      choice === 'gojo'
        ? [
            [0, 1, 1, 1.1],
            [0.19, 0.48, 1.24, 1.48],
            [0.25, 0.5, 1.16, 1.44],
            [0.35, 0.52, 0.91, 1.19],
            [0.62, 0.78, 1.39, 1.68],
          ][level]
        : choice === 'pikachu'
          ? [
              [0, 1, 1, 1.1],
              [0.26, 0.41, 0.71, 0.9],
              [0.39, 0.62, 0.72, 0.96],
              [0.04, 0.13, 0.21, 0.38],
              [0.32, 0.55, a.grand ? 1.29 : 1.05, 1.42],
            ][level]
          : level === 1
            ? [0.29, 0.43, 0.77, 1.04]
            : level === 2
              ? [0.32, 0.49, 0.98, 1.23]
              : level === 3
                ? [0.19, 0.41, 0.78, 1.06]
                : [0.35, 0.57, a.grand ? 1.49 : 1.13, a.grand ? 1.85 : 1.44];
    const release = pulse(age, beats[0], beats[1], beats[2], beats[3]) * rest;
    const landing = pulse(age, beats[2], beats[3], beats[3] + 0.05, beats[3] + 0.22);
    const cast = level ? 1 : 0;
    const tap = pulse(t - a.tap, 0, 0.05, 0.06, 0.28);
    const pose: Pose = {
      t,
      beat: a.beat,
      run: r,
      rank: level,
      castAge: age,
      pet: cheer,
      nap: a.sleep,
      yawn,
      tilt: d * (a.look * 0.45 + tap * 0.36) + 0.5 * yawn,
      look: d * a.look,
      land:
        rest *
        (0.25 * pulse(t - a.turn, 0, 0.07, 0.08, 0.18) +
          0.67 * landing +
          0.86 * pulse(t - a.moved, 0.02, 0.095, 0.108, 0.218)),
      up: Math.max(cheer, a.shade * (1 - r)),
      blink: Math.max(naturalBlink(t - a.blinkAt), 0.96 * yawn, naturalBlink(t - a.nuzzle)),
      load: Math.max(a.energy, pulse(age, 0, 0.22, 0.32, 0.48) * cast) * rest,
      fire: release * cast,
    };
    if (!a.grab && age > 1.9) {
      if (a.reply.visible) a.reply.animate(pose);
      const typing = a.typing.visible * rest * (1 - a.sleep) * (1 - a.reply.visible);
      if (typing > 0.001) {
        pose.typing = typing;
        a.typing.animate(choice, pose, typing);
      }
    }
    return pose;
  }
}
