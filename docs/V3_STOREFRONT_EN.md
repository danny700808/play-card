# V3 官網英文與商品圖驗收

## 上架前

1. 沿用 EasyStore 原商品 ID 及繁中內容。完整上架、追加選項、更新品名或說明時，比對本次最終文字。只改價格、庫存、指定圖片或其他通路時，遵守指定範圍。
2. 以原官網語言切換器為準。正式詞庫位於 [Music- 的 storefront-languages/en-v1](https://github.com/danny700808/Music-/tree/main/storefront-languages/en-v1)。先讀最新版本。用公開頁實際顯示的繁中字串當鍵，保留大小寫與標點，去掉前後空白，連續空白縮成單一空格。依 HTML 實際文字節點分段。檢查標題、列表、頁籤、摘要、規格名稱與選項、售完提示、特色、尺寸、使用方式、配件、影片連結文字、圖片替代文字及兩段固定說明。保留產品圖片和影片原檔。
3. 透過既有授權讀取 EasyStore 正式上架資料，合併所有分頁，保留 id、handle、title、description、body_html、variant_types、variant_options、variants、metafields_global_title_tag、metafields_global_description_tag。用 UTF-8 JSON 陣列存於 E 槽工作暫存。只檢查當次商品時篩選指定 ID。可另將當前頁面語言切換器的 core 對照存為 JSON。

```text
python scripts/check-storefront-english.py published.json Music-/storefront-languages/en-v1 --core core-live.json --report check.json
```

4. 檢查器唯讀，未對應字串會列出來源 ID 與欄位，退出碼 1 表示仍有缺漏。漏譯先確認是否為新文字或 HTML 斷句。按英文樂器用語譯寫，保留品牌、型號、數值、幣別、單位、顏色、套數、隨附與不含物品、適用範圍及原保固條款。若同一文字需要兩個不同譯法，使用完整上下文分開處理。不要把保固欄預設值加到固定說明。
5. 只新增核對過的公開文字對照到 shared.json。先查同一鍵是否出現在 core、頁面 p 分檔或 t 分檔，避免覆蓋既有正確翻譯或不同詞庫互相衝突。不得上傳內部成本、未發布商品、憑證、訂單或整份匯出資料。再次執行檢查，確認原有鍵值未變，再發布詞庫。請勿用舊的離線匯出檔重建並覆蓋正式詞庫。

## 發布後

- 確認正式網站正在載入的版本已包含譯文。以買家身分開啟原商品頁，切換「中 → EN → 中」，含手機畫面及產品列表。逐款核對實際選項、售價、庫存、文字與影片連結。確認圖片未更換，繁中能還原。檢查器無缺漏仍需看實際畫面。頁面標題和可見文字依既有切換器顯示，不另建商品或獨立網址。
- 完整上架時，按照每個完整貨號重開「商品資訊」，核對商品卡、編輯主圖、細項圖片首張。使用本色商品去背純白方圖及確定隨附的配件，與 momo 的乾淨圖原則一致。列表直接可辨，點開看細節，四邊不裁切，保留原字。圖太小、無圖、錯款或載入失敗需修正再驗。
- 自 r11 起，官網 buyer-page 回條的 verification 在實看通過後填 englishTextVerified、languageSwitchVerified。全通路完整上架一併寫入 whiteMainVerifiedSkus，逐款列出已通過的完整 SKU。漏譯、前台仍顯示上一版、缺圖或無法驗證，須保留待驗原因及原案件。只補內部圖片時不改官網，單獨記錄逐款圖片驗收。
