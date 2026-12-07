/* 首頁訪客計數：同一瀏覽器一天算一次（台北時間）。只在正式網址執行；失敗就不顯示。 */
(function () {
  'use strict';
  var line = document.getElementById('footer-visits');
  if (!line || location.hostname !== 'adamzombie85.github.io') return;

  var KEY = 'motorcycle_visit_date';
  var today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());
  var last = null, canStore = false;
  try { last = localStorage.getItem(KEY); canStore = true; } catch (e) {}
  var add = canStore && last !== today;

  fetch('https://41-studio-counter.adamzombie85.workers.dev/visits?site=motorcycle', { method: add ? 'POST' : 'GET', cache: 'no-store' })
    .then(function (res) { return res.ok ? res.json() : null; })
    .then(function (data) {
      if (!data || typeof data.total !== 'number') return;
      if (add) { try { localStorage.setItem(KEY, today); } catch (e) {} }
      line.textContent = '累計訪客 ' + data.total.toLocaleString('en-US') + ' 人次';
      line.hidden = false;
    })
    .catch(function () {});
})();
