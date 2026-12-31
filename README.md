# 聽記 V02

將會議錄音轉成逐字稿與會議統整。可在手機、平板或電腦匯入錄音、回聽、編輯與匯出。這份個人備份以聽記 V02 的 Google AI Studio 匯出專案為基礎，保留原有介面、自訂 Prompt、詞庫、分段處理和個人版瀏覽器儲存區。套件版本沿用上游的 1.1.0。

## 第一次使用

1. 在 Google AI Studio 的 Build 畫面，從「＋」選擇 Import from GitHub，選擇已授權的儲存庫。也可在本機用下列指令啟動。專案根目錄應直接看到 package.json 和 server.mjs。
2. 開啟「使用說明」，選擇體驗範例。內建範例使用合成音訊及預先準備的文字，不需要 API 額度。
3. 實際轉寫前，在「設定」輸入自己的 Gemini API 金鑰。從本機選擇獲准上傳的錄音，確認內容及模式再送出。瀏覽器會透過此專案的 Node.js 服務將音訊送至 Google。請只使用可信任的部署，避免上傳機密資料。
4. 在設定中可編輯常用詞庫和「統整與呈現要求（Prompt）」。純轉寫階段只做逐字稿，統整階段才使用自訂要求。直出模式會把要求放入合併處理的提示。已完成的結果需另行核對。
5. 文字完成後，透過「匯出／分享」選取要保留的內容。未連接 Google 雲端硬碟時，紀錄保存在目前的瀏覽器。換網域或換裝置前請先匯出。

## 開發與驗證

使用 Node.js 24 及 npm。在專案根目錄執行下列指令。

```sh
npm ci --include=dev
npm test
npm run build
npm start
```

本機預設網址為 http://localhost:3000/ 。開發時可改用 npm run dev。正式服務須執行 Node.js 後端，僅發布靜態網頁無法提供轉寫功能。

測試使用模擬回應和合成範例。測試通過不代表已驗證 Google 的即時額度、音檔準確度、登入授權或手機鎖屏行為。模型名稱及統整預設位於 server/prompt.mjs。

## 選用 Google 雲端硬碟

備份移除了原作者的 Firebase 設定、開發附件及測試報告。沒有 Firebase 設定也能本機選檔。若要啟用 Drive，請在自己的 Firebase 專案設定 Google 登入、發布網域及 Google Drive API 授權。

在建置前，於專案根目錄提供未納入 Git 的 firebase-applet-config.json。使用自己專案的 Firebase Web 應用程式設定，包含 apiKey、projectId、appId 和預設的 authDomain（專案 ID 加上 .firebaseapp.com）。正式啟動時保留同一份設定供伺服器讀取。變更後重新建置並啟動。Firebase 網頁設定會被前端讀取，切勿放入 Gemini 金鑰、服務帳戶私鑰或 OAuth 用戶端密鑰。

如需從原始 AI Studio 匯出檔復原自己的連線，請在自己的部署環境取用該專案的 Firebase Web 設定。確認登入帳號正確，再用無機密的測試資料核對同步。請分開保存不同帳號的瀏覽器資料。

## 備份範圍

儲存庫保存程式、相依套件鎖定檔、測試與內建合成音檔。原匯出檔的 npm 鎖定資料缺少 Firebase 和 OpenCC，已配合原有 package.json 補齊。備份不含實際會議錄音、雲端資料、使用者編輯過的紀錄、設定值或金鑰。GitHub 更新程式後，另行確認 AI Studio 的匯入、建置和發布狀態。
