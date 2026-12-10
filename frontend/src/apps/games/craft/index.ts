import { requireElement } from '../../../shared/dom';
import { clamp } from '../../../shared/math';
import { MineBlock_Phase, type SurvivalState, type Welcome } from '../../../protocol/craft_pb';
import { Block, isPlaceableBlock } from './blocks';
import { chatText } from './chat';
import { createCraftControls, type ControlMode } from './controls';
import { planPlacement, targetBlock } from './edit-block';
import { createCraftLoop, type TickDriver } from './loop';
import { createMining } from './mining';
import { craftMouseProfile } from './mouse-input';
import { connectCraft } from './net/connection';
import { gameNotice } from './net/notices';
import { createRemotePlayers, readPlayers, validPose, type OnlinePlayer } from './net/players';
import { acceptWorld, applyBlockChange } from './net/world-sync';
import { hasSupport, MAX_PITCH, playerAtPose, playerCamera, playerFits, spawnPlayer, stepPlayer, type Camera } from './player';
import { DEFAULT_FOV, isNickname, normalizeFov, readFov, readNickname, readSlot, rememberFov, rememberNickname, rememberSlot } from './preferences';
import { createVoxelRenderer, type VoxelRenderer } from './render';
import { CROWBAR_SLOT, readSurvival, type Survival } from './survival';
import { createCraftView, type ConnectionState } from './view';
import { createWorld } from './world';

export interface CraftGame {
  show(): void;
  pause(): void;
  leave(): void;
}

const mouseSensitivity = 0.003;
const poseInterval = 62;
const remoteAnimationTail = 420;
const idleInput = { forward: 0, strafe: 0, jump: false };
const radiansPerTurn = Math.PI * 2;

export function createCraftGame(windowElement: HTMLElement): CraftGame {
  const mouse = craftMouseProfile(window.navigator.userAgent);
  const view = createCraftView(requireElement(windowElement, '.window-body'), mouse);
  const touch = window.matchMedia('(pointer: coarse)').matches;
  const preview = createWorld();
  const remote = createRemotePlayers();
  let world = preview;
  let player = spawnPlayer(preview);
  let selected = readSlot();
  let fov = readFov();
  let renderer: VoxelRenderer | null = null;
  let graphicsError: string | null = null;
  let played = false;
  let needsPaint = false;
  let animateUntil = 0;
  let latestPose: Camera | null = null;
  let confirmedPose: Camera | null = null;
  let sentAt = 0;
  let connection: ReturnType<typeof connectCraft> | null = null;
  let state: ConnectionState = 'idle';
  let connectionMessage = '';
  let survival: Survival | null = null;
  let selfId = 0;
  let revision = 0;
  let noticeTimer = 0;

  const mining = createMining((attempt, phase, target) => {
    if (phase !== MineBlock_Phase.CANCEL) sendPose(performance.now(), true);
    return connection?.mine(attempt, phase, target && { ...target, crowbar: selected === CROWBAR_SLOT }) ?? false;
  });

  function visible(): boolean {
    return windowElement.isConnected && !windowElement.hidden && !document.hidden;
  }

  function canRun(): boolean {
    return state === 'online' && survival !== null && survival.hp > 0 && visible() &&
      windowElement.classList.contains('focused') && renderer !== null && graphicsError === null;
  }

  function needsPhysics(): boolean {
    return state === 'online' && !!survival?.hp &&
      (!player.grounded || !hasSupport(world, player) || player.vx !== 0 || player.vz !== 0);
  }

  function chooseDriver(): TickDriver | null {
    if (visible() && renderer && (needsPaint || controls.playing() || needsPhysics() ||
      renderer.hasEffects() || performance.now() < animateUntil)) return 'frame';
    return needsPhysics() ? 'timer' : null;
  }

  const loop = createCraftLoop(chooseDriver, step);

  function drawSoon(): void {
    needsPaint = true;
    loop.sync();
  }

  function sendPose(time: number, immediate = false, sample: Camera = player): void {
    if (state !== 'online' || !survival?.hp || (!immediate && time - sentAt < poseInterval)) return;
    const { x, y, z, yaw, pitch } = sample;
    if (latestPose && x === latestPose.x && y === latestPose.y && z === latestPose.z &&
        yaw === latestPose.yaw && pitch === latestPose.pitch) return;
    const pose = { x, y, z, yaw, pitch };
    if (connection?.move(pose)) {
      latestPose = pose;
      sentAt = time;
    }
  }

  function step(time: number, seconds: number): void {
    if (controls.playing() && !canRun()) controls.pause();
    const playing = controls.playing() && canRun();
    if (playing || needsPhysics()) {
      // Pause and chat release the controls, not gravity or momentum. Send
      // contact even when the next substep already starts another hop.
      const input = playing ? controls.sample(seconds) : idleInput;
      const landing = stepPlayer(world, player, seconds, input);
      if (landing) sendPose(time, true, landing);
      else sendPose(time, !playing && !needsPhysics());
    }
    if (!renderer || !visible()) return;
    needsPaint = false;
    const hit = playing ? targetBlock(world, player) : null;
    const progress = mining.update(hit, time);
    const crowbar = playing && selected === CROWBAR_SLOT;
    renderer.render(world, playerCamera(player), fov, hit, remote.sample(time), progress, time, crowbar);
  }

  function syncMode(mode: ControlMode): void {
    view.syncMode({ mode, played, touch, graphicsError, message: connectionMessage, connection: state, dead: survival?.hp === 0 });
  }

  function modeChanged(mode: ControlMode, previous: ControlMode): void {
    if (mode === 'locked' || mode === 'drag') played = true;
    else if (mode === 'menu' || mode === 'chat') sendPose(performance.now(), true);
    syncMode(mode);
    if (visible() && windowElement.classList.contains('focused')) {
      if (mode === 'settings') view.fov.focus({ preventScroll: true });
      else if (mode === 'menu' && previous === 'settings') view.settings.focus({ preventScroll: true });
    }
    drawSoon();
  }

  function look(dx: number, dy: number): void {
    if ((!dx && !dy) || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
    player.yaw = (player.yaw + dx * mouseSensitivity) % radiansPerTurn;
    player.pitch = clamp(player.pitch - dy * mouseSensitivity, -MAX_PITCH, MAX_PITCH);
  }

  function place(): void {
    if (!canRun() || !controls.playing()) return;
    const stack = survival?.slots[selected];
    if (!stack) return;
    const change = planPlacement(world, player, stack.block);
    if (change) {
      sendPose(performance.now(), true);
      connection?.edit({ ...change, slot: selected });
    }
  }

  function selectSlot(slot: number): void {
    if (slot < 0 || slot > CROWBAR_SLOT || slot === selected) return;
    if (slot === CROWBAR_SLOT || selected === CROWBAR_SLOT) mining.resetTarget();
    selected = slot;
    rememberSlot(slot);
    view.syncSelection(slot);
    drawSoon();
  }

  function setFov(degrees: number): void {
    fov = normalizeFov(degrees);
    view.syncFov(fov);
    rememberFov(fov);
    drawSoon();
  }

  const controls = createCraftControls({
    windowElement, canvas: view.canvas, stage: view.stage, mouse, moveButtons: view.moveButtons, actionButtons: view.actionButtons,
    canRun, onMode: modeChanged, onLook: look, onPlace: place, onSlot: selectSlot, onRoster: view.roster.show,
    onMine(held) {
      mining.hold(held);
      drawSoon();
    },
    onScroll(step) {
      const length = CROWBAR_SLOT + 1;
      selectSlot((selected + step + length) % length);
    },
  });

  function showNotice(code: string): void {
    view.syncNotice(gameNotice(code));
    window.clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(() => { noticeTimer = 0; view.syncNotice(''); }, 3500);
  }

  function updateRoster(players: OnlinePlayer[]): void {
    const me = players.find(({ id }) => id === selfId);
    if (me) confirmedPose = me;
    const now = performance.now();
    if (remote.update(players, selfId, now)) animateUntil = now + remoteAnimationTail;
    view.roster.update(players, selfId);
    drawSoon();
  }

  function acceptWelcome(welcome: Welcome, nickname: string): void {
    const snapshot = acceptWorld(welcome);
    const initialSurvival = readSurvival(welcome.survival);
    const roster = readPlayers(welcome.players);
    const me = roster.find(({ id }) => id === welcome.selfId);
    if (!snapshot || !initialSurvival || !me) throw new Error('Invalid initial state');
    const { x, y, z, yaw, pitch } = me;
    const initial = playerAtPose(snapshot, me);
    if (!playerFits(snapshot, initial)) throw new Error('Invalid spawn');
    world = snapshot;
    player = initial;
    latestPose = { x, y, z, yaw, pitch };
    selfId = me.id;
    revision = welcome.revision;
    state = 'online';
    survival = initialSurvival;
    view.syncSurvival(survival);
    connectionMessage = `Вы вошли как ${me.nickname}. Нажмите «Войти в мир».`;
    rememberNickname(nickname);
    updateRoster(roster);
    syncMode(controls.getMode());
    if (visible() && windowElement.classList.contains('focused')) {
      (survival.hp ? view.play : view.spawn).focus({ preventScroll: true });
    }
  }

  function acceptSurvival(value: SurvivalState): void {
    const next = readSurvival(value);
    if (!next) throw new Error('Invalid survival state');
    const wasDead = survival?.hp === 0;
    survival = next;
    view.syncSurvival(next);
    const dead = next.hp === 0;
    if (dead) pause();
    syncMode(controls.getMode());
    if (dead !== wasDead && visible() && windowElement.classList.contains('focused')) {
      (dead ? view.spawn : view.play).focus({ preventScroll: true });
    }
    drawSoon();
  }

  function shutdown(reason = ''): void {
    connection?.disconnect();
    connection = null;
    state = 'idle';
    connectionMessage = reason;
    survival = null;
    view.syncSurvival(null);
    mining.hold(false);
    played = false;
    selfId = revision = 0;
    latestPose = confirmedPose = null;
    sentAt = animateUntil = 0;
    world = preview;
    player = spawnPlayer(preview);
    view.chat.clear();
    remote.clear();
    view.roster.update([], 0);
    window.clearTimeout(noticeTimer);
    noticeTimer = 0;
    view.syncNotice('');
    pause();
    syncMode(controls.getMode());
    drawSoon();
    if (reason && visible() && windowElement.classList.contains('focused')) view.nickname.focus({ preventScroll: true });
  }

  function relocate(pose: Camera): boolean {
    const next = playerAtPose(world, pose);
    if (!playerFits(world, next)) return false;
    player = next;
    mining.resetTarget();
    latestPose = confirmedPose = pose;
    drawSoon();
    return true;
  }

  function join(nickname: string): void {
    if (state !== 'idle' || graphicsError || !visible()) return;
    if (!isNickname(nickname)) {
      connectionMessage = gameNotice('invalid_nickname');
      syncMode(controls.getMode());
      return;
    }
    state = 'connecting';
    connectionMessage = 'Загружаем общий мир…';
    syncMode(controls.getMode());
    try {
      connection = connectCraft(nickname, {
        onWelcome: welcome => acceptWelcome(welcome, nickname),
        onPlayers: message => updateRoster(readPlayers(message.players)),
        onBlock(change) {
          const { x, y, z } = change;
          const previous = world.get(x, y, z);
          if (!applyBlockChange(world, revision, change)) {
            shutdown('Мир рассинхронизирован. Подключитесь снова.');
            return;
          }
          revision = change.revision;
          mining.invalidate(x, y, z);
          renderer?.invalidate(x, z);
          if (visible() && change.block === Block.Air && isPlaceableBlock(previous)) {
            renderer?.breakBlock(world, { x, y, z }, previous, performance.now());
          }
          // A nearby edit can overlap the locally predicted (not yet sent) position.
          if (!playerFits(world, player) && (!confirmedPose || !relocate(confirmedPose))) connection?.move(player);
          drawSoon();
        },
        onRelocate(pose) { if (validPose(pose)) relocate(pose); },
        onSurvival: acceptSurvival,
        onMining(progress) { mining.acknowledge(progress, performance.now()); drawSoon(); },
        onChat: view.chat.receive,
        onNotice(notice, joining) {
          if (joining) { shutdown(gameNotice(notice.code)); return; }
          if (notice.code === 'chat_invalid' || notice.code === 'chat_rate_limited') { view.chat.warn(gameNotice(notice.code)); return; }
          showNotice(notice.code);
        },
        onClosed: shutdown,
      });
    } catch {
      shutdown('Не удалось подключиться к серверу игры.');
    }
  }

  function createGraphics(): void {
    try {
      renderer = createVoxelRenderer(view.canvas);
      graphicsError = null;
    } catch {
      graphicsError = 'Не удалось запустить WebGL. Проверьте, включено ли аппаратное ускорение в браузере.';
    }
    syncMode(controls.getMode());
  }

  function show(): void {
    if (!visible()) return;
    if (!renderer && !graphicsError) createGraphics();
    drawSoon();
  }

  function pause(): void {
    controls.pause();
    loop.sync();
  }

  view.canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    renderer?.dispose();
    renderer = null;
    graphicsError = 'Связь с видеоустройством потеряна. Общий мир сохранён на сервере.';
    pause();
    syncMode(controls.getMode());
  });
  view.canvas.addEventListener('webglcontextrestored', () => { graphicsError = null; show(); });
  new ResizeObserver(drawSoon).observe(view.stage);
  new MutationObserver(() => { if (!canRun()) pause(); }).observe(windowElement, { attributes: true, attributeFilter: ['hidden', 'class'] });
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); else show(); });
  window.addEventListener('pagehide', () => shutdown());

  view.nickname.value = readNickname();
  view.form.addEventListener('submit', event => { event.preventDefault(); join(view.nickname.value.trim()); });
  view.play.addEventListener('click', () => controls.start(touch ? 'drag' : 'auto'));
  view.drag.addEventListener('click', () => controls.start('drag'));
  view.lock.addEventListener('click', () => controls.start('standard'));
  view.settings.addEventListener('click', controls.openSettings);
  view.settingsBack.addEventListener('click', controls.closeSettings);
  view.fov.addEventListener('input', () => setFov(view.fov.valueAsNumber));
  view.fovReset.addEventListener('click', () => setFov(DEFAULT_FOV));
  view.pauseButton.addEventListener('click', pause);
  view.spawn.addEventListener('click', () => {
    sendPose(performance.now(), true);
    connection?.respawn();
  });
  view.leave.addEventListener('click', () => shutdown());
  view.chat.menuButton.addEventListener('click', controls.openChat);
  view.chat.touchButton.addEventListener('click', controls.openChat);
  view.chat.closeButton.addEventListener('click', controls.closeChat);
  view.chat.form.addEventListener('submit', event => {
    event.preventDefault();
    if (controls.getMode() !== 'chat') return;
    const text = chatText(view.chat.input.value);
    if (text === null) { view.chat.warn(gameNotice('chat_invalid')); return; }
    if (connection?.chat(text)) view.chat.input.value = '';
  });
  view.slotButtons.forEach((button, index) => {
    function activate(): void {
      if (!canRun() || !controls.playing()) return;
      selectSlot(index);
      view.canvas.focus({ preventScroll: true });
    }
    button.addEventListener('click', activate);
    button.addEventListener('pointerup', event => {
      // A touch tap can arrive without a compatibility click. Check the hit
      // again because implicit touch capture reports releases outside the slot.
      if (event.pointerType === 'touch' && event.button === 0 &&
          button.contains(button.ownerDocument.elementFromPoint(event.clientX, event.clientY))) activate();
    });
  });
  view.syncSelection(selected);
  view.syncFov(fov);
  view.syncSurvival(null);
  syncMode(controls.getMode());

  return { show, pause, leave: () => shutdown() };
}
