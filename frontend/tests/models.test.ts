import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCalculator } from '../src/apps/calculator/model';
import { DASH_JUMP_GUIDES, DASH_LEVELS } from '../src/apps/games/dash/levels';
import { createDashModel } from '../src/apps/games/dash/model';
import { createJumpModel } from '../src/apps/games/jump/model';
import { findNotesReaction } from '../src/apps/notes/reaction';
import { createDashSound, DASH_TRACKS } from '../src/audio/dash';
import { DASH_SCORES } from '../src/audio/dash-score';
import { HAVA_EVENTS, HAVA_LENGTH } from '../src/audio/hava-score';

function calculate(...keys: string[]) {
  const calculator = createCalculator();
  let state = calculator.input('clear');
  for (const key of keys) state = calculator.input(key);
  return state;
}

test('calculator chains operations and preserves comma notation and editing', () => {
  assert.deepEqual(calculate('2', '+', '3', '*', '4', '='), { value: '20', expression: '5 × 4 =', operation: null });
  assert.equal(calculate('1', '.', '2', '.', '5', 'backspace').value, '1,2');
  assert.equal(calculate('5', '0', 'sign', 'percent').value, '-0,5');
  assert.equal(calculate('1', '/', '0', '=').expression, 'На ноль делить нельзя');
  assert.equal(calculate('1', '/', '0', '=', '3').value, '3');
});

test('notes reaction handles both languages without matching negations or separate sentences', () => {
  assert.equal(findNotesReaction('Израиль очень плохой'), true);
  assert.equal(findNotesReaction('I hate I\u200bsrael.'), true);
  assert.equal(findNotesReaction('Israel is not bad.'), false);
  assert.equal(findNotesReaction('Israel. Terrible weather.'), false);
});

test('Jump is deterministic, pauses physics, and returns detached snapshots', () => {
  const first = createJumpModel({ seed: 81, best: 10 });
  const second = createJumpModel({ seed: 81, best: 10 });
  first.start();
  second.start();
  for (let i = 0; i < 90; i++) {
    const direction = i % 37 < 12 ? 1 : i % 37 > 23 ? -1 : 0;
    first.step(1 / 60, direction);
    second.step(1 / 60, direction);
  }
  assert.deepEqual(first.getState(), second.getState());
  assert.ok(first.getState().score > 0);
  first.pause();
  const paused = first.getState();
  assert.equal(paused.state, 'paused');
  first.step(0.1, -1);
  assert.deepEqual(first.getState(), paused);
  paused.player.x = -12345;
  paused.platforms.length = 0;
  assert.notEqual(first.getState().player.x, paused.player.x);
  assert.ok(first.getState().platforms.length > 0);
  first.resume();
  assert.equal(first.getState().state, 'playing');
});

for (const level of DASH_LEVELS) {
  test(`Dash ${level.id}: jump guide wins, obstacles stop an idle runner`, () => {
    const runner = createDashModel(level.id);
    runner.start();
    let snapshot = runner.advance(5);
    assert.equal(snapshot.elapsed, 0.25);
    const maxSteps = Math.ceil(level.duration / 0.25) + 1;
    for (let i = 0; i < maxSteps && snapshot.state === 'playing'; i++) snapshot = runner.advance(0.25);
    assert.equal(snapshot.state, 'dead');

    runner.reset();
    runner.start();
    const guides = DASH_JUMP_GUIDES[level.id];
    for (const at of guides) {
      for (let i = 0; i < maxSteps && at - runner.getState().elapsed > 0.25; i++) runner.advance(0.25);
      runner.advanceTo(at);
      assert.equal(runner.jump(), true);
      assert.equal(runner.jump(), false);
    }
    snapshot = runner.getState();
    for (let i = 0; i < maxSteps && snapshot.state === 'playing'; i++) snapshot = runner.advance(0.25);
    assert.equal(snapshot.state, 'won');
    assert.equal(snapshot.progress, 100);
    assert.equal(snapshot.jumps, guides.length);
  });
}

test('music scores retain their tempo and loop length', () => {
  assert.equal(HAVA_LENGTH, 128);
  assert.deepEqual(HAVA_EVENTS[0], { beat: 0, kind: 'melody', note: 64, duration: 1 });
  for (const track of DASH_TRACKS) {
    const score = DASH_SCORES[track.id];
    assert.equal(score.length, 64 * (60 / track.bpm));
    assert.ok(score.events.every(note => note.start >= 0 && note.start + note.duration <= score.length));
    const level = DASH_LEVELS.find(item => item.id === track.id);
    assert.equal(level?.bpm, track.bpm);
  }
});

test('Dash sound is lazy and rejects invalid plays without opening an audio context', async () => {
  const sound = createDashSound();
  assert.equal(sound.getState().contextState, 'uninitialized');
  assert.equal(await sound.play('missing'), false);
  assert.match(sound.getState().error ?? '', /Unknown audio track/);
  assert.equal(await sound.play('hava', -1), false);
  assert.match(sound.getState().error ?? '', /offset/);
  sound.setVolume(5);
  assert.equal(sound.getState().volume, 1);
  sound.stop();
  assert.equal(sound.getPosition(), 0);
  assert.equal(sound.getState().error, null);
  sound.destroy();
  assert.equal(await sound.play('hava'), false);
  assert.equal(sound.getState().contextState, 'uninitialized');
});
