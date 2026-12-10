import { requireElement } from '../../../shared/dom';
import type { OnlinePlayer } from './net/players';

export function createCraftRoster(root: HTMLElement) {
  const board = requireElement(root, '.craft-roster');
  const count = requireElement(board, '.craft-roster-count');
  const list = requireElement(board, '.craft-roster-list');
  const toggleButton = requireElement<HTMLButtonElement>(root, '.craft-roster-toggle');
  let previous = '';

  function loadPortraits(): void {
    for (const image of list.querySelectorAll<HTMLImageElement>('img[data-skin]')) {
      const url = image.dataset.skin;
      delete image.dataset.skin;
      if (url) image.src = url;
    }
  }

  function show(open: boolean): void {
    board.hidden = !open;
    if (open) loadPortraits();
    toggleButton.setAttribute('aria-expanded', String(open));
  }

  function createRow(player: OnlinePlayer, isSelf: boolean): HTMLLIElement {
    const row = document.createElement('li');
    const face = document.createElement('span');
    face.className = 'craft-roster-face';
    face.textContent = player.nickname.slice(0, 1).toUpperCase();
    face.setAttribute('aria-hidden', 'true');
    const image = document.createElement('img');
    image.alt = '';
    image.addEventListener('error', () => image.remove(), { once: true });
    image.dataset.skin = `/api/skin/${encodeURIComponent(player.nickname)}.png`;
    face.append(image);
    const name = document.createElement('span');
    name.className = 'craft-roster-name';
    name.textContent = player.nickname;
    row.append(face, name);
    if (isSelf) {
      const label = document.createElement('small');
      label.textContent = 'Вы';
      row.append(label);
    }
    return row;
  }

  function update(players: readonly OnlinePlayer[], selfId: number): void {
    const sorted = [...players].sort((a, b) => Number(b.id === selfId) - Number(a.id === selfId) ||
      a.nickname.localeCompare(b.nickname, 'en', { sensitivity: 'base' }));
    const signature = `${selfId}/${sorted.map(({ id, nickname }) => `${id}:${nickname}`).join('/')}`;
    if (previous === signature) return; // Pose packets must not recreate DOM or refetch skins.
    previous = signature;
    count.textContent = String(sorted.length);
    list.replaceChildren(...sorted.map(player => createRow(player, player.id === selfId)));
    if (!board.hidden) loadPortraits();
  }

  toggleButton.addEventListener('click', () => show(Boolean(board.hidden)));
  return { show, update, setTouchToggle(visible: boolean): void { toggleButton.hidden = !visible; } };
}
