import test from 'node:test';
import assert from 'node:assert/strict';
import { Frame } from '../../web/src/shared/ui/motion/animation.ts';
import { haze } from '../../web/src/shared/ui/motion/brush.ts';
import { skillTitle } from '../../web/src/shared/ui/motion/suites.ts';

function advance(frame, seconds) {
  for (let i = 0; i < Math.round(60 * seconds); i++) frame.advance(1 / 60);
  return frame.pose();
}

test('canvas glows fade to the same hue at zero opacity, including translucent swatches', () => {
  const stops = new Map();
  const context = {
    save() {}, restore() {}, translate() {}, scale() {}, fillRect() {},
    createRadialGradient: () => ({ addColorStop: (offset, color) => stops.set(offset, color) }),
  };
  for (const color of ['#fcbd60', '#de6687', '#9a22fe98']) {
    haze(context, 0, 0, 20, 20, color, .5);
    assert.equal(stops.get(0), color);
    assert.equal(stops.get(1), color.substring(0, 7) + '00');
  }
});

test('a blink closes and reopens independently of petting and the idle pose', () => {
  const frame = new Frame({ variant: 'corner', suite: 'sakura' });
  frame.perform('blink');
  const closing = advance(frame, .05);
  assert.ok(closing.blink > 0 && closing.blink < 1);
  assert.equal(advance(frame, .05).blink, 1);
  const opening = advance(frame, .12);
  assert.ok(opening.blink > 0 && opening.blink < 1);
  const end = advance(frame, .15);
  assert.equal(end.blink, 0);
  assert.ok(end.pet > 0);
  assert.equal(end.run, 0);
});

test('the pet yawns before falling asleep and wakes on typing without a pose jump', () => {
  const frame = new Frame({ variant: 'corner', suite: 'sakura' });
  frame.perform('sleep');
  const yawn = advance(frame, .55);
  assert.ok(yawn.yawn > .95 && yawn.nap === 0);
  const asleep = advance(frame, 1.25);
  assert.ok(asleep.nap > .95 && asleep.yawn === 0);
  frame.update({ ...frame.props, typing: 3 });
  assert.ok(advance(frame, .05).nap > .6);
  assert.ok(advance(frame, .9).nap < .01);
});

test('reversal and long press respect model-specific stops and cast only after arrival', () => {
  for (const suite of ['sakura','pikachu','gojo']) {
    const frame = new Frame({ variant: 'rail', suite, rank: 1, position: 0, stops: [0,.5,1] });
    advance(frame, .08);
    frame.update({ ...frame.props, dragging: true, rank: 4, position: .98 });
    assert.ok(advance(frame, .15).run > .8 && frame.pos > 0 && frame.pos < .98);
    frame.update({ ...frame.props, position: .08, rank: 1 });
    advance(frame, .15);
    assert.equal(frame.dir, -1);
    frame.update({ ...frame.props, position: 1, rank: 4 });
    advance(frame, .8);
    assert.ok(frame.pending && frame.energy > .9);
    frame.update({ ...frame.props, dragging: false });
    advance(frame, .12);
    assert.ok(frame.grand && !frame.pending && frame.pos === 1);
    assert.equal(frame.face,-1);
    assert.ok(skillTitle(suite,frame.level));
    const at = frame.cast;
    advance(frame, 2.5);
    assert.equal(frame.cast, at);
    assert.equal(frame.pos, 1);
    frame.update({ ...frame.props, replay: 1 });
    advance(frame, .08);
    assert.ok(!frame.grand && frame.cast > at);
  }
});

test('corner gestures do not edit thinking level, reduced motion freezes active transitions', () => {
  const frame = new Frame({ variant: 'corner', suite: 'pikachu', rank: 2 });
  frame.start(.5);
  frame.move(.8);
  advance(frame, .45);
  assert.ok(frame.pos > .7);
  frame.end();
  assert.equal(frame.level, 2);
  advance(frame, .6);
  frame.active = false;
  const still = advance(frame, 1);
  assert.deepEqual(still, advance(frame, 1));
  assert.equal(frame.stars.length, 0);
  assert.equal(frame.energy, 0);
  assert.equal(frame.pos,.5);
});

test('waiting and streaming keep the companion grounded across draft edits and repeated chunks', () => {
  for (const suite of ['sakura', 'pikachu', 'gojo']) {
    // Seed 6 starts with the original release gesture for each companion.
    const m = new Frame({ variant: 'corner', suite, rank: 3, typing: 14 }, 6);
    assert.ok(m.reply.signature);
    m.update({ ...m.props, typing: 0, busy: true });
    advance(m, 3);
    assert.equal(m.reply.visible, 1);
    assert.equal(m.reply.written, 0);
    const face = m.face;
    let peak = 0;
    for (let i = 0; i < 100; i++) {
      m.update({ ...m.props, streaming: true, typing: i, focused: i < 50 });
      const pose = advance(m, .1);
      peak = Math.max(peak, pose.reach ?? 0);
      assert.equal(m.pos, .5);
      assert.equal(m.face, face);
      assert.equal(pose.run, 0);
      assert.equal(m.pending, false);
    }
    assert.ok(m.reply.written > 9.9 && peak > .94);
    m.update({ ...m.props, streaming: false });
    advance(m, .75);
    const at = m.reply.written;
    advance(m, 1);
    assert.equal(m.reply.written, at);
    assert.equal(m.reply.visible, 1);
    m.update({ ...m.props, streaming: true });
    advance(m, .7);
    assert.ok(m.reply.written > at);
    m.update({ ...m.props, busy: false, streaming: false });
    const settling = advance(m, .2);
    assert.ok(m.reply.visible > 0 && m.reply.visible < 1);
    assert.ok(settling.blink > .8);
    advance(m, .6);
    assert.equal(m.reply.visible, 0);
    assert.equal(m.reply.written, 0);
  }
});

test('a new reply can interrupt settling and user dragging still takes priority', () => {
  const m = new Frame({ variant: 'corner', suite: 'sakura', rank: 0, busy: true, streaming: true });
  advance(m, 2);
  assert.equal(m.sleep, 0);
  m.update({ ...m.props, busy: false, streaming: false });
  advance(m, .18);
  const fading = m.reply.visible;
  m.update({ ...m.props, busy: true });
  advance(m, .05);
  assert.ok(m.reply.visible > fading);
  m.start(.5);
  m.move(.8);
  advance(m, .4);
  assert.ok(m.pos > .7);
  m.end(true);
  advance(m, .6);
  assert.equal(m.pos, .5);
  m.active = false;
  advance(m, .1);
  assert.equal(m.reply.visible, 0);
  assert.equal(m.pose().run, 0);
});

const gestures = {
  sakura: ['crane', 'petals', 'fan', 'wish'],
  pikachu: ['ball', 'apple', 'tail', 'chase'],
  gojo: ['fusion', 'blindfold', 'infinity', 'domain'],
};

const thoughts = {
  sakura: ['scroll', 'ink', 'bell', 'tea'],
  pikachu: ['listen', 'sniff', 'doze', 'count'],
  gojo: ['read', 'cube', 'sweets', 'stargaze'],
};

function checkRotation(sets, streaming) {
  for (const [suite, actions] of Object.entries(sets)) {
    const orders = new Set();
    for (const seed of [0, 2, 6, 11, 23, 31]) {
      const m = new Frame({ variant: 'corner', suite, rank: 3, busy: true, streaming }, seed);
      const cycle = streaming ? m.reply : m.reply.thought;
      const played = [cycle.action];
      let rest = 0;
      for (let tick = 0; tick < (streaming ? 95 : 125) * 30; tick++) {
        m.advance(1 / 30);
        const { action, progress, amount } = cycle;
        if (action !== played.at(-1)) {
          const [min, max] = streaming ? [13, 79] : [32, 109];
          assert.ok(rest >= min && rest <= max, 'thinking has longer rests than writing');
          assert.ok(amount < .03, 'ease in from the resting pose');
          assert.ok(!played.slice(-2).includes(action));
          played.push(action);
          rest = 0;
        }
        if (progress === 1) {
          rest++;
          const pose = m.pose();
          assert.equal(amount, 0);
          assert.equal(pose.earLift, undefined);
          for (const key of ['reach', 'fire', 'uncover', 'prayer', 'tailSwing', 'holdFruit', 'headDip', 'wingFold', 'pointPaw']) {
            assert.equal(pose[key] ?? 0, 0, suite + ' should release ' + key);
          }
        }
      }
      assert.ok(played.length >= 12);
      assert.equal(streaming ? m.reply.thought.age : m.reply.written, 0);
      for (let i = 0; i + 4 <= played.length; i += 4) {
        assert.deepEqual(new Set(played.slice(i, i + 4)), new Set(actions));
      }
      orders.add(played.slice(0, 4).join());
    }
    assert.ok(orders.size > 1);
  }
}

test('long replies shuffle complete sets and rest between gestures without repeating either recent action', () => {
  checkRotation(gestures, true);
});

test('thinking has a separate slower rotation with four quiet gestures per companion', () => {
  checkRotation(thoughts, false);
});

test('first text retires thinking props before writing, and tool pauses preserve both timelines', () => {
  for (const suite of Object.keys(thoughts)) {
    const props = { variant: 'corner', suite, rank: 3, busy: true };
    const m = new Frame(props, 11);
    const direct = new Frame({ ...props, streaming: true }, 11);
    advance(m, .4);
    assert.equal(m.reply.thought.age, 0);
    assert.equal(m.reply.thoughtAmount, 0);
    advance(m, 2);
    assert.equal(m.reply.thoughtAmount, 1);
    const { thought } = m.reply;
    const pause = [thought.action, thought.progress];
    m.update({ ...props, streaming: true });
    for (let i = 0; i < 60; i++) {
      m.advance(1 / 60);
      direct.advance(1 / 60);
      assert.equal(m.reply.thoughtAmount * m.reply.writing, 0);
      assert.deepEqual([thought.action, thought.progress], pause);
      assert.equal(m.reply.action, direct.reply.action);
      assert.equal(m.reply.progress, direct.reply.progress);
      if (i === 6) assert.ok(m.reply.thoughtAmount > 0 && m.reply.thoughtAmount < 1);
      if (!m.reply.signature && i < 42) assert.equal(m.reply.ambient, 0);
    }
    assert.equal(m.reply.amount, 1);
    const response = [m.reply.action, m.reply.progress];
    m.update({ ...props, streaming: false });
    advance(m, .33);
    assert.equal(m.reply.thoughtAmount, 0);
    advance(m, .8);
    assert.equal(m.reply.thoughtAmount, 1);
    assert.equal(thought.action, pause[0]);
    assert.ok(thought.progress > pause[1]);
    assert.deepEqual([m.reply.action, m.reply.progress], response);
    m.start(.5);
    assert.equal(m.pose().replying, undefined);
    m.end(true);
    m.active = false;
    advance(m, .1);
    assert.equal(m.reply.thoughtAmount, 0);
    assert.equal(thought.age, 0);
    assert.equal(m.reply.written, 0);
  }
});

test('stream chunks, rank changes and repaints do not reroll an action or advance a paused timeline', () => {
  for (const suite of Object.keys(gestures)) {
    const props = { variant: 'corner', suite, rank: 3, busy: true, streaming: true };
    const a = new Frame(props, 71);
    const b = new Frame(props, 71);
    for (let second = 0; second < 68; second++) {
      a.update({ ...a.props, rank: second % 5, typing: second });
      advance(a, 1);
      advance(b, 1);
      a.pose();
      assert.equal(a.reply.action, b.reply.action);
      assert.equal(a.reply.progress, b.reply.progress);
      assert.equal(a.reply.side, b.reply.side);
    }
    a.update({ ...a.props, streaming: false });
    advance(a, .8);
    const paused = [a.reply.action, a.reply.progress];
    advance(a, 24);
    assert.deepEqual([a.reply.action, a.reply.progress], paused);
    assert.equal(a.reply.amount, 0);
    a.update({ ...a.props, streaming: true });
    advance(a, 1 / 60);
    assert.ok(a.reply.amount < .02);
  }
});
