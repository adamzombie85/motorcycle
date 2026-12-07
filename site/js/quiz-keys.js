/* 作答頁共用：換題時對齊題目卡上緣、鍵盤作答（↑↓ 移動、空白鍵選取、←→ 換題） */
(function () {
  'use strict';

  window.QuizNav = {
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
      root.style.minHeight = '';
      window.scrollTo(0, 0);
    }
  };

  document.addEventListener('keydown', function (e) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.defaultPrevented) return;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
    if (e.target.closest && e.target.closest('[role="dialog"], .drawer')) return;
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
