import type { Pose } from './actors';
import type { Companion } from './suites';
import type { EditKind } from './typing-events';
import { clamp, exp, phase, pulse, sat, soft, T } from './brush.ts';
import { poseTypingSakura } from './typing-sakura.ts';
import { poseTypingPikachu } from './typing-pikachu.ts';
import { poseTypingGojo } from './typing-gojo.ts';

const poses = { sakura: poseTypingSakura, pikachu: poseTypingPikachu, gojo: poseTypingGojo };
const quickGap = 0.21;
const slowGap = 0.26;
const burstGrace = 0.4;
const pauseAfter = 0.85;
const forgetAfter = 5.2;

// Edit timestamps measure cadence even when several edits arrive between paints.
// Only the scene clock moves the characters.
export class TypingMotion {
  private last = -Infinity;
  private elapsed = Infinity;
  private kind?: EditKind;
  private streak = 0;
  private quick = 0;
  private rushing = false;
  private resumed = Infinity;
  private strength = 0;
  private tempo = 0;
  private resting = 0;
  private leaving = false;
  beat = 0;
  pause = 0;
  erase = 0;
  paste = 0;
  cycle = 0;

  get visible() { return soft(this.strength); }
  get fast() { return soft(this.tempo); }
  get rest() { return this.resting; }
  get resume() { return pulse(this.resumed, 0, 0.15, 0.26, 0.62); }

  get phase() {
    if (this.leaving || !this.kind) return 'idle';
    if (this.kind === 'delete') return this.elapsed < 0.55 ? 'erase' : 'idle';
    if (this.kind === 'paste') return this.elapsed < 0.78 ? 'paste' : 'idle';
    if (this.resumed < 0.62) return 'resume';
    if (this.elapsed >= pauseAfter) return this.streak > 1 && this.elapsed < forgetAfter ? 'pause' : 'idle';
    return this.fast > 0.58 ? 'fast' : 'steady';
  }

  input(kind: EditKind, at: number) {
    const interval = (at - this.last) / 1000;
    if (interval >= 0 && interval < 0.025 && this.kind === kind) return;
    const continuing = kind === 'insert' && this.kind === 'insert' && !this.leaving && interval >= 0;
    const gap = continuing ? interval : Infinity;
    if (gap >= pauseAfter && gap < forgetAfter && this.streak > 1) this.resumed = 0;
    else if (!continuing || gap >= forgetAfter) this.resumed = Infinity;
    // Enter at three quick intervals and release at zero. A word boundary
    // or IME commit must not reverse the transition on the very next key.
    const threshold = this.rushing ? slowGap : quickGap;
    this.quick = gap >= burstGrace ? 0 : clamp(this.quick + (gap <= threshold ? 1 : -1), 0, 3);
    this.rushing = this.quick === 3 || (this.rushing && this.quick > 0);
    this.streak = gap < pauseAfter ? this.streak + 1 : 1;
    this.kind = kind;
    this.last = at;
    this.elapsed = 0;
    this.leaving = false;
  }

  leave() { this.leaving = true; }

  reset() {
    this.last = -Infinity;
    this.elapsed = this.resumed = Infinity;
    this.kind = undefined;
    this.quick = this.streak = this.tempo = this.strength = this.resting = 0;
    this.rushing = false;
    this.beat = this.pause = this.erase = this.paste = this.cycle = 0;
    this.leaving = false;
  }

  advance(dt: number) {
    if (!this.kind) return;
    this.elapsed += dt;
    this.resumed += dt;
    const e = this.elapsed;
    const waiting = this.kind === 'insert' && this.streak > 1 && e >= pauseAfter;
    const alive = this.kind === 'insert' ? e < (this.streak > 1 ? forgetAfter : 1.12)
      : e < (this.kind === 'paste' ? 0.88 : 0.63);
    this.strength = sat(this.strength + dt * (this.leaving ? -5.5 : alive ? 8 : -2.9));
    if (!this.strength && (!alive || this.leaving)) return this.reset();

    const ease = (x: number, y: number, rate: number) => x + (y - x) * (1 - exp(-rate * dt));
    // Keystrokes select the tempo, never advance the animation. Even key
    // repeat and multiple edits in one paint share one continuous clock.
    const rushing = this.rushing && e < burstGrace;
    this.tempo = ease(this.tempo, +rushing, rushing ? 6 : 4.8);
    this.cycle += dt * T * (0.32 + 0.98 * this.fast);
    const tap = (1 - phase(e, 0.19, 0.38)) * (1 - this.fast);
    this.beat = ease(this.beat, tap, 13);
    this.erase = ease(this.erase, +(this.kind === 'delete' && e < 0.19), e < 0.19 ? 20 : 11);
    this.paste = ease(this.paste, +(this.kind === 'paste' && e < 0.32), e < 0.32 ? 15 : 9);
    this.pause = ease(this.pause, waiting ? 1 - phase(e, 3.75, forgetAfter) : 0, waiting ? 6 : 11);
    if (waiting) this.resting = e - pauseAfter;
    else if (this.pause < 0.01) this.resting = 0;
  }

  animate(choice: Companion, pose: Pose, amount: number) {
    if (choice === 'gojo') pose.up = Math.max(pose.up, amount);
    poses[choice](pose, this, amount);
  }
}
