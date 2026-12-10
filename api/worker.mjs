/* 會員後端（Cloudflare Worker + D1）。
 * 權限原則：uid 一律從簽章過的登入憑證取得，請求內容裡不收 uid，所以學生只碰得到自己的資料。
 * 設定：GOOGLE_CLIENT_ID（wrangler.jsonc vars）、SESSION_SECRET（wrangler secret）、DB（D1）。
 *   POST /auth {idToken, nonce}   GET /sync?since=n   POST /sync {answers, attempts, docs, summary}
 *   GET /profile   PUT /profile {className, seat}
 */
const SESSION_DAYS = 30, PAGE = 2000, MAX_BODY = 1500000, MAX_ITEMS = 500, MAX_RECORDS = 30000;
const ORIGINS = [/^https:\/\/adamzombie85\.github\.io$/, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/];
const enc = new TextEncoder();
let jwks = null, jwksAt = 0;

const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const jsonPart = s => JSON.parse(new TextDecoder().decode(unb64u(s)));
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

async function verifyGoogle(idToken, nonce, env) {
  const [h, p, s] = String(idToken || '').split('.');
  const head = jsonPart(h), body = jsonPart(p);
  if (!jwks || Date.now() - jwksAt > 3600000 || !jwks.some(k => k.kid === head.kid)) {
    jwks = (await (await fetch('https://www.googleapis.com/oauth2/v3/certs')).json()).keys; jwksAt = Date.now();
  }
  const jwk = jwks.find(k => k.kid === head.kid);
  if (head.alg !== 'RS256' || !jwk) throw new HttpError(401, 'bad token');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, unb64u(s), enc.encode(h + '.' + p));
  if (!ok || !env.GOOGLE_CLIENT_ID || body.aud !== env.GOOGLE_CLIENT_ID
    || !['accounts.google.com', 'https://accounts.google.com'].includes(body.iss)
    || !(body.exp * 1000 > Date.now()) || !body.sub || !body.email || body.email_verified !== true
    || !nonce || body.nonce !== nonce) throw new HttpError(401, 'bad token');
  return body;
}

const hmacKey = env => {
  if (!env.SESSION_SECRET) throw new HttpError(500, 'not configured');
  return crypto.subtle.importKey('raw', enc.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
};
async function makeSession(uid, env) {
  const p = b64u(enc.encode(JSON.stringify({ uid, exp: Date.now() + SESSION_DAYS * 86400000 })));
  return p + '.' + b64u(await crypto.subtle.sign('HMAC', await hmacKey(env), enc.encode(p)));
}
async function readSession(req, env) {
  const [p, s] = (req.headers.get('Authorization') || '').replace(/^Bearer /, '').split('.');
  let data = null;
  try { if (await crypto.subtle.verify('HMAC', await hmacKey(env), unb64u(s), enc.encode(p))) data = jsonPart(p); }
  catch (e) { if (e.status) throw e; }
  if (!data || !(data.exp > Date.now())) throw new HttpError(401, 'login required');
  return data.uid;
}

async function readBody(req) {
  const text = await req.text();
  if (text.length > MAX_BODY) throw new HttpError(413, 'too large');
  try { return JSON.parse(text) || {}; } catch (e) { throw new HttpError(400, 'bad json'); }
}

async function route(req, env) {
  const url = new URL(req.url), db = env.DB, at = req.method + ' ' + url.pathname;
  if (at === 'POST /auth') {
    const b = await readBody(req);
    let g;
    try { g = await verifyGoogle(b.idToken, b.nonce, env); } catch (e) { throw e.status ? e : new HttpError(401, 'bad token'); }
    const now = Date.now();
    await db.prepare('INSERT INTO users (uid, email, created_at, last_seen) VALUES (?1, ?2, ?3, ?3) ON CONFLICT(uid) DO UPDATE SET email = ?2, last_seen = ?3')
      .bind(g.sub, g.email, now).run();
    return { token: await makeSession(g.sub, env), user: { uid: g.sub, email: g.email } };
  }
  const uid = await readSession(req, env);
  if (at === 'GET /sync') {
    const since = Number(url.searchParams.get('since')) || 0;
    const rows = (await db.prepare('SELECT id, kind, json FROM records WHERE uid = ?1 AND id > ?2 ORDER BY id LIMIT ?3').bind(uid, since, PAGE).all()).results;
    const docs = (await db.prepare('SELECT name, json FROM docs WHERE uid = ?1').bind(uid).all()).results;
    const pick = kind => rows.filter(r => r.kind === kind).map(r => JSON.parse(r.json));
    return {
      answers: pick('answers'), attempts: pick('attempts'),
      docs: Object.fromEntries(docs.map(d => [d.name, JSON.parse(d.json)])),
      cursor: rows.length ? rows[rows.length - 1].id : since, more: rows.length === PAGE
    };
  }
  if (at === 'POST /sync') {
    const b = await readBody(req);
    for (const [kind, keyOf] of [['answers', r => r.qid + '@' + r.ts], ['attempts', a => a.levelId + '@' + a.date]]) {
      const list = Array.isArray(b[kind]) ? b[kind] : [];
      if (!list.length) continue;
      if (list.length > MAX_ITEMS || list.some(r => !r || typeof r !== 'object')) throw new HttpError(413, 'too many');
      const n = await db.prepare('SELECT COUNT(*) AS n FROM records WHERE uid = ?1').bind(uid).first('n');
      if (n + list.length > MAX_RECORDS) throw new HttpError(413, 'full');
      // 一次一個 SQL（免費方案每次請求的查詢數有限）
      await db.prepare("INSERT OR IGNORE INTO records (uid, kind, k, json) SELECT ?1, ?2, json_extract(value, '$.k'), json_extract(value, '$.j') FROM json_each(?3)")
        .bind(uid, kind, JSON.stringify(list.map(r => ({ k: keyOf(r), j: JSON.stringify(r) })))).run();
    }
    const docs = Object.entries(b.docs || {}).filter(([n]) => /^(mistakes|srs|doc:[\w-]{1,40})$/.test(n));
    if (docs.length > 50) throw new HttpError(413, 'too many');
    if (docs.length) {
      await db.prepare("INSERT INTO docs (uid, name, json) SELECT ?1, json_extract(value, '$.n'), json_extract(value, '$.j') FROM json_each(?2) WHERE true ON CONFLICT(uid, name) DO UPDATE SET json = excluded.json")
        .bind(uid, JSON.stringify(docs.map(([n, v]) => ({ n, j: JSON.stringify(v) })))).run();
    }
    await db.prepare('UPDATE users SET summary = COALESCE(?2, summary), last_seen = ?3 WHERE uid = ?1')
      .bind(uid, b.summary ? JSON.stringify(b.summary) : null, Date.now()).run();
    return { ok: true };
  }
  if (at === 'GET /profile') {
    const u = await db.prepare('SELECT nickname, class_name, seat FROM users WHERE uid = ?1').bind(uid).first();
    return { nickname: u ? u.nickname : '', className: u ? u.class_name : '', seat: u ? u.seat : '' };
  }
  if (at === 'PUT /profile') {
    // 字數以「字」計（一個中文字算 1），暱稱最多 10 字；有帶 nickname 就不可以是空的
    const b = await readBody(req), cut = v => Array.from(String(v || '').trim()).slice(0, 10).join('');
    let nick = null;
    if (b.nickname !== undefined) {
      if (Array.from(String(b.nickname).trim()).length > 10) throw new HttpError(400, 'nickname too long');
      nick = cut(b.nickname);
      if (!nick) throw new HttpError(400, 'nickname required');
    }
    await db.prepare('UPDATE users SET nickname = COALESCE(?2, nickname), class_name = ?3, seat = ?4 WHERE uid = ?1').bind(uid, nick, cut(b.className), cut(b.seat)).run();
    return { ok: true };
  }
  throw new HttpError(404, 'not found');
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Origin' };
    if (ORIGINS.some(re => re.test(origin))) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
      headers['Access-Control-Allow-Methods'] = 'GET, POST, PUT';
    }
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    try { return new Response(JSON.stringify(await route(req, env)), { headers }); }
    catch (e) {
      if (!e.status) console.error(e.message);
      return new Response(JSON.stringify({ error: e.status ? e.message : 'server error' }), { status: e.status || 500, headers });
    }
  }
};
