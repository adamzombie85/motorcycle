// 41 Studio 各網站共用的訪客計數器。只存每個網站的累計數字，不記 IP、User-Agent 或任何個資。
// 新網站：在 SITES 加一行（代號: 允許的來源），再 `npx wrangler deploy`。
const SITES = {
  motorcycle: 'https://adamzombie85.github.io',
};

export class VisitCounter {
  constructor(ctx) {
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS visits (id INTEGER PRIMARY KEY CHECK (id = 1), total INTEGER NOT NULL)');
    this.sql.exec('INSERT OR IGNORE INTO visits (id, total) VALUES (1, 0)');
  }
  async fetch(request) {
    const query = request.method === 'POST'
      ? 'UPDATE visits SET total = total + 1 WHERE id = 1 RETURNING total'
      : 'SELECT total FROM visits WHERE id = 1';
    return Response.json({ total: Number(this.sql.exec(query).one().total) });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const site = url.searchParams.get('site');
    if (url.pathname !== '/visits' || !Object.hasOwn(SITES, site)) return new Response('Not found', { status: 404 });
    if (request.method !== 'GET' && request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
    // 只有網站本身的頁面可以加一
    if (request.method === 'POST' && request.headers.get('origin') !== SITES[site]) return new Response('Forbidden', { status: 403 });

    const res = await env.COUNTER.get(env.COUNTER.idFromName(site)).fetch(request);
    return new Response(res.body, {
      status: res.status,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': SITES[site], vary: 'origin' },
    });
  },
};
