import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import {
  ChatSendSchema, ClientPacketSchema, EditBlockSchema, JoinSchema, MineBlockSchema, MoveSchema, PoseSchema, RespawnSchema, ServerPacketSchema,
  type BlockChanged, type ChatEvent, type ClientPacket, type EditBlock, type MineBlock, type MiningProgress, type Notice,
  type PlayerList, type Pose, type SurvivalState, type Welcome,
} from '../../../../protocol/craft_pb';
import type { Camera } from '../player';

export const PROTOCOL_VERSION = 3;
const maxPacket = 256 * 1024;
const maxPending = 64 * 1024;
const joinTimeout = 8_000;

export interface CraftConnectionHandlers {
  onWelcome(welcome: Welcome): void;
  onPlayers(players: PlayerList): void;
  onBlock(block: BlockChanged): void;
  onRelocate(pose: Pose): void;
  onChat(chat: ChatEvent): void;
  onSurvival(state: SurvivalState): void;
  onMining(progress: MiningProgress): void;
  onNotice(notice: Notice, joining: boolean): void;
  onClosed(reason: string): void;
}

export function connectCraft(nickname: string, handlers: CraftConnectionHandlers) {
  const url = new URL('/ws', window.location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(url);
  socket.binaryType = 'arraybuffer';
  let joined = false;
  let stopped = false;
  let rejected = false;
  const timer = window.setTimeout(() => finish('Сервер не ответил. Попробуйте подключиться снова.'), joinTimeout);

  function finish(reason?: string): void {
    if (stopped) return;
    stopped = true;
    window.clearTimeout(timer);
    if (socket.readyState < WebSocket.CLOSING) socket.close();
    if (reason !== undefined) handlers.onClosed(reason);
  }

  function send(body: ClientPacket['body']): boolean {
    if (stopped || socket.readyState !== WebSocket.OPEN) return false;
    if (socket.bufferedAmount > maxPending) {
      finish('Соединение не успевает передавать данные. Подключитесь снова.');
      return false;
    }
    socket.send(toBinary(ClientPacketSchema, create(ClientPacketSchema, { body })));
    return true;
  }

  socket.addEventListener('open', () => {
    send({ case: 'join', value: create(JoinSchema, { nickname, version: PROTOCOL_VERSION }) });
  });
  socket.addEventListener('message', ({ data }) => {
    if (stopped || rejected) return;
    if (!(data instanceof ArrayBuffer) || data.byteLength > maxPacket) {
      finish('Сервер прислал некорректный пакет.');
      return;
    }
    try {
      const { body } = fromBinary(ServerPacketSchema, new Uint8Array(data));
      if (!joined) {
        switch (body.case) {
          case 'welcome':
            joined = true;
            window.clearTimeout(timer);
            handlers.onWelcome(body.value);
            break;
          case 'notice':
            rejected = true;
            handlers.onNotice(body.value, true);
            finish();
            break;
          default: finish('Сервер не подтвердил вход в мир.');
        }
      } else {
        switch (body.case) {
          case 'players': handlers.onPlayers(body.value); break;
          case 'blockChanged': handlers.onBlock(body.value); break;
          case 'relocate': if (body.value.pose) handlers.onRelocate(body.value.pose); break;
          case 'chat': handlers.onChat(body.value); break;
          case 'survival': handlers.onSurvival(body.value); break;
          case 'mining': handlers.onMining(body.value); break;
          case 'notice': handlers.onNotice(body.value, false); break;
        }
      }
    } catch {
      finish('Не удалось прочитать состояние мира. Подключитесь снова.');
    }
  });
  socket.addEventListener('error', () => finish(joined ? 'Связь с сервером потеряна.' : 'Не удалось подключиться к серверу игры.'));
  socket.addEventListener('close', () => finish(joined ? 'Сервер отключился. Можно зайти снова.' : 'Сервер не принял подключение.'));

  return {
    move(pose: Camera): boolean {
      return joined && send({ case: 'move', value: create(MoveSchema, { pose: create(PoseSchema, pose) }) });
    },
    edit(edit: Pick<EditBlock, 'x' | 'y' | 'z' | 'block' | 'expected' | 'slot'>): boolean {
      return joined && send({ case: 'edit', value: create(EditBlockSchema, edit) });
    },
    mine(attempt: number, phase: MineBlock['phase'], target?: Pick<MineBlock, 'x' | 'y' | 'z' | 'expected' | 'crowbar'>): boolean {
      return joined && send({ case: 'mine', value: create(MineBlockSchema, { attempt, phase, ...target }) });
    },
    respawn(): boolean { return joined && send({ case: 'respawn', value: create(RespawnSchema) }); },
    chat(text: string): boolean { return joined && send({ case: 'chat', value: create(ChatSendSchema, { text }) }); },
    disconnect(): void { finish(); },
  };
}
