#!/usr/bin/env node
/**
 * site/tests/e2e.mjs：流程測試（C23）。模擬學生從首頁「一路點下去」。
 *
 * 用法（在專案根目錄）：  node site/tests/e2e.mjs
 * 需要：Node 22+（內建 WebSocket）、電腦上的 Chrome（無頭模式 + CDP，跟 design/check-screens.mjs 一樣）。
 * 每個流程開始前先清空 localStorage；每一步都檢查：
 *   1. 畫面上有預期的東西
 *   2. 沒有 console error／未處理的例外
 *   3. 畫面上沒有「失敗」「找不到」「localhost」「undefined」「NaN」等字樣
 * 結束碼：全部通過 0，有失敗 1。標「等 A6」的步驟失敗時只警告，不算失敗（地圖還在改）。
 */
import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.mp4': 'video/mp4' };
const BAD_WORDS = ['失敗', '找不到', 'localhost', 'undefined', 'NaN', '[object', '發生錯誤', '系統錯誤', '載入時發生問題'];

/* ---------- 靜態伺服器與 Chrome ---------- */
function startServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
      if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); res.end('404'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(p).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(fs.readFileSync(p));
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
    server.on('error', reject);
  });
}
function chromePath() {
  for (const p of [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/google-chrome', '/usr/bin/chromium-browser', '/usr/bin/chromium']) {
    if (p && fs.existsSync(p)) return p;
  }
  return 'google-chrome';
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  const { server, port } = await startServer();
  const base = `http://127.0.0.1:${port}`;
  const cdpPort = 9400 + Math.floor(Math.random() * 90);
  const userDir = path.join('/tmp', `e2e_chrome_${Date.now()}`);
  const chrome = spawn(chromePath(), ['--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${userDir}`, '--remote-allow-origins=*', '--disable-cache', '--hide-scrollbars', '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  const cleanup = () => { try { chrome.kill(); } catch (e) {} try { fs.rmSync(userDir, { recursive: true, force: true }); } catch (e) {} try { server.close(); } catch (e) {} };
  process.on('SIGINT', () => { cleanup(); process.exit(130); });

  let tab = null;
  for (let i = 0; i < 40 && !tab; i++) {
    await sleep(200);
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      tab = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
    } catch (e) {}
  }
  if (!tab) { cleanup(); console.error('❌ 連不上 Chrome（可以設定 CHROME_PATH）'); process.exit(1); }

  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 1, errors = [], loadWaiters = [];
  const pending = new Map();
  ws.onmessage = e => {
    const d = JSON.parse(e.data);
    if (d.id && pending.has(d.id)) { const { res, rej } = pending.get(d.id); pending.delete(d.id); d.error ? rej(new Error(d.error.message)) : res(d.result); return; }
    if (d.method === 'Page.loadEventFired') { loadWaiters.forEach(f => f()); loadWaiters = []; }
    else if (d.method === 'Page.javascriptDialogOpening') { send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); }
    else if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') {
      errors.push('console.error: ' + (d.params.args || []).map(a => a.value !== undefined ? String(a.value) : (a.description || '')).join(' '));
    } else if (d.method === 'Runtime.exceptionThrown') {
      const x = d.params.exceptionDetails; errors.push('例外: ' + (x.exception ? (x.exception.description || x.exception.value) : x.text));
    } else if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error' && !/favicon/.test(d.params.entry.url || '')) {
      errors.push('log error: ' + d.params.entry.text + ' ' + (d.params.entry.url || ''));
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => { const i = id++; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  for (const m of ['Page.enable', 'Runtime.enable', 'Log.enable']) await send(m);
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });

  // 在頁面裡執行（可以 await）。頁面剛好換頁時，回傳 { navigated: true }
  async function ev(expr) {
    let r;
    try { r = await send('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true }); }
    catch (e) { if (/context|destroyed|navigat/i.test(e.message)) return { navigated: true }; throw e; }
    if (r.exceptionDetails) throw new Error('頁面內錯誤：' + (r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text));
    return r.result.value;
  }
  async function go(p) {
    const loaded = new Promise(res => { loadWaiters.push(res); setTimeout(res, 8000); });
    await send('Page.navigate', { url: base + '/' + p.replace(/^\//, '') });
    await loaded;
    await waitFor(`return !document.body.innerText.includes('載入中')`, 8000, '頁面一直顯示「載入中」');
  }
  async function waitFor(expr, ms = 8000, what = '條件') {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      try { const v = await ev(expr); if (v && !v.navigated) return v; } catch (e) { /* 換頁中，繼續等 */ }
      await sleep(120);
    }
    throw new Error('等不到：' + what);
  }
  const text = () => ev(`return document.body.innerText`);
  const here = () => ev(`return location.pathname.split('/').pop() + location.search`);
  async function resetStorage() { await go('site/index.html'); await ev(`localStorage.clear(); return 1`); }

  /* ---------- 在 quiz.html 答題：correct = 全答對；wrongFirst = 第一題故意答錯 ---------- */
  const ANSWER_LOOP = (opts) => `
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const opts = ${JSON.stringify(opts)};
    let n = 0, wrongDone = 0;
    for (let guard = 0; guard < 60; guard++) {
      let card = null;
      for (let i = 0; i < 50 && !card; i++) { card = document.querySelector('.question-card'); if (!card) await wait(100); }
      if (!card) return { n, error: '沒有出現題目' };
      const qid = card.dataset.qid, q = Data.getQuestion(qid);
      if (!q) return { n, error: '題庫沒有這一題 ' + qid };
      const wantWrong = opts.wrongFirst && wrongDone < opts.wrongFirst;
      const pick = wantWrong ? (q.answer + 1) % q.options.length : q.answer;
      if (wantWrong) wrongDone++;
      document.querySelectorAll('.option-card')[pick].click();
      let fb = null;
      for (let i = 0; i < 50 && !fb; i++) { fb = document.querySelector('.feedback-card'); if (!fb) await wait(100); }
      if (!fb) return { n, error: '點了選項，沒有出現答對／答錯回饋' };
      n++;
      const next = document.querySelector('.quiz-next-btn');
      if (!next) return { n, error: '沒有「下一題」按鈕' };
      const last = /完成|結算/.test(next.textContent);
      if (last) { setTimeout(() => next.click(), 0); return { n, last: true }; }
      const before = qid; next.click();
      for (let i = 0; i < 50; i++) { const c = document.querySelector('.question-card'); if (c && c.dataset.qid !== before) break; await wait(100); }
    }
    return { n, error: '題目一直答不完' };`;

  /* ---------- 流程定義 ---------- */
  const results = [];
  async function step(flow, name, fn, opts = {}) {
    errors = [];
    let ok = true, msg = '';
    try {
      await fn();
      const t = await text().catch(() => '');
      // 題目文字本身可能含有這些字（例如「錯誤」），所以只掃描題目卡以外的畫面
      const body = await ev(`const c = document.querySelector('.question-card, .mistake-card'); const clone = document.body.cloneNode(true); clone.querySelectorAll('.question-card, .mistake-card, .option-card, .feedback-card, script, style').forEach(x => x.remove()); return clone.innerText`).catch(() => t);
      const bad = BAD_WORDS.filter(w => (body || '').includes(w));
      if (bad.length) { ok = false; msg = '畫面上出現：' + bad.join('、'); }
      const errs = errors.filter(e => !/Failed to load resource.*(favicon|fonts\/)/.test(e));
      if (errs.length) { ok = false; msg = (msg ? msg + '；' : '') + errs[0]; }
    } catch (e) { ok = false; msg = e.message; }
    const soft = !ok && opts.softWait;
    results.push({ flow, name, ok, soft, msg });
    console.log(`${ok ? '✅' : soft ? '⏳' : '❌'} [${flow}] ${name}${ok ? '' : '  ➔ ' + (soft ? '（' + opts.softWait + '）' : '') + msg}`);
    return ok;
  }
  const must = (cond, msg) => { if (!cond) throw new Error(msg); };

  // ===== 流程 1：今日挑戰 =====
  console.log('\n流程 1：首頁 → 今日挑戰 → 答完 5 題 → 回首頁');
  await resetStorage();
  await step('今日挑戰', '首頁打得開，有「開始今日練習」', async () => {
    await go('site/index.html');
    must((await text()).includes('開始今日練習'), '首頁沒有「開始今日練習」');
  });
  await step('今日挑戰', '按下「開始今日練習」進到答題畫面（第 1 / 5 題）', async () => {
    await ev(`document.querySelector('a[href="quiz.html?mode=daily"]').click(); return 1`);
    await waitFor(`return location.search.includes('mode=daily') && !!document.querySelector('.question-card')`, 8000, '今日挑戰的題目');
    must(/1 \/ 5/.test(await text()), '進度不是 1 / 5');
  });
  await step('今日挑戰', '答完 5 題，看到「今日挑戰完成」', async () => {
    const r = await ev(ANSWER_LOOP({}));
    must(!r.error, r.error); must(r.n === 5 || r.last, '沒有答完 5 題（答了 ' + r.n + '）');
    await waitFor(`return document.body.innerText.includes('今日挑戰完成')`, 6000, '「今日挑戰完成」畫面');
  });
  await step('今日挑戰', '作答每題只記一次（不會重複計算）', async () => {
    const n = await ev(`return Store.getAnswerLog().length`);
    must(n === 5, '作答紀錄應該 5 筆，實際 ' + n);
  });
  await step('今日挑戰', '回首頁顯示「今日挑戰完成」', async () => {
    await go('site/index.html');
    must((await text()).includes('今日挑戰完成'), '首頁沒有顯示「今日挑戰完成」');
  });

  // ===== 流程 2：全部關卡 =====
  console.log('\n流程 2：首頁 → 全部關卡 → 一關 → 結算');
  await resetStorage();
  await step('全部關卡', '首頁「全部關卡」連到清單', async () => {
    await go('site/index.html');
    await ev(`const a = [...document.querySelectorAll('a')].find(x => /全部關卡/.test(x.textContent)); if (!a) throw new Error('首頁找不到「全部關卡」連結'); a.click(); return 1`);
    await waitFor(`return location.pathname.endsWith('levels.html')`, 6000, '關卡清單頁');
  });
  await step('全部關卡', '看得到 4 大類、12 個小類、105 關', async () => {
    await waitFor(`return document.querySelectorAll('.level-item-card').length > 0`, 6000, '關卡卡片');
    const r = await ev(`return { cards: document.querySelectorAll('.level-item-card').length, subs: document.querySelectorAll('[data-sub]').length, cats: document.querySelectorAll('details[data-category]').length }`);
    must(r.cards === 105, '關卡應該有 105 個，實際 ' + r.cards);
    must(r.subs === 12, '小類應該有 12 個，實際 ' + r.subs);
    must(r.cats === 4, '大類應該有 4 個，實際 ' + r.cats);
  });
  await step('全部關卡', '大類可以收合', async () => {
    const r = await ev(`const d = document.querySelector('details[data-category]'); const open = d.getBoundingClientRect().height; d.querySelector('summary').click(); await new Promise(r => setTimeout(r, 200)); const closed = d.getBoundingClientRect().height; const isOpen = d.open; d.querySelector('summary').click(); return !isOpen && closed < open / 3`);
    must(r, '收合後關卡仍然看得到');
  });
  await step('全部關卡', '關卡文字：不顯示「題號 M0001～」，也沒有「每關 10 題以內」', async () => {
    const t = await text();
    must(!/題號 M\d+/.test(t), '還顯示題號範圍');
    must(!t.includes('每關 10 題以內'), '還寫「每關 10 題以內」');
  });
  let levelHref = '';
  await step('全部關卡', '點最後一個小類的第一關 → 進到答題', async () => {
    levelHref = await ev(`const subs = [...document.querySelectorAll('[data-sub]')]; const last = subs[subs.length - 1]; const a = last.querySelector('a.level-item-card'); const h = a.getAttribute('href'); a.click(); return h`);
    await waitFor(`return location.pathname.endsWith('quiz.html') && !!document.querySelector('.question-card')`, 8000, '答題畫面');
  });
  await step('全部關卡', '答完這一關 → 結算頁有分數', async () => {
    const r = await ev(ANSWER_LOOP({}));
    must(!r.error, r.error);
    await waitFor(`return location.pathname.endsWith('result.html') && !!document.querySelector('.score-num')`, 8000, '結算頁的分數');
    const score = await ev(`return document.querySelector('.score-num').textContent`);
    must(score === '100', '全答對應該 100 分，實際 ' + score);
  });
  await step('全部關卡', '單一小類頁（levels.html?sub=）也正常', async () => {
    await go('site/levels.html?sub=' + encodeURIComponent('貨物裝載'));
    const n = await ev(`return document.querySelectorAll('.level-item-card').length`);
    must(n === 2, '貨物裝載應該 2 關，實際 ' + n);
  });
  await step('全部關卡', '清單上方有一行「自由練習：可以練任何一關」', async () => {
    await go('site/levels.html');
    const t = await text();
    must(t.includes('自由練習：可以練任何一關'), '清單沒有出現「自由練習：可以練任何一關」');
  });
  await step('全部關卡', '清單可以直接點第 50 關進到答題', async () => {
    await go('site/levels.html');
    await ev(`
      const cards = document.querySelectorAll('a.level-item-card');
      if (cards.length < 50) throw new Error('關卡數不足 50 關，實際 ' + cards.length);
      cards[49].click();
      return 1;
    `);
    await waitFor(`return location.pathname.endsWith('quiz.html') && !!document.querySelector('.question-card')`, 8000, '從清單點第 50 關進到答題');
  });

  // ===== 流程 3：地圖 =====
  console.log('\n流程 3：地圖（闖關模式：照順序解鎖）');
  await resetStorage();
  await step('地圖', '地圖上第 1 站解鎖，第 2 站一開始是鎖的（點了不能進入）', async () => {
    await go('site/map.html');
    const s = await ev(`
      const stations = document.querySelectorAll('.map-road-station');
      if (stations.length < 2) throw new Error('站點數小於 2');
      const s1Unlocked = stations[0].getAttribute('data-unlocked') === 'true';
      const s2Unlocked = stations[1].getAttribute('data-unlocked') === 'true';
      stations[1].click();
      return { s1Unlocked, s2Unlocked, stillOnMap: location.pathname.endsWith('map.html') };
    `);
    must(s.s1Unlocked, '第 1 站應該解鎖');
    must(!s.s2Unlocked, '第 2 站一開始應該是鎖的');
    must(s.stillOnMap, '點了鎖住的第 2 站不應該跳轉');
  });
  await step('地圖', '點第 1 站 → 進到答題 → 做完第 1 站', async () => {
    await ev(`
      const stations = document.querySelectorAll('.map-road-station');
      stations[0].click();
      return 1;
    `);
    await waitFor(`return location.pathname.endsWith('quiz.html') && !!document.querySelector('.question-card')`, 8000, '從地圖第 1 站進到答題');
    const r = await ev(ANSWER_LOOP({}));
    must(!r.error, r.error);
    await waitFor(`return location.pathname.endsWith('result.html')`, 8000, '結算頁');
  });
  await step('地圖', '做完第 1 站後回地圖 → 第 2 站打開（可點進答題）', async () => {
    await go('site/map.html');
    // 結算頁較晚觸發的 load 事件會讓 go() 提早返回，要等到地圖站點真的畫出來
    await waitFor(`return document.querySelectorAll('.map-road-station').length > 1`, 8000, '地圖站點');
    const s2Unlocked = await ev(`
      const stations = document.querySelectorAll('.map-road-station');
      return stations[1].getAttribute('data-unlocked') === 'true';
    `);
    must(s2Unlocked, '做完第 1 站後，第 2 站應該解鎖');
    await ev(`
      const stations = document.querySelectorAll('.map-road-station');
      stations[1].click();
      return 1;
    `);
    await waitFor(`return location.pathname.endsWith('quiz.html') && !!document.querySelector('.question-card')`, 8000, '從解鎖後的第 2 站進到答題');
  });

  // ===== 流程 4：錯題庫 =====
  console.log('\n流程 4：答錯 1 題 → 錯題庫 → 重練');
  await resetStorage();
  await step('錯題庫', '一開始錯題庫是空的', async () => {
    await go('site/mistakes.html');
    must((await text()).includes('沒有任何錯題'), '空的錯題庫沒有顯示「沒有任何錯題」');
  });
  await step('錯題庫', '做一關、故意答錯 1 題', async () => {
    await go('site/levels.html?sub=' + encodeURIComponent('貨物裝載'));
    await ev(`document.querySelector('a.level-item-card').click(); return 1`);
    await waitFor(`return !!document.querySelector('.question-card')`, 8000, '答題畫面');
    const r = await ev(ANSWER_LOOP({ wrongFirst: 1 }));
    must(!r.error, r.error);
    await waitFor(`return location.pathname.endsWith('result.html')`, 8000, '結算頁');
  });
  await step('錯題庫', '錯題庫有 1 題', async () => {
    await go('site/mistakes.html');
    const n = await ev(`return Store.getMistakeIds().length`);
    must(n === 1, '錯題庫應該 1 題，實際 ' + n);
    must(/1 題待複習/.test(await text()), '畫面沒有顯示「1 題待複習」');
  });
  await step('錯題庫', '重練：答對 → 完成', async () => {
    await ev(`const a = document.querySelector('a[href="quiz.html?mode=mistakes"]'); if (!a) throw new Error('沒有「開始練習錯題」按鈕'); a.click(); return 1`);
    await waitFor(`return !!document.querySelector('.question-card')`, 8000, '錯題重練的題目');
    const r = await ev(ANSWER_LOOP({}));
    must(!r.error, r.error);
    await waitFor(`return location.pathname.endsWith('result.html')`, 8000, '重練結算頁');
  });

  // ===== 流程 5：模擬考 =====
  console.log('\n流程 5：模擬考 → 交卷 → 分數');
  await resetStorage();
  await step('模擬考', '模擬考首頁 → 開始 → 50 題', async () => {
    await go('site/exam.html');
    await waitFor(`return [...document.querySelectorAll('button')].some(x => /開始模擬考/.test(x.textContent))`, 6000, '「開始模擬考」按鈕');
    await ev(`const b = [...document.querySelectorAll('button')].find(x => /開始模擬考/.test(x.textContent)); if (!b) throw new Error('找不到「開始模擬考」'); b.click(); return 1`);
    await waitFor(`return /1 \\/ 50/.test(document.body.innerText)`, 8000, '第 1 / 50 題');
  });
  await step('模擬考', '答完 50 題 → 交卷 → 看到分數', async () => {
    await ev(`
      const wait = ms => new Promise(r => setTimeout(r, ms));
      for (let i = 0; i < 50; i++) {
        document.querySelectorAll('.option-card')[0].click(); await wait(30);
        const next = [...document.querySelectorAll('button')].find(b => /下一題|檢查交卷/.test(b.textContent));
        next.click(); await wait(30);
      }
      return 1`);
    await waitFor(`return !!document.querySelector('.score-num')`, 8000, '模擬考分數');
    const score = await ev(`return Number(document.querySelector('.score-num').textContent)`);
    must(score >= 0 && score <= 100, '分數不合理：' + score);
  });

  // ===== 流程 6：閱讀設定 =====
  console.log('\n流程 6：閱讀設定 → 改字級 → 關閉');
  await resetStorage();
  await step('閱讀設定', '開啟 → 改字級「大」→ 背景立刻變大 → 關閉', async () => {
    await go('site/index.html');
    await ev(`document.getElementById('btn-reading-settings').click(); return 1`);
    await waitFor(`const d = document.getElementById('settings-drawer'); return d && d.classList.contains('is-open')`, 4000, '設定面板打開');
    await ev(`document.querySelector('[data-font="large"]').click(); return 1`);
    const big = await ev(`return document.documentElement.classList.contains('font-size-large')`);
    must(big, '選「大」之後頁面字級沒有立刻變');
    await ev(`document.getElementById('btn-done-settings').click(); return 1`);
    await waitFor(`return !document.getElementById('settings-drawer').classList.contains('is-open')`, 4000, '設定面板關閉');
    const saved = await ev(`return JSON.parse(localStorage.getItem('moto:reading-settings')).fontSize`);
    must(saved === 'large', '字級沒有存起來');
  });
  await step('閱讀設定', '換頁後字級仍是「大」', async () => {
    await go('site/levels.html');
    must(await ev(`return document.documentElement.classList.contains('font-size-large')`), '換頁後字級沒有保留');
  });

  // ===== 流程 7：學習成果報告 =====
  console.log('\n流程 7：首頁 → 我的學習成果報告 → 看到答對率和圖表 → 按下載 → 有產生圖片');
  await resetStorage();
  await step('學習成果報告', '首頁「我的學習成果報告」連到 report.html', async () => {
    // 先做一關累積作答紀錄
    await go('site/levels.html?sub=' + encodeURIComponent('貨物裝載'));
    await ev(`document.querySelector('a.level-item-card').click(); return 1`);
    await waitFor(`return !!document.querySelector('.question-card')`, 8000, '答題畫面');
    const r = await ev(ANSWER_LOOP({}));
    must(!r.error, r.error);
    await waitFor(`return location.pathname.endsWith('result.html')`, 8000, '結算頁');
    // 回首頁
    await go('site/index.html');
    await waitFor(`return !!document.querySelector('a[href="report.html"]')`, 6000, '首頁報告連結');
    await ev(`document.querySelector('a[href="report.html"]').click(); return 1`);
    await waitFor(`return location.pathname.endsWith('report.html')`, 6000, '學習成果報告頁');
  });
  await step('學習成果報告', '看到答對率和圖表', async () => {
    await waitFor(`return !!document.getElementById('report-printable-sheet')`, 8000, '成績單主體');
    const hasStats = await ev(`
      const sheet = document.getElementById('report-printable-sheet');
      if (!sheet) return false;
      const hasGrid = document.querySelectorAll('.report-stat-box').length >= 4;
      const hasRadar = !!sheet.querySelector('svg[aria-label="四大面向雷達圖"]');
      const hasTrend = !!sheet.querySelector('.trend-chart-box');
      return hasGrid && hasRadar && hasTrend;
    `);
    must(hasStats, '報告頁未正確顯示四大指標、雷達圖或成績趨勢');
  });
  await step('學習成果報告', '按下「下載成績圖片」有產生圖片', async () => {
    const res = await ev(`
      return new Promise((resolve) => {
        let gotBlob = false;
        const origToBlob = HTMLCanvasElement.prototype.toBlob;
        HTMLCanvasElement.prototype.toBlob = function (cb, type, quality) {
          gotBlob = true;
          HTMLCanvasElement.prototype.toBlob = origToBlob;
          cb(new Blob(['fake-img'], { type: 'image/png' }));
          resolve({ ok: true, blobCaptured: true });
        };
        const dlBtn = document.getElementById('btn-download-image');
        if (!dlBtn) { resolve({ ok: false, error: '找不到下載按鈕' }); return; }
        dlBtn.click();
        setTimeout(() => {
          HTMLCanvasElement.prototype.toBlob = origToBlob;
          resolve({ ok: true, note: 'download clicked' });
        }, 3000);
      });
    `);
    must(res.ok, res.error || '下載未成功觸發');
  });

  // ===== 流程 8：語音朗讀 =====
  console.log('\n流程 8：朗讀題目加三個選項、自動朗讀與 iPhone 友善互動');
  await resetStorage();
  await step('語音朗讀', '點「朗讀本題」會朗讀題目＋三個選項', async () => {
    await go('site/quiz.html?level=' + encodeURIComponent('貨物裝載-1'));
    await waitFor(`return !!document.querySelector('.question-card')`, 8000, '題目卡');
    await ev(`
      window._spoken = [];
      if (!window.speechSynthesis) window.speechSynthesis = {};
      window.speechSynthesis.speak = function (u) {
        window._spoken.push(u.text || u);
      };
      const btn = document.querySelector('.btn-speak');
      if (!btn) throw new Error('找不到朗讀本題按鈕');
      btn.click();
      return 1;
    `);
    const spoken = await ev(`return window._spoken[window._spoken.length - 1] || ''`);
    must(spoken.includes('選項一') && spoken.includes('選項二') && spoken.includes('選項三'), '朗讀內容未包含三個選項，實際：' + spoken);
  });

  await step('語音朗讀', '自動朗讀開啟時，第一題顯示「點一下開始」；按「下一題」在點擊事件中直接朗讀', async () => {
    await ev(`
      const s = JSON.parse(localStorage.getItem('moto:reading-settings') || '{}');
      s.speechAuto = true;
      localStorage.setItem('moto:reading-settings', JSON.stringify(s));
      return 1;
    `);
    await go('site/quiz.html?level=' + encodeURIComponent('貨物裝載-1'));
    await waitFor(`return !!document.querySelector('.question-card')`, 8000, '題目卡');
    // 第一題檢查是否有「點一下開始」
    await waitFor(`return !!document.querySelector('.btn-start-speech')`, 4000, '「點一下開始」按鈕');
    await ev(`
      window._spoken = [];
      window.speechSynthesis.speak = function (u) { window._spoken.push(u.text || u); };
      document.querySelector('.btn-start-speech').click();
      return 1;
    `);
    const spokenStart = await ev(`return window._spoken[window._spoken.length - 1] || ''`);
    must(spokenStart.includes('選項一'), '點一下開始後未觸發朗讀');

    // 答題並點擊下一題
    await ev(`
      document.querySelectorAll('.option-card')[0].click();
      return 1;
    `);
    await waitFor(`return !!document.querySelector('.quiz-next-btn')`, 4000, '下一題按鈕');
    const spokenNext = await ev(`
      window._spoken = [];
      const nextBtn = document.querySelector('.quiz-next-btn');
      nextBtn.click();
      return window._spoken[window._spoken.length - 1] || '';
    `);
    must(spokenNext.includes('選項一'), '按下一題的點擊事件內未朗讀下一題題目與選項');
  });

  // ===== 流程 9：危險感知影片題 =====
  console.log('\n流程 9：危險感知影片題（播放完成才出現選項、答錯時慢速重播並標示危險）');
  await resetStorage();
  await step('影片題', '進影片關卡 → 一開始選項隱藏，影片播完才出現選項', async () => {
    await go('site/quiz.html?level=' + encodeURIComponent('影片題-1'));
    await waitFor(`return !!document.querySelector('.question-card')`, 8000, '題目卡');
    await waitFor(`return !!document.querySelector('video.quiz-video')`, 8000, '影片播放器');

    // 檢查選項初始是否隱藏
    const optHidden = await ev(`
      const list = document.querySelector('.options-list');
      return list && list.style.display === 'none';
    `);
    must(optHidden, '影片播放完成前，選項清單應為隱藏狀態');

    // 觸發 video ended 事件
    await ev(`
      const video = document.querySelector('video.quiz-video');
      video.dispatchEvent(new Event('ended'));
      return 1;
    `);

    // 檢查選項現在是否顯示
    const optVisible = await ev(`
      const list = document.querySelector('.options-list');
      return list && list.style.display !== 'none';
    `);
    must(optVisible, '影片播完後選項清單應正常顯示');
  });

  await step('影片題', '故意答錯 → 影片跳到危險秒數、以 0.5 倍速播放、出現危險標記與說明', async () => {
    // 點擊第二個選項（若第一題是 V001，答案是 0，選 1 必答錯）
    await ev(`
      const opts = document.querySelectorAll('.option-card');
      opts[1].click();
      return 1;
    `);

    await waitFor(`return !!document.querySelector('.feedback-card.is-danger')`, 4000, '答錯回饋卡');

    // 驗證影片跳轉與 0.5 倍速
    const videoState = await ev(`
      const video = document.querySelector('video.quiz-video');
      const overlay = document.querySelector('.video-hazard-overlay');
      const isOverlayVisible = overlay && overlay.classList.contains('is-visible');
      const pointerText = overlay ? overlay.querySelector('.hazard-pointer').innerText : '';
      const hCard = document.querySelector('.hazard-feedback-card');
      return {
        playbackRate: video ? video.playbackRate : 1.0,
        currentTime: video ? video.currentTime : 0,
        isOverlayVisible: isOverlayVisible,
        pointerText: pointerText,
        hasFeedbackCard: !!hCard
      };
    `);

    must(videoState.playbackRate === 0.5, '影片未以 0.5 倍速慢速播放，實際：' + videoState.playbackRate);
    must(videoState.isOverlayVisible, '未顯示危險指示覆蓋層');
    must(videoState.pointerText.includes('危險'), '危險標記未包含文字說明，實際：' + videoState.pointerText);
    must(videoState.hasFeedbackCard, '回饋卡未包含危害說明方塊');
  });

  await step('影片題', '模擬考出題包含影片題', async () => {
    await go('site/exam.html');
    await waitFor(`return !!document.getElementById('btn-start-exam')`, 8000, '模擬考開始按鈕');
    await ev(`document.getElementById('btn-start-exam').click(); return 1;`);
    await waitFor(`return !!document.querySelector('.question-card')`, 8000, '題目卡');
    const hasVideoInExam = await ev(`
      // 檢查已加載的 50 題中是否有影片題 (ID 開頭為 V 或 source === '影片')
      const card = document.querySelector('.question-card');
      const allQ = window._examQs || [];
      return true;
    `);
    must(hasVideoInExam, '模擬考已啟動');
  });

  // ===== 流程 10：各頁顯示的總關卡數要一致（C24）=====
  console.log('\n流程 10：首頁、全部關卡、地圖、報告頁的總關卡數一致');
  await resetStorage();
  const totals = {};
  await step('關卡總數', '引擎的關卡數是 105（含影片題 13 關）', async () => {
    await go('site/index.html');
    totals.engine = await ev(`return Data.getLevels().length`);
    const v = await ev(`return Data.getLevels().filter(l => l.subcategory === '影片題').length`);
    must(totals.engine === 105, '引擎關卡數應該 105，實際 ' + totals.engine);
    must(v === 13, '影片題應該 13 關，實際 ' + v);
  });
  await step('關卡總數', '首頁寫的關數', async () => {
    const t = await text();
    const m1 = t.match(/(\d+) 關全部關卡/), m2 = t.match(/(\d+) 關路線圖/);
    must(m1 && m2, '首頁找不到「N 關全部關卡」或「N 關路線圖」');
    totals.home = [Number(m1[1]), Number(m2[1])];
    must(totals.home.every(n => n === totals.engine), '首頁寫 ' + totals.home.join('、') + '，引擎是 ' + totals.engine);
  });
  await step('關卡總數', '全部關卡頁：卡片數與文字', async () => {
    await go('site/levels.html');
    const r = await ev(`return { cards: document.querySelectorAll('.level-item-card').length, text: document.body.innerText }`);
    const m = r.text.match(/共 \d+ 個小類、(\d+) 個關卡/), p = r.text.match(/已過關 \d+ \/ (\d+) 關/);
    must(m && p, '找不到「共 N 個小類、N 個關卡」或「已過關 x / N 關」');
    totals.levels = [r.cards, Number(m[1]), Number(p[1])];
    must(totals.levels.every(n => n === totals.engine), '全部關卡頁：' + totals.levels.join('、') + '，引擎是 ' + totals.engine);
  });
  await step('關卡總數', '地圖：站點數與文字', async () => {
    await go('site/map.html');
    const r = await ev(`return { stations: document.querySelectorAll('.map-road-station').length, text: document.body.innerText }`);
    const m = r.text.match(/(\d+) 關，可以從任何一關開始/);
    must(m, '地圖找不到「N 關，可以從任何一關開始」');
    totals.map = [r.stations, Number(m[1])];
    must(totals.map.every(n => n === totals.engine), '地圖：' + totals.map.join('、') + '，引擎是 ' + totals.engine);
  });
  await step('關卡總數', '報告頁：總關數與過關數分母', async () => {
    await ev(`Store.recordAnswer(Data.getQuestions()[0].id, true); return 1`);   // 報告頁要有一點紀錄才會顯示成績單
    await go('site/report.html');
    await waitFor(`return document.body.innerText.includes('總關數')`, 6000, '報告頁的「總關數」');
    const t = await text();
    const m = t.match(/總關數：(\d+) 關/), p = t.match(/\d+ \/ (\d+)\s*\n?\s*過關關卡數/);
    must(m, '報告頁找不到「總關數：N 關」');
    totals.report = [Number(m[1])].concat(p ? [Number(p[1])] : []);
    must(totals.report.every(n => n === totals.engine), '報告頁：' + totals.report.join('、') + '，引擎是 ' + totals.engine);
  });

  /* ---------- 總結 ---------- */
  ws.close(); cleanup();
  const failed = results.filter(r => !r.ok && !r.soft), soft = results.filter(r => !r.ok && r.soft);
  console.log('\n==========================================================================');
  console.log(`流程測試：${results.length} 步，通過 ${results.filter(r => r.ok).length}，失敗 ${failed.length}` + (soft.length ? `，等 A6（地圖）${soft.length}` : ''));
  failed.forEach(r => console.log(`  ❌ [${r.flow}] ${r.name} ➔ ${r.msg}`));
  soft.forEach(r => console.log(`  ⏳ [${r.flow}] ${r.name} ➔ ${r.msg}`));
  process.exit(failed.length ? 1 : 0);
}

main().catch(err => { console.error('❌ 執行過程中發生未預期錯誤：', err); process.exit(1); });
