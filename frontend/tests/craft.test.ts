import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Block, BLOCK_PALETTE } from '../src/apps/games/craft/blocks';
import { CHAT_LIMIT, chatText } from '../src/apps/games/craft/chat';
import { planPlacement, targetBlock } from '../src/apps/games/craft/edit-block';
import { createMining } from '../src/apps/games/craft/mining';
import { craftMouseProfile } from '../src/apps/games/craft/mouse-input';
import { create } from '@bufbuild/protobuf';
import { BlockChangedSchema, MineBlock_Phase, MiningProgressSchema, SurvivalStateSchema, WelcomeSchema } from '../src/protocol/craft_pb';
import { acceptWorld, applyBlockChange } from '../src/apps/games/craft/net/world-sync';
import { lookDirection, MAX_HORIZONTAL_SPEED, playerAtPose, playerCamera, playerFits, spawnPlayer, stepPlayer, WALK_SPEED, type PlayerState } from '../src/apps/games/craft/player';
import { DEFAULT_FOV, MAX_FOV, MIN_FOV, normalizeFov } from '../src/apps/games/craft/preferences';
import { traceVoxels } from '../src/apps/games/craft/raycast';
import { crowbarPose, crowbarVertices, CROWBAR_STRIDE } from '../src/apps/games/craft/render/crowbar';
import { createBlockDebris, DEBRIS_STRIDE } from '../src/apps/games/craft/render/debris';
import { FACES } from '../src/apps/games/craft/render/mesh';
import { crackVertexCount, targetVertices, TARGET_CRACK_VERTICES, TARGET_WIRE_VERTICES } from '../src/apps/games/craft/render/target';
import { PANORAMA_REFERENCE_TAN, PANORAMA_SECTORS, PANORAMA_THRESHOLD, turnView, updateView, viewBasis, viewLens } from '../src/apps/games/craft/render/view';
import { HOTBAR_SLOTS, readSurvival } from '../src/apps/games/craft/survival';
import { createWorld, inWorld, readWorldSnapshot, WORLD_HEIGHT, WORLD_SIZE, WORLD_VOLUME, type VoxelWorld } from '../src/apps/games/craft/world';

function flatWorld(): VoxelWorld {
  const cells = new Map<string, Block>();
  return {
    seed: 1,
    get(x, y, z) { return inWorld(x, y, z) ? (y === 0 ? Block.Bedrock : cells.get(`${x},${y},${z}`) ?? Block.Air) : Block.Air; },
    set(x, y, z, block) {
      if (!inWorld(x, y, z) || y === 0 || this.get(x, y, z) === block) return false;
      cells.set(`${x},${y},${z}`, block);
      return true;
    },
  };
}

function playerAt(overrides: Partial<PlayerState> = {}): PlayerState {
  return { x: 10.5, y: 1, z: 8.5, yaw: 0, pitch: 0, vx: 0, vy: 0, vz: 0, grounded: true, ...overrides };
}

function simulate(world: VoxelWorld, player: PlayerState, ticks: number, forward = 0, strafe = 0): void {
  for (let i = 0; i < ticks; i++) stepPlayer(world, player, 1 / 60, { forward, strafe, jump: false });
}

test('FOV clamps to 10–240° and keeps the same center ray in each projection', () => {
  assert.equal(normalizeFov(-5), MIN_FOV);
  assert.equal(normalizeFov(270), MAX_FOV);
  assert.equal(normalizeFov(112.6), 113);
  assert.equal(normalizeFov(NaN), DEFAULT_FOV);
  assert.equal(normalizeFov(Infinity), DEFAULT_FOV);
  const camera = { x: 32.5, y: 13, z: 36.5, yaw: 0.83, pitch: -0.56 };
  const basis = viewBasis(camera);
  const ray = lookDirection(camera);
  assert.deepEqual(basis.forward, [ray.x, ray.y, ray.z]);
  const matrix = new Float32Array(16);
  const near = (actual: number, expected: number, tolerance = 1e-9) =>
    assert.ok(Math.abs(actual - expected) < tolerance, `${actual} ≉ ${expected}`);
  for (const fov of [MIN_FOV, DEFAULT_FOV, 110, 150, 179, 180, 181, MAX_FOV]) {
    const halfAngle = fov * Math.PI / 360;
    for (const aspect of [0.65, 16 / 9, 2.4]) {
      const lens = viewLens(fov, aspect);
      assert.equal(lens.kind, fov > PANORAMA_THRESHOLD ? 'panorama' : 'perspective');
      updateView(matrix, basis, lens.tanX, lens.tanY);
      assert.ok(matrix.every(Number.isFinite));
      // A point on the mining ray projects to the crosshair with a float32 matrix.
      const x = camera.x + ray.x * 12, y = camera.y + ray.y * 12, z = camera.z + ray.z * 12;
      const w = matrix[3]! * x + matrix[7]! * y + matrix[11]! * z + matrix[15]!;
      near((matrix[0]! * x + matrix[4]! * y + matrix[8]! * z + matrix[12]!) / w, 0, 1e-5);
      near((matrix[1]! * x + matrix[5]! * y + matrix[9]! * z + matrix[13]!) / w, 0, 1e-5);
      if (lens.kind === 'perspective') {
        near(Math.atan(lens.tanX), Math.min(fov, 179.5) * Math.PI / 360);
        near(lens.tanY * aspect, lens.tanX);
      } else {
        near(Math.atan(PANORAMA_REFERENCE_TAN) + lens.extraAngle, halfAngle);
        near(lens.sectorAngle * PANORAMA_SECTORS.length, 2 * halfAngle);
        assert.ok(Math.tan(lens.sectorAngle / 2) < lens.tanX);
        const side = turnView(basis, lens.sectorAngle);
        near(side.forward.reduce((sum, n, i) => sum + n * basis.forward[i]!, 0), Math.cos(lens.sectorAngle));
        assert.equal(side.eye, basis.eye);
        assert.equal(side.up, basis.up);
      }
    }
  }
});

test('the crowbar is a closed lit mesh that rotates in depth during the swing', () => {
  const vertices = crowbarVertices();
  assert.ok(vertices.length > 0 && vertices.length % (3 * CROWBAR_STRIDE) === 0);
  assert.ok(vertices.every(Number.isFinite));
  const edges = new Map<string, number>();
  let volume = 0;
  for (let off = 0; off < vertices.length; off += 3 * CROWBAR_STRIDE) {
    const a = vertices.subarray(off, off + 3);
    const b = vertices.subarray(off + CROWBAR_STRIDE, off + CROWBAR_STRIDE + 3);
    const c = vertices.subarray(off + 2 * CROWBAR_STRIDE, off + 2 * CROWBAR_STRIDE + 3);
    volume += (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) + a[1]! * (b[2]! * c[0]! - b[0]! * c[2]!) +
      a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) / 6;
    assert.ok(Math.abs(Math.hypot(...vertices.subarray(off + 3, off + 6)) - 1) < 1e-6);
    for (const [from, to] of [[a, b], [b, c], [c, a]] as const) {
      const key = [from.join(','), to.join(',')].sort().join('|');
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  assert.ok(volume > 0.001, `expected outward-wound solid geometry, got volume ${volume}`);
  assert.ok([...edges.values()].every(count => count === 2), 'mesh must not have open edges');

  const idle = new Float32Array(9), swing = new Float32Array(9), loop = new Float32Array(9);
  const rest = crowbarPose(idle, 16 / 9, null);
  const strike = crowbarPose(swing, 16 / 9, 137);
  assert.ok(Math.abs(idle[7]! - swing[7]!) > 0.3, 'the hook must move in depth, not just turn on the screen');
  assert.ok(strike[2] < rest[2]);
  assert.deepEqual(crowbarPose(loop, 16 / 9, 360), rest);
  assert.deepEqual(loop, idle);
  assert.ok(crowbarPose(loop, 0.65, null)[3] < rest[3]);
});

test('mouse compatibility selects Gecko without changing Chromium or Firefox on iOS', () => {
  const gecko = (os: string, version: number) => `Mozilla/5.0 (${os}; rv:${version}.0) Gecko/20100101 Firefox/${version}.0`;
  for (const os of ['X11; Linux x86_64', 'Windows NT 10.0']) {
    assert.deepEqual(craftMouseProfile(gecko(os, 161)), { preferRawLock: true, preciseDrag: true });
    assert.deepEqual(craftMouseProfile(gecko(os, 140)), { preferRawLock: false, preciseDrag: true });
  }
  for (const ua of [
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
    'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/161.0 Mobile Safari/605.1.15',
  ]) assert.deepEqual(craftMouseProfile(ua), { preferRawLock: false, preciseDrag: false });
});

test('chat accepts Unicode, trims spaces and rejects multiline or oversized input', () => {
  assert.equal(chatText('\u00a0 Привет 👩🏽‍🚀 世界 \u3000'), 'Привет 👩🏽‍🚀 世界');
  assert.equal(chatText('😀'.repeat(CHAT_LIMIT)), '😀'.repeat(CHAT_LIMIT));
  for (const invalid of ['', '   ', 'x\ny', 'x\ty', 'x\u2029y', 'x\u202ey', '\ud800', '😀'.repeat(CHAT_LIMIT + 1)]) {
    assert.equal(chatText(invalid), null);
  }
});

test('seeded terrain is reproducible, varied, and has a safe spawn', () => {
  const world = createWorld(2456);
  const same = createWorld(2456);
  const other = createWorld(9991);
  const blocks = new Set<Block>();
  let differences = 0;
  for (let z = 0; z < WORLD_SIZE; z += 2) {
    for (let x = 0; x < WORLD_SIZE; x += 2) {
      for (let y = 0; y < WORLD_HEIGHT; y++) {
        const block = world.get(x, y, z);
        if (block !== same.get(x, y, z)) assert.fail(`Mismatched seeded voxel at ${x},${y},${z}`);
        blocks.add(block);
        if (block !== other.get(x, y, z)) differences++;
      }
    }
  }
  assert.ok(differences > 100);
  for (const block of [Block.Grass, Block.Dirt, Block.Stone, Block.Bedrock, Block.Log, Block.Leaves]) assert.ok(blocks.has(block));
  const spawn = spawnPlayer(world);
  assert.ok(playerFits(world, spawn));
  assert.notEqual(world.get(Math.floor(spawn.x), Math.floor(spawn.y - 0.01), Math.floor(spawn.z)), Block.Air);
  assert.ok(playerCamera(spawn).y > spawn.y);
});

test('world snapshots enforce fixed dimensions and contain only valid blocks', () => {
  const blocks = new Uint8Array(WORLD_VOLUME);
  blocks.fill(Block.Bedrock, 0, WORLD_SIZE * WORLD_SIZE);
  const index = (4 * WORLD_SIZE + 5) * WORLD_SIZE + 6;
  blocks[index] = Block.Stone;
  assert.equal(readWorldSnapshot(1234, blocks.subarray(1)), null);
  assert.equal(acceptWorld(create(WelcomeSchema, { sizeX: 65, sizeY: 32, sizeZ: 64, blocks })), null);
  const world = acceptWorld(create(WelcomeSchema, { seed: 1234, sizeX: 64, sizeY: 32, sizeZ: 64, blocks }));
  assert.ok(world);
  assert.equal(world.seed, 1234);
  assert.equal(world.get(6, 4, 5), Block.Stone);
  blocks[index] = Block.Bedrock;
  assert.equal(readWorldSnapshot(1234, blocks), null);
  assert.equal(world.get(6, 4, 5), Block.Stone); // Snapshot owns a copy.
  assert.equal(world.set(6, 0, 5, Block.Air), false);
  assert.equal(world.set(-1, 4, 5, Block.Planks), false);
});

test('physics honors yaw, collision, jumping, and finite map bounds', () => {
  const world = flatWorld();
  world.set(10, 1, 5, Block.Stone);
  world.set(10, 2, 5, Block.Stone);
  const player = playerAt();
  simulate(world, player, 90, 1);
  assert.ok(player.z >= 6 && player.z < 6.8, String(player.z));
  assert.ok(playerFits(world, player));
  assert.equal(player.vz, 0);
  player.yaw = Math.PI / 2;
  const startingX = player.x;
  simulate(world, player, 30, 1);
  assert.ok(player.x > startingX + 0.5);
  stepPlayer(world, player, 1 / 60, { forward: 0, strafe: 0, jump: true });
  assert.ok(player.y > 1 && !player.grounded);
  simulate(world, player, 120);
  assert.ok(player.grounded && Math.abs(player.y - 1) < 0.001, `${player.grounded}: ${player.y}`);
  simulate(world, player, 1300, 1);
  assert.ok(player.x < WORLD_SIZE && player.x > WORLD_SIZE - 2 && playerFits(world, player));
  const look = lookDirection({ yaw: Math.PI / 2, pitch: 0 });
  assert.ok(look.x > 0.999 && Math.abs(look.z) < 0.001);
});

test('movement accelerates, coasts under ground friction and normalizes diagonal input', () => {
  const world = flatWorld();
  const player = playerAt({ x: 32.5, z: 36.5 });
  simulate(world, player, 1, 1, 1);
  const firstSpeed = Math.hypot(player.vx, player.vz);
  assert.ok(firstSpeed > 0 && firstSpeed < WALK_SPEED);
  simulate(world, player, 30, 1, 1);
  assert.ok(Math.abs(Math.hypot(player.vx, player.vz) - WALK_SPEED) < 1e-9);
  const previous = player.z;
  simulate(world, player, 1);
  assert.ok(player.z < previous && player.vz < 0);
  simulate(world, player, 60);
  assert.equal(Math.hypot(player.vx, player.vz), 0);
});

test('air strafing gains speed, neutral air keeps momentum, and a held hop sends its contact pose', () => {
  const world = flatWorld();
  const still = playerAtPose(world, { x: 32.5, y: 1, z: 32.5, yaw: 0, pitch: 0 });
  assert.equal(Math.hypot(still.vx, still.vy, still.vz), 0);
  const player = { ...still, vz: -WALK_SPEED };
  const hop = { forward: 0, strafe: 0, jump: true };
  stepPlayer(world, player, 1 / 60, hop);
  assert.ok(player.y > 1);
  assert.equal(player.vz, -WALK_SPEED, 'jump must run before ground friction');
  simulate(world, player, 4);
  assert.equal(player.vz, -WALK_SPEED, 'air must not apply ground friction');
  let contacts = 0;
  let maxSpeed = WALK_SPEED;
  let reboundedSameFrame = false;
  for (let i = 0; i < 150; i++) {
    // Point the right strafe just ahead of the direction perpendicular to travel.
    const velocityAngle = Math.atan2(player.vz, player.vx);
    player.yaw = velocityAngle + Math.acos(0.6 / Math.hypot(player.vx, player.vz));
    const landing = stepPlayer(world, player, 1 / 60, { ...hop, strafe: 1 });
    if (landing) {
      contacts++;
      assert.equal(landing.y, 1);
      reboundedSameFrame ||= !player.grounded;
    }
    const speed = Math.hypot(player.vx, player.vz);
    maxSpeed = Math.max(maxSpeed, speed);
    assert.ok(speed <= MAX_HORIZONTAL_SPEED + 1e-9 && playerFits(world, player));
  }
  assert.ok(contacts >= 3 && reboundedSameFrame);
  assert.ok(maxSpeed > WALK_SPEED * 1.2, `speed peaked at ${maxSpeed}`);
  simulate(world, player, 90);
  assert.equal(player.y, 1);
  assert.equal(Math.hypot(player.vx, player.vz), 0);
});

test('mining cracks grow in pixel steps and textured debris is bounded and expires', () => {
  const counts = [0, 0.1, 0.25, 0.4, 0.58, 0.75, 1].map(crackVertexCount);
  assert.equal(counts[0], 0);
  assert.ok(counts.every((count, i) => count % 6 === 0 && (i === 0 || count > counts[i - 1]!)));
  assert.equal(counts.at(-1), TARGET_CRACK_VERTICES);
  assert.equal(targetVertices().length / 3, TARGET_WIRE_VERTICES + 6 * TARGET_CRACK_VERTICES);

  const world = flatWorld();
  const debris = createBlockDebris();
  const at = { x: 5, y: 2, z: 5 };
  debris.emit(at, Block.Grass, 1000);
  const start = debris.vertices(world, 1000).slice();
  assert.ok(start.length > 0 && start.length % (DEBRIS_STRIDE * 6 * FACES.length) === 0);
  assert.notDeepEqual(debris.vertices(world, 1200), start);
  const small = createBlockDebris();
  small.emit(at, Block.Grass, 1000, true);
  assert.ok(small.vertices(world, 1000).length < start.length);
  assert.equal(small.vertices(world, 1280).length, 0);
  for (let i = 0; i < 20; i++) debris.emit(at, Block.Grass, 1200);
  assert.equal(debris.vertices(world, 1200).length, 8 * start.length);
  assert.equal(debris.vertices(world, 1680).length, 0);
  assert.equal(debris.active(), false);
});

test('grid raycasting enters the correct face and fails beyond reach', () => {
  const world = flatWorld();
  world.set(4, 3, 2, Block.Log);
  const origin = { x: 4.5, y: 3.5, z: 6 };
  const direction = { x: 0, y: 0, z: -1 };
  assert.equal(traceVoxels(world, origin, direction, 2.9), null);
  const hit = traceVoxels(world, origin, direction, 4);
  assert.ok(hit);
  assert.deepEqual([hit.x, hit.y, hit.z, hit.block, hit.distance], [4, 3, 2, Block.Log, 3]);
  assert.deepEqual(hit.normal, { x: 0, y: 0, z: 1 });
  world.set(0, 3, 2, Block.Sand);
  assert.equal(traceVoxels(world, { x: -2, y: 3.5, z: 2.5 }, { x: 1, y: 0, z: 0 }, 3)?.block, Block.Sand);
  const far = traceVoxels(world, { x: -1e9, y: 3.5, z: 2.5 }, { x: 5, y: 0, z: 0 }, 1e10);
  assert.equal(far?.distance, 1e9);
  assert.deepEqual(far?.normal, { x: -1, y: 0, z: 0 });
  assert.equal(traceVoxels(world, origin, { x: 0, y: 0, z: 0 }), null);
});

test('building proposes a change without mutating the world before the server commits it', () => {
  const world = flatWorld();
  const player = playerAt({ y: 3, pitch: -Math.PI / 2 });
  assert.equal(targetBlock(world, player)?.block, Block.Bedrock);
  const proposal = planPlacement(world, player, Block.Planks);
  assert.deepEqual(proposal, { x: 10, y: 1, z: 8, block: Block.Planks, expected: Block.Air });
  assert.equal(world.get(10, 1, 8), Block.Air);
  assert.equal(applyBlockChange(world, 0, create(BlockChangedSchema, { ...proposal, revision: 1 })), true);
  assert.equal(world.get(10, 1, 8), Block.Planks);
  assert.equal(targetBlock(world, player)?.block, Block.Planks);
  assert.equal(planPlacement(flatWorld(), playerAt({ pitch: -Math.PI / 2 }), Block.Planks), null);
  assert.equal(BLOCK_PALETTE.length, 7);
});

test('mining waits for the server timer, cancels release or aim changes, and ignores late acknowledgments', () => {
  const sent: [number, MineBlock_Phase][] = [];
  const mining = createMining((id, phase) => { sent.push([id, phase]); return true; });
  const hit = { x: 10, y: 1, z: 8, block: Block.Planks, normal: { x: 0, y: 1, z: 0 }, distance: 2 };
  mining.hold(true);
  assert.equal(mining.update({ ...hit, block: Block.Bedrock }, 0), null);
  assert.equal(mining.update(hit, 1), 0);
  assert.equal(mining.update(hit, 400), 0);
  mining.acknowledge(create(MiningProgressSchema, { attempt: 1, durationMs: 600 }), 450);
  assert.equal(mining.update(hit, 750), 0.5);
  mining.hold(false);
  assert.equal(mining.update(hit, 1100), null);
  mining.hold(true);
  mining.update(hit, 1200);
  const other = { ...hit, x: 11 };
  mining.update(other, 1300);
  mining.acknowledge(create(MiningProgressSchema, { attempt: 2, durationMs: 600 }), 1300);
  assert.equal(mining.update(other, 1900), 0);
  mining.acknowledge(create(MiningProgressSchema, { attempt: 3, durationMs: 600 }), 1910);
  assert.equal(mining.update(other, 2509), 599 / 600);
  assert.equal(mining.update(other, 2510), 1);
  mining.update(other, 2520);
  mining.invalidate(other.x, other.y, other.z);
  assert.equal(mining.update(null, 2600), null);
  assert.deepEqual(sent, [[1, MineBlock_Phase.START], [1, MineBlock_Phase.CANCEL],
    [2, MineBlock_Phase.START], [2, MineBlock_Phase.CANCEL], [3, MineBlock_Phase.START], [3, MineBlock_Phase.FINISH]]);
});

test('survival snapshots preserve positional and duplicate stacks, validate bounds and copy their data', () => {
  const data = create(SurvivalStateSchema, { hp: 0, slots: Array.from({ length: HOTBAR_SLOTS }, () => ({})) });
  Object.assign(data.slots[1]!, { block: Block.Planks, count: 64 });
  Object.assign(data.slots[4]!, { block: Block.Planks, count: 1 });
  const snapshot = readSurvival(data);
  assert.equal(snapshot?.hp, 0);
  assert.deepEqual(snapshot?.slots, [null, { block: Block.Planks, count: 64 }, null, null, { block: Block.Planks, count: 1 }, null, null]);
  data.slots[1]!.count = 65;
  assert.equal(snapshot?.slots[1]?.count, 64);
  assert.equal(readSurvival(data), null);
  data.slots[1]!.count = 0;
  assert.equal(readSurvival(data), null);
  Object.assign(data.slots[1]!, { block: Block.Air, count: 1 });
  assert.equal(readSurvival(data), null);
  data.slots[1]!.block = Block.Bedrock;
  assert.equal(readSurvival(data), null);
  Object.assign(data.slots[1]!, { block: Block.Air, count: 0 });
  assert.equal(readSurvival({ ...data, hp: 21 }), null);
  assert.equal(readSurvival({ ...data, slots: data.slots.slice(1) }), null);
});

test('out-of-order, oversized and invalid block changes are not applied', () => {
  const world = flatWorld();
  const change = create(BlockChangedSchema, { x: 2, y: 2, z: 2, block: Block.Sand, revision: 7 });
  assert.equal(applyBlockChange(world, 2, change), false);
  assert.equal(applyBlockChange(world, 6, { ...change, z: WORLD_SIZE }), false);
  assert.equal(applyBlockChange(world, 6, { ...change, y: 0, block: Block.Air }), false);
  assert.equal(applyBlockChange(world, 6, { ...change, block: 300 }), false);
  assert.equal(world.get(2, 2, 2), Block.Air);
  assert.equal(applyBlockChange(world, 6, change), true);
  assert.equal(world.get(2, 2, 2), Block.Sand);
  assert.equal(applyBlockChange(world, 0xffffffff, { ...change, block: Block.Air, revision: 0 }), true);
});
