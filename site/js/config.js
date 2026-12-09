/* 網站設定。BACKEND = 'local'：紀錄只存在這台裝置的瀏覽器。
 * 啟用會員：照 docs/會員後端.md 拿到 Google 用戶端 ID，填進 CLOUD，再把 BACKEND 改成 'cloud'。
 * 用戶端 ID 可以公開；資料安全靠 api/worker.mjs 的檢查。 */
(function () {
  if (window.APP_CONFIG) return;   // 頁面已經載入過
  var cfg = window.APP_CONFIG = {
    BACKEND: 'cloud',              // 'local' | 'cloud'
    CLOUD: {
      apiUrl: 'https://moto-member-api.adamzombie85.workers.dev',
      googleClientId: '899013128415-2krkpcb756mrl22nrcigj47fjjf7coie.apps.googleusercontent.com'
    }
  };
  // BACKEND 是 cloud 時，在頁面解析階段補載 store-cloud.js（這樣不用改每一頁的 HTML）
  if (cfg.BACKEND === 'cloud' && typeof document !== 'undefined' && document.readyState === 'loading') {
    var cs = document.currentScript, base = cs && cs.src ? cs.src.replace(/config\.js(\?.*)?$/, '') : 'js/';
    document.write('<script src="' + base + 'store-cloud.js"><\/script>');
  }
})();
