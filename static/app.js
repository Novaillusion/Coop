// ---------- tiny helpers ----------

// On GitHub Pages there is no server: config.js sets KANBAN_STORAGE = 'local'
// and requests go to the in-browser store (local-store.js) instead.
const LOCAL_MODE = window.KANBAN_STORAGE === 'local';
if (LOCAL_MODE) document.getElementById('mode-note').hidden = false;

async function api(method, path, body) {
  if (LOCAL_MODE) return localStore.request(method, path, body);
  const res = await fetch('/api' + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || res.statusText);
  }
  return res.status === 204 ? null : res.json();
}

// Builds a DOM node. Strings are appended as text, so user input is never parsed as HTML.
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'class') node.className = v;
    else node.setAttribute(k, v);
  }
  node.append(...children);
  return node;
}

function toast(message) {
  const t = document.getElementById('toast');
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 3500);
}
window.addEventListener('unhandledrejection', (e) => toast(e.reason?.message || 'Something went wrong'));

const app = document.getElementById('app');

// ---------- routing ----------

async function route() {
  const m = location.hash.match(/^#\/board\/(\d+)/);
  try {
    if (m) await openBoard(Number(m[1]));
    else await renderHome();
  } catch (e) {
    toast(e.message);
    if (m) location.hash = '#/';
  }
}
window.addEventListener('hashchange', route);
route();

// ---------- home: list of boards ----------

async function renderHome() {
  document.body.classList.remove('on-board');
  const boards = await api('GET', '/boards');

  const input = el('input', { placeholder: 'New board title', maxlength: '200' });
  const form = el('form', {
    class: 'new-board',
    onsubmit: async (e) => {
      e.preventDefault();
      const title = input.value.trim();
      if (!title) return;
      const board = await api('POST', '/boards', { title });
      location.hash = `#/board/${board.id}`;
    },
  }, input, el('button', { type: 'submit', class: 'primary' }, 'Create board'));

  const grid = el('div', { class: 'board-grid' },
    ...boards.map((b) => el('a', { class: 'board-tile', href: `#/board/${b.id}` }, b.title)));

  app.replaceChildren(
    el('h1', { class: 'home-title' }, 'Your boards'),
    form,
    boards.length ? grid : el('p', { class: 'empty' }, 'No boards yet — create your first one above.'),
  );
  input.focus();
}

// ---------- board view ----------

let board = null;          // current board as returned by GET /api/boards/:id
let drag = null;           // { type: 'card' | 'list', id }
let reopenAddCardFor = null; // keep the "add card" form open after adding, for fast entry

async function openBoard(id) {
  document.body.classList.add('on-board');
  board = await api('GET', `/boards/${id}`);
  drawBoard();
}

async function refresh() {
  if (!board) return;
  board = await api('GET', `/boards/${board.id}`);
  drawBoard();
}

function drawBoard() {
  const title = el('h1', { class: 'board-title', title: 'Click to rename' }, board.title);
  title.addEventListener('click', () =>
    inlineEdit(title, board.title, (t) => api('PATCH', `/boards/${board.id}`, { title: t })));

  const del = el('button', {
    class: 'ghost',
    onclick: async () => {
      if (!confirm(`Delete board "${board.title}" and everything in it?`)) return;
      await api('DELETE', `/boards/${board.id}`);
      board = null;
      location.hash = '#/';
    },
  }, 'Delete board');

  const lists = el('div', { class: 'lists' }, ...board.lists.map(renderList), addListForm());

  // Reordering lists (drag by the list header).
  lists.addEventListener('dragover', (e) => {
    if (drag?.type !== 'list') return;
    e.preventDefault();
    const items = [...lists.querySelectorAll('.list:not(.dragging)')];
    const idx = indexAlong(items, e.clientX, 'x');
    placePlaceholder(items, idx, 'list-placeholder', (ph) => lists.querySelector('.add-list').before(ph));
  });
  lists.addEventListener('drop', async (e) => {
    if (drag?.type !== 'list') return;
    e.preventDefault();
    const items = [...lists.querySelectorAll('.list:not(.dragging)')];
    const position = indexAlong(items, e.clientX, 'x');
    const id = drag.id;
    endDrag();
    await api('POST', `/lists/${id}/move`, { position });
    await refresh();
  });

  app.replaceChildren(el('div', { class: 'board-header' }, title, del), lists);
}

function renderList(list) {
  const title = el('h2', { title: 'Click to rename' }, list.title);
  title.addEventListener('click', () =>
    inlineEdit(title, list.title, (t) => api('PATCH', `/lists/${list.id}`, { title: t })));

  const remove = el('button', {
    class: 'icon',
    title: 'Delete list',
    onclick: async () => {
      if (!confirm(`Delete list "${list.title}" and its ${list.cards.length} card(s)?`)) return;
      await api('DELETE', `/lists/${list.id}`);
      await refresh();
    },
  }, '×');

  const header = el('div', { class: 'list-header', draggable: 'true' }, title, remove);
  const cards = el('div', { class: 'cards' }, ...list.cards.map((c) => renderCard(c, list)));
  const node = el('section', { class: 'list' }, header, cards, addCardForm(list));

  header.addEventListener('dragstart', (e) => {
    if (e.target !== header) return;
    drag = { type: 'list', id: list.id };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', `list:${list.id}`);
    e.dataTransfer.setDragImage(node, 20, 20);
    requestAnimationFrame(() => node.classList.add('dragging'));
  });
  header.addEventListener('dragend', endDrag);

  // The whole column accepts card drops, so you can drop onto an empty list.
  node.addEventListener('dragover', (e) => {
    if (drag?.type !== 'card') return;
    e.preventDefault();
    const items = [...cards.querySelectorAll('.card:not(.dragging)')];
    placePlaceholder(items, indexAlong(items, e.clientY, 'y'), 'card-placeholder', (ph) => cards.append(ph));
  });
  node.addEventListener('drop', async (e) => {
    if (drag?.type !== 'card') return;
    e.preventDefault();
    e.stopPropagation();
    const items = [...cards.querySelectorAll('.card:not(.dragging)')];
    const position = indexAlong(items, e.clientY, 'y');
    const id = drag.id;
    endDrag();
    await api('POST', `/cards/${id}/move`, { list_id: list.id, position });
    await refresh();
  });

  return node;
}

function renderCard(card, list) {
  const node = el('div', { class: 'card', draggable: 'true' }, el('span', {}, card.title));
  if (card.description) node.append(el('span', { class: 'badge', title: 'Has a description' }, '≡'));

  node.addEventListener('dragstart', (e) => {
    e.stopPropagation();
    drag = { type: 'card', id: card.id };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', `card:${card.id}`);
    requestAnimationFrame(() => node.classList.add('dragging'));
  });
  node.addEventListener('dragend', endDrag);
  node.addEventListener('click', () => openCardDialog(card, list));
  return node;
}

// ---------- drag & drop helpers ----------

// How many items lie before the pointer, measured by each item's midpoint.
function indexAlong(items, pos, axis) {
  return items.filter((n) => {
    const r = n.getBoundingClientRect();
    return axis === 'x' ? pos > r.left + r.width / 2 : pos > r.top + r.height / 2;
  }).length;
}

function placePlaceholder(items, idx, cls, appendAtEnd) {
  document.querySelectorAll('.placeholder').forEach((p) => p.remove());
  const ph = el('div', { class: `placeholder ${cls}` });
  if (items[idx]) items[idx].before(ph);
  else appendAtEnd(ph);
}

function endDrag() {
  drag = null;
  document.querySelectorAll('.placeholder').forEach((p) => p.remove());
  document.querySelectorAll('.dragging').forEach((n) => n.classList.remove('dragging'));
}

// ---------- forms ----------

function inlineEdit(node, value, save) {
  const input = el('input', { class: 'inline-edit', maxlength: '200' });
  input.value = value;
  let done = false;
  const finish = async (commit) => {
    if (done) return;
    done = true;
    const t = input.value.trim();
    if (commit && t && t !== value) await save(t);
    await refresh();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
  node.replaceWith(input);
  input.focus();
  input.select();
}

function addCardForm(list) {
  const input = el('textarea', { placeholder: 'Enter a title for this card…', rows: '2', maxlength: '200' });
  const opener = el('button', { type: 'button', class: 'add-open', onclick: () => toggle(true) }, '+ Add a card');
  const form = el('form', { class: 'add-card hidden' },
    input,
    el('div', { class: 'row' },
      el('button', { type: 'submit', class: 'primary' }, 'Add card'),
      el('button', { type: 'button', class: 'icon', onclick: () => toggle(false) }, '×')));

  const toggle = (show) => {
    form.classList.toggle('hidden', !show);
    opener.classList.toggle('hidden', show);
    if (show) input.focus();
  };

  const submit = async () => {
    const title = input.value.trim();
    if (!title) return;
    await api('POST', `/lists/${list.id}/cards`, { title });
    reopenAddCardFor = list.id;
    await refresh();
  };
  form.addEventListener('submit', (e) => { e.preventDefault(); submit(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
    if (e.key === 'Escape') toggle(false);
  });

  const wrap = el('div', { class: 'add-card-wrap' }, opener, form);
  if (reopenAddCardFor === list.id) {
    reopenAddCardFor = null;
    requestAnimationFrame(() => toggle(true));
  }
  return wrap;
}

function addListForm() {
  const input = el('input', { placeholder: 'Enter list title…', maxlength: '200' });
  const form = el('form', {
    class: 'add-list',
    onsubmit: async (e) => {
      e.preventDefault();
      const title = input.value.trim();
      if (!title) return;
      await api('POST', `/boards/${board.id}/lists`, { title });
      await refresh();
    },
  }, input, el('button', { type: 'submit', class: 'primary' }, 'Add list'));
  return form;
}

// ---------- card details dialog ----------

function openCardDialog(card, list) {
  const dlg = document.getElementById('card-dialog');
  const fields = dlg.querySelector('form').elements; // not form.title: that's the form's own title attribute
  fields.title.value = card.title;
  fields.description.value = card.description;
  dlg.querySelector('.in-list').textContent = `In list: ${list.title}`;
  dlg.returnValue = '';

  dlg.onclose = async () => {
    if (dlg.returnValue === 'save') {
      const title = fields.title.value.trim();
      if (!title) return;
      await api('PATCH', `/cards/${card.id}`, { title, description: fields.description.value });
      await refresh();
    } else if (dlg.returnValue === 'delete') {
      if (!confirm('Delete this card?')) return;
      await api('DELETE', `/cards/${card.id}`);
      await refresh();
    }
  };
  dlg.showModal();
}
