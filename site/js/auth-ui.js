/* 會員畫面：雲端啟用時才顯示，練習仍可使用本機紀錄。 */
(function () {
  'use strict';
  var config = window.APP_CONFIG || {};
  var enabled = config.BACKEND === 'cloud' && !!(config.CLOUD && config.CLOUD.apiUrl && config.CLOUD.googleClientId);
  var cloud = enabled && window.StoreCloud;
  var home = !!document.getElementById('home-root');
  var ready = false;
  var current = null;
  var profile = null;
  var seenUser = null;
  var panel = document.getElementById('login-panel');
  var dialog = document.getElementById('login-dialog');
  var message = document.getElementById('login-message');

  function displayName() {
    if (enabled && current) {
      if (profile && (profile.className || profile.seat)) {
        return [profile.className ? profile.className + ' 班' : '', profile.seat ? profile.seat + ' 號' : ''].filter(Boolean).join(' ');
      }
      return '已登入';
    }
    if (enabled) return '訪客';
    var code = Store.getStudent();
    return !code || code === 'guest' ? '訪客' : code;
  }
  window.AuthUI = { displayName: displayName, isSignedIn: function () { return !!current; } };

  function updateChips() {
    var label = displayName();
    document.querySelectorAll('#user-chip').forEach(function (node) { if (node.textContent !== label) node.textContent = label; });
  }
  function say(text) { if (message) message.textContent = text; }
  function renderPanel() {
    updateChips();
    if (!panel) return;
    panel.hidden = !enabled;
    if (!enabled) return;
    document.getElementById('login-signed-out').hidden = !!current;
    document.getElementById('login-signed-in').hidden = !current;
    document.getElementById('login-status').textContent = displayName();
    document.getElementById('btn-google-login').disabled = !ready;
  }
  function closeDialog() { if (dialog) dialog.hidden = true; }
  function openDialog(view) {
    if (!dialog) return;
    dialog.hidden = false;
    document.getElementById('login-profile').hidden = view !== 'profile';
    document.getElementById('login-import').hidden = view !== 'import';
  }
  function importStep() {
    if (cloud.hasGuestRecord()) openDialog('import');
    else closeDialog();
  }
  function profileStep() {
    if (!current || seenUser === current.uid) return;
    seenUser = current.uid;
    cloud.getProfile().then(function (p) {
      if (!current || current.uid !== seenUser) return;
      profile = p;
      renderPanel();
      document.dispatchEvent(new Event('moto-auth-ready'));
      if (home) {
        if (!p.className && !p.seat && !localStorage.getItem('moto:profile-seen:' + current.uid)) openDialog('profile');
        else importStep();
      }
    }).catch(function () { say('班級資料暫時無法載入。'); if (home) importStep(); });
  }
  function onAuth() {
    current = cloud.getUser();
    profile = null;
    if (!current) { seenUser = null; closeDialog(); }
    renderPanel();
    document.dispatchEvent(new Event('moto-auth-ready'));
    if (current) profileStep();
  }
  if (!enabled) { updateChips(); return; }
  var chip = document.getElementById('user-chip');
  if (chip) new MutationObserver(updateChips).observe(chip, { childList: true, subtree: true, characterData: true });
  if (!cloud) { say('登入功能暫時無法使用。'); return; }
  renderPanel();
  cloud.onAuthChange(onAuth);
  cloud.ready.then(function (ok) {
    ready = !!ok;
    onAuth();
    if (!ok) say('登入功能暫時無法使用。');
    else if (cloud.lastError) say(cloud.lastError === 'cancelled' ? '已取消登入。' : '登入失敗，請再試一次。');
  });
  if (!home) return;

  function internalBrowser() { return /Line\/|FBAN|FBAV|Instagram/i.test(navigator.userAgent); }
  document.getElementById('btn-google-login').addEventListener('click', function () {
    if (!ready) return;
    if (internalBrowser()) { say('請改用 Safari 或 Chrome 開啟。'); return; }
    say('正在登入…');
    cloud.signIn().catch(function (err) {
      say('登入失敗，請再試一次。');
    });
  });
  document.getElementById('btn-google-logout').addEventListener('click', function () {
    cloud.signOut().then(function () { say('已登出。'); }).catch(function () { say('登出失敗，請再試一次。'); });
  });
  document.getElementById('login-profile').addEventListener('submit', function (event) {
    event.preventDefault();
    var button = document.getElementById('btn-save-profile');
    button.disabled = true;
    var p = { className: document.getElementById('login-class').value, seat: document.getElementById('login-seat').value };
    cloud.setProfile(p).then(function () {
      profile = p;
      localStorage.setItem('moto:profile-seen:' + current.uid, '1');
      renderPanel(); importStep();
    }).catch(function () { say('資料儲存失敗，請再試一次。'); }).finally(function () { button.disabled = false; });
  });
  document.getElementById('btn-skip-profile').addEventListener('click', function () {
    localStorage.setItem('moto:profile-seen:' + current.uid, '1');
    importStep();
  });
  document.getElementById('btn-import-guest').addEventListener('click', function () {
    try { cloud.importGuest(); say('訪客紀錄已匯入。'); closeDialog(); document.dispatchEvent(new Event('moto-auth-ready')); }
    catch (e) { say('匯入失敗，請再試一次。'); }
  });
  document.getElementById('btn-skip-import').addEventListener('click', closeDialog);
})();
