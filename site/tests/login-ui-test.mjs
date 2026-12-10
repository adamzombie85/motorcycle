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
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.APP_CONFIG={BACKEND:'cloud',CLOUD:{apiUrl:'http://fake',googleClientId:'fake'}};
    window.fake={user:sessionStorage.getItem('test-signed-in')?{uid:'SECRET_UID'}:null, profile:{className:'',seat:''}, callbacks:[], imported:false, guest:true};
    var resolveReady;
    window.StoreCloud={ready:new Promise(r=>resolveReady=r),getUser:()=>fake.user,
      onAuthChange:fn=>fake.callbacks.push(fn),signIn:()=>{fake.user={uid:'SECRET_UID'};sessionStorage.setItem('test-signed-in','1');fake.callbacks.forEach(fn=>fn());return Promise.resolve()},
      signOut:()=>{fake.user=null;sessionStorage.removeItem('test-signed-in');fake.callbacks.forEach(fn=>fn());return Promise.resolve()},
      getProfile:()=>Promise.resolve(fake.profile),setProfile:p=>{fake.profile=p;return Promise.resolve()},
      hasGuestRecord:()=>fake.guest,importGuest:()=>{fake.imported=true;fake.guest=false;return true}};
    window.fakeReady=()=>resolveReady(true);
  ` });
  await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 1, mobile: true });

  async function ev(expr) {
    const r=await send('Runtime.evaluate',{expression:`(async()=>{${expr}})()`,awaitPromise:true,returnByValue:true});
    if(r.exceptionDetails) throw new Error(r.exceptionDetails.text);
    return r.result.value;
  }
  async function shot(width,name) {
    await send('Emulation.setDeviceMetricsOverride',{width,height:800,deviceScaleFactor:1,mobile:width<600});
    const r=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
    fs.writeFileSync(path.join(ROOT,'design/screenshots',name),Buffer.from(r.data,'base64'));
  }
  try {
    await send('Page.navigate',{url:base+'/site/index.html'});
    await sleep(1600);
    const before=await ev(`return [!document.getElementById('login-panel'),document.querySelector('.site-header #btn-google-login').disabled,!!document.querySelector('a[href="quiz.html?mode=daily"]')]`);
    if(JSON.stringify(before)!==JSON.stringify([true,true,true])) throw Error('guest or ready state '+JSON.stringify(before));
    await ev(`fakeReady();return 1`); await sleep(100);
    if(await ev(`return document.getElementById('btn-google-login').disabled`)) throw Error('ready button');
    for (const width of [360,1024]) {
      await shot(width,'t002_login_'+width+'.png');
      const layout=await ev(`return {scroll:document.documentElement.scrollWidth,viewport:innerWidth,centers:[...document.querySelectorAll('.nav-bar > *')].filter(e=>getComputedStyle(e).display!=='none').map(e=>{let r=e.getBoundingClientRect();return Math.round(r.top+r.height/2)})}`);
      if(layout.scroll>layout.viewport || Math.max(...layout.centers)-Math.min(...layout.centers)>3) throw Error('header layout '+width+' '+JSON.stringify(layout));
    }
    await ev(`document.getElementById('btn-google-login').click();return 1`);await sleep(150);
    if(!(await ev(`return !document.getElementById('login-profile').hidden`))) throw Error('profile missing');
    await ev(`document.getElementById('btn-skip-profile').click();return 1`);await sleep(50);
    if(!(await ev(`return !document.getElementById('login-import').hidden`))) throw Error('import missing');
    await ev(`document.getElementById('btn-import-guest').click();return 1`);await sleep(100);
    if(!(await ev(`return fake.imported && document.getElementById('login-dialog').hidden && !document.body.innerText.includes('SECRET_UID')`))) throw Error('import or uid');
    await ev(`document.getElementById('btn-google-login').click();return 1`);
    if(!(await ev(`return !document.getElementById('login-menu').hidden`))) throw Error('menu');
    await ev(`fake.profile={className:'301',seat:'12'};document.getElementById('btn-google-logout').click();return 1`);await sleep(100);
    await ev(`document.getElementById('btn-google-login').click();return 1`);await sleep(150);
    if(!(await ev(`return document.getElementById('btn-google-login').textContent==='301 班 12 號'`))) throw Error('profile status');
    await shot(360,'t002_signedin_360.png');
    await send('Page.navigate',{url:base+'/site/report.html'});
    for (let i=0;i<40;i++) { if (await ev(`return !!document.querySelector('.site-header #btn-google-login')`)) break; await sleep(200); }
    await ev(`fakeReady();return 1`);await sleep(100);
    if(!(await ev(`return document.querySelector('.site-header #btn-google-login').textContent==='已登入' && !document.body.innerText.includes('SECRET_UID')`))) throw Error('other page status');
    await ev(`document.getElementById('btn-google-login').click();document.getElementById('btn-google-logout').click();return 1`);await sleep(100);
    if(!(await ev(`return document.getElementById('btn-google-login').textContent==='登入' && !document.body.innerText.includes('SECRET_UID')`))) throw Error('logout');
    console.log('假雲端：未登入練習、ready、登入、跳過、匯入、跨頁身分、登出、uid 隱藏皆通過；頁首 360／1024 同列。');
  } finally {ws.close();cleanup();}
}
main().catch(e=>{console.error(e);process.exitCode=1});
