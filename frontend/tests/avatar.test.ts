import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Block } from '../src/apps/games/craft/blocks';
import { createRemotePlayers, type OnlinePlayer } from '../src/apps/games/craft/net/players';
import { AvatarPart, AVATAR_HEIGHT, avatarMeshes, SHOULDER_X, VERTEX_FLOATS } from '../src/apps/games/craft/render/avatars/mesh';
import { createAvatarWalk, writeWalkRotations } from '../src/apps/games/craft/render/avatars/walk';
import type { VoxelWorld } from '../src/apps/games/craft/world';

const REST = [1, 0, 0, 0, 1, 0, 1, 0, 1, 0, 1, 0];

function floor(support = (x: number, z: number) => x >= 0 && z >= 0): VoxelWorld {
  return { seed: 1, get: (x, y, z) => y === 0 && support(x, z) ? Block.Bedrock : Block.Air, set: () => false };
}

function player(overrides: Partial<OnlinePlayer> = {}): OnlinePlayer {
  return { id: 7, nickname: 'Walker', x: 8.5, y: 1, z: 8.5, yaw: 0, pitch: 0, ...overrides };
}

function observer(world = floor()) {
  const walk = createAvatarWalk();
  const rotations = new Float32Array(12);
  return (time: number, poses: readonly OnlinePlayer[], reducedMotion = false, activeWorld = world) => {
    walk.beginFrame(activeWorld, time);
    const frame = poses.map(pose => {
      writeWalkRotations(walk.observe(pose), reducedMotion, rotations);
      return [...rotations];
    });
    walk.endFrame();
    return frame;
  };
}

function at<T>(items: readonly T[], index: number): T {
  const value = items[index];
  assert.ok(value !== undefined, `Missing element ${index}`);
  return value;
}

function delta(a: readonly number[], b: readonly number[]): number {
  return Math.max(...a.map((value, i) => Math.abs(value - at(b, i))));
}

function amplitude(poses: number[][], component: number): number {
  const values = poses.map(pose => at(pose, component));
  return Math.max(...values) - Math.min(...values);
}

test('remote interpolation drives alternating steps and independent, stable arm waves', () => {
  function commute(id: number, direction: number) {
    const sample = observer();
    const remote = createRemotePlayers();
    const first = player({ x: 10.5, z: 20.5, id });
    remote.update([first], 0, 0);
    const frames: number[][] = [];
    for (let i = 0; i <= 100; i++) {
      const t = i * 10;
      // Emulate the server roster tick, including occasional skipped packets.
      if (i % 8 === 0 && i % 32 !== 16) {
        remote.update([{ ...first, z: first.z + direction * t * 0.0046 }], 0, t);
      }
      frames.push(at(sample(t, remote.sample(t)), 0));
    }
    assert.deepEqual(at(frames, 0), REST);
    assert.ok(frames.some(pose => at(pose, 1) > 0.38) && frames.some(pose => at(pose, 1) < -0.38));
    for (const component of [5, 7, 9, 11]) assert.ok(amplitude(frames, component) > 0.26);
    for (let i = 1; i < frames.length; i++) assert.ok(delta(at(frames, i), at(frames, i - 1)) < 0.20);
    assert.ok(frames.some(pose => Math.abs(at(pose, 5) + at(pose, 9)) > 0.45));
    assert.ok(frames.some(pose => Math.abs(at(pose, 7) + at(pose, 11)) > 0.25));
    return frames;
  }

  const forward = commute(11, -1);
  assert.deepEqual(forward, commute(11, -1)); // Same ID and distance history give the same pose.
  assert.notDeepEqual(forward.map(pose => pose.slice(4)), commute(27, -1).map(pose => pose.slice(4)));
  for (const [i, pose] of commute(11, 1).entries()) assert.ok(delta(pose, at(forward, i)) < 1e-6);
});

test('looking around, tiny position jitter, and unsupported horizontal travel stay at rest', () => {
  const sample = observer();
  for (let i = 0; i <= 60; i++) {
    assert.deepEqual(sample(i * 16, [
      player({ yaw: i, pitch: i / 60, x: 8.5 + (i % 2) * 1e-5 }),
      player({ id: 8, y: 2, z: 8.5 + i * 0.06 }), // Integer feet height, but no voxel under the feet.
      player({ id: 9, y: 1 + i * 0.08 }), // Vertical-only movement.
    ]), [REST, REST, REST]);
  }
  const edge = observer(floor(x => x === 8));
  const walkOnEdge = [];
  for (let i = 0; i <= 25; i++) walkOnEdge.push(at(edge(i * 16, [player({ x: 9.18, z: 8.5 + i * 0.064 })]), 0));
  assert.ok(amplitude(walkOnEdge, 1) > 0.3); // Support overlaps the player's footprint, not its center.
});

test('idle and airborne movement settle smoothly; reduced motion preserves an ordinary gait', () => {
  const sample = observer();
  const reduced = observer();
  let ordinary = REST, normal = REST;
  for (let i = 0; i <= 25; i++) {
    const poses = [player({ z: 8.5 + i * 0.064 })];
    normal = at(sample(i * 16, poses), 0);
    ordinary = at(reduced(i * 16, poses, true), 0);
  }
  assert.notDeepEqual(normal, REST);
  assert.notDeepEqual(ordinary, REST);
  assert.deepEqual(ordinary.slice(0, 4), normal.slice(0, 4));
  assert.equal(at(ordinary, 5), -at(ordinary, 9));
  assert.equal(ordinary[7], 0);
  assert.equal(ordinary[11], 0);
  const stopped = player({ z: 10.1 });
  const settling = at(sample(416, [stopped]), 0);
  assert.ok(delta(settling, REST) < delta(normal, REST));
  assert.notDeepEqual(settling, REST);
  for (let i = 27; i < 41; i++) sample(i * 16, [stopped]);
  assert.deepEqual(sample(656, [stopped])[0], REST);

  const jump = observer();
  for (let i = 0; i <= 25; i++) jump(i * 16, [player({ z: 8.5 + i * 0.064 })]);
  const takeoff = jump(416, [player({ y: 1.08, z: 10.164 })])[0];
  assert.deepEqual(takeoff, settling);
  for (let i = 27; i <= 41; i++) {
    const y = 1 + 0.1 * (i - 25) - 0.003 * (i - 25) ** 2;
    const pose = jump(i * 16, [player({ y, z: 8.5 + i * 0.064 })])[0];
    if (i === 41) assert.deepEqual(pose, REST);
  }
});

test('steady travel reaches the same gait at different render rates', () => {
  function march(step: number) {
    const sample = observer();
    let pose = REST;
    for (let t = 0; t <= 600; t += step) pose = at(sample(t, [player({ x: 8.5 + t * 0.004 })]), 0);
    return pose;
  }
  assert.notDeepEqual(march(10), REST);
  assert.ok(delta(march(10), march(25)) < 1e-6);
});

test('teleports, avatar ID reuse, world changes and long frame gaps do not inherit a gait', () => {
  const sample = observer();
  const march = (start: number, x = 8.5, nickname = 'Walker') => {
    let pose = REST;
    for (let i = 0; i <= 10; i++) {
      pose = at(sample(start + i * 16, [player({ x, z: 8.5 + i * 0.064, nickname })]), 0);
    }
    assert.notDeepEqual(pose, REST);
  };
  march(0);
  assert.deepEqual(sample(176, [player({ x: 20.5 })])[0], REST);
  march(336, 20.5);
  assert.deepEqual(sample(512, [player({ x: 20.5, nickname: 'Another' })])[0], REST);
  march(528, 20.5, 'Another');
  sample(704, [player({ id: 8 })]);
  assert.deepEqual(sample(720, [player({ x: 20.5, nickname: 'Another' })])[0], REST);
  march(736, 20.5, 'Another');
  assert.deepEqual(sample(1248, [player({ x: 20.5, z: 11.5, nickname: 'Another' })])[0], REST);
  march(1264, 20.5, 'Another');
  assert.deepEqual(sample(1440, [player({ x: 20.5, nickname: 'Another' })], false, floor())[0], REST);

  const remote = createRemotePlayers();
  const renderer = observer();
  remote.update([player()], 0, 0);
  renderer(0, remote.sample(0));
  remote.update([player({ z: 11.5 })], 0, 16); // Below the net interpolation's >4-block snap threshold.
  for (let time = 16; time < 250; time += 16) {
    assert.deepEqual(renderer(time, remote.sample(time))[0], REST);
  }
});

test('all skin layers use the matching limb tags without changing skin dimensions or legacy mirroring', () => {
  const { data, ranges } = avatarMeshes();
  for (const layout of ['classic', 'slim', 'legacy'] as const) {
    const { first, count } = ranges[layout];
    const legacy = layout === 'legacy';
    const boxes = [AvatarPart.Head, AvatarPart.Torso, AvatarPart.PositiveArm, AvatarPart.PositiveLeg,
      AvatarPart.NegativeArm, AvatarPart.NegativeLeg];
    const layers = legacy ? boxes : [...boxes, ...boxes];
    const vertices = Array.from({ length: count }, (_, i) => Array.from(data.subarray((first + i) * VERTEX_FLOATS,
      (first + i + 1) * VERTEX_FLOATS)));
    assert.equal(count, layers.length * 36);
    for (const [box, part] of layers.entries()) {
      for (const v of vertices.slice(box * 36, (box + 1) * 36)) {
        assert.equal(v[6], part);
        assert.equal(v[7], Number(box >= boxes.length));
        const u = at(v, 3), t = at(v, 4);
        assert.ok(u > 0 && u < 1 && t > 0 && t < 1);
      }
    }
    const arms = vertices.slice(2 * 36, 3 * 36);
    const pixel = AVATAR_HEIGHT / 32;
    const coordinates = arms.map(v => at(v, 0));
    const left = Math.min(...coordinates);
    const width = Math.max(...coordinates) - left;
    assert.ok(Math.abs(width / pixel - (layout === 'slim' ? 3 : 4)) < 1e-6);
    assert.ok(Math.abs(SHOULDER_X[layout] - (left + width / 2)) < 1e-6);
    if (legacy) {
      const pos = vertices.slice(2 * 36 + 6, 2 * 36 + 12); // Front of +X arm.
      const neg = vertices.slice(4 * 36 + 6, 4 * 36 + 12); // Front of mirrored −X arm.
      for (const vertex of pos) {
        const x = at(vertex, 0);
        assert.ok(neg.some(corner => corner[0] === -x && vertex.slice(1, 5).every((value, i) => corner[i + 1] === value)));
      }
    }
  }
});
