/* Field Notes — an offline-first notebook.
 *
 * Everything the app shows comes from IndexedDB, not from the network. The
 * service worker only has to serve the shell, which is why the app opens and
 * works with the connection off. Writes go to the database immediately and the
 * UI is rebuilt from it, so a reload never loses an edit.
 */

import { allNotes, putNote, putMany, removeNote, countNotes } from './db.js';

const $ = (id) => document.getElementById(id);
const THEME_KEY = 'field-notes.theme';
const SEEDED_KEY = 'field-notes.seeded';

const state = {
  notes: [],
  activeId: null,
  query: '',
  tag: '',
  saveTimer: 0,
  pendingUndo: null
};

const SAMPLE_NOTES = [
  {
    title: 'How this app works',
    body: 'Field Notes keeps every note in IndexedDB on this device. There is no account and no server.\n\nInstall it from the browser menu (or the Install button) and it opens like a native app. Turn the network off and it still opens: a service worker keeps the shell in a cache, so the interface loads from disk and the notes were never anywhere else.\n\nThe little dot in the header tells you whether the page is online.',
    tags: ['about', 'offline']
  },
  {
    title: 'Reading list',
    body: '- Designing Data-Intensive Applications, chapter 5\n- The IndexedDB section of the MDN service worker guide\n- "A critique of the offline-first pattern" (finish the counter-arguments)',
    tags: ['reading']
  },
  {
    title: 'Zagazig, Thursday',
    body: 'Coffee with Ahmed at 6. Bring the laptop: he wants to see the sorting visualiser and asked how the step-backwards replay works.\n\nAlso: print the data-analysis sheet before the practical.',
    tags: ['personal']
  }
];

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[character]));

const words = (text) => (text.trim() ? text.trim().split(/\s+/).length : 0);

function relativeTime(time) {
  const diff = Date.now() - time;
  const minute = 60000;
  const hour = 3600000;
  const day = 86400000;
  if (diff < minute) return 'just now';
  if (diff < hour) return `${Math.floor(diff / minute)}m ago`;
  if (diff < day) return `${Math.floor(diff / hour)}h ago`;
  if (diff < day * 7) return `${Math.floor(diff / day)}d ago`;
  return new Date(time).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

let toastTimer = 0;
function toast(message, actionLabel, action) {
  const element = $('toast');
  $('toast-text').textContent = message;
  const button = $('toast-action');
  if (actionLabel && action) {
    button.hidden = false;
    button.textContent = actionLabel;
    button.onclick = () => { action(); hideToast(); };
  } else {
    button.hidden = true;
    button.onclick = null;
  }
  element.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, actionLabel ? 7000 : 2600);
}

function hideToast() {
  $('toast').hidden = true;
  state.pendingUndo = null;
}

/* ------------------------------------------------------------------ */
/* Rendering                                                          */
/* ------------------------------------------------------------------ */

function sortedVisibleNotes() {
  const query = state.query.trim().toLowerCase();
  return state.notes
    .filter((note) => {
      if (state.tag && !note.tags.includes(state.tag)) return false;
      if (!query) return true;
      return `${note.title}\n${note.body}\n${note.tags.join(' ')}`.toLowerCase().includes(query);
    })
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });
}

function renderList() {
  const list = $('notes');
  const notes = sortedVisibleNotes();
  list.innerHTML = '';

  for (const note of notes) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'note';
    button.dataset.id = note.id;
    button.setAttribute('aria-current', String(note.id === state.activeId));

    const title = note.title.trim() || 'Untitled note';
    const snippet = note.body.trim().slice(0, 90) || 'No content yet';
    const tag = note.tags[0] ? `<span class="note__tag">#${escapeHtml(note.tags[0])}</span>` : '';

    button.innerHTML = `
      <span class="note__top">
        <span class="note__title">${escapeHtml(title)}</span>
        ${note.pinned ? '<span class="note__pin" aria-label="Pinned">&#9733;</span>' : ''}
      </span>
      <span class="note__snippet">${escapeHtml(snippet)}</span>
      <span class="note__meta">${relativeTime(note.updatedAt)}${tag}</span>`;
    item.append(button);
    list.append(item);
  }

  $('list-empty').hidden = notes.length > 0;
  if (!notes.length) {
    $('list-empty').innerHTML = state.query || state.tag
      ? '<p><strong>Nothing matches.</strong></p><p>Try another word, or clear the filters.</p>'
      : '<p><strong>No notes yet.</strong></p><p>Press <kbd>N</kbd> or tap New. Everything stays on this device.</p>';
  }
}

function renderTagFilter() {
  const container = $('tag-filter');
  const tags = [...new Set(state.notes.flatMap((note) => note.tags))].sort();
  container.hidden = tags.length === 0;
  container.innerHTML = '';
  const all = document.createElement('button');
  all.type = 'button';
  all.className = 'chip';
  all.dataset.tag = '';
  all.textContent = 'All';
  all.setAttribute('aria-pressed', String(state.tag === ''));
  container.append(all);
  for (const tag of tags) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.dataset.tag = tag;
    chip.textContent = `#${tag}`;
    chip.setAttribute('aria-pressed', String(state.tag === tag));
    container.append(chip);
  }
}

function renderEditor() {
  const note = state.notes.find((item) => item.id === state.activeId);
  const body = document.body;

  if (!note) {
    body.classList.add('is-empty');
    $('title').value = '';
    $('body').value = '';
    $('tags').value = '';
    $('wordcount').textContent = '0 words';
    return;
  }

  body.classList.remove('is-empty');
  if (document.activeElement !== $('title')) $('title').value = note.title;
  if (document.activeElement !== $('body')) $('body').value = note.body;
  if (document.activeElement !== $('tags')) $('tags').value = note.tags.join(', ');
  $('wordcount').textContent = `${words(note.body)} words`;
  $('pin').setAttribute('aria-pressed', String(note.pinned));
  $('pin').textContent = note.pinned ? '\u2605' : '\u2606';
}

function renderAll() {
  renderList();
  renderTagFilter();
  renderEditor();
}

/* ------------------------------------------------------------------ */
/* Editing                                                            */
/* ------------------------------------------------------------------ */

function setSaveState(text, stateName = 'saved') {
  const element = $('save-state');
  element.textContent = text;
  element.dataset.state = stateName;
}

function activeNote() {
  return state.notes.find((note) => note.id === state.activeId) || null;
}

function scheduleSave() {
  const note = activeNote();
  if (!note) return;
  note.title = $('title').value;
  note.body = $('body').value;
  note.tags = $('tags').value.split(',').map((tag) => tag.trim().toLowerCase()).filter(Boolean);
  note.updatedAt = Date.now();
  $('wordcount').textContent = `${words(note.body)} words`;
  setSaveState('Saving…', 'saving');

  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(async () => {
    await putNote(note);
    setSaveState('Saved');
    renderList();
    renderTagFilter();
  }, 350);
}

async function flushSave() {
  clearTimeout(state.saveTimer);
  const note = activeNote();
  if (!note) return;
  await putNote(note);
  setSaveState('Saved');
}

async function createNote() {
  const now = Date.now();
  const note = {
    id: (crypto.randomUUID && crypto.randomUUID()) || `note-${now}-${Math.random().toString(16).slice(2)}`,
    title: '',
    body: '',
    tags: [],
    pinned: false,
    createdAt: now,
    updatedAt: now
  };
  state.notes.push(note);
  state.activeId = note.id;
  await putNote(note);
  renderAll();
  document.body.classList.add('is-editing');
  $('title').focus();
  updateStorage();
}

function selectNote(id) {
  flushSave();
  state.activeId = id;
  renderAll();
  if (window.matchMedia('(max-width: 780px)').matches) {
    document.body.classList.add('is-editing');
    $('title').focus();
  }
}

async function deleteActive() {
  const note = activeNote();
  if (!note) return;
  const removed = { ...note };
  await removeNote(note.id);
  state.notes = state.notes.filter((item) => item.id !== note.id);
  state.activeId = state.notes[0]?.id || null;
  document.body.classList.remove('is-editing');
  renderAll();
  updateStorage();
  toast('Note deleted.', 'Undo', async () => {
    await putNote(removed);
    state.notes.push(removed);
    state.activeId = removed.id;
    renderAll();
    updateStorage();
  });
}

/* ------------------------------------------------------------------ */
/* Storage and data                                                   */
/* ------------------------------------------------------------------ */

async function updateStorage() {
  const label = $('storage');
  if (!navigator.storage || !navigator.storage.estimate) {
    label.textContent = 'Storage n/a';
    return;
  }
  try {
    const { usage } = await navigator.storage.estimate();
    const kb = (usage || 0) / 1024;
    label.textContent = kb > 1024 ? `${(kb / 1024).toFixed(1)} MB used` : `${Math.max(1, Math.round(kb))} KB used`;
    label.title = `${state.notes.length} notes in IndexedDB`;
  } catch (error) {
    label.textContent = 'Storage n/a';
  }
}

function exportNotes() {
  const payload = {
    app: 'field-notes',
    version: 1,
    exportedAt: new Date().toISOString(),
    notes: state.notes
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `field-notes-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(url);
  toast(`Exported ${state.notes.length} notes.`);
}

async function importNotes(file) {
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    const incoming = Array.isArray(data) ? data : data.notes;
    if (!Array.isArray(incoming)) throw new Error('No notes array in that file.');

    const valid = incoming.filter((note) => note && typeof note === 'object' && (note.title || note.body)).map((note) => ({
      id: String(note.id || `note-${Date.now()}-${Math.random().toString(16).slice(2)}`),
      title: String(note.title || ''),
      body: String(note.body || ''),
      tags: Array.isArray(note.tags) ? note.tags.map(String) : [],
      pinned: Boolean(note.pinned),
      createdAt: Number(note.createdAt) || Date.now(),
      updatedAt: Number(note.updatedAt) || Date.now()
    }));
    if (!valid.length) throw new Error('That file did not contain any readable notes.');

    await putMany(valid);
    state.notes = await allNotes();
    if (!state.activeId) state.activeId = state.notes[0]?.id || null;
    renderAll();
    updateStorage();
    toast(`Imported ${valid.length} notes.`);
  } catch (error) {
    toast(`Import failed: ${error.message}`);
  }
}

/* ------------------------------------------------------------------ */
/* Platform integration                                               */
/* ------------------------------------------------------------------ */

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $('theme').textContent = theme === 'dark' ? '\u2600' : '\u263D';
  try { localStorage.setItem(THEME_KEY, theme); } catch (error) { /* private mode */ }
}

function initTheme() {
  let stored = null;
  try { stored = localStorage.getItem(THEME_KEY); } catch (error) { /* ignore */ }
  const preferred = stored || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  applyTheme(preferred);
}

function initNetworkIndicator() {
  const update = () => {
    const online = navigator.onLine;
    $('net').dataset.state = online ? 'online' : 'offline';
    $('net-label').textContent = online ? 'Online' : 'Offline';
    $('net').title = online ? 'Connected' : 'No connection: notes still work';
  };
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  update();
}

function initInstallPrompt() {
  let deferred = null;
  const button = $('install');

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferred = event;
    button.hidden = false;
  });

  button.addEventListener('click', async () => {
    if (!deferred) return;
    deferred.prompt();
    const choice = await deferred.userChoice;
    deferred = null;
    button.hidden = true;
    toast(choice.outcome === 'accepted' ? 'Installing Field Notes.' : 'Install cancelled.');
  });

  window.addEventListener('appinstalled', () => {
    button.hidden = true;
    toast('Field Notes installed.');
  });
}

async function initServiceWorker() {
  if (!('serviceWorker' in navigator)) {
    console.info('Service workers are not available, so offline mode is off.');
    return;
  }
  try {
    const registration = await navigator.serviceWorker.register('sw.js', { scope: './' });

    const offerUpdate = (worker) => {
      $('update-banner').hidden = false;
      $('reload').onclick = () => {
        worker.postMessage({ type: 'SKIP_WAITING' });
      };
    };

    // A waiting worker only means "update" if this page is already controlled by
    // an older one; on a first visit the worker is installing, not updating.
    const controlled = () => Boolean(navigator.serviceWorker.controller);
    if (registration.waiting && controlled()) offerUpdate(registration.waiting);

    registration.addEventListener('updatefound', () => {
      const installing = registration.installing;
      if (!installing) return;
      installing.addEventListener('statechange', () => {
        if (installing.state === 'installed' && controlled()) {
          offerUpdate(installing);
        }
      });
    });

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      window.location.reload();
    });

    // Check for a new version when the tab becomes visible again.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') registration.update().catch(() => {});
    });
  } catch (error) {
    console.warn('Service worker registration failed:', error);
  }
}

/* ------------------------------------------------------------------ */
/* Wiring                                                             */
/* ------------------------------------------------------------------ */

async function boot() {
  initTheme();
  initNetworkIndicator();
  initInstallPrompt();

  let seeded = false;
  try { seeded = localStorage.getItem(SEEDED_KEY) === '1'; } catch (error) { /* ignore */ }

  state.notes = await allNotes();
  const count = await countNotes();

  if (!count && !seeded) {
    const now = Date.now();
    const seeds = SAMPLE_NOTES.map((note, index) => ({
      id: `seed-${index + 1}`,
      title: note.title,
      body: note.body,
      tags: note.tags,
      pinned: index === 0,
      createdAt: now - index * 3600000,
      updatedAt: now - index * 3600000
    }));
    await putMany(seeds);
    state.notes = await allNotes();
    try { localStorage.setItem(SEEDED_KEY, '1'); } catch (error) { /* ignore */ }
  }

  state.activeId = sortedVisibleNotes()[0]?.id || null;
  renderAll();
  updateStorage();
  initServiceWorker();

  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persisted().then((already) => {
      if (!already) navigator.storage.persist().catch(() => {});
    });
  }
}

$('new').addEventListener('click', createNote);
$('delete').addEventListener('click', deleteActive);
$('back').addEventListener('click', () => {
  flushSave();
  document.body.classList.remove('is-editing');
});
$('theme').addEventListener('click', () => {
  applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
});
$('pin').addEventListener('click', async () => {
  const note = activeNote();
  if (!note) return;
  note.pinned = !note.pinned;
  note.updatedAt = Date.now();
  await putNote(note);
  renderAll();
});
$('export').addEventListener('click', exportNotes);
$('import').addEventListener('click', () => $('import-file').click());
$('import-file').addEventListener('change', (event) => {
  const file = event.target.files && event.target.files[0];
  if (file) importNotes(file);
  event.target.value = '';
});
$('dismiss-update').addEventListener('click', () => { $('update-banner').hidden = true; });
$('reload').addEventListener('click', () => window.location.reload());

$('notes').addEventListener('click', (event) => {
  const button = event.target.closest('.note');
  if (button) selectNote(button.dataset.id);
});

$('tag-filter').addEventListener('click', (event) => {
  const chip = event.target.closest('.chip');
  if (!chip) return;
  state.tag = chip.dataset.tag;
  renderAll();
});

let searchTimer = 0;
$('search').addEventListener('input', (event) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.query = event.target.value;
    renderList();
  }, 120);
});

['title', 'body', 'tags'].forEach((id) => {
  $(id).addEventListener('input', scheduleSave);
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushSave();
});
window.addEventListener('beforeunload', () => { flushSave(); });

document.addEventListener('keydown', (event) => {
  const tag = (event.target.tagName || '').toLowerCase();
  const typing = tag === 'input' || tag === 'textarea';
  if ((event.key === 'n' || event.key === 'N') && !typing && !event.metaKey && !event.ctrlKey) {
    event.preventDefault();
    createNote();
  }
  if (event.key === '/' && !typing) {
    event.preventDefault();
    $('search').focus();
  }
  if (event.key === 'Escape' && typing) {
    event.target.blur();
  }
  if ((event.metaKey || event.ctrlKey) && event.key === 's') {
    event.preventDefault();
    flushSave();
    toast('Saved.');
  }
});

boot();
