import type { Pose } from './actors';
import type { Companion } from './suites';
import { naturalBlink, phase, pulse, rnd, sat, sin, soft, wave } from './brush.ts';
import { poseSakura } from './reply-sakura.ts';
import { posePikachu } from './reply-pikachu.ts';
import { poseGojo } from './reply-gojo.ts';
import { poseThinkingSakura } from './thinking-sakura.ts';
import { poseThinkingPikachu } from './thinking-pikachu.ts';
import { poseThinkingGojo } from './thinking-gojo.ts';

const poseThought = { sakura: poseThinkingSakura, pikachu: poseThinkingPikachu, gojo: poseThinkingGojo };
const thoughts = {
  sakura: ['scroll', 'ink', 'bell', 'tea'],
  pikachu: ['listen', 'sniff', 'doze', 'count'],
  gojo: ['read', 'cube', 'sweets', 'stargaze'],
} as const;
const routines = {
  sakura: ['crane', 'petals', 'fan', 'wish'],
  pikachu: ['ball', 'apple', 'tail', 'chase'],
  gojo: ['fusion', 'blindfold', 'infinity', 'domain'],
} as const;
type Routine = typeof routines[Companion][number];
type Thought = typeof thoughts[Companion][number];
const durations: Record<Routine | Thought, number> = {
  scroll: 5.7, ink: 5.1, bell: 4.9, tea: 5.8,
  listen: 4.6, sniff: 5.3, doze: 5.9, count: 5.2,
  read: 5.8, cube: 4.8, sweets: 5.2, stargaze: 5.6,
  crane: 4.2, petals: 4.8, fan: 4.4, wish: 5.6,
  ball: 3.45, apple: 5.2, tail: 3.8, chase: 4.6,
  fusion: 5.2, blindfold: 4.4, infinity: 4.7, domain: 5.6,
};
const launchAt = { sakura: 0.76, pikachu: 1.04, gojo: 1.65 };

// Sample only at gesture boundaries. Thinking and writing use independent decks
// so a long wait, repaint or tool call cannot reroll a half-finished gesture.
class GestureCycle<T extends Routine | Thought> {
  private readonly actions: readonly T[];
  private readonly seed: number;
  private readonly quiet: boolean;
  private remaining: T[] = [];
  private recent: T[] = [];
  private sequence = 0;
  private elapsed = 0;
  private duration = 0;
  private rest = 0;
  action!: T;
  side = -1;
  age = 0;

  constructor(actions: readonly T[], seed: number, quiet = false) {
    this.actions = actions;
    this.seed = seed;
    this.quiet = quiet;
    this.next();
  }

  private next() {
    if (!this.remaining.length) this.remaining = [...this.actions];
    const available = this.remaining.filter(id => !this.recent.includes(id));
    const random = () => rnd(this.seed + this.sequence++);
    this.action = available[Math.floor(random() * available.length)];
    this.remaining.splice(this.remaining.indexOf(this.action), 1);
    this.recent = [...this.recent.slice(-1), this.action];
    this.side = random() < 0.5 ? -1 : 1;
    this.duration = durations[this.action] * (0.93 + 0.15 * random());
    this.rest = this.quiet ? 1.1 + 1.25 * random() : 0.48 + 0.86 * random();
    if (this.age > 18 && random() < 0.28) this.rest += 1.25;
  }

  get progress() { return sat(this.elapsed / this.duration); }
  get amount() { return pulse(this.progress, 0, 0.12, 0.86, 1); }

  reset() {
    if (!this.age) return;
    this.age = this.elapsed = 0;
    this.remaining = [];
    this.next();
  }

  advance(dt: number) {
    this.age += dt;
    this.elapsed += dt;
    while (this.elapsed >= this.duration + this.rest) {
      this.elapsed -= this.duration + this.rest;
      this.next();
    }
  }
}

export class ReplyMotion {
  private readonly choice: Companion;
  private readonly response: GestureCycle<Routine>;
  readonly thought: GestureCycle<Thought>;
  private presence = 0;
  private ink = 0;
  private waiting = 0;
  age = 0;
  settling = 0;

  constructor(choice: Companion, seed = Math.random() * 10000) {
    this.choice = choice;
    this.response = new GestureCycle(routines[choice], seed);
    this.thought = new GestureCycle(thoughts[choice], seed + 0.5, true);
  }

  get visible() { return soft(this.presence); }
  get written() { return this.response.age; }
  get action() { return this.response.action; }
  get side() { return this.response.side; }
  get progress() { return this.response.progress; }
  get signature() { return this.action === routines[this.choice][0]; }

  // Leave a neutral beat between phases. A prop is never drawn over the next one.
  get writing() { return phase(this.ink, 0.54, 1); }
  get amount() { return this.writing * this.response.amount; }
  get ambient() {
    if (this.signature) return this.writing;
    // Reserve the charging lights for rests, never the first gesture's entrance.
    return this.writing * phase(this.written, 0.8, 1.2) * (1 - this.response.amount);
  }
  get thoughtAmount() {
    return phase(this.waiting, 0.42, 0.98) * (1 - phase(this.ink, 0, 0.46)) * this.thought.amount;
  }

  reset() {
    this.presence = this.age = this.waiting = this.ink = this.settling = 0;
    this.response.reset();
    this.thought.reset();
  }

  advance(dt: number, busy: boolean, streaming: boolean) {
    if (!busy && !this.presence) return;
    this.presence = sat(this.presence + dt * (busy ? 2.5 : -1.55));
    if (!this.presence && !busy) return this.reset();
    this.age += dt;
    this.settling = busy ? 0 : this.settling + dt;
    if (!busy) return;
    this.ink = sat(this.ink + dt * (streaming ? 1.8 : -1.9));
    if (streaming) {
      if (this.ink >= 0.46) this.waiting = 0;
      this.response.advance(dt);
    } else {
      this.waiting += dt;
      if (this.waiting > 0.42 && !this.ink) this.thought.advance(dt);
    }
  }

  // Use the same local time for the character's hands and the departing prop.
  beat() {
    const time = this.progress * durations[this.action];
    const launch = launchAt[this.choice];
    const focus = pulse(time, 0, launch * 0.72, launch * 0.91, launch + 0.18);
    const release = pulse(time, launch - 0.18, launch + 0.18, launch + 0.44, launch + 1.14);
    return { time, flight: time - launch, focus, release };
  }

  animate(pose: Pose) {
    const weight = this.visible * (1 - pose.run) * (1 - pose.nap);
    if (!weight) return;
    pose.replying = true;
    const { choice, progress, amount } = this;
    const a = weight * amount;
    const quiet = this.thoughtAmount;
    const waiting = wave(this.age * 2.4) * (1 - amount - quiet);
    const nod = pulse(this.settling, 0, 0.18, 0.22, 0.54);
    pose.look += weight * 0.36 * sin(this.age * 1.8);
    pose.tilt += weight * (0.13 + 0.48 * waiting) + nod * 0.65;
    pose.land += weight * (0.05 + 0.17 * waiting) + 0.42 * nod;
    pose.blink = Math.max(pose.blink, nod);
    pose.load = Math.max(pose.load, weight * (0.05 + 0.2 * waiting));
    if (choice === 'gojo') pose.up = Math.max(pose.up, weight * phase(this.age, 0.12, 0.56));
    if (quiet) poseThought[choice](pose, this.thought.action, this.thought.progress, weight * quiet);
    if (!a) return;
    if (!this.signature) {
      if (choice === 'sakura') poseSakura(pose, this.action, progress, a);
      else if (choice === 'pikachu') posePikachu(pose, this.action, progress, a);
      else poseGojo(pose, this.action, progress, a);
      return;
    }
    const { time, flight, focus, release } = this.beat();
    pose.look += a * pulse(flight, 0, 0.55, 1.6, 2.4);
    pose.tilt += a * (0.84 * focus - 0.75 * release);
    pose.blink = Math.max(pose.blink, naturalBlink(time - 0.23) * a);
    pose.land += a * (0.32 * focus + 0.3 * pulse(flight, 0.73, 0.91, 0.95, 1.27));
    pose.load += (choice === 'sakura' ? 0.34 : 0.72) * a * focus;
    pose.reach = a * release;
    pose.fire = Math.max(pose.fire, pose.reach * 0.84);
    if (choice === 'gojo') pose.up = Math.max(pose.up, sat(3 * pose.fire));
    if (choice === 'sakura') pose.throwSide = this.side;
  }
}
