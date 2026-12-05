// ---------- storage mode ----------
//
// config.js sets window.KANBAN_STORAGE:
//   'server' – the Rust server's /api (default)
//   'local'  – browser-only demo, nothing shared (local-store.js)
//   'sheets' – a Google Sheets file shared by the team (sheets-store.js + google.js)
const STORAGE = ['local', 'sheets'].includes(window.KANBAN_STORAGE) ? window.KANBAN_STORAGE : 'server';
const CAN_ATTACH = STORAGE !== 'server';
const SHEET_KEY = 'kanban-sheet';
const POLL_MS = 15000; // how often an open board checks for teammates' changes

let dataFile = null; // { id, title } of the shared spreadsheet
let pendingSheet = new URLSearchParams(location.search).get('sheet'); // from an invite link
if (STORAGE === 'sheets') {
  sheetsStore.setTokenProvider(() => gauth.getToken());
  try { dataFile = JSON.parse(localStorage.getItem(SHEET_KEY)); } catch { dataFile = null; }
  if (dataFile?.id) sheetsStore.setSpreadsheet(dataFile.id);
  else dataFile = null;
}

async function api(method, path, body) {
  if (STORAGE === 'local') return localStore.request(method, path, body);
  if (STORAGE === 'sheets') {
    try {
      return await sheetsStore.request(method, path, body);
    } catch (e) {
      if (e.code === 'auth') { gauth.forget(); route(); }
      throw e;
    }
  }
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

// ---------- tiny helpers ----------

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

function toast(message, kind = 'error', ms = 4000) {
  const t = document.getElementById('toast');
  const dlg = document.getElementById('card-dialog');
  const host = dlg.open ? dlg : document.body; // a modal dialog would cover it otherwise
  if (t.parentNode !== host) host.append(t);
  t.textContent = message;
  t.className = kind;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), ms);
}
window.addEventListener('unhandledrejection', (e) => toast(e.reason?.message || 'Đã xảy ra lỗi'));

// Runs an async click handler with the button disabled, showing errors as a toast.
const busyClick = (fn) => async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try { await fn(e); } catch (err) { toast(err.message); } finally { btn.disabled = false; }
};

const app = document.getElementById('app');

function panel(title, ...children) {
  document.body.classList.remove('on-board');
  board = null;
  app.replaceChildren(el('div', { class: 'panel' }, el('h1', {}, title), ...children));
}

// ---------- top bar ----------

function renderTopbar() {
  const box = document.getElementById('topbar-extra');
  if (STORAGE === 'local') {
    box.replaceChildren(el('span', { class: 'note' }, 'Chế độ demo: bảng chỉ được lưu trong trình duyệt này'));
  } else if (STORAGE === 'sheets' && gauth.getToken() && dataFile) {
    box.replaceChildren(
      el('a', {
        class: 'file-link', target: '_blank', rel: 'noopener noreferrer', title: 'Mở file dữ liệu trong Google Sheets',
        href: `https://docs.google.com/spreadsheets/d/${encodeURIComponent(dataFile.id)}/edit`,
      }, `📊 ${dataFile.title}`),
      el('button', { class: 'ghost small', onclick: copyInvite }, 'Mời người khác'),
      el('button', { class: 'ghost small', onclick: () => { if (confirm('Đổi sang file dữ liệu khác?')) { forgetDataFile(); route(); } } }, 'Đổi file'),
      el('button', { class: 'ghost small', onclick: () => { gauth.signOut(); route(); } }, 'Đăng xuất'),
    );
  } else {
    box.replaceChildren();
  }
}

async function copyInvite() {
  const link = `${location.origin}${location.pathname}?sheet=${encodeURIComponent(dataFile.id)}`;
  const note = 'Nhớ chia sẻ file Google Sheets (quyền Người chỉnh sửa) cho người được mời — bấm vào tên file ở góc trên để mở và chia sẻ.';
  try {
    await navigator.clipboard.writeText(link);
    toast(`Đã sao chép link mời. ${note}`, 'info', 9000);
  } catch {
    prompt(`Sao chép link mời này. ${note}`, link);
  }
}

function useDataFile(file) {
  dataFile = { id: file.id, title: file.title };
  try { localStorage.setItem(SHEET_KEY, JSON.stringify(dataFile)); } catch { /* ignore */ }
  sheetsStore.setSpreadsheet(dataFile.id);
  pendingSheet = null;
  clearInviteFromUrl();
  route();
}

// Drops ?sheet=… from the address bar once the invite has been handled.
function clearInviteFromUrl() {
  try {
    history.replaceState(null, '', location.pathname + '#/');
  } catch {
    location.hash = '#/';
  }
}

function forgetDataFile() {
  dataFile = null;
  try { localStorage.removeItem(SHEET_KEY); } catch { /* ignore */ }
  sheetsStore.setSpreadsheet(null);
}

// Picks an existing spreadsheet (optionally a specific one) and prepares it.
async function openDataFile(fileId = null) {
  const [doc] = await gauth.pick({ kind: 'sheet', fileId });
  if (!doc) return;
  const info = await sheetsStore.describe(doc.id);
  if (!info.isKanban && !confirm(`File "${info.title}" chưa phải file dữ liệu Kanban.\nThêm các trang boards, lists, cards, attachments vào file này?`)) return;
  await sheetsStore.ensureSchema(doc.id);
  useDataFile({ id: doc.id, title: info.title });
}

// ---------- Google screens (sheets mode) ----------

function renderSetupMissing() {
  panel('Chưa kết nối Google',
    el('p', {}, 'Trang web này được cấu hình để lưu dữ liệu vào Google Sheets nhưng thiếu mã Google Cloud (Client ID, API key, số dự án) trong config.js.'));
}

function renderSignIn() {
  gauth.ready().catch((e) => toast(e.message)); // preload so the popup opens right away
  panel('Đăng nhập',
    el('p', {}, 'Dữ liệu của app nằm trong một file Google Sheets mà cả nhóm dùng chung. Hãy đăng nhập bằng tài khoản Google để tiếp tục.'),
    el('p', { class: 'muted' }, 'App chỉ truy cập được file do app tạo ra hoặc file bạn tự chọn — không đọc được các file khác trong Google Drive của bạn.'),
    el('button', { class: 'primary big', onclick: busyClick(async () => { await gauth.signIn(); route(); }) }, 'Đăng nhập với Google'));
}

function renderChooseData() {
  const name = el('input', { maxlength: '100' });
  name.value = 'Dữ liệu Kanban';
  panel('Chọn file dữ liệu',
    el('p', {}, 'Mọi bảng, danh sách và thẻ được lưu trong một file Google Sheets. Ai được chia sẻ file đó (quyền Chỉnh sửa) sẽ cùng làm việc trên các bảng.'),
    el('div', { class: 'choice' },
      el('h2', {}, 'Lần đầu dùng?'),
      el('p', { class: 'muted' }, 'Tạo file mới trong Google Drive của bạn, sau đó mời đồng nghiệp.'),
      el('div', { class: 'row' }, name,
        el('button', {
          class: 'primary',
          onclick: busyClick(async () => {
            const file = await sheetsStore.createSpreadsheet(name.value.trim() || 'Dữ liệu Kanban');
            useDataFile(file);
            toast('Đã tạo file dữ liệu. Bấm "Mời người khác" ở góc trên để rủ đồng nghiệp.', 'info', 7000);
          }),
        }, 'Tạo file mới'))),
    el('div', { class: 'choice' },
      el('h2', {}, 'Nhóm đã có file?'),
      el('p', { class: 'muted' }, 'Chọn file dữ liệu mà người khác đã chia sẻ cho bạn (hoặc dùng link mời họ gửi).'),
      el('button', { onclick: busyClick(() => openDataFile()) }, 'Chọn từ Google Drive')));
}

function renderJoin(fileId) {
  panel('Bạn được mời vào một nhóm',
    el('p', {}, 'Ai đó đã mời bạn dùng chung bảng Kanban. Bấm nút dưới đây, rồi chọn file trong cửa sổ Google Drive để mở.'),
    el('p', { class: 'muted' }, 'Nếu không thấy file nào, hãy nhờ người mời chia sẻ file Google Sheets cho đúng email bạn vừa đăng nhập.'),
    el('div', { class: 'row' },
      el('button', { class: 'primary big', onclick: busyClick(() => openDataFile(fileId)) }, 'Mở file được chia sẻ'),
      el('button', {
        onclick: () => { pendingSheet = null; clearInviteFromUrl(); route(); },
      }, 'Bỏ qua')));
}

// ---------- routing ----------

async function route() {
  renderTopbar();
  if (STORAGE === 'sheets') {
    if (!gauth.configured) return renderSetupMissing();
    if (!gauth.getToken()) return renderSignIn();
    if (pendingSheet && pendingSheet !== dataFile?.id) return renderJoin(pendingSheet);
    if (!dataFile) return renderChooseData();
  }
  const m = location.hash.match(/^#\/board\/([A-Za-z0-9_-]+)/);
  try {
    if (m) await openBoard(m[1]);
    else await renderHome();
  } catch (e) {
    toast(e.message);
    if (m) location.hash = '#/';
    else if (STORAGE === 'sheets' && e.code !== 'auth') {
      panel('Không mở được file dữ liệu', el('p', {}, e.message),
        el('button', { onclick: () => { forgetDataFile(); route(); } }, 'Chọn file khác'));
    }
  }
}
window.addEventListener('hashchange', route);

// ---------- home: list of boards ----------

async function renderHome() {
  const boards = await api('GET', '/boards');
  document.body.classList.remove('on-board');
  board = null;

  const input = el('input', { placeholder: 'Tên bảng mới', maxlength: '200' });
  const form = el('form', {
    class: 'new-board',
    onsubmit: async (e) => {
      e.preventDefault();
      const title = input.value.trim();
      if (!title) return;
      const created = await api('POST', '/boards', { title });
      location.hash = `#/board/${created.id}`;
    },
  }, input, el('button', { type: 'submit', class: 'primary' }, 'Tạo bảng'));

  const grid = el('div', { class: 'board-grid' },
    ...boards.map((b) => el('a', { class: 'board-tile', href: `#/board/${b.id}` }, b.title)));

  app.replaceChildren(
    el('h1', { class: 'home-title' }, 'Các bảng của bạn'),
    form,
    boards.length ? grid : el('p', { class: 'empty' }, 'Chưa có bảng nào — hãy tạo bảng đầu tiên ở trên.'),
  );
  input.focus();
}

// ---------- board view ----------

let board = null;          // current board as returned by GET /boards/:id
let shownJson = '';        // the board data currently drawn, to skip needless redraws
let reopenAddCardFor = null; // keep the "add card" form open after adding, for fast entry
const listIdOf = new WeakMap(); // list <section> -> list id

async function openBoard(id) {
  const data = await api('GET', `/boards/${id}`);
  document.body.classList.add('on-board');
  board = data;
  drawBoard();
}

// Reloads the open board. `quiet` is the background check: it redraws only if
// something changed and the person isn't in the middle of typing or dragging.
async function refresh({ quiet = false } = {}) {
  if (!board) return;
  const id = board.id;
  const next = await api('GET', `/boards/${id}`);
  if (!board || board.id !== id) return; // navigated away meanwhile
  if (quiet && (JSON.stringify(next) === shownJson || drag || isBusy())) return;
  board = next;
  drawBoard();
}

function isBusy() {
  const a = document.activeElement;
  if (document.getElementById('card-dialog').open) return true;
  if (a && app.contains(a) && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA')) return true;
  return [...app.querySelectorAll('.add-card:not(.hidden) textarea, .add-list input')].some((i) => i.value.trim());
}

setInterval(() => {
  if (STORAGE === 'local' || !board || document.hidden || drag || isBusy()) return;
  refresh({ quiet: true }).catch(() => { /* try again next time */ });
}, POLL_MS);

const findCard = (id) => board?.lists.flatMap((l) => l.cards).find((c) => c.id === id);

function drawBoard() {
  shownJson = JSON.stringify(board);
  const title = el('h1', { class: 'board-title', title: 'Nhấn để đổi tên' }, board.title);
  title.addEventListener('click', () =>
    inlineEdit(title, board.title, (t) => api('PATCH', `/boards/${board.id}`, { title: t })));

  const del = el('button', {
    class: 'ghost',
    onclick: async () => {
      if (!confirm(`Xóa bảng "${board.title}" và toàn bộ nội dung trong đó?`)) return;
      await api('DELETE', `/boards/${board.id}`);
      board = null;
      location.hash = '#/';
    },
  }, 'Xóa bảng');

  const lists = el('div', { class: 'lists' }, ...board.lists.map(renderList), addListForm());

  app.replaceChildren(el('div', { class: 'board-header' }, title, del), lists);
}

function renderList(list) {
  const title = el('h2', { title: 'Nhấn để đổi tên' }, list.title);
  title.addEventListener('click', () =>
    inlineEdit(title, list.title, (t) => api('PATCH', `/lists/${list.id}`, { title: t })));

  const remove = el('button', {
    class: 'icon',
    title: 'Xóa danh sách',
    onclick: async () => {
      if (!confirm(`Xóa danh sách "${list.title}" cùng ${list.cards.length} thẻ trong đó?`)) return;
      await api('DELETE', `/lists/${list.id}`);
      await refresh();
    },
  }, '×');

  const header = el('div', { class: 'list-header' }, title, remove);
  const cards = el('div', { class: 'cards' }, ...list.cards.map((c) => renderCard(c, list)));
  const node = el('section', { class: 'list' }, header, cards, addCardForm(list));
  listIdOf.set(node, list.id);

  makeDraggable(header, node, 'list', list.id);

  return node;
}

function renderCard(card, list) {
  const node = el('div', { class: 'card' }, el('span', {}, card.title));
  const badges = [];
  if (card.description) badges.push(el('span', { title: 'Có mô tả' }, '≡'));
  if (card.attachments?.length) badges.push(el('span', { title: 'Tệp đính kèm' }, `📎 ${card.attachments.length}`));
  if (badges.length) node.append(el('span', { class: 'badge' }, ...badges));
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
    d.target = { listId: listIdOf.get(list), position: idx };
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
  const input = el('textarea', { placeholder: 'Nhập tiêu đề cho thẻ này…', rows: '2', maxlength: '200' });
  const opener = el('button', { type: 'button', class: 'add-open', onclick: () => toggle(true) }, '+ Thêm thẻ');
  const form = el('form', { class: 'add-card hidden' },
    input,
    el('div', { class: 'row' },
      el('button', { type: 'submit', class: 'primary' }, 'Thêm thẻ'),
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
  const input = el('input', { placeholder: 'Nhập tên danh sách…', maxlength: '200' });
  const form = el('form', {
    class: 'add-list',
    onsubmit: async (e) => {
      e.preventDefault();
      const title = input.value.trim();
      if (!title) return;
      await api('POST', `/boards/${board.id}/lists`, { title });
      await refresh();
    },
  }, input, el('button', { type: 'submit', class: 'primary' }, 'Thêm danh sách'));
  return form;
}

// ---------- card details dialog ----------

function openCardDialog(card, list) {
  const dlg = document.getElementById('card-dialog');
  const form = dlg.querySelector('form');
  const fields = form.elements; // not form.title: that's the form's own title attribute
  fields.title.value = card.title;
  fields.description.value = card.description;
  dlg.querySelector('.in-list').textContent = `Trong danh sách: ${list.title}`;
  dlg.returnValue = '';

  // Enter in a one-line field saves (by default it would press the first
  // button in the form, which is "Xóa thẻ").
  form.onkeydown = (e) => {
    if (e.key !== 'Enter' || e.target.tagName !== 'INPUT') return;
    e.preventDefault();
    if (e.target === fields.title) dlg.close('save');
  };

  setupAttachments(dlg, card.id);

  dlg.onclose = async () => {
    if (dlg.returnValue === 'picker') return; // hidden while the Drive picker is open
    if (dlg.returnValue === 'save') {
      const title = fields.title.value.trim();
      if (!title) return;
      await api('PATCH', `/cards/${card.id}`, { title, description: fields.description.value });
      await refresh();
    } else if (dlg.returnValue === 'delete') {
      if (!confirm('Xóa thẻ này?')) return;
      await api('DELETE', `/cards/${card.id}`);
      await refresh();
    } else {
      await refresh(); // attachments may have changed
    }
  };
  dlg.showModal();
  fields.title.focus();
}

// ---------- attachments ----------

function linkKind(url, mime = '') {
  let host = '';
  let path = '';
  try { ({ hostname: host, pathname: path } = new URL(url)); } catch { /* not a URL */ }
  const docs = host === 'docs.google.com';
  if (mime === 'application/vnd.google-apps.spreadsheet' || (docs && path.startsWith('/spreadsheets'))) return { icon: '📊', label: 'Google Sheets' };
  if (mime === 'application/vnd.google-apps.document' || (docs && path.startsWith('/document'))) return { icon: '📄', label: 'Google Docs' };
  if (mime === 'application/vnd.google-apps.presentation' || (docs && path.startsWith('/presentation'))) return { icon: '📽️', label: 'Google Slides' };
  if (mime === 'application/vnd.google-apps.form' || (docs && path.startsWith('/forms'))) return { icon: '📝', label: 'Google Forms' };
  if (mime === 'application/vnd.google-apps.folder' || (host === 'drive.google.com' && path.includes('/folders/'))) return { icon: '📁', label: 'Thư mục Drive' };
  if (host === 'drive.google.com' || mime) return { icon: '📎', label: 'Google Drive' };
  return { icon: '🔗', label: host || 'Link' };
}

// Only http(s) links are ever rendered, whatever is stored in the data file.
function safeHref(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

function setupAttachments(dlg, cardId) {
  const box = dlg.querySelector('.attachments');
  box.hidden = !CAN_ATTACH;
  if (!CAN_ATTACH) return;

  const linkForm = box.querySelector('.att-link-form');
  const [urlInput, nameInput] = linkForm.querySelectorAll('input');
  linkForm.hidden = true;
  urlInput.value = '';
  nameInput.value = '';

  const driveBtn = box.querySelector('.att-drive');
  driveBtn.hidden = STORAGE !== 'sheets';
  driveBtn.onclick = busyClick(async () => {
    // A modal dialog is drawn above everything on the page, including Google's
    // picker, so step aside while it's open. Typed text stays in the fields.
    dlg.close('picker');
    let docs;
    try {
      docs = await gauth.pick({ kind: 'any' });
    } finally {
      dlg.showModal();
      dlg.returnValue = '';
    }
    for (const d of docs) {
      await api('POST', `/cards/${cardId}/attachments`, { name: d.name, url: d.url, mime: d.mimeType });
    }
    if (docs.length) await reloadAttachments(box, cardId);
  });

  box.querySelector('.att-link').onclick = () => {
    linkForm.hidden = !linkForm.hidden;
    if (!linkForm.hidden) urlInput.focus();
  };
  const addLink = busyClick(async () => {
    if (!urlInput.value.trim()) return;
    await api('POST', `/cards/${cardId}/attachments`, { url: urlInput.value, name: nameInput.value });
    urlInput.value = '';
    nameInput.value = '';
    linkForm.hidden = true;
    await reloadAttachments(box, cardId);
  });
  linkForm.querySelector('button').onclick = addLink;
  linkForm.onkeydown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); linkForm.querySelector('button').click(); }
  };

  drawAttachments(box, cardId);
}

async function reloadAttachments(box, cardId) {
  board = await api('GET', `/boards/${board.id}`);
  drawAttachments(box, cardId);
}

function drawAttachments(box, cardId) {
  const items = findCard(cardId)?.attachments || [];
  const ul = box.querySelector('.att-list');
  ul.replaceChildren(...items.map((a) => {
    const kind = linkKind(a.url, a.mime);
    const href = safeHref(a.url);
    const text = a.name || kind.label;
    return el('li', {},
      el('span', { class: 'att-icon', title: kind.label }, kind.icon),
      href ? el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text) : el('span', {}, text),
      el('button', {
        type: 'button', class: 'icon', title: 'Gỡ tệp đính kèm',
        onclick: busyClick(async () => {
          await api('DELETE', `/attachments/${a.id}`);
          await reloadAttachments(box, cardId);
        }),
      }, '×'));
  }));
  if (!items.length) ul.append(el('li', { class: 'muted' }, 'Chưa có tệp đính kèm'));
}

// ---------- start ----------

route();
