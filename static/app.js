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

  const header = el('div', { class: 'list-header' }, title, remove);
  const cards = el('div', { class: 'cards' }, ...list.cards.map((c) => renderCard(c, list)));
  const node = el('section', { class: 'list', 'data-list-id': list.id }, header, cards, addCardForm(list));

  makeDraggable(header, node, 'list', list.id);

  return node;
}

function renderCard(card, list) {
  const node = el('div', { class: 'card' }, el('span', {}, card.title));
  if (card.description) node.append(el('span', { class: 'badge', title: 'Has a description' }, '≡'));
  makeDraggable(node, node, 'card', card.id);
  node.addEventListener('click', () => openCardDialog(card, list));
  return node;
}

// ---------- drag & drop ----------
//
// Built on pointer events rather than the HTML5 drag-and-drop API, so it behaves
// the same with a mouse, pen or finger. Mouse: drag after moving 5px.
// Touch: press and hold for a moment, then drag (a quick swipe still scrolls).

let drag = null;
let suppressClick = false;

function makeDraggable(handle, node, kind, id) {
  handle.addEventListener('pointerdown', (e) => {
    if (drag || e.button !== 0) return;
    if (e.target.closest('button, input, textarea, select')) return;
    const touch = e.pointerType !== 'mouse';
    drag = {
      kind, id, node, touch,
      pointerId: e.pointerId,
      startX: e.clientX, startY: e.clientY,
      x: e.clientX, y: e.clientY,
      active: false, target: null,
    };
    if (touch) {
      const d = drag;
      d.timer = setTimeout(() => activateDrag(d), 250);
    }
  });
}

function activateDrag(d) {
  if (drag !== d || d.active) return;
  d.active = true;
  const r = d.node.getBoundingClientRect();
  d.offsetX = d.startX - r.left;
  d.offsetY = d.startY - r.top;

  d.ghost = d.node.cloneNode(true);
  d.ghost.classList.add('drag-ghost');
  d.ghost.style.width = `${r.width}px`;
  d.ghost.style.height = `${r.height}px`;
  document.body.append(d.ghost);

  d.placeholder = el('div', { class: `placeholder ${d.kind}-placeholder` });
  d.placeholder.style.height = `${r.height}px`;
  d.node.before(d.placeholder);
  d.node.classList.add('dragging');
  document.body.classList.add('is-dragging');
  navigator.vibrate?.(10);

  moveDrag(d.x, d.y);
}

function moveDrag(x, y) {
  const d = drag;
  d.ghost.style.transform = `translate(${x - d.offsetX}px, ${y - d.offsetY}px) rotate(2deg)`;
  autoScroll(x, y);

  if (d.kind === 'card') {
    const list = document.elementFromPoint(x, y)?.closest('.list');
    if (!list) return; // between columns: keep the last spot
    const cards = list.querySelector('.cards');
    const items = [...cards.querySelectorAll('.card:not(.dragging)')];
    const idx = indexAlong(items, y, 'y');
    putBefore(d.placeholder, items[idx] || null, cards);
    d.target = { listId: Number(list.dataset.listId), position: idx };
  } else {
    const lists = document.querySelector('.lists');
    const items = [...lists.querySelectorAll('.list:not(.dragging)')];
    const idx = indexAlong(items, x, 'x');
    putBefore(d.placeholder, items[idx] || lists.querySelector('.add-list'), lists);
    d.target = { position: idx };
  }
}

// Move `node` before `ref` (or to the end of `parent`) only if it isn't there already.
function putBefore(node, ref, parent) {
  if (ref) {
    if (node.nextElementSibling !== ref) ref.before(node);
  } else if (node.parentNode !== parent || node.nextElementSibling) {
    parent.append(node);
  }
}

// How many items lie before the pointer, measured by each item's midpoint.
function indexAlong(items, pos, axis) {
  return items.filter((n) => {
    const r = n.getBoundingClientRect();
    return axis === 'x' ? pos > r.left + r.width / 2 : pos > r.top + r.height / 2;
  }).length;
}

function autoScroll(x, y) {
  const edge = 60, step = 18;
  const lists = document.querySelector('.lists');
  if (lists) {
    const r = lists.getBoundingClientRect();
    if (x < r.left + edge) lists.scrollLeft -= step;
    else if (x > r.right - edge) lists.scrollLeft += step;
  }
  const cards = document.elementFromPoint(x, y)?.closest('.list')?.querySelector('.cards');
  if (cards) {
    const r = cards.getBoundingClientRect();
    if (y < r.top + edge / 2) cards.scrollTop -= step;
    else if (y > r.bottom - edge / 2) cards.scrollTop += step;
  }
}

// Ends the drag. With `keep`, the dragged item stays where the placeholder is
// (so it doesn't jump back while the move is being saved).
function finishDrag(keep) {
  const d = drag;
  drag = null;
  clearTimeout(d.timer);
  if (!d.active) return;
  d.ghost.remove();
  if (keep) d.placeholder.replaceWith(d.node);
  else d.placeholder.remove();
  d.node.classList.remove('dragging');
  document.body.classList.remove('is-dragging');
}

document.addEventListener('pointermove', (e) => {
  const d = drag;
  if (!d || e.pointerId !== d.pointerId) return;
  d.x = e.clientX;
  d.y = e.clientY;
  if (!d.active) {
    const dist = Math.hypot(d.x - d.startX, d.y - d.startY);
    if (d.touch) {
      if (dist > 8) finishDrag(false); // finger moved before the hold: it's a scroll
      return;
    }
    if (dist < 5) return;
    activateDrag(d);
  }
  moveDrag(d.x, d.y);
});

document.addEventListener('pointerup', async (e) => {
  const d = drag;
  if (!d || e.pointerId !== d.pointerId) return;
  if (!d.active) { finishDrag(false); return; } // a plain click/tap

  suppressClick = true; // the click that follows this drag shouldn't open the card
  setTimeout(() => (suppressClick = false), 50);
  const target = d.target;
  finishDrag(Boolean(target));
  if (!target) return;
  try {
    if (d.kind === 'card') {
      await api('POST', `/cards/${d.id}/move`, { list_id: target.listId, position: target.position });
    } else {
      await api('POST', `/lists/${d.id}/move`, { position: target.position });
    }
  } finally {
    await refresh();
  }
});

document.addEventListener('pointercancel', (e) => {
  if (drag && e.pointerId === drag.pointerId) finishDrag(false);
});

document.addEventListener('click', (e) => {
  if (suppressClick) { suppressClick = false; e.stopPropagation(); e.preventDefault(); }
}, true);

// While dragging with a finger, stop the page from scrolling or showing a menu.
document.addEventListener('touchmove', (e) => { if (drag?.active) e.preventDefault(); }, { passive: false });
document.addEventListener('contextmenu', (e) => { if (drag) e.preventDefault(); });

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
