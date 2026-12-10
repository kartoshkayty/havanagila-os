import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { crc32 } from 'node:zlib';
import { after, before, test } from 'node:test';
import { fromBinary } from '@bufbuild/protobuf';
import { chromium, firefox, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { Block } from '../src/apps/games/craft/blocks';
import { ChatKind, ClientPacketSchema, ServerPacketSchema, type BlockChanged, type EditBlock, type Pose, type ServerPacket } from '../src/protocol/craft_pb';
import { buildCraftServer } from './craft-server';

type Packet = ServerPacket['body'];
const client = '.craft-shell';
let server: Awaited<ReturnType<typeof buildCraftServer>> | undefined;
let browser: Browser;
let url: string;

before(async () => {
  server = await buildCraftServer();
  url = await server.start();
  const executablePath = process.env.CHROMIUM_PATH;
  browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    args: ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
});

after(async () => {
  try { await browser?.close(); } finally { await server?.dispose(); }
});

function collectPackets(page: Page) {
  const packets: Packet[] = [];
  const poses: Pose[] = [];
  const edits: EditBlock[] = [];
  const listeners = new Set<() => void>();
  page.on('websocket', ws => {
    if (new URL(ws.url()).pathname !== '/ws') return;
    ws.on('framesent', ({ payload }) => {
      if (typeof payload === 'string') return;
      const { body } = fromBinary(ClientPacketSchema, new Uint8Array(payload));
      if (body.case === 'move' && body.value.pose) poses.push(body.value.pose);
      else if (body.case === 'edit') edits.push(body.value);
    });
    ws.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string') return;
      packets.push(fromBinary(ServerPacketSchema, new Uint8Array(payload)).body);
      for (const listener of listeners) listener();
    });
  });
  return {
    mark: () => packets.length,
    after: (packet: Packet) => packets.indexOf(packet) + 1,
    count: (kind: Packet['case'], from = 0) => packets.slice(from).filter(packet => packet.case === kind).length,
    poses: () => poses.slice(),
    edits: () => edits.slice(),
    wait<K extends Packet['case']>(
      kind: K, when?: (packet: Extract<Packet, { case: K }>) => boolean, from = 0,
    ): Promise<Extract<Packet, { case: K }>> {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          listeners.delete(check);
          reject(new Error(`Timed out waiting for ${kind}`));
        }, 6_000);
        function check(): void {
          const found = packets.find((packet, index): packet is Extract<Packet, { case: K }> => index >= from &&
            packet.case === kind && (!when || when(packet as Extract<Packet, { case: K }>)));
          if (!found) return;
          clearTimeout(timer);
          listeners.delete(check);
          resolve(found);
        }
        listeners.add(check);
        check();
      });
    },
  };
}

async function openPlayer(options?: BrowserContextOptions, beforeLoad?: (page: Page) => Promise<unknown>, engine = browser, origin = url) {
  const context = await engine.newContext(options);
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(6_000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const packets = collectPackets(page);
    // The Go skin proxy is tested separately with mocked Mojang responses. In this
    // browser test supply a valid atlas without requiring a network connection.
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Missing test canvas context');
      ctx.fillStyle = '#ff9260';
      ctx.fillRect(0, 0, 64, 64);
      return canvas.toDataURL().split(',')[1] ?? '';
    });
    assert.ok(png.length > 50, 'Missing skin fixture');
    const skinRequests = new Set<string>();
    await page.route('**/api/skin/*.png', async route => {
      skinRequests.add(new URL(route.request().url()).pathname);
      await route.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64') });
    });
    await beforeLoad?.(page);
    await page.goto(origin);
    await page.locator('#start-button').click();
    await page.locator('#launcher [data-open="craft"]').click();
    await page.locator('#craft-nickname').waitFor();
    return { context, page, packets, skinRequests, errors };
  } catch (error) {
    await context.close();
    throw error;
  }
}

async function joinWorld(page: Page, nickname: string): Promise<void> {
  await page.locator('#craft-nickname').fill(nickname);
  await page.locator('#craft-join button').click();
  await page.locator(`${client}[data-connection="online"]`).waitFor();
}

function ownPose(packets: ReturnType<typeof collectPackets>, id: number, check: (pose: Pose) => boolean, from: number) {
  return packets.wait('players', ({ value }) => value.players.some(player => player.id === id && player.pose && check(player.pose)), from);
}

async function moveForward(page: Page, packets: ReturnType<typeof collectPackets>, id: number, startZ: number): Promise<void> {
  const from = packets.mark();
  await page.keyboard.down('w');
  try {
    await ownPose(packets, id, pose => pose.z < startZ - 0.22, from);
  } finally { await page.keyboard.up('w'); }
}

async function assertOverlay(page: Page): Promise<void> {
  const [stage, canvas, inventory, health] = await Promise.all(
    [client, '#craft-canvas', '.craft-inventory', '.craft-health'].map(selector => page.locator(selector).boundingBox()),
  );
  assert.ok(stage && canvas && inventory && health, 'missing Craft overlay');
  assert.deepEqual(canvas, stage, 'canvas should fill the entire Craft window body');
  assert.ok(inventory.y > canvas.y && inventory.y + inventory.height < canvas.y + canvas.height);
  assert.ok(inventory.x > canvas.x && inventory.x + inventory.width < canvas.x + canvas.width);
  assert.ok(inventory.y + inventory.height - health.y - health.height < 60);
  assert.equal(await page.locator('.craft-footer, .craft-hud, .craft-coords, .craft-target, .craft-network, .craft-drag-hint, .craft-shell progress').count(), 0);
}

function blockSlot(page: Page, key: number) {
  return page.locator(`.craft-hotbar [data-slot="${key}"]`);
}

function slotCount(page: Page, key: number) {
  return blockSlot(page, key).locator('.craft-slot-count');
}

function playerSave(players: string, nickname: string): string {
  const hash = createHash('sha256').update(nickname.toLowerCase()).digest('hex');
  return join(players, `${hash}.json`);
}

interface ToolFrame {
  scene: number;
  drawn: number;
  vertices: number;
  changedPixels: number;
  shades: number;
  minTilt: number;
  maxTilt: number;
  depth: boolean;
  duplicates: number;
  error: number;
}

function observeToolFrames(page: Page, samplePixels = false) {
  return page.addInitScript(sample => {
    const stats: ToolFrame = { scene: 0, drawn: 0, vertices: 0, changedPixels: 0, shades: 0,
      minTilt: 1, maxTilt: -1, depth: false, duplicates: 0, error: 0 };
    Reflect.set(window, 'craftTestToolFrame', stats);
    const original = WebGLRenderingContext.prototype.drawArrays;
    const transforms = new WeakMap<WebGLProgram, WebGLUniformLocation | null>();
    WebGLRenderingContext.prototype.drawArrays = function (mode, first, count) {
      if (mode !== this.TRIANGLES || first !== 0 || !(this.canvas instanceof HTMLCanvasElement) || this.canvas.id !== 'craft-canvas') {
        return original.call(this, mode, first, count);
      }
      const offscreen = !!this.getParameter(this.FRAMEBUFFER_BINDING);
      if (count === 3 && !offscreen) stats.scene++;
      const program = this.getParameter(this.CURRENT_PROGRAM) as WebGLProgram | null;
      if (!program) return original.call(this, mode, first, count);
      if (!transforms.has(program)) transforms.set(program, this.getUniformLocation(program, 'uToolRotation'));
      const transform = transforms.get(program);
      if (!transform) return original.call(this, mode, first, count);

      if (offscreen || stats.drawn === stats.scene) stats.duplicates++;
      stats.drawn = stats.scene;
      stats.vertices = count;
      stats.depth = this.isEnabled(this.DEPTH_TEST);
      const rotation = this.getUniform(program, transform) as Float32Array;
      stats.minTilt = Math.min(stats.minTilt, rotation[7]!);
      stats.maxTilt = Math.max(stats.maxTilt, rotation[7]!);
      // Compare one frame immediately before and after the actual draw.
      if (sample && stats.changedPixels === 0) {
        const x = Math.floor(this.drawingBufferWidth / 2);
        const width = this.drawingBufferWidth - x;
        const height = Math.floor(this.drawingBufferHeight / 2);
        const before = new Uint8Array(width * height * 4), after = new Uint8Array(before.length);
        this.readPixels(x, 0, width, height, this.RGBA, this.UNSIGNED_BYTE, before);
        original.call(this, mode, first, count);
        this.readPixels(x, 0, width, height, this.RGBA, this.UNSIGNED_BYTE, after);
        const shades = new Set<number>();
        for (let i = 0; i < before.length; i += 4) {
          const r = after[i]!, g = after[i + 1]!, b = after[i + 2]!;
          if (r !== before[i] || g !== before[i + 1] || b !== before[i + 2]) {
            stats.changedPixels++;
            shades.add((r << 16) | (g << 8) | b);
          }
        }
        stats.shades = shades.size;
      } else original.call(this, mode, first, count);
      stats.error ||= this.getError();
    };
  }, samplePixels);
}

async function waitForToolFrame(page: Page, visible: boolean): Promise<void> {
  await page.waitForFunction(expected => {
    const stats = Reflect.get(window, 'craftTestToolFrame') as ToolFrame;
    return stats.scene > 0 && (stats.drawn === stats.scene) === expected;
  }, visible);
}

function observeBlockEffects(page: Page) {
  return page.addInitScript(() => {
    const stats = { crackSizes: [] as number[], debrisFrames: 0, errors: [] as number[] };
    Reflect.set(window, 'craftTestEffects', stats);
    const native = WebGLRenderingContext.prototype.drawArrays;
    WebGLRenderingContext.prototype.drawArrays = function (mode, first, count) {
      native.call(this, mode, first, count);
      if (mode !== this.TRIANGLES || count <= 3) return;
      const program = this.getParameter(this.CURRENT_PROGRAM) as WebGLProgram | null;
      if (!program) return;
      if (first >= 24 && this.getAttribLocation(program, 'aUV') === -1) {
        if (!stats.crackSizes.includes(count)) stats.crackSizes.push(count);
      } else if (first === 0 && this.getAttribLocation(program, 'aLight') === 2) {
        stats.debrisFrames++;
      } else return;
      const error = this.getError();
      if (error !== this.NO_ERROR) stats.errors.push(error);
    };
  });
}

test('real Go server: two players, timed mining, hotbar spending and durable restart', { timeout: 45_000 }, async () => {
  const alice = await openPlayer(undefined, observeBlockEffects);
  const bob = await openPlayer();
  let change: BlockChanged;
  let storedBlock: number;
  try {
    assert.equal(await alice.page.locator('#craft-play').isVisible(), false);
    await alice.page.locator('#craft-join button').click();
    assert.equal(await alice.page.locator(client).getAttribute('data-connection'), 'idle');
    await joinWorld(alice.page, 'Builder_A');
    const first = (await alice.packets.wait('welcome')).value;
    assert.deepEqual([first.sizeX, first.sizeY, first.sizeZ, first.blocks.length], [64, 32, 64, 131072]);
    assert.equal(first.survival?.hp, 20);
    assert.deepEqual(first.survival.slots.map(({ block, count }) => [block, count]), Array.from({ length: 7 }, () => [0, 0]));
    assert.equal(await alice.page.locator('.craft-hp').textContent(), '20/20');
    await bob.page.locator('#craft-nickname').fill('builder_a');
    await bob.page.locator('#craft-join button').click();
    await bob.page.getByText('Этот никнейм уже в игре. Выберите другой.', { exact: true }).waitFor();
    await joinWorld(bob.page, 'Builder_B');
    const second = (await bob.packets.wait('welcome')).value;
    assert.notEqual(first.selfId, second.selfId);
    assert.deepEqual(second.players.map(player => player.nickname), ['Builder_A', 'Builder_B']);
    await alice.page.locator('.craft-chat-row[data-kind="join"]').filter({ hasText: 'Builder_B вошёл в мир.' }).waitFor({ state: 'attached' });
    await bob.page.locator('.craft-chat-row[data-kind="join"]').filter({ hasText: 'Builder_B вошёл в мир.' }).waitFor({ state: 'attached' });

    await alice.page.bringToFront();
    await alice.page.locator('#craft-drag').click();
    await alice.page.locator(`${client}[data-mode="drag"]`).waitFor();
    await assertOverlay(alice.page);
    assert.equal(await alice.page.locator('#craft-chat').isVisible(), false);
    assert.equal(await alice.page.locator('.craft-pause').isVisible(), false);
    await alice.page.keyboard.down('Tab');
    await alice.page.locator('#craft-roster').waitFor();
    assert.deepEqual(await alice.page.locator('.craft-roster-name').allTextContents(), ['Builder_A', 'Builder_B']);
    await alice.page.waitForFunction(() => {
      const image = document.querySelector<HTMLImageElement>('.craft-roster-list img[src$="/Builder_B.png"]');
      return !!image && image.complete && image.naturalWidth === 64;
    });
    assert.ok(alice.skinRequests.has('/api/skin/Builder_B.png'));
    await alice.page.keyboard.up('Tab');
    await alice.page.locator('#craft-roster').waitFor({ state: 'hidden' });
    const originalZ = first.players.find(player => player.id === first.selfId)?.pose?.z;
    assert.ok(originalZ !== undefined);
    await moveForward(alice.page, alice.packets, first.selfId, originalZ);
    await bob.packets.wait('players', ({ value }) => value.players.some(player => player.id === first.selfId &&
      player.pose !== undefined && player.pose.z < originalZ - 0.2));

    const box = await alice.page.locator('#craft-canvas').boundingBox();
    assert.ok(box);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await alice.page.mouse.move(x, y);
    await alice.page.mouse.down();
    await alice.page.mouse.move(x, y + 210, { steps: 5 });
    await alice.page.mouse.up();
    await ownPose(alice.packets, first.selfId, pose => pose.pitch < -0.65, 0);
    const short = alice.packets.mark();
    await alice.page.keyboard.press('e');
    await alice.page.keyboard.down('f');
    const started = (await alice.packets.wait('mining', ({ value }) => value.durationMs > 0, short)).value;
    await alice.page.keyboard.up('f');
    await alice.packets.wait('mining', ({ value }) => value.attempt === started.attempt && value.durationMs === 0, short);
    assert.equal(alice.packets.count('blockChanged', short), 0);
    assert.equal(await alice.page.evaluate(() => Reflect.get(window, 'craftTestEffects').debrisFrames), 0);

    async function mineOne(key: 'f' | 'mouse', checkEffects = false): Promise<BlockChanged> {
      const from = alice.packets.mark();
      if (key === 'mouse') {
        await alice.page.mouse.move(x, y);
        await alice.page.mouse.down();
      } else await alice.page.keyboard.down(key);
      try {
        if (checkEffects) {
          await alice.page.waitForFunction(() => {
            const stats = Reflect.get(window, 'craftTestEffects');
            return stats.crackSizes.length >= 2;
          });
        }
        const event = await alice.packets.wait('blockChanged', ({ value }) => value.block === Block.Air, from);
        await alice.packets.wait('survival', undefined, alice.packets.after(event));
        if (checkEffects) {
          await alice.page.waitForFunction(() => Reflect.get(window, 'craftTestEffects').debrisFrames >= 2);
          assert.deepEqual(await alice.page.evaluate(() => Reflect.get(window, 'craftTestEffects').errors), []);
        }
        return event.value;
      } finally {
        if (key === 'mouse') await alice.page.mouse.up();
        else await alice.page.keyboard.up(key);
      }
    }

    const broken = await mineOne('mouse', true);
    const index = (broken.y * first.sizeZ + broken.z) * first.sizeX + broken.x;
    const mined = first.blocks[index];
    assert.ok(mined && mined < Block.Bedrock);
    assert.equal(broken.revision, first.revision + 1);
    assert.deepEqual((await bob.packets.wait('blockChanged')).value, broken);
    await slotCount(alice.page, 1).filter({ hasText: /^1$/ }).waitFor();
    assert.equal(await blockSlot(alice.page, 1).getAttribute('data-block'), String(mined));
    assert.equal(await slotCount(bob.page, 1).textContent(), '');

    await alice.page.keyboard.press('1');
    await alice.page.mouse.click(x, y, { button: 'right' });
    change = (await alice.packets.wait('blockChanged', ({ value }) => value.revision === broken.revision + 1)).value;
    assert.equal(change.block, mined);
    assert.deepEqual((await bob.packets.wait('blockChanged', ({ value }) => value.revision === change.revision)).value, change);
    await alice.packets.wait('survival', ({ value }) => value.slots[0]?.block === Block.Air, short);
    await alice.page.locator('.craft-hotbar [data-slot="1"]:not([data-block])').waitFor();
    assert.equal(await slotCount(alice.page, 1).textContent(), '');

    const saved = await mineOne('f');
    storedBlock = change.block;
    assert.deepEqual([saved.x, saved.y, saved.z], [change.x, change.y, change.z]);
    change = saved;

    // Chat consumes text keys, never movement or building actions. Both browsers
    // see the server echo, and user content is displayed as literal text.
    await alice.page.keyboard.press('t');
    const composer = alice.page.locator('#craft-chat-input');
    await composer.waitFor();
    assert.ok(await composer.evaluate(input => input === document.activeElement));
    await alice.page.keyboard.press('w');
    assert.equal(await composer.inputValue(), 'w');
    const message = '<b>Привет 🧱</b>';
    await composer.fill(`  ${message}  `);
    await alice.page.keyboard.press('Enter');
    await bob.packets.wait('chat', ({ value }) => value.kind === ChatKind.MESSAGE && value.nickname === 'Builder_A' && value.text === message);
    async function assertMessage(page: Page): Promise<void> {
      const line = page.locator('.craft-chat-row[data-kind="message"]').filter({ hasText: message });
      await line.waitFor();
      assert.equal(await line.textContent(), `Builder_A: ${message}`);
      assert.deepEqual(await line.locator('b').allTextContents(), ['Builder_A: ']);
    }
    await assertMessage(alice.page);
    await alice.page.keyboard.press('Escape');
    await alice.page.locator(`${client}[data-mode="drag"]`).waitFor();
    await alice.page.keyboard.press('Escape');
    await alice.page.locator(`${client}[data-mode="menu"][data-connection="online"]`).waitFor();
    await alice.page.locator('#craft-leave').click();
    await bob.packets.wait('players', ({ value }) => value.players.length === 1);
    assert.equal(await bob.page.locator('#craft-chat').isVisible(), false);
    await bob.page.bringToFront();
    await bob.page.locator('#craft-chat-open').click();
    await assertMessage(bob.page);
    await bob.page.locator('.craft-chat-row[data-kind="leave"]').filter({ hasText: 'Builder_A вышел из мира.' }).waitFor();
    assert.deepEqual(alice.errors, []);
    assert.deepEqual(bob.errors, []);
  } finally {
    await Promise.all([alice.context.close(), bob.context.close()]);
  }

  assert.ok(server);
  const stored = await readFile(server.world);
  assert.equal(stored.subarray(0, 8).toString(), 'HAVACRFT');
  assert.equal(stored.byteLength, 131108);
  const player = JSON.parse(await readFile(playerSave(server.players, 'Builder_A'), 'utf8'));
  assert.equal(player.hp, 20);
  assert.deepEqual(player.slots[0], { block: storedBlock, count: 1 });
  await server.stop();
  url = await server.start();
  const rejoined = await openPlayer();
  try {
    await joinWorld(rejoined.page, 'builder_a');
    const world = (await rejoined.packets.wait('welcome')).value;
    assert.equal(world.revision, change.revision);
    const index = (change.y * world.sizeZ + change.z) * world.sizeX + change.x;
    assert.equal(world.blocks[index], change.block);
    assert.equal(world.players.length, 1);
    assert.equal(world.survival?.slots[0]?.block, storedBlock);
    assert.equal(world.survival?.slots[0]?.count, 1);
    assert.equal(await slotCount(rejoined.page, 1).textContent(), '1');
    assert.equal((await fetch(`${url}/data/craft/world.bin`)).status, 404);
    assert.deepEqual(rejoined.errors, []);
  } finally { await rejoined.context.close(); }
});

test('dynamic hotbar overflows to 64 + 1, persists both stacks and reuses a freed slot', { timeout: 40_000 }, async t => {
  assert.ok(server);
  const arena = await buildCraftServer();
  try {
    const data = await readFile(server.world);
    const header = 32, layer = 64 * 64;
    data.fill(Block.Air, header + layer, data.length - 4);
    data.fill(Block.Grass, header + 9 * layer, header + 10 * layer);
    data.writeUInt32LE(0, 28);
    data[header + 11 * layer + 33 * 64 + 32] = Block.Stone;
    data[header + 11 * layer + 32 * 64 + 32] = Block.Stone;
    data[header + 10 * layer + 31 * 64 + 32] = Block.Sand;
    data.writeUInt32LE(crc32(data.subarray(0, -4)), data.length - 4);
    await mkdir(arena.players, { recursive: true });
    await writeFile(arena.world, data);
    const file = playerSave(arena.players, 'Stack_Player');
    const old = '{"version":1,"hp":17,"hotbar":[0,0,63,0,0,0,0]}';
    await writeFile(file, old);

    const first = await openPlayer(undefined, async page => {
      await observeToolFrames(page, true);
      await page.addInitScript(() => { localStorage.setItem('havanagila.craft.material.v1', '3'); });
    }, browser, await arena.start());
    try {
      const { page, packets, errors } = first;
      await joinWorld(page, 'Stack_Player');
      await page.locator('#craft-drag').click();
      assert.equal(await slotCount(page, 3).textContent(), '63');
      assert.equal(await blockSlot(page, 3).getAttribute('aria-pressed'), 'true');
      assert.equal(await blockSlot(page, 1).getAttribute('data-block'), null);
      assert.equal(await readFile(file, 'utf8'), old);

      const tool = page.getByRole('button', { name: 'Монтировка, клавиша 8' });
      const [materialBar, toolBox] = await Promise.all([page.locator('.craft-hotbar').boundingBox(), tool.boundingBox()]);
      assert.ok(materialBar && toolBox && toolBox.x - materialBar.x - materialBar.width >= 8, 'tool has a separate slot');
      assert.ok(await tool.locator('img').evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0));
      assert.equal(await page.locator('.craft-held-tool').count(), 0);
      await waitForToolFrame(page, false);

      const before = packets.mark();
      await page.keyboard.down('f');
      try {
        const hand = await packets.wait('mining', ({ value }) => value.durationMs === 1200, before);
        await page.keyboard.press('8');
        assert.equal(await tool.getAttribute('aria-pressed'), 'true');
        await packets.wait('mining', ({ value }) => value.attempt === hand.value.attempt && value.durationMs === 0, packets.after(hand));
        const fast = await packets.wait('mining', ({ value }) => value.durationMs === 600 && value.attempt !== hand.value.attempt, packets.after(hand));
        await waitForToolFrame(page, true);
        const filled = await packets.wait('survival', ({ value }) => value.slots[2]?.count === 64, packets.after(fast));
        assert.equal(filled.value.slots[0]?.count, 0);
        assert.equal(filled.value.slots[2]?.block, Block.Stone);
        await packets.wait('blockChanged', ({ value }) => value.z === 32 && value.block === Block.Air, packets.after(filled));
      } finally { await page.keyboard.up('f'); }
      await slotCount(page, 1).filter({ hasText: /^1$/ }).waitFor();
      assert.equal(await blockSlot(page, 1).getAttribute('data-block'), String(Block.Stone));
      assert.equal(await slotCount(page, 3).textContent(), '64');
      assert.equal(packets.count('blockChanged', before), 2);
      const mesh = await page.evaluate(() => Reflect.get(window, 'craftTestToolFrame') as ToolFrame);
      assert.ok(mesh.vertices > 100 && mesh.depth && mesh.changedPixels > 300 && mesh.shades > 8, JSON.stringify(mesh));
      assert.ok(mesh.maxTilt - mesh.minTilt > 0.3 && mesh.duplicates === 0 && mesh.error === 0, JSON.stringify(mesh));
      t.diagnostic(`Монтировка в GLSL: ${mesh.vertices / 3} треугольников, ${mesh.changedPixels} пикселей и ${mesh.shades} оттенков; изменение наклона в глубину ${(mesh.maxTilt - mesh.minTilt).toFixed(2)}.`);
      assert.deepEqual(errors, []);
      const saved = JSON.parse(await readFile(file, 'utf8'));
      assert.equal(saved.version, 2);
      assert.equal(saved.hp, 17);
      assert.deepEqual(saved.slots[0], { block: Block.Stone, count: 1 });
      assert.deepEqual(saved.slots[2], { block: Block.Stone, count: 64 });
    } finally { await first.context.close(); }

    await arena.stop();
    const restored = await openPlayer(undefined, observeToolFrames, browser, await arena.start());
    try {
      const { page, packets, errors } = restored;
      await joinWorld(page, 'stack_player');
      const { value: welcome } = await packets.wait('welcome');
      assert.equal(welcome.revision, 2);
      await page.locator('#craft-drag').click();
      assert.equal(await slotCount(page, 1).textContent(), '1');
      assert.equal(await slotCount(page, 3).textContent(), '64');
      assert.equal(await page.locator('.craft-hp').textContent(), '17/20');

      const tool = page.getByRole('button', { name: 'Монтировка, клавиша 8' });
      await tool.click();
      assert.equal(await tool.getAttribute('aria-pressed'), 'true');
      await waitForToolFrame(page, true);
      await page.keyboard.press('e');
      const canvas = await page.locator('#craft-canvas').boundingBox();
      assert.ok(canvas);
      const x = canvas.x + canvas.width / 2, y = canvas.y + canvas.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.wheel(0, 100);
      await page.locator('.craft-hotbar [data-slot="1"][aria-pressed="true"]').waitFor();
      await waitForToolFrame(page, false);
      assert.equal(packets.edits().length, 0, 'equipped crowbar cannot place a block');
      const placing = packets.mark();
      await page.keyboard.press('e');
      const { value: placed } = await packets.wait('blockChanged', ({ value }) => value.block === Block.Stone, placing);
      assert.deepEqual([placed.x, placed.z, packets.edits()[0]?.slot], [32, 32, 0]);
      await page.locator('.craft-hotbar [data-slot="1"]:not([data-block])').waitFor();
      assert.equal(await slotCount(page, 1).textContent(), '');
      assert.equal(await slotCount(page, 3).textContent(), '64');

      await page.mouse.down({ button: 'middle' });
      await page.mouse.move(x, y + Math.min(240, canvas.height / 2 - 12), { steps: 4 });
      await page.mouse.up({ button: 'middle' });
      const collecting = packets.mark();
      await page.keyboard.down('f');
      try {
        const { value: collected } = await packets.wait('survival', ({ value }) => value.slots[0]?.block === Block.Grass, collecting);
        assert.equal(collected.slots[0]?.count, 1);
      } finally { await page.keyboard.up('f'); }
      assert.equal(await blockSlot(page, 1).getAttribute('data-block'), String(Block.Grass));
      assert.equal(await slotCount(page, 3).textContent(), '64');
      assert.deepEqual(errors, []);
      t.diagnostic('Камень: 63 → 64 + 1, оба стака пережили перезапуск. Установка из ячейки 1 оставила 64 в ячейке 3. Свободную ячейку заняла трава. Таймер камня с монтировкой: 600 мс вместо 1200 мс.');
    } finally { await restored.context.close(); }
  } finally { await arena.dispose(); }
});

test('gravity keeps running during pause, chat and minimization, and the server sees each landing', { timeout: 30_000 }, async () => {
  const { page, context, packets, errors } = await openPlayer();
  try {
    await joinWorld(page, 'Jump_Player');
    const { value: welcome } = await packets.wait('welcome');
    const spawn = welcome.players.find(({ id }) => id === welcome.selfId)?.pose;
    assert.ok(spawn);

    for (const action of ['pause', 'chat', 'minimize'] as const) {
      await page.locator('#craft-drag').click();
      await page.locator(`${client}[data-mode="drag"]`).waitFor();
      const start = packets.mark();
      await page.keyboard.down('Space');
      const airborne = await ownPose(packets, welcome.selfId, pose => pose.y > spawn.y + 0.2, start);
      // Keep Space held until after controls are dropped, so the landing
      // cannot turn into another hop while paused, chatting or minimized.
      if (action === 'minimize') await page.locator('#craft [data-window-action="minimize"]').click();
      else await page.keyboard.press(action === 'chat' ? 't' : 'Escape');
      await page.keyboard.up('Space');
      if (action === 'minimize') await page.locator('#craft').waitFor({ state: 'hidden' });
      else await page.locator(`${client}[data-mode="${action === 'chat' ? 'chat' : 'menu'}"]`).waitFor();
      await ownPose(packets, welcome.selfId, pose => pose.x === spawn.x && pose.y === spawn.y && pose.z === spawn.z, packets.after(airborne));
      if (action === 'chat') {
        await page.keyboard.press('Escape');
        await page.locator(`${client}[data-mode="drag"]`).waitFor();
        await page.keyboard.press('Escape');
      } else if (action === 'minimize') {
        await page.locator('[data-dock="craft"]').click();
        await page.locator('#craft').waitFor();
      }
      await page.locator(`${client}[data-mode="menu"]`).waitFor();
      assert.equal(await page.locator('.craft-health meter').getAttribute('value'), '20');
    }
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('holding Space chains jumps and reports the short contact poses to Go', { timeout: 20_000 }, async () => {
  const { page, context, packets, errors } = await openPlayer();
  try {
    await joinWorld(page, 'Bhop_Player');
    const { value: { selfId, players } } = await packets.wait('welcome');
    const spawn = players.find(player => player.id === selfId)?.pose;
    assert.ok(spawn);
    await page.locator('#craft-drag').click();
    const from = packets.mark();
    await page.keyboard.down('Space');
    try {
      let next = from;
      for (let i = 0; i < 2; i++) {
        const high = await ownPose(packets, selfId, pose => pose.y > spawn.y + 0.65, next);
        const low = await ownPose(packets, selfId, pose => pose.y < spawn.y + 0.4, packets.after(high));
        next = packets.after(low);
      }
      await ownPose(packets, selfId, pose => pose.y > spawn.y + 0.65, next);
    } finally {
      await page.keyboard.up('Space');
    }
    await ownPose(packets, selfId, pose => pose.y === spawn.y, packets.mark());
    assert.ok(packets.poses().filter(pose => pose.y === spawn.y).length >= 3, 'each hop should send contact');
    assert.equal(packets.count('relocate', from), 0);
    assert.equal(await page.locator('.craft-health meter').getAttribute('value'), '20');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

interface FovFrame {
  serial: number;
  width: number;
  angle: number;
  panorama: boolean;
  stone: number;
  leftSand: number;
  rightSand: number;
  error: number;
}

function observeFovFrames(page: Page) {
  return page.addInitScript(() => {
    const frame: FovFrame = { serial: 0, width: 0, angle: 0, panorama: false, stone: 0, leftSand: 0, rightSand: 0, error: 0 };
    Reflect.set(window, 'craftTestFovFrame', frame);
    const drawArrays = WebGLRenderingContext.prototype.drawArrays;
    WebGLRenderingContext.prototype.drawArrays = function (mode, first, count) {
      drawArrays.call(this, mode, first, count);
      // Read the finished screen, not one of the offscreen panorama sectors.
      if (this.canvas instanceof HTMLCanvasElement && this.canvas.id === 'craft-canvas' &&
        mode === this.TRIANGLES && first === 0 && count === 3 && !this.getParameter(this.FRAMEBUFFER_BINDING)) {
        const program = this.getParameter(this.CURRENT_PROGRAM) as WebGLProgram;
        const lens = this.getUniformLocation(program, 'uLens');
        const right = this.getUniformLocation(program, 'uRight');
        frame.panorama = lens !== null;
        frame.angle = (lens ? (this.getUniform(program, lens) as Float32Array)[1]! * 3
          : right ? 2 * Math.atan(Math.hypot(...this.getUniform(program, right) as Float32Array)) : 0) * 180 / Math.PI;
        const width = this.drawingBufferWidth;
        const row = new Uint8Array(width * 4);
        this.readPixels(0, Math.floor((this.drawingBufferHeight - 1) / 2), width, 1, this.RGBA, this.UNSIGNED_BYTE, row);
        frame.width = width;
        frame.stone = frame.leftSand = frame.rightSand = 0;
        for (let x = 0; x < width; x++) {
          const r = row[4 * x]!, g = row[4 * x + 1]!, b = row[4 * x + 2]!;
          if (r > 45 && g >= r && b >= g && b < 170) frame.stone++;
          if (r > g + 10 && g > b + 20 && r > 115) {
            if (x < width * 0.16) frame.leftSand++;
            else if (x > width * 0.84) frame.rightSand++;
          }
        }
        frame.error ||= this.getError();
        frame.serial++;
      }
    };
  });
}

test('Escape settings preview 10–240° in WebGL, persist FOV and preserve center aiming', { timeout: 35_000 }, async t => {
  assert.ok(server);
  const arena = await buildCraftServer();
  try {
    const data = await readFile(server.world);
    const header = 32, layer = 64 * 64;
    data.fill(Block.Air, header + layer, data.length - 4);
    data.fill(Block.Grass, header + 9 * layer, header + 10 * layer);
    data.writeUInt32LE(0, 28);
    // Straight ahead is a stone column 6.5 blocks from the spawn's eye.
    // The sand columns are about 114° to the left and right, behind the player.
    for (let y = 10; y <= 14; y++) {
      data[header + y * layer + 29 * 64 + 32] = Block.Stone;
      data[header + y * layer + 40 * 64 + 23] = Block.Sand;
      data[header + y * layer + 40 * 64 + 41] = Block.Sand;
    }
    data.writeUInt32LE(crc32(data.subarray(0, -4)), data.length - 4);
    await mkdir(dirname(arena.world), { recursive: true });
    await writeFile(arena.world, data);

    const { page, context, packets, errors } = await openPlayer(undefined, async page => {
      await observeFovFrames(page);
      await observeToolFrames(page, true);
    }, browser, await arena.start());
    try {
      await joinWorld(page, 'Fov_Player');
      const { value: welcome } = await packets.wait('welcome');
      const spawn = welcome.players.find(player => player.id === welcome.selfId)?.pose;
      assert.ok(spawn);
      await page.locator('#craft-play').click();
      await page.locator(`${client}[data-mode="locked"]`).waitFor();
      const settings = page.locator('#craft-settings');
      assert.equal(await settings.isVisible(), false);
      await page.keyboard.press('Escape');
      await settings.waitFor();
      await page.waitForFunction(() => document.pointerLockElement === null);
      await settings.click();
      const slider = page.getByRole('slider', { name: 'Угол обзора (FOV)' });
      const output = page.locator('#craft-settings-panel output');
      assert.equal(await slider.getAttribute('min'), '10');
      assert.equal(await slider.getAttribute('max'), '240');
      assert.equal(await slider.inputValue(), '90');
      assert.equal(await output.textContent(), '90°');
      assert.ok(await slider.evaluate(input => input === document.activeElement));

      const readFrame = () => page.evaluate(() => Reflect.get(window, 'craftTestFovFrame') as FovFrame);
      const initial = await readFrame();
      assert.ok(initial.stone / initial.width > 0.065 && initial.stone / initial.width < 0.088, JSON.stringify(initial));
      assert.equal(initial.leftSand + initial.rightSand, 0);

      const poseCount = packets.poses().length;
      await page.keyboard.press('w');
      await slider.press('Home');
      const expectedWidth = Math.cos(spawn.pitch) / (13 * Math.tan(5 * Math.PI / 180));
      await page.waitForFunction(({ previous, expected }) => {
        const frame = Reflect.get(window, 'craftTestFovFrame') as FovFrame;
        return frame.serial > previous && Math.abs(frame.stone / frame.width - expected) < 0.025;
      }, { previous: initial.serial, expected: expectedWidth });
      const narrow = await readFrame();
      assert.equal(await slider.inputValue(), '10');
      assert.equal(await slider.getAttribute('aria-valuetext'), '10°');
      assert.equal(await output.textContent(), '10°');
      assert.ok(Math.abs(narrow.stone / narrow.width - expectedWidth) < 0.025, JSON.stringify(narrow));
      await slider.press('ArrowRight');
      assert.equal(await output.textContent(), '11°');

      for (const [value, angle, panorama] of [[179, 179, false], [180, 179.5, false], [181, 181, true]] as const) {
        const { serial } = await readFrame();
        if (value === 179) await slider.fill('179');
        else await slider.press('ArrowRight');
        assert.equal(await output.textContent(), `${value}°`);
        await page.waitForFunction(({ serial, angle, panorama }) => {
          const frame = Reflect.get(window, 'craftTestFovFrame') as FovFrame;
          return frame.serial > serial && Math.abs(frame.angle - angle) < 0.01 && frame.panorama === panorama;
        }, { serial, angle, panorama });
        const frame = await readFrame();
        assert.equal(frame.error, 0);
        assert.equal(frame.leftSand + frame.rightSand, 0);
        t.diagnostic(`FOV ${value}°: ${frame.panorama ? 'панорама' : 'перспектива'}, угол WebGL ${frame.angle.toFixed(2)}°.`);
      }

      const beforeWide = await readFrame();
      await slider.press('End');
      await page.waitForFunction(previous => {
        const frame = Reflect.get(window, 'craftTestFovFrame') as FovFrame;
        return frame.serial > previous && frame.leftSand > 3 && frame.rightSand > 3;
      }, beforeWide.serial);
      const wide = await readFrame();
      assert.equal(await slider.inputValue(), '240');
      assert.equal(await output.textContent(), '240°');
      assert.ok(wide.panorama && Math.abs(wide.angle - 240) < 0.01);
      assert.ok(wide.stone > 3 && wide.stone / wide.width < initial.stone / initial.width, JSON.stringify(wide));
      assert.equal(wide.error, 0);
      t.diagnostic(`Центральная колонна в кадре: 90° — ${initial.stone}/${initial.width} px, 10° — ${narrow.stone}/${narrow.width} px, 240° — ${wide.stone}/${wide.width} px. При 240° видны оба ориентира за игроком: ${wide.leftSand} и ${wide.rightSand} px.`);
      assert.equal(packets.poses().length, poseCount, 'settings must not send movement');
      assert.equal(await page.evaluate(() => localStorage.getItem('havanagila.craft.fov.v1')), '240');
      await slider.press('Escape');
      assert.ok(await settings.evaluate(button => button === document.activeElement));
      assert.equal(await slider.isVisible(), false);
      assert.equal(await page.evaluate(() => document.pointerLockElement), null);

      await page.keyboard.press('F8');
      await page.locator('#craft.tab-view').waitFor();
      await page.waitForFunction(oldWidth => {
        const frame = Reflect.get(window, 'craftTestFovFrame') as FovFrame;
        return frame.width > oldWidth && frame.leftSand > 3 && frame.rightSand > 3 && frame.error === 0;
      }, wide.width);

      // The panorama is only a lens: the same server ray still mines what is
      // directly ahead when the player walks into range.
      await page.locator('#craft-drag').click();
      await page.keyboard.press('8');
      await waitForToolFrame(page, true);
      const mesh = await page.evaluate(() => Reflect.get(window, 'craftTestToolFrame') as ToolFrame);
      assert.ok(mesh.vertices > 100 && mesh.depth && mesh.changedPixels > 300 && mesh.shades > 8, JSON.stringify(mesh));
      assert.equal(mesh.duplicates, 0);
      assert.equal(mesh.error, 0);
      t.diagnostic(`3D-монтировка при 240°: ${mesh.changedPixels} закрашенных пикселей после склейки панорамы.`);
      const moving = packets.mark();
      await page.keyboard.down('w');
      try { await ownPose(packets, welcome.selfId, pose => pose.z < spawn.z - 1.2, moving); }
      finally { await page.keyboard.up('w'); }
      const mining = packets.mark();
      await page.keyboard.down('f');
      try {
        await packets.wait('mining', ({ value }) => value.durationMs === 600, mining);
        const { value: broken } = await packets.wait('blockChanged', ({ value }) => value.block === Block.Air, mining);
        assert.deepEqual([broken.x, broken.z], [32, 29]);
      } finally { await page.keyboard.up('f'); }

      await page.reload();
      await page.locator('#start-button').click();
      await page.locator('#launcher [data-open="craft"]').click();
      await joinWorld(page, 'Fov_Reload');
      await settings.click();
      assert.equal(await slider.inputValue(), '240');
      assert.equal(await output.textContent(), '240°');
      const restored = await readFrame();
      assert.ok(restored.leftSand > 3 && restored.rightSand > 3, JSON.stringify(restored));
      await page.getByRole('button', { name: 'Сбросить до 90°' }).click();
      assert.equal(await slider.inputValue(), '90');
      assert.equal(await page.evaluate(() => localStorage.getItem('havanagila.craft.fov.v1')), '90');
      await page.waitForFunction(previous => {
        const frame = Reflect.get(window, 'craftTestFovFrame') as FovFrame;
        return frame.serial > previous && frame.leftSand === 0 && frame.rightSand === 0;
      }, restored.serial);
      await page.getByRole('button', { name: 'Назад', exact: true }).click();
      assert.equal(await slider.isVisible(), false);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  } finally { await arena.dispose(); }
});

test('fall damage applies even while minimized, persists on restart, and can be lethal', { timeout: 35_000 }, async () => {
  assert.ok(server);
  const arena = await buildCraftServer();
  try {
    // Private fixture: a six-block drop onto a ledge, then a lethal drop to bedrock.
    const data = await readFile(server.world);
    const header = 32;
    const layer = 64 * 64;
    data.fill(Block.Air, header + layer, data.length - 4);
    data.writeUInt32LE(0, 28);
    data[header + 30 * layer + 36 * 64 + 32] = Block.Stone;
    for (let z = 30; z <= 35; z++) {
      for (let x = 31; x <= 33; x++) data[header + 24 * layer + z * 64 + x] = Block.Stone;
    }
    data.writeUInt32LE(crc32(data.subarray(0, -4)), data.length - 4);
    await mkdir(dirname(arena.world), { recursive: true });
    await writeFile(arena.world, data);

    async function stepOff({ page, packets }: Awaited<ReturnType<typeof openPlayer>>, id: number, height: number): Promise<void> {
      const from = packets.mark();
      await page.keyboard.down('w');
      try {
        await ownPose(packets, id, pose => pose.y < height - 0.05, from);
      } finally { await page.keyboard.up('w'); }
    }

    let address = await arena.start();
    const first = await openPlayer(undefined, undefined, browser, address);
    try {
      await joinWorld(first.page, 'Fall_Player');
      const { value: initial } = await first.packets.wait('welcome');
      await first.page.locator('#craft-drag').click();
      await stepOff(first, initial.selfId, 31);
      await first.page.locator('#craft [data-window-action="minimize"]').click();
      await first.packets.wait('survival', ({ value }) => value.hp === 17);
      await first.page.locator('[data-dock="craft"]').click();
      await first.page.locator('.craft-health meter[value="17"]').waitFor();
      assert.equal(await first.page.locator('.craft-hp').textContent(), '17/20');
      assert.deepEqual(first.errors, []);
    } finally { await first.context.close(); }

    const save = playerSave(arena.players, 'Fall_Player');
    assert.equal(JSON.parse(await readFile(save, 'utf8')).hp, 17);
    await arena.stop();
    address = await arena.start();
    const restored = await openPlayer(undefined, undefined, browser, address);
    try {
      await joinWorld(restored.page, 'fall_player');
      const { value: initial } = await restored.packets.wait('welcome');
      assert.equal(initial.survival?.hp, 17);
      await restored.page.locator('#craft-drag').click();
      await stepOff(restored, initial.selfId, 31);
      await restored.page.locator('.craft-health meter[value="14"]').waitFor();
      await stepOff(restored, initial.selfId, 25);
      await restored.page.keyboard.down('Space');
      await restored.page.getByRole('heading', { name: 'Вы погибли' }).waitFor();
      await restored.page.keyboard.up('Space');
      assert.equal(await restored.page.locator('.craft-hp').textContent(), '0/20');
      assert.equal(JSON.parse(await readFile(save, 'utf8')).hp, 0);
      const before = restored.packets.mark();
      await restored.page.getByRole('button', { name: 'Возродиться' }).click();
      await restored.packets.wait('relocate', ({ value }) => value.pose?.y === 31, before);
      await restored.page.locator('.craft-health meter[value="20"]').waitFor();
      await restored.page.locator('#craft-play').waitFor();
      assert.equal(JSON.parse(await readFile(save, 'utf8')).hp, 20);
      assert.deepEqual(restored.errors, []);
    } finally { await restored.context.close(); }
  } finally { await arena.dispose(); }
});

test('multiplayer supports pointer lock, releases on pause, and disconnects when the window closes', { timeout: 25_000 }, async () => {
  const { page, context, packets, errors } = await openPlayer();
  try {
    await joinWorld(page, 'Mouse_Player');
    const { value: { selfId, players } } = await packets.wait('welcome');
    const spawn = players.find(player => player.id === selfId)?.pose;
    assert.ok(spawn);
    assert.equal(await page.locator('#craft-lock').isVisible(), false);
    await page.locator('#craft-play').click();
    await page.locator(`${client}[data-mode="locked"]`).waitFor();
    assert.equal(await page.evaluate(() => document.pointerLockElement?.id), 'craft-canvas');
    await page.keyboard.press('F8');
    await page.locator('#craft.tab-view').waitFor();
    await assertOverlay(page);
    assert.equal(await page.evaluate(() => document.pointerLockElement?.id), 'craft-canvas');
    assert.ok(await page.locator(`${client}[data-mode="locked"][data-connection="online"]`).isVisible());
    const from = packets.mark();
    await page.locator('#craft-canvas').evaluate(element => {
      const delta = { bubbles: true, movementX: 1, movementY: -1 };
      element.dispatchEvent(new PointerEvent('pointermove', { ...delta, pointerType: 'mouse' }));
      element.dispatchEvent(new MouseEvent('mousemove', delta));
    });
    await packets.wait('players', ({ value }) => value.players.some(player => player.id === selfId && player.pose &&
      Math.abs(player.pose.yaw - spawn.yaw - 0.003) < 0.00001 &&
      Math.abs(player.pose.pitch - spawn.pitch - 0.003) < 0.00001), from);
    await moveForward(page, packets, selfId, spawn.z);
    await page.keyboard.press('F8');
    await page.locator('#craft.tab-view').waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.pointerLockElement?.id), 'craft-canvas');
    await page.keyboard.press('F8');
    await page.locator('#craft.tab-view').waitFor();
    await page.keyboard.press('t');
    await page.waitForFunction(() => document.pointerLockElement === null);
    const composer = page.locator('#craft-chat-input');
    await composer.waitFor();
    assert.ok(await composer.evaluate(input => input === document.activeElement));
    await page.keyboard.press('Escape');
    await page.locator(`${client}[data-mode="menu"][data-connection="online"]`).waitFor();
    await page.locator('#craft').getByRole('button', { name: 'Вернуться в окно' }).click();
    assert.ok(await page.locator('.taskbar').isVisible());
    assert.ok(await page.locator(`${client}[data-connection="online"]`).isVisible());
    await page.locator('#craft [data-window-action="close"]').click();
    await page.locator('#craft').waitFor({ state: 'hidden' });
    await page.locator('.desktop-icon[data-app="craft"]').dblclick();
    await page.locator('#craft-nickname').waitFor();
    assert.equal(await page.locator('#craft-nickname').inputValue(), 'Mouse_Player');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

const firefoxEnabled = process.env.CRAFT_TEST_FIREFOX === '1';

function rejectRawLock(page: Page) {
  return page.addInitScript(() => {
    const native = Element.prototype.requestPointerLock;
    const requests: string[] = [];
    Reflect.set(window, 'craftTestLockRequests', requests);
    Element.prototype.requestPointerLock = function (options) {
      requests.push(options?.unadjustedMovement ? 'raw' : 'standard');
      if (options?.unadjustedMovement) {
        // Gecko can signal the same failed attempt by promise and event.
        window.setTimeout(() => document.dispatchEvent(new Event('pointerlockerror')));
        return Promise.reject(new DOMException('Raw input unavailable', 'NotSupportedError'));
      }
      return native.call(this);
    };
  });
}

for (const [platform, version, expected] of [
  ['Windows NT 10.0; Win64; x64', 159, ['raw', 'standard']],
  ['X11; Linux x86_64', 159, ['raw', 'standard']],
  ['X11; Linux x86_64', 140, ['standard']],
] as const) {
  test(`Firefox ${version} (${platform}) uses ordinary lock when raw input is unavailable`, { timeout: 25_000 }, async () => {
    const ua = `Mozilla/5.0 (${platform}; rv:${version}.0) Gecko/20100101 Firefox/${version}.0`;
    const { page, context, errors } = await openPlayer({ userAgent: ua }, rejectRawLock);
    try {
      await joinWorld(page, 'Gecko_Lock_Retry');
      await page.locator('#craft-play').click();
      await page.locator(`${client}[data-mode="locked"]`).waitFor();
      assert.equal(await page.evaluate(() => document.pointerLockElement?.id), 'craft-canvas');
      assert.deepEqual(await page.evaluate(() => Reflect.get(window, 'craftTestLockRequests')), expected);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

test('Firefox restores pointer lock without holding a button and still supports optional subpixel dragging', { skip: !firefoxEnabled, timeout: 30_000 }, async () => {
  const engine = await firefox.launch();
  try {
    const ua = 'Mozilla/5.0 (X11; Linux x86_64; rv:159.0) Gecko/20100101 Firefox/159.0';
    const { page, packets, errors } = await openPlayer({ userAgent: ua, deviceScaleFactor: 2 }, rejectRawLock, engine);
    await joinWorld(page, 'Firefox_Mouse');
    const { value: { selfId, players } } = await packets.wait('welcome');
    const spawn = players.find(player => player.id === selfId)?.pose;
    assert.ok(spawn);

    const canvas = page.locator('#craft-canvas');
    await page.locator('#craft-play').click();
    await page.locator(`${client}[data-mode="locked"]`).waitFor();
    await page.keyboard.press('F8');
    await page.locator('#craft.tab-view').waitFor();
    assert.equal(await page.evaluate(() => document.pointerLockElement?.id), 'craft-canvas');
    assert.equal(await page.locator('.menubar').isVisible(), false);
    await page.keyboard.press('F8');
    await page.locator('#craft.tab-view').waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.pointerLockElement?.id), 'craft-canvas');
    assert.equal(await page.locator('.craft-pause').isVisible(), false);
    const lockedFrom = packets.mark();
    await canvas.evaluate(element => {
      element.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 3, movementY: -2, buttons: 0 }));
    });
    const locked = await packets.wait('players', ({ value }) => value.players.some(player => player.id === selfId && player.pose &&
      Math.abs(player.pose.yaw - spawn.yaw - 0.009) < 0.00001 &&
      Math.abs(player.pose.pitch - spawn.pitch - 0.006) < 0.00001), lockedFrom);
    const afterLock = locked.value.players.find(player => player.id === selfId)?.pose;
    assert.ok(afterLock);

    await page.evaluate(() => { document.exitPointerLock(); });
    await page.locator(`${client}[data-mode="menu"]`).waitFor();
    await page.locator('#craft-drag').click();
    await page.locator(`${client}[data-mode="drag"]`).waitFor();
    assert.equal(await page.evaluate(() => document.pointerLockElement), null);
    await canvas.evaluate((element: HTMLCanvasElement) => {
      element.addEventListener('pointerdown', event => {
        element.dataset.testPointer = JSON.stringify([event.pointerId, event.clientX, event.clientY]);
      }, { once: true });
    });
    const bounds = await canvas.boundingBox();
    assert.ok(bounds);
    await page.mouse.move(Math.round(bounds.x + bounds.width / 2), Math.round(bounds.y + bounds.height / 2));
    const from = packets.mark();
    await page.mouse.down();
    await canvas.evaluate((element: HTMLCanvasElement) => {
      const [pointerId, x, y] = JSON.parse(element.dataset.testPointer ?? 'null') as [number, number, number];
      const base = { pointerId, pointerType: 'mouse', isPrimary: true, bubbles: true };
      // Inject fractional coordinates because Playwright's mouse is not a
      // physical Linux input device. Relative movement stays zero throughout.
      for (const dx of [0.25, 0.5, 0.75]) {
        element.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: x + dx, clientY: y + dx / 2, buttons: 1 }));
      }
      element.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: x + 1, clientY: y + 0.5, buttons: 0 }));
    });
    await page.mouse.up();
    await packets.wait('players', ({ value }) => value.players.some(player => player.id === selfId && player.pose &&
      Math.abs(player.pose.yaw - afterLock.yaw - 0.003) < 0.00001 &&
      Math.abs(player.pose.pitch - afterLock.pitch + 0.0015) < 0.00001), from);
    assert.deepEqual(await page.evaluate(() => Reflect.get(window, 'craftTestLockRequests')), ['raw', 'standard']);
    assert.deepEqual(errors, []);
  } finally { await engine.close(); }
});

test('touch mining and the online roster work on a narrow display', { timeout: 25_000 }, async () => {
  const { page, context, packets, errors } = await openPlayer(
    { viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true }, observeToolFrames);
  try {
    await joinWorld(page, 'Touch_Player');
    const { value: initial } = await packets.wait('welcome');
    await page.locator('#craft-play').tap();
    await page.locator(`${client}[data-mode="drag"]`).waitFor();
    await assertOverlay(page);
    await page.locator('[data-craft-move="KeyW"]').waitFor();
    await page.locator('.craft-roster-toggle').tap();
    await page.locator('#craft-roster').waitFor();
    assert.deepEqual(await page.locator('.craft-roster-name').allTextContents(), ['Touch_Player']);
    await page.locator('.craft-roster-toggle').tap();
    await page.locator('.craft-chat-touch').tap();
    await page.locator('#craft-chat-input').waitFor();
    await page.locator('.craft-chat-close').tap();
    await page.locator(`${client}[data-mode="drag"]`).waitFor();

    const input = await context.newCDPSession(page);
    const canvas = await page.locator('#craft-canvas').boundingBox();
    assert.ok(canvas);
    const x = canvas.x + canvas.width / 2;
    const y = canvas.y + canvas.height / 4;
    const aim = packets.mark();
    await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await input.send('Input.dispatchTouchEvent', {
      type: 'touchMove', touchPoints: [{ x, y: y + Math.min(200, canvas.height / 2) }],
    });
    await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await ownPose(packets, initial.selfId, pose => pose.pitch < -0.45, aim);
    const mine = await page.locator('[data-craft-touch="break"]').boundingBox();
    assert.ok(mine);
    const tool = page.getByRole('button', { name: 'Монтировка, клавиша 8' });
    await tool.tap();
    await page.locator('.craft-tool-slot[aria-pressed="true"]').waitFor();
    await waitForToolFrame(page, true);
    const from = packets.mark();
    await input.send('Input.dispatchTouchEvent', {
      type: 'touchStart', touchPoints: [{ x: mine.x + mine.width / 2, y: mine.y + mine.height / 2 }],
    });
    try {
      const { value: broken } = await packets.wait('blockChanged', ({ value }) => value.block === Block.Air, from);
      const type = initial.blocks[(broken.y * initial.sizeZ + broken.z) * initial.sizeX + broken.x];
      assert.ok(type && type < Block.Bedrock);
      await slotCount(page, 1).filter({ hasText: /^1$/ }).waitFor();
      assert.equal(await blockSlot(page, 1).getAttribute('data-block'), String(type));
    } finally {
      await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await input.detach();
    }
    await blockSlot(page, 1).tap();
    await blockSlot(page, 1).and(page.locator('[aria-pressed="true"]')).waitFor();
    await waitForToolFrame(page, false);

    await page.locator('.craft-pause').tap();
    await page.locator(`${client}[data-mode="menu"]`).waitFor();
    assert.equal(await page.evaluate(() => document.pointerLockElement), null);
    await page.locator('#craft-settings').tap();
    const slider = page.getByRole('slider', { name: 'Угол обзора (FOV)' });
    const sliderBox = await slider.boundingBox();
    assert.ok(sliderBox);
    await slider.tap({ position: { x: Math.floor(sliderBox.width) - 2, y: sliderBox.height / 2 } });
    assert.equal(await slider.inputValue(), '240');
    await page.locator('#craft-settings-back').tap();
    await page.locator('#craft-play').tap();
    await page.locator(`${client}[data-mode="drag"]`).waitFor();
    await assertOverlay(page);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
