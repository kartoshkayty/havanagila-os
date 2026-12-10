import { requireElement } from '../../shared/dom';
import { readStorage, writeStorage } from '../../shared/storage';
import { createNotesReaction } from './reaction';

interface NotesOptions {
  windowElement: HTMLElement;
  openNotes: () => void;
  onNotice: (message: string) => void;
}

const notesKey = 'havanagila-notes';
const trashKey = 'havanagila-trash';

export function mountNotes({ windowElement, openNotes, onNotice }: NotesOptions): void {
  const notes = requireElement<HTMLTextAreaElement>(windowElement, '#notes-text');
  const charCount = requireElement(windowElement, '#char-count');
  const fileSize = requireElement(document, '#file-size');
  const saveStatus = requireElement(windowElement, '#save-status');
  const trashNotes = requireElement<HTMLButtonElement>(windowElement, '#trash-notes');
  const restoreNotes = requireElement<HTMLButtonElement>(document, '#restore-notes');
  const emptyTrash = requireElement<HTMLButtonElement>(document, '#empty-trash');
  const trashHeading = requireElement(document, '#trash-heading');
  const trashDescription = requireElement(document, '#trash-description');
  const trashLabel = requireElement(document, '.desktop-icon[data-app="trash"] .icon-label');

  notes.value = readStorage(notesKey) ?? '';
  let trashed = readStorage(trashKey) ?? '';

  function countNotes(): void {
    charCount.textContent = `${notes.value.length} символов`;
    fileSize.textContent = `${notes.value.length} символов · локальная заметка`;
    trashNotes.disabled = !notes.value;
  }

  function saveNotes(): void {
    countNotes();
    saveStatus.textContent = writeStorage(notesKey, notes.value)
      ? 'Сохранено на этом устройстве ✓'
      : 'Не удалось сохранить — скопируйте текст';
  }

  function updateTrash(): void {
    trashHeading.textContent = trashed ? 'Моя заметка.txt' : 'Здесь пока чисто.';
    trashDescription.textContent = trashed
      ? `${trashed.length} символов. Заметку можно восстановить.`
      : 'Удалённая заметка появится здесь. Её можно будет восстановить.';
    restoreNotes.disabled = !trashed;
    emptyTrash.disabled = !trashed;
    trashLabel.textContent = trashed ? 'Корзина (1)' : 'Корзина';
  }

  notes.addEventListener('input', saveNotes);
  countNotes();
  createNotesReaction({
    textarea: notes,
    notesWindow: windowElement,
    overlay: requireElement(document, '#notes-reaction'),
    setting: requireElement<HTMLInputElement>(document, '#notes-reaction-setting'),
  });
  trashNotes.addEventListener('click', () => {
    if (!notes.value || (trashed && !window.confirm('В корзине уже есть заметка. Заменить её текущей?'))) return;
    trashed = notes.value;
    notes.value = '';
    writeStorage(trashKey, trashed);
    saveNotes();
    updateTrash();
    onNotice('Заметка в корзине. Её можно восстановить.');
  });
  restoreNotes.addEventListener('click', () => {
    if (!trashed) return;
    notes.value = notes.value ? `${notes.value}\n\n${trashed}` : trashed;
    trashed = '';
    writeStorage(trashKey, trashed);
    saveNotes();
    updateTrash();
    openNotes();
    onNotice('Заметка восстановлена.');
  });
  emptyTrash.addEventListener('click', () => {
    if (!trashed || !window.confirm('Удалить заметку из корзины без возможности восстановления?')) return;
    trashed = '';
    writeStorage(trashKey, trashed);
    updateTrash();
    onNotice('Корзина очищена.');
  });
  requireElement(windowElement, '#export-notes').addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([notes.value], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'Моя заметка.txt';
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  updateTrash();
}
