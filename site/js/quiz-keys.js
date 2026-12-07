/* 作答頁共用：換題時對齊題目卡上緣、鍵盤作答（↑↓ 移動、空白鍵選取、←→ 換題） */
(function () {
  'use strict';

  // 作答中的頁首：離開／進度／閱讀設定 併成一列
  function clearHeader() {
    var header = document.querySelector('.site-header');
    if (!header) return null;
    header.classList.remove('is-answering');
    Array.prototype.forEach.call(header.querySelectorAll('.qh-item'), function (n) { n.remove(); });
    return header;
  }

  window.QuizNav = {
    // opts: leaveMessage, center（元素）, below（進度條）, panel（浮在題目上方的內容，可省略）
    header: function (opts) {
      var header = clearHeader();
      if (!header) return;
      header.classList.add('is-answering');
      var bar = header.querySelector('.nav-bar');

      var leave = document.createElement('button');
      leave.type = 'button';
      leave.className = 'qh-item qh-leave';
      leave.textContent = '← 離開';
      leave.onclick = function () {
        if (confirm(opts.leaveMessage)) location.href = 'index.html';
      };
      bar.insertBefore(leave, bar.firstChild);

      opts.center.classList.add('qh-item', 'qh-center');
      bar.insertBefore(opts.center, bar.querySelector('.btn-settings'));

      [opts.below, opts.panel].forEach(function (node) {
        if (!node) return;
        var wrap = document.createElement('div');
        wrap.className = 'qh-item app-container ' + (node === opts.panel ? 'qh-panel' : 'qh-below');
        wrap.appendChild(node);
        header.appendChild(wrap);
      });
    },
    // el 以下的內容不夠高時先墊高 root，才捲得到最上面
    alignTop: function (root, el) {
      var offset = el.getBoundingClientRect().top - root.getBoundingClientRect().top;
      root.style.minHeight = Math.ceil(offset + window.innerHeight) + 'px';
      var header = document.querySelector('header');
      var pos = header ? getComputedStyle(header).position : '';
      var covered = (pos === 'sticky' || pos === 'fixed') ? header.offsetHeight : 0;
      window.scrollTo(0, el.getBoundingClientRect().top + window.pageYOffset - covered - 8);
    },
    reset: function (root) {
      clearHeader();
      root.style.minHeight = '';
      window.scrollTo(0, 0);
    }
  };

  document.addEventListener('keydown', function (e) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.defaultPrevented) return;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
    if (e.target.closest && e.target.closest('[role="dialog"], .drawer')) return;
    var panelClose = e.key === 'Escape' && document.querySelector('.qh-panel') && document.querySelector('button.qh-center');
    if (panelClose) { panelClose.click(); return; }
    var card = document.querySelector('.question-card');
    if (!card) return;

    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      var opts = Array.prototype.filter.call(card.querySelectorAll('.option-card'), function (o) {
        return !o.disabled && o.offsetParent !== null;
      });
      if (!opts.length) return;
      e.preventDefault();
      var step = e.key === 'ArrowDown' ? 1 : -1;
      var i = opts.indexOf(document.activeElement);
      if (i === -1) i = opts.indexOf(card.querySelector('.option-card.is-selected'));
      var next = i === -1 ? 0 : (i + step + opts.length) % opts.length;
      opts[next].focus({ focusVisible: true });
      opts[next].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      var btn = document.querySelector(e.key === 'ArrowLeft' ? '[data-nav="prev"]' : '[data-nav="next"]');
      if (!btn || btn.disabled) return;
      e.preventDefault();
      if (!e.repeat) btn.click();
    }
  });
})();
