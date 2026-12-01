# ChatGPT Universal Exporter

[![CI](https://github.com/OwlCt/ChatGPT-Export/actions/workflows/ci.yml/badge.svg)](https://github.com/OwlCt/ChatGPT-Export/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

[English README](README.md) · [简体中文](README_CN.md)

ChatGPT Universal Exporter 用於將 ChatGPT 對話匯出為本機 ZIP 檔案。大型封存檔可透過本機 Node.js + SQLite 閱讀器進行串流匯入、分頁瀏覽與全文搜尋；對話內容不會上傳至第三方服務。

專案包含三個部分：

- `Tampermonkey.js`：使用者指令碼，執行於 ChatGPT 頁面，將原始 JSON、Markdown、圖片與附件封裝為 ZIP。
- `server/` 與 `app/public/`：面向大型封存檔的 Node.js + SQLite 本機閱讀器，支援串流匯入、分頁查詢與全文搜尋。
- `reader/index.html`：舊版純瀏覽器閱讀器，保留給小型 ZIP 與不需啟動 Node.js 的情境。

適用於個人對話備份、專案與團隊空間的封存，以及歷史紀錄的離線閱讀。

## 功能

- **匯出範圍**：支援個人對話、專案對話與團隊工作區，可整體備份，亦可依需求挑選部分對話。
- **版本化封存**：保留未經修改的原始 JSON，另產生 `chat-archive/v1` 標準化 JSON、Markdown、獨立附件，以及包含 SHA-256 校驗值的 `manifest.json` 與記錄失敗項目的 `diagnostics.json`。
- **資源擷取**：當對話中繼資料含有可用的下載網址時，自動將生成圖片與上傳附件分別存入 `images/` 與 `files/`。
- **閱讀與搜尋**：新版閱讀器支援標題/全文搜尋、中文子字串搜尋、訊息分頁、圖片預覽與本機附件下載。
- **結構化訊息**：支援常見 DIL 版面、實體、引用、表格、長條/折線/散點/圓餅圖與基礎 Mermaid 流程圖；AppBlock 不會執行腳本。
- **本機資料庫**：新版閱讀器將對話、訊息與全文索引儲存於 SQLite，圖片及附件使用內容雜湊路徑並去重；舊版靜態閱讀器仍使用 IndexedDB。
- **介面與匯出**：介面支援英文、簡體中文、繁體中文切換與亮色／暗色／跟隨系統主題，並可預先設定匯入偏好；目前對話可匯出為文字可選取的 PDF。
- **閱讀體驗**：側邊欄以「使用者回合」計數，即一次提問及其後續回覆計為一則；較長的對話會提供右側快速跳轉導覽。

## 安裝

1. 安裝使用者指令碼管理器（如 Tampermonkey）。
2. 開啟 `Tampermonkey.js` 並將其安裝為使用者指令碼。
3. 前往 `https://chatgpt.com/` 或 `https://chat.openai.com/`。
4. 點擊頁面中出現的 **Export Conversations** 浮動按鈕。

## 使用

### 匯出對話

在已安裝使用者指令碼的瀏覽器中開啟 ChatGPT，點擊 **Export Conversations**，選擇匯出範圍（個人、專案或團隊工作區），如有需要可進一步勾選特定對話，接著等待 ZIP 檔案下載完成。

對話及其圖片、附件皆透過目前的瀏覽器工作階段逐一取得，因此資料量較大時，匯出花費數分鐘屬於正常情形。

### 閱讀匯出包

對於大型封存檔，請先安裝 Node.js 20.11 或更新版本，接著在專案目錄執行 `npm install` 與 `npm start`。開啟 `http://127.0.0.1:4317` 後選擇 ZIP 匯出檔即可匯入。Node.js 會逐一串流處理 ZIP 項目，將對話寫入 `data/chatgpt.sqlite`，並將附件儲存於 `data/assets/`。

舊版 `reader/index.html` 仍可用於較小的 ZIP；大型封存檔請使用 Node.js 閱讀器。

## ZIP 結構

典型的匯出內容如下：

```text
chatgpt_personal_backup_2026-06-26.zip
|-- manifest.json
|-- diagnostics.json
|-- Conversation title_abcd1234.json
|-- Conversation title_abcd1234.md
|-- normalized/
|   `-- <conversation-id>.normalized.json
|-- images/
|   `-- img_01_file_abc123.png
|-- files/
|   `-- uploaded-document.pdf
`-- Project name/
    |-- Project conversation_efgh5678.json
    |-- Project conversation_efgh5678.md
    |-- normalized/
    |   `-- <conversation-id>.normalized.json
    |-- images/
    `-- files/
```

一般 `.json` 檔案保留 ChatGPT 回傳的原始對話資料且不做修改；`normalized/` 儲存版本化的 `chat-archive/v1` 結構，Markdown 用於閱讀，`manifest.json` 與 `diagnostics.json` 則記錄封存內容及匯出完整性。

## 技術架構

### 使用者指令碼匯出器

`Tampermonkey.js` 執行於 ChatGPT 頁面內部，透過目前已登入的瀏覽器工作階段呼叫 ChatGPT 自身的後端 API。其流程為：從同源請求中辨識工作階段 token，探查可用的工作區與專案，擷取並篩選對話清單，下載各對話的 JSON 並轉換為 Markdown，擷取可取得的圖片與附件，最終透過 JSZip 封裝為 ZIP，並在過程中處理檔名非法字元與重名衝突。

### Node.js + SQLite 閱讀器

`server/` 提供本機 HTTP API、SQLite 資料庫與 ZIP 匯入器。ZIP 逐項串流讀取，並由 worker thread 執行解壓與資料庫寫入；原始對話 JSON 以 gzip BLOB 保存，訊息依序號分頁讀取。FTS5 用於全文搜尋，中文子字串搜尋則使用 LIKE 回退。圖片與附件以 SHA-256 內容尋址儲存於本機資料夾。

**Windows x64 可攜版：** 登入 GitHub 後，從 [Windows portable reader](https://github.com/v423/ChatGPT-Export/actions/workflows/windows-portable.yml) 最近一次成功執行的 Artifacts 區域下載 ZIP。完整解壓縮後按兩下 `ChatGPT Archive.exe`。Tauri 桌面視窗使用系統的 WebView2 與包內的 Node.js 閱讀器；資料預設儲存在 `%LOCALAPPDATA%\io.github.v423.chatgpt-archive`，或繼續使用 EXE 旁既有的 `data/` 資料庫。

### 舊版靜態閱讀器

`reader/index.html` 保留原有純瀏覽器閱讀功能，仍使用 IndexedDB 與瀏覽器記憶體，適合小型封存檔，不建議用於每日數百 MB 的長期資料集。

### 測試

`test/` 包含使用者指令碼安全檢查、DIL 解析/渲染測試、SQLite 資料庫與 ZIP 匯入測試，以及本機 HTTP API、分頁、中文搜尋和附件安全測試。執行 `npm run verify` 可進行完整檢查。

啟動開發版閱讀器後，可開啟[視覺元件測試頁](http://127.0.0.1:4317/component-lab)，以正式閱讀器的渲染器和樣式檢查支援的元件。

## 隱私與安全

- 匯出過程完全在本機瀏覽器中完成，本專案不會將任何對話內容傳送至第三方。
- 使用者指令碼僅在其中繼資料宣告的 ChatGPT 網域中生效，並透過目前登入的工作階段存取對話資料。
- 匯出器不會將對話內容、存取權杖或附件傳送至無關的第三方服務。跨網域資源下載僅允許 OpenAI 自有網域，且不會附帶 Cookie、Authorization 或 Referer。
- 新版閱讀器不會自動載入遠端圖片，原始 HTML 中的外部圖片 src 也會移除；只有本機資源會顯示。
- HTML、SVG、腳本與文件附件以下載方式提供，避免在本機閱讀器同源環境中直接執行。
- Node.js 閱讀器預設只監聽 `127.0.0.1`，資料保存在本機 SQLite 與資源資料夾。
- 對話選擇器依登入帳號及工作區，將清單中繼資料（ID、標題、時間、封存狀態和專案名稱）存入 IndexedDB。載入時先顯示快取，再增量更新；快取不包含訊息本文或存取權杖。
- 新版 Node.js 閱讀器將匯入資料儲存於本機 SQLite 與資源資料夾；舊版靜態閱讀器仍使用目前瀏覽器的 IndexedDB。

## 相依完整性

`Tampermonkey.js` 直接內建儲存庫中的 JSZip `3.10.1`（來源為 `reader/vendor/jszip.min.js`）。匯出器和閱讀器均不需要從第三方 CDN 下載可執行相依套件。

## 已知限制

- ChatGPT 後端 API 為非公開介面，可能隨時變更。
- Node.js 匯入器預設限制單一 ZIP 項目 2 GiB、單一 JSON 對話 256 MiB、解壓縮總量 50 GiB、最多 500,000 個項目；HTTP 上傳上限為 20 GiB。舊版靜態閱讀器仍保留較小的瀏覽器限制。
- 資料量過大的匯出可能受到瀏覽器記憶體或 API 限流的影響。
- 圖片與附件能否匯出，取決於各對話中是否存在可用的資源中繼資料。
- 部分團隊工作區需先開啟一則團隊對話，指令碼才能辨識其工作區資訊。
- Markdown-only ZIP 尚未支援；匯入器目前以原始 JSON 為索引來源。
- API mapping 完整性檢查已實作；只有目前已開啟的對話能使用 DOM 捲動回退，其他不完整結果會寫入 diagnostics，真實帳號驗證仍待完成。
- 尚未使用 100 MB+ 日常封存檔完成效能/記憶體基準測試；大型帳號快取容量與瀏覽器儲存配額也待驗證。
- DIL/Mermaid 目前僅支援文件列出的安全子集，尚未達到與 ChatGPT 完全一致。
- 舊版靜態閱讀器保留原有的列印視窗流程；Node.js 閱讀器會先載入目前對話的全部歷史訊息，再於目前視窗開啟瀏覽器列印對話框，文字仍可選取。

## 致謝

本匯出器基於 [huhusmang/ChatGPT-Exporter](https://github.com/huhusmang/ChatGPT-Exporter) 開發，後者是一個涵蓋個人、專案與團隊工作區的 ChatGPT 對話匯出工具。

該專案註明其上游基礎為 [ChatGPT Universal Exporter](https://greasyfork.org/zh-CN/scripts/538495-chatgpt-universal-exporter)，原始工作由 Alex Mercer、Hanashiro 與 WenDavid 完成。

## 開發

執行檢查：

```sh
node --check Tampermonkey.js
npm test
```

儲存庫結構：

```text
.
|-- Tampermonkey.js
|-- reader/
|   |-- index.html
|   |-- reader.html
|   |-- openai.svg
|   |-- assets/
|   |   |-- reader.css
|   |   |-- reader.js
|   |   `-- i18n/
|   `-- vendor/
|-- test/
|   |-- filename.test.js
|   `-- reader.test.js
|-- package.json
|-- README.md
|-- README_CN.md
`-- README_TW.md
```

## 授權

MIT，詳見 `LICENSE`。
