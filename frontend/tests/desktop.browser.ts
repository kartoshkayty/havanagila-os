import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';

const contentTypes = new Map([
  ['html', 'text/html; charset=utf-8'], ['js', 'text/javascript; charset=utf-8'],
  ['css', 'text/css; charset=utf-8'], ['jpg', 'image/jpeg'], ['svg', 'image/svg+xml'],
]);
const mountPath = '/havanagila/';
const dist = new URL('../dist/', import.meta.url);
const server = createServer(async (request, response) => {
  // Serve only built files, at a nested path with no root-level fallback.
  const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
  const match = /^\/havanagila\/(index\.html|assets\/[\w.-]+)?$/.exec(pathname);
  if (!match) { response.writeHead(404).end(); return; }
  const path = match[1] ?? 'index.html';
  try {
    const body = await readFile(new URL(path, dist));
    response.writeHead(200, { 'Content-Type': contentTypes.get(path.split('.').at(-1) ?? '') ?? 'application/octet-stream' });
    response.end(body);
  } catch {
    response.writeHead(404).end();
  }
});

let browser: Browser;
let url: string;
before(async () => {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${mountPath}`;
  const executablePath = process.env.CHROMIUM_PATH;
  browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    args: ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
});
after(async () => {
  await browser?.close();
  if (server.listening) {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

async function openApp(page: Page, id: string): Promise<void> {
  await page.locator('#start-button').click();
  await page.locator(`#launcher [data-open="${id}"]`).click();
  await page.locator(`#${id}.focused`).waitFor({ state: 'visible' });
}

async function withPage(run: (page: Page) => Promise<void>, options?: BrowserContextOptions, setup?: (page: Page) => Promise<unknown>): Promise<void> {
  const context = await browser.newContext(options);
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5_000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', request => errors.push(`${request.url()}: ${request.failure()?.errorText}`));
    page.on('response', response => { if (!response.ok()) errors.push(`${response.status()} ${response.url()}`); });
    await setup?.(page);
    await page.goto(url);
    await page.locator('.desktop-icons-managed').waitFor({ state: 'attached' });
    await run(page);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

test('production loads images, CSS and modules under a nested URL; window and calculator controls work', { timeout: 20_000 }, () => withPage(async page => {
  assert.equal(await page.locator('#desktop').evaluate(element => getComputedStyle(element).position), 'fixed');
  assert.ok(await page.locator('#dancer-head').evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0));
  const globals = await page.evaluate(() => ['createCalculator', 'createDesktopIcons', 'createPaintApp', 'createDashGame', 'createJumpGame', 'createHavaPlayer', 'createDashSound']
    .filter(key => Reflect.has(window, key)));
  assert.deepEqual(globals, []);

  await page.locator('.desktop-icon[data-app="calculator"]').dblclick();
  await page.locator('#calculator.focused').waitFor();
  await page.waitForFunction(() => document.querySelector('#dance-stage')?.getAttribute('data-playing') === 'true');
  await page.waitForFunction(() => document.querySelector('#dance-stage')?.hasAttribute('data-beat'));
  await page.locator('#calculator').press('7');
  await page.keyboard.press('Shift+Equal');
  await page.locator('[data-key="8"]').click();
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#display').textContent(), '15');

  const maximize = page.locator('#calculator [data-window-action="maximize"]');
  await maximize.click();
  assert.equal(await maximize.getAttribute('aria-label'), 'Восстановить размер');
  await maximize.click();
  await page.locator('#show-desktop').click();
  await page.locator('#calculator').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#dance-stage').getAttribute('data-playing'), 'false');
  await page.locator('#show-desktop').click();
  await page.locator('#calculator.focused').waitFor();
  assert.equal(await page.locator('#display').textContent(), '15');
}));

test('notes restore from trash, export a text file, and persist with desktop settings', { timeout: 20_000 }, () => withPage(async page => {
  await openApp(page, 'notes');
  const note = 'Заметка из браузерного теста';
  const input = page.locator('#notes-text');
  await input.fill(note);
  assert.match(await page.locator('#save-status').textContent() ?? '', /Сохранено/);
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#export-notes').click()]);
  assert.equal(download.suggestedFilename(), 'Моя заметка.txt');
  const stream = await download.createReadStream();
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString(), note);
  await page.locator('#trash-notes').click();
  assert.equal(await input.inputValue(), '');
  assert.equal(await page.locator('.desktop-icon[data-app="trash"] .icon-label').textContent(), 'Корзина (1)');
  await openApp(page, 'trash');
  await page.locator('#restore-notes').click();
  assert.equal(await input.inputValue(), note);

  await openApp(page, 'settings');
  await page.locator('[data-theme="evening"]').click();
  const icon = page.locator('.desktop-icon[data-app="files"]');
  const initial = await icon.boundingBox();
  assert.ok(initial);
  await page.mouse.move(initial.x + initial.width / 2, initial.y + initial.height / 2);
  await page.mouse.down();
  await page.mouse.move(initial.x + initial.width / 2 + 70, initial.y + initial.height / 2 + 20, { steps: 5 });
  await page.mouse.up();
  const moved = await icon.boundingBox();
  assert.ok(moved && moved.x > initial.x + 50);
  await page.reload();
  await page.locator('body.evening .desktop-icons-managed').waitFor({ state: 'attached' });
  const restored = await icon.boundingBox();
  assert.ok(restored && Math.abs(restored.x - moved.x) <= 1);
  await openApp(page, 'notes');
  assert.equal(await input.inputValue(), note);
}));

test('existing saves are read without data migration', { timeout: 20_000 }, () => withPage(async page => {
  await page.evaluate(() => {
    for (const [key, value] of Object.entries({
      'havanagila-notes': 'Старая заметка',
      'havanagila-trash': 'Старая удалённая заметка',
      'havanagila-evening': 'true',
      'havanagila-volume': '65',
      'havanagila.bibi-jump.best.v1': '26',
      'havanagila.havana-dash.v1': JSON.stringify({ best: { hava: 22, maoz: 44 }, skin: 'bibi', volume: 0.2, level: 'maoz' }),
      'havanagila.desktop-icons.v1': JSON.stringify({ version: 1, layouts: { wide: { files: { x: 0.5, y: 0.2 } }, narrow: {} } }),
    })) localStorage.setItem(key, value);
  });
  await page.reload();
  await page.locator('body.evening .desktop-icons-managed').waitFor({ state: 'attached' });
  assert.equal(await page.locator('#notes-text').inputValue(), 'Старая заметка');
  assert.equal(await page.locator('.desktop-icon[data-app="trash"] .icon-label').textContent(), 'Корзина (1)');
  assert.equal(await page.locator('#settings-volume').inputValue(), '65');
  assert.equal(await page.locator('#jump-best').textContent(), '26');
  assert.equal(await page.locator('#dash-level').inputValue(), 'maoz');
  assert.equal(await page.locator('#dash-best').textContent(), 'Рекорд 44%');
  assert.equal(await page.locator('[data-dash-skin="bibi"]').getAttribute('aria-pressed'), 'true');
  const icon = await page.locator('.desktop-icon[data-app="files"]').boundingBox();
  assert.ok(icon && Math.abs((icon.x + icon.width / 2) - 640) <= 1);
}));

test('Paint draws, undoes and exports a PNG; games start and pause', { timeout: 20_000 }, () => withPage(async page => {
  await openApp(page, 'paint');
  const paint = page.locator('#paint-canvas');
  const png = () => paint.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
  const blank = await png();
  await paint.click({ position: { x: 60, y: 60 } });
  const marked = await png();
  assert.notEqual(marked, blank);
  await page.locator('#paint-undo').click();
  assert.equal(await png(), blank);
  await page.locator('#paint-redo').click();
  assert.equal(await png(), marked);
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#paint-save').click()]);
  assert.match(download.suggestedFilename(), /^havanagila-paint-.*\.png$/);

  await openApp(page, 'jump');
  await page.locator('#jump-start').click();
  await page.locator('.jump-game[data-state="playing"]').waitFor();
  await page.keyboard.press('p');
  await page.locator('.jump-game[data-state="paused"]').waitFor();
  await openApp(page, 'dash');
  await page.locator('#dash-level').selectOption('maoz');
  await page.locator('.dash-shell[data-theme="amber"]').waitFor();
  await page.locator('#dash-start').click();
  await page.locator('.dash-shell[data-state="playing"]').waitFor();
  assert.match(await page.locator('.dash-audio-state').textContent() ?? '', /Музыка синхронизирована/);
  await page.locator('#dash-jump').click();
  await page.locator('#dash-pause').click();
  await page.locator('.dash-shell[data-state="paused"]').waitFor();
}));

test('Havana Craft loads on demand and asks for a nickname before joining', { timeout: 20_000 }, () => withPage(async page => {
  const chunks: string[] = [];
  let connections = 0;
  page.on('request', request => {
    if (request.resourceType() === 'script') chunks.push(request.url());
  });
  page.on('websocket', () => connections++);
  await page.locator('.desktop-icon[data-app="craft"]').dblclick();
  await page.locator('#craft-nickname').waitFor();
  assert.ok(chunks.length > 0);
  assert.equal(await page.locator('.craft-shell').getAttribute('data-connection'), 'idle');
  assert.equal(await page.locator('[data-dock="craft"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#craft-play').isVisible(), false);
  assert.equal(connections, 0);
}));

test('Havana Craft fills the tab, hides the desktop and restores both window sizes', { timeout: 20_000 }, () => withPage(async page => {
  await openApp(page, 'notes');
  const note = page.locator('#notes-text');
  await note.fill('Заметка остаётся открытой');
  await page.keyboard.press('F8');
  assert.ok(await page.locator('.menubar').isVisible());
  await openApp(page, 'craft');
  const game = page.locator('#craft');
  const toggle = game.getByRole('button', { name: 'На всю вкладку' });
  const initial = await game.boundingBox();
  const noteBounds = await page.locator('#notes').boundingBox();
  await toggle.click();
  await page.locator('#craft.tab-view').waitFor();
  const viewport = await page.evaluate(() => ({ x: 0, y: 0, width: innerWidth, height: innerHeight }));
  assert.deepEqual(await game.boundingBox(), viewport);
  assert.equal(await game.getAttribute('aria-modal'), 'true');
  assert.equal(await page.evaluate(() => document.fullscreenElement), null);
  assert.ok(await page.locator('#craft-nickname').isVisible());
  for (const selector of ['.menubar', '.taskbar', '.desktop-icons', '.wallpaper', '.system-aura', '#toast', '#notes', '#craft .window-titlebar']) {
    assert.equal(await page.locator(selector).isVisible(), false, selector);
  }
  assert.equal(await game.evaluate(element => getComputedStyle(element, '::after').display), 'none');
  await game.getByRole('button', { name: 'Вернуться в окно' }).click();
  assert.deepEqual(await game.boundingBox(), initial);
  assert.deepEqual(await page.locator('#notes').boundingBox(), noteBounds);
  assert.equal(await note.inputValue(), 'Заметка остаётся открытой');
  assert.equal(await game.getAttribute('aria-modal'), 'false');
  assert.ok(await page.locator('.taskbar').isVisible());
  assert.ok(await toggle.evaluate(button => document.activeElement === button));

  await game.getByRole('button', { name: 'Развернуть', exact: true }).click();
  const maximized = await game.boundingBox();
  await page.keyboard.press('F8');
  assert.deepEqual(await game.boundingBox(), viewport);
  await page.keyboard.press('F8');
  assert.deepEqual(await game.boundingBox(), maximized);
  await game.getByRole('button', { name: 'Восстановить размер' }).click();
  assert.deepEqual(await game.boundingBox(), initial);
}));

test('Havana Craft explains when WebGL is unavailable without breaking the desktop', { timeout: 20_000 }, () => withPage(async page => {
  await openApp(page, 'craft');
  await page.getByRole('heading', { name: '3D недоступно' }).waitFor();
  assert.ok(await page.locator('#craft-play').isDisabled());
  await page.locator('#craft [data-window-action="close"]').click();
  await openApp(page, 'notes');
  await page.locator('#notes-text').fill('Рабочий стол работает.');
}, undefined, page => page.addInitScript(() => {
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = new Proxy(original, {
    apply(target, canvas, args: unknown[]) {
      return typeof args[0] === 'string' && args[0].includes('webgl') ? null : Reflect.apply(target, canvas, args);
    },
  });
})));

test('touch opens and exits Havana Craft tab view on a small viewport', { timeout: 20_000 }, () => withPage(async page => {
  await page.locator('.desktop-icon[data-app="craft"]').tap();
  await page.locator('#craft-nickname').waitFor();
  const game = page.locator('#craft');
  const initial = await game.boundingBox();
  await game.getByRole('button', { name: 'На всю вкладку' }).tap();
  assert.deepEqual(await game.boundingBox(), { x: 0, y: 0, width: 390, height: 760 });
  assert.equal(await page.locator('.taskbar').isVisible(), false);
  await game.getByRole('button', { name: 'Вернуться в окно' }).tap();
  assert.deepEqual(await game.boundingBox(), initial);
  assert.ok(await page.locator('.taskbar').isVisible());
}, { viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true }));

test('touch opens an app on a small viewport', { timeout: 20_000 }, () => withPage(async page => {
  assert.match(await page.locator('.desktop-instructions').textContent() ?? '', /Коснитесь/);
  await page.locator('.desktop-icon[data-app="notes"]').tap();
  await page.locator('#notes.focused').waitFor();
  const rect = await page.locator('#notes').boundingBox();
  assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= 390);
}, { viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true }));
