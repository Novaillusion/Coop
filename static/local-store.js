// In-browser stand-in for the Rust API, used when the site is hosted without a
// server (GitHub Pages). It implements the same routes and rules as
// src/handlers.rs and saves everything to localStorage.
const localStore = (() => {
  const KEY = 'rust-kanban';
  const MAX_TITLE = 200;
  const MAX_DESCRIPTION = 10000;

  let db;
  try { db = JSON.parse(localStorage.getItem(KEY)); } catch { db = null; }
  if (!db || !Array.isArray(db.boards)) db = { nextId: 1, boards: [], lists: [], cards: [] };
  if (!Array.isArray(db.attachments)) db.attachments = [];

  const save = () => {
    try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { /* storage full or blocked */ }
  };
  const newId = () => db.nextId++;
  const clone = (x) => (x == null ? null : JSON.parse(JSON.stringify(x)));
  const byPos = (a, b) => a.position - b.position || a.id - b.id;
  const nextPos = (items) => (items.length ? Math.max(...items.map((x) => x.position)) + 1 : 0);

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
  const find = (items, id) => {
    const x = items.find((o) => o.id === id);
    if (!x) throw new Error('Không tìm thấy');
    return x;
  };
  // Put `moved` at index `pos` among `items` and renumber positions 0..n.
  const reorder = (items, moved, pos) => {
    const rest = items.filter((x) => x !== moved).sort(byPos);
    const i = Math.max(0, Math.min(Number(pos) || 0, rest.length));
    rest.splice(i, 0, moved);
    rest.forEach((x, n) => (x.position = n));
  };

  const routes = [
    ['GET', /^\/boards$/, () => [...db.boards].sort((a, b) => a.id - b.id)],

    ['POST', /^\/boards$/, (_, body) => {
      const board = { id: newId(), title: cleanTitle(body.title), created_at: new Date().toISOString() };
      db.boards.push(board);
      ['Cần làm', 'Đang làm', 'Hoàn thành'].forEach((title, position) =>
        db.lists.push({ id: newId(), board_id: board.id, title, position }));
      return board;
    }],

    ['GET', /^\/boards\/(\d+)$/, ([id]) => {
      const board = find(db.boards, id);
      const lists = db.lists.filter((l) => l.board_id === id).sort(byPos).map((l) => ({
        ...l,
        cards: db.cards.filter((c) => c.list_id === l.id).sort(byPos).map((c) => ({
          ...c,
          attachments: db.attachments.filter((a) => a.card_id === c.id),
        })),
      }));
      return { ...board, lists };
    }],

    ['PATCH', /^\/boards\/(\d+)$/, ([id], body) => {
      const title = cleanTitle(body.title);
      const board = find(db.boards, id);
      board.title = title;
      return board;
    }],

    ['DELETE', /^\/boards\/(\d+)$/, ([id]) => {
      find(db.boards, id);
      const listIds = new Set(db.lists.filter((l) => l.board_id === id).map((l) => l.id));
      db.cards = db.cards.filter((c) => !listIds.has(c.list_id));
      db.lists = db.lists.filter((l) => l.board_id !== id);
      db.boards = db.boards.filter((b) => b.id !== id);
      return null;
    }],

    ['POST', /^\/boards\/(\d+)\/lists$/, ([boardId], body) => {
      const title = cleanTitle(body.title);
      find(db.boards, boardId);
      const list = {
        id: newId(), board_id: boardId, title,
        position: nextPos(db.lists.filter((l) => l.board_id === boardId)),
      };
      db.lists.push(list);
      return list;
    }],

    ['PATCH', /^\/lists\/(\d+)$/, ([id], body) => {
      const title = cleanTitle(body.title);
      const list = find(db.lists, id);
      list.title = title;
      return list;
    }],

    ['POST', /^\/lists\/(\d+)\/move$/, ([id], body) => {
      const list = find(db.lists, id);
      reorder(db.lists.filter((l) => l.board_id === list.board_id), list, body.position);
      return list;
    }],

    ['DELETE', /^\/lists\/(\d+)$/, ([id]) => {
      find(db.lists, id);
      db.cards = db.cards.filter((c) => c.list_id !== id);
      db.lists = db.lists.filter((l) => l.id !== id);
      return null;
    }],

    ['POST', /^\/lists\/(\d+)\/cards$/, ([listId], body) => {
      const title = cleanTitle(body.title);
      const description = cleanDescription(body.description);
      find(db.lists, listId);
      const card = {
        id: newId(), list_id: listId, title, description,
        position: nextPos(db.cards.filter((c) => c.list_id === listId)),
      };
      db.cards.push(card);
      return card;
    }],

    ['PATCH', /^\/cards\/(\d+)$/, ([id], body) => {
      const title = body.title !== undefined && body.title !== null ? cleanTitle(body.title) : undefined;
      const description = body.description !== undefined && body.description !== null
        ? cleanDescription(body.description) : undefined;
      const card = find(db.cards, id);
      if (title !== undefined) card.title = title;
      if (description !== undefined) card.description = description;
      return card;
    }],

    ['POST', /^\/cards\/(\d+)\/move$/, ([id], body) => {
      const card = find(db.cards, id);
      const src = find(db.lists, card.list_id);
      const dst = find(db.lists, Number(body.list_id));
      if (src.board_id !== dst.board_id) throw new Error('Chỉ có thể chuyển thẻ giữa các danh sách trong cùng một bảng');
      card.list_id = dst.id;
      reorder(db.cards.filter((c) => c.list_id === dst.id), card, body.position);
      if (src.id !== dst.id) {
        db.cards.filter((c) => c.list_id === src.id).sort(byPos).forEach((c, n) => (c.position = n));
      }
      return card;
    }],

    ['DELETE', /^\/cards\/(\d+)$/, ([id]) => {
      find(db.cards, id);
      db.cards = db.cards.filter((c) => c.id !== id);
      return null;
    }],

    ['POST', /^\/cards\/(\d+)\/attachments$/, ([cardId], body) => {
      const url = cleanUrl(body.url);
      find(db.cards, cardId);
      const att = {
        id: newId(), card_id: cardId, url,
        name: String(body.name ?? '').trim().slice(0, MAX_TITLE),
        mime: String(body.mime ?? '').slice(0, 200),
      };
      db.attachments.push(att);
      return att;
    }],

    ['DELETE', /^\/attachments\/(\d+)$/, ([id]) => {
      find(db.attachments, id);
      db.attachments = db.attachments.filter((a) => a.id !== id);
      return null;
    }],
  ];

  async function request(method, path, body = {}) {
    for (const [m, pattern, handler] of routes) {
      if (m !== method) continue;
      const match = path.match(pattern);
      if (!match) continue;
      const result = clone(handler(match.slice(1).map(Number), body || {}));
      const cardIds = new Set(db.cards.map((c) => c.id)); // drop attachments of deleted cards
      db.attachments = db.attachments.filter((a) => cardIds.has(a.card_id));
      save();
      return result;
    }
    throw new Error(`Không có đường dẫn cho ${method} ${path}`);
  }

  return { request };
})();
