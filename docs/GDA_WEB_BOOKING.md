# 網站預約寫入 GDA 後台

網站送單不再經過 Make 收單流程（4066738）與 Google Sheets，改由 Netlify Function 直接呼叫 GDA 後台的 Supabase RPC `web_booking_submit`。後台新增訂單後，由後台既有的觸發器通知 Make，私訊調度確認卡。

## 環境變數

| 名稱 | 說明 |
| --- | --- |
| `GDA_SUPABASE_URL` | GDA 的 Supabase 網址（`https://<專案代碼>.supabase.co`） |
| `GDA_SUPABASE_KEY` | Supabase publishable key |
| `GDA_WEB_SECRET` | 與後台 Vault `ccg_make_secret` 相同的共用密碼，設為 secret |
| `BOOKING_PRODUCTION_ENABLED` | 正式站設為 `true`（All scopes，建置與 Function 都讀得到）才收單，並在建置時把首頁換成「線上預約開放中」與表單；未設定時正式站維持「線上預約尚未開放」。Deploy Preview 一律顯示表單與測試提醒，送出的單一律標為測試 |

任一後台設定缺少或網址不是 Supabase 網址時，回 503，不送出。

## 送出內容

`p_order` 為字串欄位：網站表單欄位（包車另有 `charter_time`、`areas`，WeChat／KakaoTalk ID 各自一欄）、`request_id`、`request_fingerprint`、`is_test`，以及伺服器重算的 `vehicle_class`、`estimated_price`、`price_breakdown`、`pricing_version`。客人選的機場、地區、座椅、舉牌寫在備註開頭的【估價選項】。

## 回執

| 後台回覆 | 網站回執 |
| --- | --- |
| `{ok:true, created:true, orderId}` | 201 recorded，`order_id` = `SL-xxxxxxxx`（測試單 `SLT-`） |
| `{ok:true, duplicate:true, orderId}` | 200 recorded，同一個編號 |
| `{ok:false, error:'conflict'}` | 409 conflict |
| 其他、逾時、格式不符 | 502 delivery_unknown（客人可用同一份資料重送，不會重複建單） |
