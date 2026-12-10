/* 雲端儲存後端（config.js 的 BACKEND = 'cloud' 時才會載入；伺服器在 api/worker.mjs）。
 *
 * 本機（localStorage）永遠先寫、先讀，這個檔案只負責「把變更補傳到雲端」和「把雲端紀錄併回本機」，
 * 所以斷線時照常使用。登入用 Google：整頁跳到 Google，再帶著憑證回首頁（不需要彈出視窗）。
 *
 * 公開 API：window.StoreCloud
 *   signIn() / signOut() / onAuthChange(fn) / getUser() / ready（Promise）/ lastError（'cancelled' | 'failed' | null）
 *   getProfile() / setProfile({ nickname, className, seat })   暱稱（必填，10 字內）、班級座號（選填）
 *   hasGuestRecord() / importGuest()                   把這台裝置的「訪客」紀錄併進帳號
 *   flushNow() / pendingCount()
 */
(function () {
  'use strict';
  var CFG = (window.APP_CONFIG || {}).CLOUD || {};
  var PREFIX = 'moto:';
  var SESSION = PREFIX + 'cl-session';
  var STATE = PREFIX + 'cl-state';
  var FLUSH_DELAY = 2000, NET_TIMEOUT = 15000, BATCH = 400;

  var session = null, user = null, dirty = {}, timer = null, flushing = false, pulled = false, done = false, authCbs = [];
  var readyResolve, ready = new Promise(function (r) { readyResolve = r; });

  function lsGet(k, d) { try { var r = localStorage.getItem(k); return r === null ? d : JSON.parse(r); } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function dirtyKey() { return PREFIX + 'cl-dirty:' + user.uid; }
  function syncedKey(kind) { return PREFIX + 'cl-synced:' + user.uid + ':' + kind; }
  function cursorKey() { return PREFIX + 'cl-cursor:' + user.uid; }
  function saveDirty() { lsSet(dirtyKey(), Object.keys(dirty)); }
  function fire() { authCbs.forEach(function (f) { try { f(user); } catch (e) {} }); }
  function warn(msg, e) { if (typeof console !== 'undefined') console.warn(msg, e && e.message); }

  function request(method, path, body) {
    var headers = { 'Content-Type': 'application/json' };
    if (session) headers.Authorization = 'Bearer ' + session.token;
    var call = fetch(CFG.apiUrl + path, { method: method, headers: headers, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) {
        if (r.status === 401 && session) endSession();
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      });
    var t;
    return Promise.race([call, new Promise(function (_, rej) { t = setTimeout(function () { rej(new Error('timeout')); }, NET_TIMEOUT); })])
      .finally(function () { clearTimeout(t); });
  }

  var backend = {
    name: 'cloud',
    onWrite: function (student, name) {
      if (!user || student !== user.uid || name === 'answers_v2') return;
      dirty[name] = true;
      saveDirty();
      schedule();
    },
    onReset: function (student) {
      // 「重設我的紀錄」只清本機；雲端紀錄不動
      if (user && student === user.uid) { dirty = {}; saveDirty(); lsSet(cursorKey(), 0); }
    }
  };

  function schedule() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(function () { timer = null; flush(); }, FLUSH_DELAY);
  }
  function online() { return typeof navigator === 'undefined' || navigator.onLine !== false; }

  /* ---------- 補傳 ---------- */
  // 作答／練習紀錄只傳上次之後新增的，分批；伺服器會略過重複的
  function pushList(kind) {
    var list = kind === 'answers' ? Store.getAnswerLog() : Store.getAttempts();
    var tsOf = kind === 'answers' ? function (r) { return r.ts; } : function (a) { return Date.parse(a.date) || 0; };
    var since = lsGet(syncedKey(kind), 0);
    var fresh = list.filter(function (r) { return tsOf(r) > since; }).sort(function (a, b) { return tsOf(a) - tsOf(b); });
    function next(i) {
      if (i >= fresh.length) return Promise.resolve();
      var part = fresh.slice(i, i + BATCH), body = {};
      body[kind] = part;
      return request('POST', '/sync', body).then(function () { lsSet(syncedKey(kind), tsOf(part[part.length - 1])); return next(i + BATCH); });
    }
    return next(0);
  }

  function flush() {
    if (!user || !pulled || flushing || !online() || !Object.keys(dirty).length) return Promise.resolve(false);
    flushing = true;
    var names = Object.keys(dirty), docs = {}, uid = user.uid;
    // 先清掉標記：傳送途中的新作答會重新標記，下一輪再傳
    names.forEach(function (n) {
      delete dirty[n];
      if (n !== 'answers' && n !== 'attempts') docs[n] = lsGet(PREFIX + 'u:' + uid + ':' + n, null);
    });
    return pushList('answers').then(function () { return pushList('attempts'); })
      .then(function () { return request('POST', '/sync', { docs: docs, summary: buildSummary() }); })
      .then(function () { flushing = false; saveDirty(); if (Object.keys(dirty).length) schedule(); return true; })
      .catch(function (e) {
        flushing = false;
        if (user && user.uid === uid) { names.forEach(function (n) { dirty[n] = true; }); saveDirty(); }
        warn('補傳失敗，稍後再試', e);
        return false;
      });
  }

  // 摘要：管理者頁讀這一份就夠（不用讀每一筆作答）
  function buildSummary() {
    var log = Store.getAnswerLog(), latest = Stats.latestByQuestion(), att = Store.getAttempts();
    var answered = Object.keys(latest), correct = answered.filter(function (q) { return latest[q]; }).length;
    function arr(map) { return Object.keys(map).map(function (k) { return { name: k, answered: map[k].answered, correct: map[k].correct, rate: map[k].rate }; }); }
    var levels = typeof Data !== 'undefined' && Data.getLevels ? Data.getLevels() : [];
    var passed = levels.filter(function (l) { return Stats.levelPassed(l.id); }).length;
    var streak = typeof Game !== 'undefined' && Game.getStreak ? Game.getStreak() : { current: 0, best: 0 };
    return {
      answersTotal: log.length, questionsAnswered: answered.length, questionsCorrect: correct,
      accuracy: answered.length ? Math.round(correct / answered.length * 100) : 0,
      levelsPassed: passed, levelsTotal: levels.length, attempts: att.length,
      mistakes: Store.getMistakeIds().length,
      lastPractice: log.length ? log[log.length - 1].ts : null,
      streakCurrent: streak.current, streakBest: streak.best,
      byCategory: arr(Stats.byCategory()), bySubcategory: arr(Stats.bySubcategory())
    };
  }
  /* ---------- 把雲端紀錄併回本機（只抓上次之後新增的）---------- */
  function pull() {
    var rec = { answers: [], attempts: [], mistakes: {}, srs: {}, docs: {} }, uid = user.uid;
    function page(since) {
      return request('GET', '/sync?since=' + since).then(function (r) {
        rec.answers = rec.answers.concat(r.answers);
        rec.attempts = rec.attempts.concat(r.attempts);
        Object.keys(r.docs).forEach(function (name) {
          if (name === 'mistakes' || name === 'srs') rec[name] = r.docs[name] || {};
          else if (name.indexOf('doc:') === 0) rec.docs[name.slice(4)] = r.docs[name];
        });
        return r.more ? page(r.cursor) : r.cursor;
      });
    }
    return page(lsGet(cursorKey(), 0)).then(function (cursor) {
      if (!user || user.uid !== uid) return;
      Store.applyRemote(rec);
      lsSet(cursorKey(), cursor);
      // 併完的結果，以及離線時做的紀錄，一起回寫雲端
      ['answers', 'attempts', 'mistakes', 'srs'].forEach(function (n) { dirty[n] = true; });
      Object.keys(Store.exportMe().data.docs).forEach(function (n) { dirty['doc:' + n] = true; });
      saveDirty();
      pulled = true;
    });
  }

  /* ---------- 登入狀態 ---------- */
  function useSession(s) {
    session = s; user = { uid: s.user.uid, email: s.user.email };
    pulled = false; dirty = {};
    lsSet(SESSION, s);
    Store.setStudent(user.uid);   // 以 uid 當學生代號，本機紀錄依帳號分開
    (lsGet(dirtyKey(), []) || []).forEach(function (n) { dirty[n] = true; });
  }
  function endSession() {
    if (user && Store.getStudent() === user.uid) Store.logout();
    session = null; user = null; dirty = {}; pulled = false;
    try { localStorage.removeItem(SESSION); } catch (e) {}
    if (!Store.getStudent()) Store.setStudent('guest');
    fire();
  }
  function sync() {
    if (!user) return Promise.resolve();
    return pull().then(flush).catch(function (e) { warn('同步失敗（離線？），稍後再試', e); });
  }

  function randomText() {
    var a = new Uint8Array(16); window.crypto.getRandomValues(a);
    return Array.prototype.map.call(a, function (n) { return (n + 256).toString(16).slice(1); }).join('');
  }
  // Google 跳回首頁時，網址的 # 後面帶著登入憑證
  function finishRedirect() {
    var loc = window.location;
    if (!loc || !/[#&](id_token|error)=/.test(loc.hash || '')) return Promise.resolve();
    var p = new URLSearchParams(loc.hash.slice(1)), saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(STATE)); sessionStorage.removeItem(STATE); } catch (e) {}
    window.history.replaceState(null, '', loc.pathname + loc.search);
    if (!saved || p.get('state') !== saved.state) { API.lastError = 'failed'; return Promise.resolve(); }
    if (p.get('error')) { API.lastError = p.get('error') === 'access_denied' ? 'cancelled' : 'failed'; return Promise.resolve(); }
    return request('POST', '/auth', { idToken: p.get('id_token'), nonce: saved.nonce })
      .then(useSession)
      .catch(function (e) { API.lastError = 'failed'; warn('登入失敗', e); });
  }

  /* ---------- 公開 API ---------- */
  var API = {
    ready: ready,
    lastError: null,
    getUser: function () { return user; },
    onAuthChange: function (fn) { authCbs.push(fn); if (done && user) { try { fn(user); } catch (e) {} } },
    signIn: function () {
      var saved = { state: randomText(), nonce: randomText() }, loc = window.location;
      sessionStorage.setItem(STATE, JSON.stringify(saved));
      loc.assign('https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
        client_id: CFG.googleClientId,
        redirect_uri: loc.origin + loc.pathname.replace(/[^/]*$/, 'index.html'),
        response_type: 'id_token', scope: 'openid email', prompt: 'select_account',
        state: saved.state, nonce: saved.nonce
      }).toString());
      return new Promise(function () {});   // 頁面即將離開
    },
    signOut: function () { return flush().then(endSession); },
    getProfile: function () { return request('GET', '/profile'); },
    setProfile: function (p) { return request('PUT', '/profile', p || {}); },
    // 舊的作答時間比較早，補傳起點要歸 0
    importGuest: function () {
      var res = Store.importLocalRecord('guest');
      lsSet(syncedKey('answers'), 0); lsSet(syncedKey('attempts'), 0);
      dirty.answers = true; dirty.attempts = true; saveDirty(); schedule();
      return res;
    },
    hasGuestRecord: function () { return Store.hasImportable('guest'); },
    flushNow: flush,
    pendingCount: function () { return Object.keys(dirty).length; }
  };

  /* ---------- 啟動 ---------- */
  window.StoreCloud = API;
  if (!CFG.apiUrl || !CFG.googleClientId) { warn('雲端設定還沒填（config.js），維持 local 模式'); readyResolve(false); return; }
  Store.setBackend(backend);
  // 先同步套用上次的登入，頁面一開始寫入的紀錄才會記在帳號底下
  var saved = lsGet(SESSION, null);
  if (saved && saved.token && saved.user) useSession(saved);
  if (window.addEventListener) {
    window.addEventListener('online', function () { if (pulled) flush(); else sync(); });
    window.addEventListener('pagehide', function () { flush(); });
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flush(); });
  }
  // stats／game 等引擎在這支之後才載入，等頁面解析完再同步
  var parsed = typeof document !== 'undefined' && document.readyState === 'loading'
    ? new Promise(function (r) { document.addEventListener('DOMContentLoaded', r); }) : Promise.resolve();
  // 沒登入時和本機模式一樣用「訪客」；題庫載入後才通知畫面（畫面重畫時需要題庫）
  if (!user && !Store.getStudent()) Store.setStudent('guest');
  function dataReady() { return window.Data && Data.load ? Data.load().catch(function () {}) : Promise.resolve(); }
  parsed.then(finishRedirect).then(dataReady).then(sync).then(function () { done = true; fire(); readyResolve(true); });
})();
