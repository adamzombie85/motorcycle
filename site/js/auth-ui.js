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
  var header = document.querySelector('.site-header');
  var nav = header && header.querySelector('.nav-bar');
  var chipContainer = document.querySelector('.user-chip');
  var dialog = null;
  var message = null, trigger = null, menu = null;

  if (enabled && nav) {
    dialog = document.createElement('div');
    dialog.id = 'login-dialog';
    dialog.className = 'login-dialog-backdrop';
    dialog.hidden = true;
    dialog.innerHTML = '<div class="login-dialog" role="dialog" aria-modal="true" aria-label="登入設定">' +
      '<form id="login-profile" hidden><h2>設定暱稱</h2><p>班級、座號可以不填。</p>' +
      '<label for="login-nickname">暱稱（必填）</label><input id="login-nickname" name="nickname" maxlength="10" autocomplete="nickname" required aria-describedby="login-nickname-count login-nickname-error">' +
      '<p id="login-nickname-count" aria-live="polite">0/10</p><p id="login-nickname-error" role="alert" hidden>請輸入暱稱。</p>' +
      '<label for="login-class">班級（選填）</label><input id="login-class" name="className" maxlength="10" autocomplete="off">' +
      '<label for="login-seat">座號（選填）</label><input id="login-seat" name="seat" maxlength="10" inputmode="numeric" autocomplete="off">' +
      '<div class="login-actions"><button type="submit" class="btn btn-primary" id="btn-save-profile" disabled>儲存</button></div></form>' +
      '<div id="login-import" hidden><h2>匯入這台裝置的練習紀錄？</h2><p>匯入後，這些紀錄會合併到帳號。</p>' +
      '<div class="login-actions"><button type="button" class="btn btn-primary" id="btn-import-guest">匯入紀錄</button>' +
      '<button type="button" class="btn btn-secondary" id="btn-skip-import">先不要</button></div></div></div>';
    document.body.appendChild(dialog);
    var controls = document.createElement('div');
    controls.className = 'login-header-controls';
    trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.id = 'btn-google-login';
    trigger.className = 'login-header-button';
    trigger.disabled = true;
    trigger.setAttribute('aria-label', '登入後，換手機也看得到練習紀錄');
    controls.appendChild(trigger);
    menu = document.createElement('div');
    menu.id = 'login-menu';
    menu.className = 'login-menu';
    menu.hidden = true;
    var menuName = document.createElement('p');
    menuName.id = 'login-menu-name';
    menu.appendChild(menuName);
    var editProfile = document.createElement('button');
    editProfile.type = 'button';
    editProfile.id = 'btn-edit-profile';
    editProfile.textContent = '修改暱稱與班級座號';
    menu.appendChild(editProfile);
    var signOut = document.createElement('button');
    signOut.type = 'button';
    signOut.id = 'btn-google-logout';
    signOut.textContent = '登出';
    menu.appendChild(signOut);
    controls.appendChild(menu);
    nav.insertBefore(controls, document.getElementById('btn-reading-settings'));
    if (chipContainer) chipContainer.hidden = true;
    message = document.createElement('p');
    message.id = 'login-message';
    message.setAttribute('role', 'status');
    message.setAttribute('aria-live', 'polite');
    header.appendChild(message);
  }

  function displayName() {
    if (enabled && current) {
      if (profile && profile.nickname) return profile.nickname;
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
  function closeMenu() {
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
  }
  function renderPanel() {
    updateChips();
    if (!trigger) return;
    trigger.textContent = current ? displayName() : '登入';
    trigger.disabled = !ready;
    trigger.setAttribute('aria-label', current ? displayName() + '，開啟帳號選單' : '登入後，換手機也看得到練習紀錄');
    trigger.title = current ? displayName() : '登入後，換手機也看得到練習紀錄';
    document.getElementById('login-menu-name').textContent = current ? displayName() : '';
    trigger.setAttribute('aria-haspopup', current ? 'menu' : 'false');
    if (!current) closeMenu();
  }
  function closeDialog() { if (dialog) dialog.hidden = true; }
  function openDialog(view) {
    if (!dialog) return;
    dialog.hidden = false;
    document.getElementById('login-profile').hidden = view !== 'profile';
    document.getElementById('login-import').hidden = view !== 'import';
    if (view === 'profile') {
      document.getElementById('login-nickname').value = profile && profile.nickname || '';
      document.getElementById('login-class').value = profile && profile.className || '';
      document.getElementById('login-seat').value = profile && profile.seat || '';
      updateNickname();
      document.getElementById('login-nickname').focus();
    }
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
      if (!p.nickname) openDialog('profile');
      else if (home) importStep();
    }).catch(function () { say('個人資料暫時無法載入。'); });
  }
  function onAuth() {
    current = cloud.getUser();
    profile = null;
    if (current) say('');
    if (!current) { seenUser = null; closeDialog(); closeMenu(); }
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
  function internalBrowser() { return /Line\/|FBAN|FBAV|Instagram/i.test(navigator.userAgent); }
  trigger.addEventListener('click', function () {
    if (!ready) return;
    if (current) {
      menu.hidden = !menu.hidden;
      trigger.setAttribute('aria-expanded', String(!menu.hidden));
      return;
    }
    if (internalBrowser()) { say('請改用 Safari 或 Chrome 開啟。'); return; }
    say('正在登入…');
    cloud.signIn().catch(function (err) {
      say('登入失敗，請再試一次。');
    });
  });
  document.getElementById('btn-google-logout').addEventListener('click', function () {
    closeMenu();
    cloud.signOut().then(function () { say('已登出。'); }).catch(function () { say('登出失敗，請再試一次。'); });
  });
  document.addEventListener('click', function (event) {
    if (menu && !menu.hidden && !event.target.closest('.login-header-controls')) closeMenu();
  });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && menu && !menu.hidden) { closeMenu(); trigger.focus(); }
  });
  document.getElementById('btn-edit-profile').addEventListener('click', function () {
    closeMenu();
    openDialog('profile');
  });
  var nicknameInput = document.getElementById('login-nickname');
  function updateNickname() {
    var length = Array.from(nicknameInput.value).length;
    document.getElementById('login-nickname-count').textContent = length + '/10';
    document.getElementById('btn-save-profile').disabled = !nicknameInput.value.trim() || length > 10;
    document.getElementById('login-nickname-error').hidden = !!nicknameInput.value.trim() && length <= 10;
    document.getElementById('login-nickname-error').textContent = length > 10 ? '暱稱最多 10 字。' : '請輸入暱稱。';
  }
  nicknameInput.addEventListener('input', updateNickname);
  nicknameInput.addEventListener('compositionend', updateNickname);
  document.getElementById('login-profile').addEventListener('submit', function (event) {
    event.preventDefault();
    updateNickname();
    if (!nicknameInput.value.trim() || Array.from(nicknameInput.value).length > 10) return;
    var button = document.getElementById('btn-save-profile');
    button.disabled = true;
    var p = { nickname: nicknameInput.value.trim(), className: document.getElementById('login-class').value, seat: document.getElementById('login-seat').value };
    cloud.setProfile(p).then(function () {
      profile = p;
      renderPanel();
      document.dispatchEvent(new Event('moto-auth-ready'));
      if (home) importStep(); else closeDialog();
    }).catch(function () { say('資料儲存失敗，請再試一次。'); }).finally(function () { button.disabled = false; });
  });
  document.getElementById('btn-import-guest').addEventListener('click', function () {
    try { cloud.importGuest(); say('訪客紀錄已匯入。'); closeDialog(); document.dispatchEvent(new Event('moto-auth-ready')); }
    catch (e) { say('匯入失敗，請再試一次。'); }
  });
  document.getElementById('btn-skip-import').addEventListener('click', closeDialog);
})();
