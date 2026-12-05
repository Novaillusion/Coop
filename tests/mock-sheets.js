// A small in-memory imitation of the Google Sheets REST API (only the calls
// sheets-store.js makes). Works in Node and in a browser.
//   installMockSheets(globalThis, { failEvery: 0 })  -> replaces fetch
function installMockSheets(g, opts = {}) {
  const realFetch = g.fetch?.bind(g);
  const files = {}; // id -> { title, tabs: { name: rows[][] } }
  let calls = 0;
  const stats = { requests: 0, rateLimited: 0 };

  const json = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    json: async () => JSON.parse(JSON.stringify(body)),
  });
  const colIndex = (letters) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  const trim = (rows) => {
    const out = rows.map((r) => {
      const c = [...r];
      while (c.length && (c[c.length - 1] === '' || c[c.length - 1] === undefined)) c.pop();
      return c.map((v) => (v === undefined ? '' : v));
    });
    while (out.length && out[out.length - 1].length === 0) out.pop();
    return out;
  };

  async function handle(url, init) {
    const u = new URL(url);
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    if (!init.headers?.Authorization?.startsWith('Bearer ')) return json(401, { error: { message: 'no auth' } });
    if (g.__mockToken && init.headers.Authorization !== `Bearer ${g.__mockToken}`) return json(401, { error: { message: 'bad token' } });

    const path = decodeURIComponent(u.pathname.replace(/^\/v4\/spreadsheets/, ''));
    if (path === '' && method === 'POST') {
      const id = 'sheet' + Math.random().toString(36).slice(2, 10);
      files[id] = { title: body.properties.title, tabs: {} };
      for (const s of body.sheets || []) files[id].tabs[s.properties.title] = [];
      return json(200, { spreadsheetId: id, properties: { title: body.properties.title } });
    }
    const m = path.match(/^\/([^/:]+)(.*)$/);
    const file = files[m[1]];
    if (!file) return json(404, { error: { message: 'Requested entity was not found.' } });
    const rest = m[2];

    if (rest === '' && method === 'GET') {
      return json(200, { properties: { title: file.title }, sheets: Object.keys(file.tabs).map((t) => ({ properties: { title: t } })) });
    }
    if (rest === ':batchUpdate') {
      for (const r of body.requests) if (r.addSheet) file.tabs[r.addSheet.properties.title] = [];
      return json(200, {});
    }
    if (rest === '/values:batchGet') {
      const valueRanges = u.searchParams.getAll('ranges').map((range) => {
        const [tab, a1] = range.split('!');
        const rows = file.tabs[tab];
        if (!rows) throw new Error(`unknown tab ${tab}`);
        const picked = a1 === '1:1' ? rows.slice(0, 1) : rows;
        const values = trim(picked);
        return values.length ? { range, values } : { range };
      });
      return json(200, { valueRanges });
    }
    const app = rest.match(/^\/values\/([^!]+)!A1:append$/);
    if (app && method === 'POST') {
      const rows = file.tabs[app[1]];
      const start = trim(rows).length + 1;
      rows.length = start - 1;
      rows.push(...body.values.map((r) => [...r]));
      return json(200, { updates: { updatedRange: `${app[1]}!A${start}` } });
    }
    if (rest === '/values:batchUpdate') {
      for (const d of body.data) {
        const [, tab, col, row] = d.range.match(/^([^!]+)!([A-Z]+)(\d+)$/);
        const rows = file.tabs[tab];
        d.values.forEach((vals, i) => {
          const r = Number(row) - 1 + i;
          while (rows.length <= r) rows.push([]);
          vals.forEach((v, j) => { rows[r][colIndex(col) + j] = v; });
        });
      }
      return json(200, {});
    }
    return json(400, { error: { message: `mock: unsupported ${method} ${path}` } });
  }

  g.fetch = async (url, init = {}) => {
    if (!String(url).startsWith('https://sheets.googleapis.com/')) return realFetch(url, init);
    stats.requests++;
    calls++;
    if (opts.failEvery && calls % opts.failEvery === 0) {
      stats.rateLimited++;
      return json(429, { error: { message: 'Quota exceeded' } });
    }
    return handle(String(url), init);
  };
  return { files, stats };
}
if (typeof module !== 'undefined') module.exports = { installMockSheets };
