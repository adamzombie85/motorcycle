/* 雲端同步＋權限測試：真的 api/worker.mjs ＋ 記憶體 SQLite ＋ 假的 Google 金鑰，不連網。
 * node site/tests/cloud-sync-test.mjs（需要 Node 24） */
import fs from 'fs';
import vm from 'vm';
import path from 'path';
import { fileURLToPath } from 'url';
import { DatabaseSync } from 'node:sqlite';
import worker from '../../api/worker.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const sql = new DatabaseSync(':memory:');
sql.exec(read('api/schema.sql'));
const D1 = { prepare: q => { let args = []; const st = {
  bind: (...a) => (args = a, st),
  run: async () => sql.prepare(q).run(...args),
  all: async () => ({ results: sql.prepare(q).all(...args) }),
  first: async col => { const r = sql.prepare(q).get(...args) || null; return col && r ? r[col] : r; }
}; return st; } };
const env = { DB: D1, GOOGLE_CLIENT_ID: 'test-client', SESSION_SECRET: 'test-secret' };

const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = Object.assign(await crypto.subtle.exportKey('jwk', pair.publicKey), { kid: 'k1' });
globalThis.fetch = async () => ({ json: async () => ({ keys: [jwk] }) });
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
async function idToken(sub, extra) {
  const body = b64({ alg: 'RS256', kid: 'k1' }) + '.' + b64(Object.assign({ sub, email: sub + '@example.com', email_verified: true, aud: 'test-client', iss: 'https://accounts.google.com', exp: Date.now() / 1000 + 600, nonce: 'n' }, extra));
  return body + '.' + Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, Buffer.from(body))).toString('base64url');
}
const call = (method, p, token, body) => worker.fetch(new Request('https://api.test' + p, { method, headers: token ? { Authorization: 'Bearer ' + token } : {}, body: body && JSON.stringify(body) }), env);

let offline = false;
// 開一台「裝置」：自己的 localStorage 和程式
async function device(store = {}, hash = '', session = {}) {
  const kv = o => ({ getItem: k => (k in o ? o[k] : null), setItem: (k, v) => { o[k] = String(v); }, removeItem: k => { delete o[k]; }, key: i => Object.keys(o)[i] || null, get length() { return Object.keys(o).length; } });
  const ctx = {
    localStorage: kv(store), sessionStorage: kv(session), navigator: { onLine: true }, console: { warn() {} }, setTimeout, clearTimeout, URLSearchParams, crypto,
    location: { hash, origin: 'https://site.test', pathname: '/site/index.html', search: '', assign(u) { ctx.went = u; } }, history: { replaceState() { ctx.location.hash = ''; } },
    fetch: async (u, o) => {
      if (u.startsWith('data') || !u.startsWith('https://api.test')) return { ok: true, json: async () => JSON.parse(read('data/questions.json')) };
      if (offline) throw new Error('offline');
      return worker.fetch(new Request(u, o), env);
    }
  };
  ctx.window = ctx;
  ctx.APP_CONFIG = { BACKEND: 'cloud', CLOUD: { apiUrl: 'https://api.test', googleClientId: 'test-client' } };
  vm.createContext(ctx);
  for (const f of ['data', 'store', 'stats', 'game', 'store-cloud']) vm.runInContext(read('site/js/' + f + '.js'), ctx);
  await ctx.StoreCloud.ready;
  await ctx.Data.load();
  ctx.store = store;
  ctx.at = (d, h = 12) => ctx.Store.setClock(() => { const t = new Date(d + 'T00:00:00'); t.setHours(h); return vm.runInContext('new Date(' + t.getTime() + ')', ctx); });
  return ctx;
}
async function login(sub, store = {}) {
  const session = { 'moto:cl-state': JSON.stringify({ state: 's', nonce: 'n' }) };
  return device(store, '#state=s&id_token=' + await idToken(sub), session);
}

let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; console.log('  ✓ ' + name); } catch (e) { fail++; console.log('  ✗ ' + name + '\n      ' + e.message); } }
const eq = (a, b, m = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(m + ' 期望 ' + JSON.stringify(b) + '，實際 ' + JSON.stringify(a)); };
const count = uid => sql.prepare('SELECT COUNT(*) AS n FROM records WHERE uid = ?').get(uid).n;

await t('憑證不對一律拒絕（別的網站、過期、nonce、未驗證信箱、竄改、沒登入）', async () => {
  for (const bad of [{ aud: 'other' }, { exp: 1 }, { nonce: 'x' }, { email_verified: false }, { iss: 'evil' }]) eq((await call('POST', '/auth', null, { idToken: await idToken('z', bad), nonce: 'n' })).status, 401, JSON.stringify(bad));
  const ok = await idToken('z'), forged = ok.split('.'); forged[1] = b64({ sub: 'victim' });
  eq((await call('POST', '/auth', null, { idToken: forged.join('.'), nonce: 'n' })).status, 401);
  eq((await call('GET', '/sync')).status, 401); eq((await call('GET', '/sync', 'a.b')).status, 401);
});
await t('登入跳轉帶 client_id 與首頁網址；state 不符不登入', async () => {
  const d = await device(); d.StoreCloud.signIn();
  const q = new URL(d.went).searchParams; eq(q.get('client_id'), 'test-client'); eq(q.get('redirect_uri'), 'https://site.test/site/index.html');
  const x = await device({}, '#state=wrong&id_token=' + await idToken('z'), { 'moto:cl-state': JSON.stringify({ state: 's', nonce: 'n' }) });
  eq([x.StoreCloud.getUser(), x.StoreCloud.lastError], [null, 'failed']);
});
let phone, tablet, q;
await t('手機練習 → 平板登入看得到', async () => {
  phone = await login('u1'); q = phone.Data.getQuestions();
  eq(phone.Store.getStudent(), 'u1'); eq(phone.location.hash, '');
  phone.at('2026-10-19'); phone.Store.recordAnswer(q[0].id, false); phone.at('2026-10-19', 13); phone.Store.recordAnswer(q[1].id, true); phone.Store.setDoc('avatar', 'rider-2');
  eq(await phone.StoreCloud.flushNow(), true);
  tablet = await login('u1');
  eq(tablet.Store.getAnswerLog().length, 2); eq(tablet.Store.getDoc('avatar', null), 'rider-2'); eq(tablet.Store.getMistakeIds(), [q[0].id]);
});
await t('舊裝置重開：已清掉的錯題不會跑回來', async () => {
  phone.at('2026-10-20'); phone.Store.recordAnswer(q[0].id, true); phone.at('2026-10-20', 13); phone.Store.recordAnswer(q[0].id, true); await phone.StoreCloud.flushNow();
  const again = await device(tablet.store);
  eq(again.Store.getStudent(), 'u1'); eq(again.Store.getMistakeIds(), []); await again.StoreCloud.flushNow();
  eq(JSON.parse(sql.prepare("SELECT json FROM docs WHERE uid='u1' AND name='mistakes'").get().json), {});
  eq(count('u1'), 4, '不重複');
});
await t('斷線先存本機，下次開啟補傳', async () => {
  offline = true; phone.at('2026-10-21'); phone.Store.recordAnswer(q[2].id, true); eq(await phone.StoreCloud.flushNow(), false); offline = false;
  const back = await device(phone.store); await back.StoreCloud.flushNow(); eq(count('u1'), 5);
});
await t('超過一批的紀錄分次上傳、分頁下載', async () => {
  const d = await login('big');
  for (let i = 0; i < 2100; i++) { d.at('2026-10-01'); const base = d.Store.now().getTime() + i; d.Store.setClock(() => vm.runInContext('new Date(' + base + ')', d)); d.Store.recordAnswer(q[i % 50].id, true); }
  await d.StoreCloud.flushNow(); eq(count('big'), 2100); eq((await login('big')).Store.getAnswerLog().length, 2100);
});
await t('不同帳號互相看不到；訪客紀錄匯入', async () => {
  const g = await device(); g.Store.setStudent('guest'); g.at('2026-10-05'); g.Store.recordAnswer(q[3].id, false);
  const d = await login('u2', g.store);
  eq(d.Store.getAnswerLog().length, 0); eq(d.StoreCloud.hasGuestRecord(), true); d.StoreCloud.importGuest(); await d.StoreCloud.flushNow(); eq(count('u2'), 1);
});
await t('班級座號只存短字串；登出後回到訪客', async () => {
  await phone.StoreCloud.setProfile({ className: 'x'.repeat(50), seat: '12' });
  eq(await phone.StoreCloud.getProfile(), { nickname: '', className: 'xxxxxxxxxx', seat: '12' });
  const tok = JSON.parse(phone.store['moto:cl-session']).token;
  eq((await call('PUT', '/profile', tok, { nickname: '  ' })).status, 400, '暱稱不可空白');
  eq((await call('PUT', '/profile', tok, { nickname: '一二三四五六七八九十十' })).status, 400, '超過 10 字');
  eq((await call('PUT', '/profile', tok, { nickname: '一二三四五六七八九十', className: '301' })).status, 200);
  eq(await phone.StoreCloud.getProfile(), { nickname: '一二三四五六七八九十', className: '301', seat: '' });
  eq((await call('PUT', '/profile', tok, { className: '302', seat: '5' })).status, 200, '舊畫面沒帶暱稱也可以存');
  eq((await phone.StoreCloud.getProfile()).nickname, '一二三四五六七八九十');
  await phone.StoreCloud.signOut(); eq(phone.Store.getStudent(), 'guest'); eq(phone.StoreCloud.getUser(), null);
});
console.log('\n通過 ' + pass + '，失敗 ' + fail);
process.exit(fail ? 1 : 0);
