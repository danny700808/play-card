# V3 集中收圖與分配

這份說明供處理上架的執行者使用。店主只需交代商品編號與收圖貨號。若該貨號已有原賣場，沿用原頁。先核對本次指定的 SKU、原系統父子關係、規格選項和實際庫存，不用字首猜出整批。

## 交接與判讀

1. 有「準備上架」群組時，在同組填「集中收圖貨號」。原授權與來源保存在根案件的 `codexHandoff.preflightSnapshot`。顯示待分類時由執行者處理。沒有這項欄位的舊案、單件或只做內部改圖，先按原商品與指定位置整理素材，再按核准範圍寫回，無需為了分圖另外開賣場。收圖地點在目標群組外時，只讀取指定資料，不把收圖貨號自動列為待售品。
2. 先看集中收圖處，再看個別補圖、實拍和影片。依接口、型號、包裝數量、尺寸或花色逐張判讀。所有有效截圖都須有去向。各站實際圖位另登記，格數不足依主規則將同款兩張完整圖上下合併。
3. 以本案交接資料產生清單。下列指令須在原專案根目錄使用既有管理作業環境與 functions 依賴。示例為假設已建立該次交接的格式，不要對範例商品執行。計畫檔存 E 槽任務暫存，內含私有來源連結，不能放在網站目錄或提交到 Git。

```powershell
$plan = 'E:\GPT資料庫\暫存\本次上架\分圖清單.json'
node scripts/assign-listing-media.cjs inspect --sku 5000310 --source-sku 5000310 --out $plan
node scripts/assign-listing-media.cjs check --sku 5000310 --source-sku 5000310 --plan $plan
node scripts/assign-listing-media.cjs apply --sku 5000310 --source-sku 5000310 --plan $plan
```

`inspect` 只讀，輸出新檔。依據實際看過的畫面填寫每筆 `skus`（適用的完整貨號陣列）、`representativeFor`（選作辨識主圖的貨號陣列）和 `reason`。共用圖只列確實適用的款。不同款有不同代表圖，只有外觀完全相同的尺寸款才可共用來源，另製各自的辨識圖。排除時兩個陣列為空、`excluded` 設為 true 並詳記原因。不能改動原始網址、快照 ID 及原序。原稿換圖或歸屬改變時另建修訂。

`check` 只核對，輸出各款原圖序號和代表圖。可在 inspect 或 check 加 `--snapshot` 指定本機匯出的預檢快照離線檢查。正式環境可由已登入管理者透過原 `publishProductListingCase` 的 `action: "assign-source-media"`、`productId` 及 `allocation` 提交同一份分配資料。也可由有權限的管理環境使用 apply。兩者皆執行相同的交易與重讀核對，沿用原始權限，不新增平台授權。

## 保存與驗收

- 根案件獨立保留 `sourceMediaAllocation`，每一筆連回原快照。後端在記憶體中重建已分類資料，驗證範圍與每張來源，逐款同步代表圖、選定的參考圖和原有圖序。保留原來源清單、既有實拍、影片與價格庫存。重複提交同案相同分配不覆寫資料。
- 分配完成仍須製作臺灣繁體成品、對應單款乾淨主圖，在各自案件填入 `generatedListingImages`，每筆來源對準所選的原圖。需有大字辨識版時，在對應 cleanMain 紀錄填 `internalIdentificationImageUrl`。不可把原圖、另一款主圖、整組綠底封面寫成所有細項主圖。
- 重新開啟原內部商品、核對平台實際刊登位置及買家可選規格，完成 [V3 的十步查驗](../PRODUCT_LISTING_RULES.md)。單獨的分圖回條只能證明來源及代表圖選擇已保存。
