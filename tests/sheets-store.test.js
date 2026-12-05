// Run: node tests/sheets-store.test.js
// Exercises static/sheets-store.js against the in-memory mock Sheets API,
// including two people editing the same file.
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const { installMockSheets } = require('./mock-sheets');

const src = fs.readFileSync(path.join(__dirname, '../static/sheets-store.js'), 'utf8');
const newStore = () => new Function(`${src}; return sheetsStore;`)();

(async () => {
  const mock = installMockSheets(globalThis, { failEvery: 9 }); // every 9th request is rate-limited
  const alice = newStore();
  const bob = newStore();
  alice.setTokenProvider(() => 'token-alice');
  bob.setTokenProvider(() => 'token-bob');

  // Alice creates the data file; Bob opens the same one.
  const file = await alice.createSpreadsheet('Dữ liệu nhóm');
  alice.setSpreadsheet(file.id);
  const info = await bob.describe(file.id);
  assert.equal(info.isKanban, true);
  assert.equal(info.title, 'Dữ liệu nhóm');
  bob.setSpreadsheet(file.id);

  const A = (m, p, b) => alice.request(m, p, b);
  const B = (m, p, b) => bob.request(m, p, b);

  const board = await A('POST', '/boards', { title: '  Dự án =SUM(1)  ' });
  assert.equal(board.title, 'Dự án =SUM(1)', 'trimmed, formula kept as text');
  let d = await B('GET', `/boards/${board.id}`);
  assert.deepEqual(d.lists.map((l) => l.title), ['Cần làm', 'Đang làm', 'Hoàn thành']);
  const [todo, doing, done] = d.lists.map((l) => l.id);

  // Both add cards to the same list at the same time.
  await Promise.all([
    A('POST', `/lists/${todo}/cards`, { title: 'A1' }),
    B('POST', `/lists/${todo}/cards`, { title: 'B1' }),
  ]);
  await A('POST', `/lists/${todo}/cards`, { title: 'A2' });
  d = await B('GET', `/boards/${board.id}`);
  const titles = (b, i) => b.lists[i].cards.map((c) => c.title);
  assert.deepEqual(new Set(titles(d, 0)), new Set(['A1', 'B1', 'A2']), 'no card lost');
  const card = (b, t) => b.lists.flatMap((l) => l.cards).find((c) => c.title === t);

  // Reorder within a list, then move across lists.
  await B('POST', `/cards/${card(d, 'A2').id}/move`, { list_id: todo, position: 0 });
  d = await A('GET', `/boards/${board.id}`);
  assert.equal(titles(d, 0)[0], 'A2');
  await A('POST', `/cards/${card(d, 'A1').id}/move`, { list_id: done, position: 0 });
  d = await B('GET', `/boards/${board.id}`);
  assert.deepEqual(titles(d, 2), ['A1']);
  assert.equal(titles(d, 0).length, 2);

  // Many moves into the same gap keep a stable order (fractional positions).
  for (let i = 0; i < 25; i++) {
    const cur = await A('GET', `/boards/${board.id}`);
    const c = cur.lists[0].cards;
    await A('POST', `/cards/${c[c.length - 1].id}/move`, { list_id: todo, position: 1 });
  }
  d = await A('GET', `/boards/${board.id}`);
  assert.equal(titles(d, 0).length, 2);

  // Edits touch single cells: Bob's title edit and Alice's description edit both survive.
  const b1 = card(d, 'B1');
  await Promise.all([
    B('PATCH', `/cards/${b1.id}`, { title: 'B1 sửa' }),
    A('PATCH', `/cards/${b1.id}`, { description: 'mô tả của Alice' }),
  ]);
  d = await B('GET', `/boards/${board.id}`);
  const edited = d.lists.flatMap((l) => l.cards).find((c) => c.id === b1.id);
  assert.equal(edited.title, 'B1 sửa');
  assert.equal(edited.description, 'mô tả của Alice');

  // Attachments.
  await A('POST', `/cards/${b1.id}/attachments`, {
    name: 'Kế hoạch', url: 'https://docs.google.com/spreadsheets/d/xyz/edit', mime: 'application/vnd.google-apps.spreadsheet',
  });
  await assert.rejects(A('POST', `/cards/${b1.id}/attachments`, { url: 'javascript:alert(1)' }), /http/);
  d = await B('GET', `/boards/${board.id}`);
  const att = d.lists.flatMap((l) => l.cards).find((c) => c.id === b1.id).attachments;
  assert.equal(att.length, 1);
  assert.equal(att[0].name, 'Kế hoạch');
  await B('DELETE', `/attachments/${att[0].id}`);
  d = await A('GET', `/boards/${board.id}`);
  assert.equal(d.lists.flatMap((l) => l.cards).find((c) => c.id === b1.id).attachments.length, 0);

  // Lists: add, rename, move, delete (cards go with it).
  const extra = await B('POST', `/boards/${board.id}/lists`, { title: 'Chờ duyệt' });
  await A('PATCH', `/lists/${extra.id}`, { title: 'Đang chờ' });
  await A('POST', `/lists/${extra.id}/move`, { position: 0 });
  d = await B('GET', `/boards/${board.id}`);
  assert.deepEqual(d.lists.map((l) => l.title), ['Đang chờ', 'Cần làm', 'Đang làm', 'Hoàn thành']);
  await B('DELETE', `/lists/${done}`);
  d = await A('GET', `/boards/${board.id}`);
  assert.equal(d.lists.length, 3);
  assert.ok(!card(d, 'A1'), 'cards of a deleted list are hidden');

  // Someone deletes a card while the other still sees it.
  const stale = card(d, 'A2');
  await B('DELETE', `/cards/${stale.id}`);
  await assert.rejects(A('POST', `/cards/${stale.id}/move`, { list_id: doing, position: 0 }), /Không tìm thấy/);

  // Validation and errors.
  await assert.rejects(A('POST', '/boards', { title: '   ' }), /không được để trống/);
  await assert.rejects(A('GET', '/boards/nope'), /Không tìm thấy/);
  const noAuth = newStore();
  noAuth.setSpreadsheet(file.id);
  await assert.rejects(noAuth.request('GET', '/boards'), (e) => e.code === 'auth');

  // Deleting a board hides it for everyone.
  await A('DELETE', `/boards/${board.id}`);
  assert.equal((await B('GET', '/boards')).length, 0);

  // Opening a file from an older version adds the missing tab/columns.
  delete mock.files[file.id].tabs.attachments;
  mock.files[file.id].tabs.cards[0] = ['id', 'list_id', 'title', 'position', 'deleted'];
  await bob.ensureSchema(file.id);
  assert.ok(mock.files[file.id].tabs.attachments);
  assert.deepEqual(mock.files[file.id].tabs.cards[0], ['id', 'list_id', 'title', 'position', 'deleted', 'description']);

  // Positions helper.
  const pos = alice._positionAt;
  assert.equal(pos([], 0), 1024);
  assert.equal(pos([{ position: 10 }], 0), 10 - 1024);
  assert.equal(pos([{ position: 10 }, { position: 20 }], 1), 15);
  assert.equal(pos([{ position: 10 }], 9), 10 + 1024);

  console.log(`sheets-store: all tests passed (${mock.stats.requests} requests, ${mock.stats.rateLimited} rate-limited and retried)`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
