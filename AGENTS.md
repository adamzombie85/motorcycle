# 機車駕照筆試題庫網站：共同規範

> 所有 AI（Claude、Claude Code、Antigravity）開工前都要先讀這份檔案和 STATUS.md。

## 專案目標
幫**全校高中生**準備機車駕照筆試新制：一次 50 題，其中 15 題是危險感知。
採**通用設計（Universal Design）**：每個學生都用同一套網站，朗讀、注音、字級、反向題提醒等功能是「每個人都能用的閱讀設定」，不是特別給某些學生的。
設計原則：小關卡、概念學習、彈性的呈現方式（文字／圖片／聲音／影片）、容錯、降低挫折。完整規格見 `docs/規格.md`。

## 角色分工
| 角色 | 工具 | 負責 | 不做 |
|---|---|---|---|
| 大腦／資料 | Claude（Cowork 對話） | 規劃、題庫資料化、概念卡內容、寫任務單 | 不寫網站程式 |
| 引擎工程 | Claude Code | `site/js/` 的引擎模組：data.js、store.js、stats.js、game.js；會員後端 api/ 與權限檢查 | 不做畫面；不改題目內容與答案 |
| 設計＋畫面工程 | Antigravity（Gemini） | `design/` 設計系統；`site/` 的畫面：*.html、css/、頁面程式（home.js、quiz.js、result.js、levels.js、mistakes.js 及新增頁面）；多種手機寬度的瀏覽器測試；交叉審查 Claude Code 的引擎程式 | 不改引擎模組（只呼叫它們的函式）；不改題庫 |
| 美術 | Gemini App（Jim 手動操作） | 依 `assets-spec.md` 產圖 | 不畫交通標誌、標線 |
| 調度／決策 | Jim | 每階段確認、在 AI 之間交接 | — |

## 大腦只能有一個
- 這個專案的「大腦」是 claude.ai 專案「公開網站/工具」裡，2026-10-22 起由 Jim 指定的那一個 Claude 對話。
- 其他 Claude 對話不可以修改這個資料夾。要換新對話時，舊對話先收工，新對話從 STATUS.md 接手。

## 大腦只能有一個
- 這個專案同一時間只能有**一個** Claude 對話擔任「大腦」。目前是 Claude（Cowork）的「跨 AI 協作」對話。
- 換新對話時，舊對話要先收工；新對話從 STATUS.md 接手，不要兩個對話同時下指令。

## 一個檔案只有一個主人
| 檔案／資料夾 | 主人 | 其他人 |
|---|---|---|
| AGENTS.md | Jim | AI 可以提出修改建議，Jim 同意才改 |
| STATUS.md | Claude | Claude Code 只能在「交接紀錄」追加一行 |
| TASKS_AGY.md、TASKS_CODE.md、assets-spec.md、data/、docs/、scripts/ | Claude | 唯讀 |
| data/concepts/（概念卡初稿）、docs/概念卡審核-*.html | Claude Code | 初稿，Jim 審核後由 Claude 定稿 |
| .agents/rules/ | Jim | Antigravity 的專用規則 |
| site/js/data.js、store.js、stats.js、game.js | Claude Code | Antigravity 只能呼叫，需要新功能就寫進 STATUS.md 待決事項 |
| site/ 其餘（html、css、頁面程式、fonts） | Antigravity | Claude Code 唯讀 |
| site/assets/illustrations/ | Jim（放 Gemini 產的圖） | 唯讀 |
| design/ | Antigravity | Claude Code 唯讀，只能引用 |
| raw/（原始 PDF 與影片） | 不可修改 | 唯讀 |

## 技術規格
- 純靜態 HTML／CSS／JavaScript，不用建置工具；RWD，手機和平板優先
- 圖表用 Chart.js；部署到 GitHub Pages（repo：motorcycle）
- 後端：**Cloudflare Workers＋D1**（免費方案；`api/`，主人是 Claude Code；2026-12-09 Jim 決定取代 Firebase）
  - 登入：Google 帳號登入，**任何 Google 帳號都可以**（不限學校網域），**登入不強制**：沒登入也能練習（紀錄只存在這台裝置），登入後才跨裝置保存（2026-12-08 Jim 決定）
  - 資料：D1。學生只能讀寫自己的資料（身分一律由後端驗證）；**只有管理者（Jim，`adamzombie85@gmail.com`）可以看全部學生的資料**（目前從 Cloudflare 後台看）
  - 為了省讀取次數，每位學生要有一份「摘要」文件，管理者頁讀摘要，不要讀每一筆作答
  - 只存必要資料：Google 帳號、班級座號（選填）、作答紀錄
  - 學生可以下載自己的「學習成果報告」圖片，分享給老師
- 影片轉成 480p，同一支影片只保留一份
- **樣式規則：** 顏色、字型、間距、元件樣式只能使用 `design/tokens.css` 裡定義的變數，不可以自己新增樣式風格。需要新元件時，寫進 STATUS.md 待決事項，請 Gemini 補設計。

## 內容規則
- 題目與答案以官方 PDF 為準。任何 AI 都不可以自行「修正」答案；有疑問就寫進 STATUS.md，交給 Jim 決定。
- 交通標誌、標線一律使用從 PDF 抽出的官方圖，不可以用 AI 生成。
- 介面文字使用台灣繁體中文，句子要短，一句只講一個重點。
- **介面不可以出現「特教」「資源班」「身心障礙」「IEP」等字眼**；輔助功能統一叫「閱讀設定」。
- 無障礙：字級至少 18px，按鈕可點範圍至少 44px，不可以只靠顏色傳達資訊。

## 題目資料格式（草案，階段 0 定案）
```json
{
  "id": "Q0001",
  "source": "筆試 | 情境 | 影片",
  "category": "正確觀念與態度",
  "subcategory": "…",
  "tags": ["反向題", "數字題", "標誌標線"],
  "question": "…",
  "options": ["…", "…", "…"],
  "answer": 0,
  "image": "media/images/Q0001.png",
  "video": null,
  "concept_id": null
}
```

## 版本控制（Git）
- GitHub repo：`adamzombie85/motorcycle`
- **Claude Code 和 Antigravity 都可以存檔，但只能 add 自己負責的檔案**（見上表），push 前先 `git pull --rebase`。Claude（大腦）改的文件由 Claude Code 順便存。
- 額度分配原則（2026-10-22 Jim 要求）：畫面和測試多給 Antigravity（Google 額度多），Claude Code 只做引擎，大腦只做規格與抽查
- commit 訊息開頭標示是誰的工作：`[claude]` 資料與規劃、`[code]` 網站程式、`[agy]` 視覺設計、`[setup]` 環境設定
- 每次交接前都要 commit 一次。做壞了可以回到上一個存檔點。
- **回報前一律跑 `git status -sb`**，把第一行貼在回報裡（例如 `## main...origin/main`）。有「ahead」就寫「尚未 push」。push 統一由 Claude Code 做（Antigravity 在沙盒裡連不上 GitHub）
- `site/assets/illustrations/` 的新圖由 Claude Code 在存檔時一併 add（Jim 放圖，AI 存檔）

## 交接規則
1. 開工前：讀 AGENTS.md 和 STATUS.md。
2. 收工時：更新自己負責的檔案，並在 STATUS.md 的「交接紀錄」寫一行，說明做了什麼、下一棒是誰。Antigravity 例外，它把說明寫在 design/README.md。
3. 遇到不確定的事：停下來寫進待決事項，不要自己猜。
4. **回報前先跑流程測試**（Claude Code 和 Antigravity 都一樣）：改過網站程式或畫面之後，要在專案根目錄執行 `node site/tests/e2e.mjs`，全部通過才可以回報，回報時貼結果重點（通過幾步、失敗哪幾步）。標「等 A6」的地圖步驟失敗時只警告。這個測試模擬學生從首頁一路點下去，用來抓「單頁看起來正常、串起來卻走不通」的問題。
