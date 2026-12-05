// Google Sheets backend for multi-user use without a server.
//
// The whole workspace lives in ONE spreadsheet that the team shares through
// normal Google Drive sharing. Each tab is a table whose first row is a header:
//
//   boards:      id | title | created_at | deleted
//   lists:       id | board_id | title | position | deleted
//   cards:       id | list_id | title | description | position | deleted
//   attachments: id | card_id | name | url | mime | deleted
//
// Design choices that keep several people editing at once safe:
//   * Rows are only ever appended, never removed (deleting sets `deleted` = 1),
//     so a row number found in one read stays valid for later writes.
//   * Writes touch only the cells that change, never whole rows.
//   * Positions are fractional: moving a card rewrites one cell, not the list.
//
// It implements the same routes as the Rust server (src/handlers.rs), so app.js
// talks to it through the same api() function.
const sheetsStore = (() => {
  const API = 'https://sheets.googleapis.com/v4/spreadsheets';
  const TABS = {
    boards: ['id', 'title', 'created_at', 'deleted'],
    lists: ['id', 'board_id', 'title', 'position', 'deleted'],
    cards: ['id', 'list_id', 'title', 'description', 'position', 'deleted'],
    attachments: ['id', 'card_id', 'name', 'url', 'mime', 'deleted'],
  };
  const MAX_TITLE = 200;
  const MAX_DESCRIPTION = 10000;
  const GAP = 1024;

  let getToken = () => null;
  let spreadsheetId = null;
  let snap = null; // last read of all tabs
  let columns = {}; // tab -> field -> column index, from the header row

  // ---------- HTTP ----------

  class AuthError extends Error {
    constructor() {
      super('Phiên đăng nhập Google đã hết hạn. Vui lòng đăng nhập lại.');
      this.code = 'auth';
    }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function call(method, url, body, attempt = 0) {
    const token = getToken();
    if (!token) throw new AuthError();
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    // Rate limit or a temporary Google error: back off and retry.
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      await sleep(800 * 2 ** attempt + Math.random() * 400);
      return call(method, url, body, attempt + 1);
    }
    if (res.status === 401) throw new AuthError();
    if (!res.ok) {
      const detail = await res.json().catch(() => ({}));
      if (res.status === 403) throw new Error('Bạn không có quyền với file dữ liệu này. Hãy nhờ chủ file chia sẻ quyền Chỉnh sửa.');
      if (res.status === 404) throw new Error('Không tìm thấy file dữ liệu. Có thể file đã bị xóa.');
      throw new Error(detail.error?.message || `Lỗi Google Sheets (${res.status})`);
    }
    return res.json();
  }

  const base = () => {
    if (!spreadsheetId) throw new Error('Chưa chọn file dữ liệu');
    return `${API}/${encodeURIComponent(spreadsheetId)}`;
  };

  // ---------- reading ----------

  const isDeleted = (o) => o.deleted === 1 || o.deleted === true || o.deleted === '1' || o.deleted === 'TRUE';

  async function load() {
    const ranges = Object.keys(TABS).map((t) => `ranges=${encodeURIComponent(t)}`).join('&');
    const res = await call('GET', `${base()}/values:batchGet?${ranges}&valueRenderOption=UNFORMATTED_VALUE`);
    const next = {};
    const cols = {};
    Object.keys(TABS).forEach((tab, i) => {
      const rows = res.valueRanges?.[i]?.values || [];
      const header = (rows[0] || []).map((h) => String(h).trim());
      cols[tab] = {};
      for (const field of TABS[tab]) {
        const idx = header.indexOf(field);
        if (idx < 0) throw new Error(`File dữ liệu bị thiếu cột "${field}" trong trang "${tab}".`);
        cols[tab][field] = idx;
      }
      next[tab] = [];
      rows.slice(1).forEach((row, j) => {
        const o = { row: j + 2 };
        for (const field of TABS[tab]) o[field] = row[cols[tab][field]] ?? '';
        if (o.id === '') return;
        for (const k of ['id', 'board_id', 'list_id', 'card_id', 'title', 'description', 'name', 'url', 'mime']) {
          if (k in o) o[k] = String(o[k]);
        }
        if ('position' in o) o.position = Number(o.position) || 0;
        next[tab].push(o);
      });
    });
    snap = next;
    columns = cols;
    return snap;
  }

  // Only rows that are alive, whose parents are alive too.
  function live(s) {
    const boards = s.boards.filter((b) => !isDeleted(b));
    const boardIds = new Set(boards.map((b) => b.id));
    const lists = s.lists.filter((l) => !isDeleted(l) && boardIds.has(l.board_id));
    const listIds = new Set(lists.map((l) => l.id));
    const cards = s.cards.filter((c) => !isDeleted(c) && listIds.has(c.list_id));
    const cardIds = new Set(cards.map((c) => c.id));
    const attachments = s.attachments.filter((a) => !isDeleted(a) && cardIds.has(a.card_id));
    return { boards, lists, cards, attachments };
  }

  async function findLive(kind, id) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!snap || attempt === 1) await load();
      const x = live(snap)[kind].find((o) => o.id === id);
      if (x) return x;
    }
    throw new Error('Không tìm thấy (có thể người khác vừa xóa)');
  }

  // ---------- writing ----------

  const colLetter = (i) => {
    let s = '';
    for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    return s;
  };

  async function appendRows(tab, objects) {
    if (!columns[tab]) await load();
    const width = Math.max(...Object.values(columns[tab])) + 1;
    const values = objects.map((o) => {
      const row = new Array(width).fill('');
      for (const field of TABS[tab]) row[columns[tab][field]] = o[field] ?? '';
      return row;
    });
    await call(
      'POST',
      `${base()}/values/${encodeURIComponent(`${tab}!A1`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      { values },
    );
  }

  // updates: [{ tab, row, fields: { field: value } }]
  async function setCells(updates) {
    const data = [];
    for (const { tab, row, fields } of updates) {
      for (const [field, value] of Object.entries(fields)) {
        data.push({ range: `${tab}!${colLetter(columns[tab][field])}${row}`, values: [[value]] });
      }
    }
    await call('POST', `${base()}/values:batchUpdate`, { valueInputOption: 'RAW', data });
  }

  // ---------- helpers ----------

  const newId = (prefix) => {
    const bytes = crypto.getRandomValues(new Uint8Array(9));
    return prefix + [...bytes].map((b) => b.toString(36).padStart(2, '0')).join('').slice(0, 12);
  };
  const byPos = (a, b) => a.position - b.position || (a.id < b.id ? -1 : 1);

  const cleanTitle = (raw) => {
    const t = String(raw ?? '').trim();
    if (!t) throw new Error('Tiêu đề không được để trống');
    if ([...t].length > MAX_TITLE) throw new Error(`Tiêu đề tối đa ${MAX_TITLE} ký tự`);
    return t;
  };
  const cleanDescription = (raw) => {
    const d = String(raw ?? '');
    if ([...d].length > MAX_DESCRIPTION) throw new Error(`Mô tả tối đa ${MAX_DESCRIPTION} ký tự`);
    return d;
  };
  const cleanUrl = (raw) => {
    let u;
    try { u = new URL(String(raw ?? '').trim()); } catch { throw new Error('Link không hợp lệ'); }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Chỉ chấp nhận link http(s)');
    return u.href;
  };

  // Position for an item placed at `index` among `siblings` (sorted, without the item).
  function positionAt(siblings, index) {
    const i = Math.max(0, Math.min(Number(index) || 0, siblings.length));
    const prev = siblings[i - 1]?.position;
    const next = siblings[i]?.position;
    if (prev === undefined && next === undefined) return GAP;
    if (prev === undefined) return next - GAP;
    if (next === undefined) return prev + GAP;
    return (prev + next) / 2;
  }
  const endPosition = (items) => (items.length ? Math.max(...items.map((x) => x.position)) + GAP : GAP);

  const pub = (o, fields) => Object.fromEntries(fields.map((f) => [f, o[f]]));
  const pubBoard = (b) => pub(b, ['id', 'title', 'created_at']);
  const pubList = (l) => pub(l, ['id', 'board_id', 'title', 'position']);
  const pubCard = (c) => pub(c, ['id', 'list_id', 'title', 'description', 'position']);
  const pubAttachment = (a) => pub(a, ['id', 'card_id', 'name', 'url', 'mime']);

  // ---------- routes (same as the Rust API) ----------

  const ID = '([A-Za-z0-9_-]+)';
  const routes = [
    ['GET', `^/boards$`, async () => {
      const { boards } = live(await load());
      return boards.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))).map(pubBoard);
    }],

    ['POST', `^/boards$`, async (_, body) => {
      const title = cleanTitle(body.title);
      const board = { id: newId('b'), title, created_at: new Date().toISOString(), deleted: 0 };
      await appendRows('boards', [board]);
      await appendRows('lists', ['Cần làm', 'Đang làm', 'Hoàn thành'].map((t, i) => ({
        id: newId('l'), board_id: board.id, title: t, position: (i + 1) * GAP, deleted: 0,
      })));
      return pubBoard(board);
    }],

    ['GET', `^/boards/${ID}$`, async ([id]) => {
      const s = live(await load());
      const board = s.boards.find((b) => b.id === id);
      if (!board) throw new Error('Không tìm thấy bảng');
      const lists = s.lists.filter((l) => l.board_id === id).sort(byPos).map((l) => ({
        ...pubList(l),
        cards: s.cards.filter((c) => c.list_id === l.id).sort(byPos).map((c) => ({
          ...pubCard(c),
          attachments: s.attachments.filter((a) => a.card_id === c.id).map(pubAttachment),
        })),
      }));
      return { ...pubBoard(board), lists };
    }],

    ['PATCH', `^/boards/${ID}$`, async ([id], body) => {
      const title = cleanTitle(body.title);
      const board = await findLive('boards', id);
      await setCells([{ tab: 'boards', row: board.row, fields: { title } }]);
      return pubBoard({ ...board, title });
    }],

    ['DELETE', `^/boards/${ID}$`, async ([id]) => {
      const board = await findLive('boards', id);
      await setCells([{ tab: 'boards', row: board.row, fields: { deleted: 1 } }]);
      return null;
    }],

    ['POST', `^/boards/${ID}/lists$`, async ([boardId], body) => {
      const title = cleanTitle(body.title);
      await findLive('boards', boardId);
      const siblings = live(snap).lists.filter((l) => l.board_id === boardId);
      const list = { id: newId('l'), board_id: boardId, title, position: endPosition(siblings), deleted: 0 };
      await appendRows('lists', [list]);
      return pubList(list);
    }],

    ['PATCH', `^/lists/${ID}$`, async ([id], body) => {
      const title = cleanTitle(body.title);
      const list = await findLive('lists', id);
      await setCells([{ tab: 'lists', row: list.row, fields: { title } }]);
      return pubList({ ...list, title });
    }],

    ['POST', `^/lists/${ID}/move$`, async ([id], body) => {
      await load(); // fresh neighbours, in case others moved things
      const list = await findLive('lists', id);
      const siblings = live(snap).lists.filter((l) => l.board_id === list.board_id && l.id !== id).sort(byPos);
      const position = positionAt(siblings, body.position);
      await setCells([{ tab: 'lists', row: list.row, fields: { position } }]);
      return pubList({ ...list, position });
    }],

    ['DELETE', `^/lists/${ID}$`, async ([id]) => {
      const list = await findLive('lists', id);
      await setCells([{ tab: 'lists', row: list.row, fields: { deleted: 1 } }]);
      return null;
    }],

    ['POST', `^/lists/${ID}/cards$`, async ([listId], body) => {
      const title = cleanTitle(body.title);
      const description = cleanDescription(body.description);
      await findLive('lists', listId);
      const siblings = live(snap).cards.filter((c) => c.list_id === listId);
      const card = { id: newId('c'), list_id: listId, title, description, position: endPosition(siblings), deleted: 0 };
      await appendRows('cards', [card]);
      return pubCard(card);
    }],

    ['PATCH', `^/cards/${ID}$`, async ([id], body) => {
      const fields = {};
      if (body.title !== undefined && body.title !== null) fields.title = cleanTitle(body.title);
      if (body.description !== undefined && body.description !== null) fields.description = cleanDescription(body.description);
      const card = await findLive('cards', id);
      if (Object.keys(fields).length) await setCells([{ tab: 'cards', row: card.row, fields }]);
      return pubCard({ ...card, ...fields });
    }],

    ['POST', `^/cards/${ID}/move$`, async ([id], body) => {
      await load();
      const card = await findLive('cards', id);
      const s = live(snap);
      const src = s.lists.find((l) => l.id === card.list_id);
      const dst = s.lists.find((l) => l.id === String(body.list_id));
      if (!dst) throw new Error('Không tìm thấy danh sách đích (có thể người khác vừa xóa)');
      if (src.board_id !== dst.board_id) throw new Error('Chỉ có thể chuyển thẻ giữa các danh sách trong cùng một bảng');
      const siblings = s.cards.filter((c) => c.list_id === dst.id && c.id !== id).sort(byPos);
      const position = positionAt(siblings, body.position);
      await setCells([{ tab: 'cards', row: card.row, fields: { list_id: dst.id, position } }]);
      return pubCard({ ...card, list_id: dst.id, position });
    }],

    ['DELETE', `^/cards/${ID}$`, async ([id]) => {
      const card = await findLive('cards', id);
      await setCells([{ tab: 'cards', row: card.row, fields: { deleted: 1 } }]);
      return null;
    }],

    ['POST', `^/cards/${ID}/attachments$`, async ([cardId], body) => {
      const url = cleanUrl(body.url);
      const name = String(body.name ?? '').trim().slice(0, MAX_TITLE);
      await findLive('cards', cardId);
      const att = { id: newId('a'), card_id: cardId, name, url, mime: String(body.mime ?? '').slice(0, 200), deleted: 0 };
      await appendRows('attachments', [att]);
      return pubAttachment(att);
    }],

    ['DELETE', `^/attachments/${ID}$`, async ([id]) => {
      const att = await findLive('attachments', id);
      await setCells([{ tab: 'attachments', row: att.row, fields: { deleted: 1 } }]);
      return null;
    }],
  ].map(([m, re, fn]) => [m, new RegExp(re), fn]);

  async function request(method, path, body = {}) {
    for (const [m, re, fn] of routes) {
      if (m !== method) continue;
      const match = path.match(re);
      if (match) return fn(match.slice(1), body || {});
    }
    throw new Error(`Không có đường dẫn cho ${method} ${path}`);
  }

  // ---------- setting up the data file ----------

  // Adds any missing tabs and header columns, so older files keep working
  // after new columns are introduced. Returns the spreadsheet's title.
  async function ensureSchema(id) {
    const url = `${API}/${encodeURIComponent(id)}`;
    const meta = await call('GET', `${url}?fields=properties.title,sheets.properties.title`);
    const existing = new Set((meta.sheets || []).map((s) => s.properties.title));
    const missing = Object.keys(TABS).filter((t) => !existing.has(t));
    if (missing.length) {
      await call('POST', `${url}:batchUpdate`, {
        requests: missing.map((title) => ({ addSheet: { properties: { title, gridProperties: { frozenRowCount: 1 } } } })),
      });
    }
    const ranges = Object.keys(TABS).map((t) => `ranges=${encodeURIComponent(`${t}!1:1`)}`).join('&');
    const headers = await call('GET', `${url}/values:batchGet?${ranges}`);
    const data = [];
    Object.keys(TABS).forEach((tab, i) => {
      const header = (headers.valueRanges?.[i]?.values?.[0] || []).map((h) => String(h).trim());
      const add = TABS[tab].filter((f) => !header.includes(f));
      if (add.length) {
        data.push({ range: `${tab}!${colLetter(header.length)}1`, values: [add] });
      }
    });
    if (data.length) await call('POST', `${url}/values:batchUpdate`, { valueInputOption: 'RAW', data });
    return meta.properties?.title || 'Dữ liệu Kanban';
  }

  // Title of a spreadsheet and whether it already looks like a Kanban data file.
  async function describe(id) {
    const meta = await call('GET', `${API}/${encodeURIComponent(id)}?fields=properties.title,sheets.properties.title`);
    const tabs = new Set((meta.sheets || []).map((s) => s.properties.title));
    return { title: meta.properties?.title || 'Dữ liệu Kanban', isKanban: tabs.has('boards') };
  }

  async function createSpreadsheet(title) {
    const created = await call('POST', API, {
      properties: { title, locale: 'vi_VN' },
      sheets: Object.keys(TABS).map((t) => ({ properties: { title: t, gridProperties: { frozenRowCount: 1 } } })),
    });
    await ensureSchema(created.spreadsheetId);
    return { id: created.spreadsheetId, title: created.properties?.title || title };
  }

  return {
    request,
    ensureSchema,
    describe,
    createSpreadsheet,
    setTokenProvider(fn) { getToken = fn; },
    setSpreadsheet(id) { spreadsheetId = id; snap = null; columns = {}; },
    // exposed for tests
    _positionAt: positionAt,
  };
})();
