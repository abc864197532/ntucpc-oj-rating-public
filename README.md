# NTUCPC OJ 難度表

NTUCPC OJ 題目的思維（T）、實作（I）、知識（K）與總難度評分，以及個人解題分析頁。

## 執行

只需要 Python 3（標準函式庫，不用安裝套件）：

```bash
python3 server.py [PORT]
```

預設埠號 8765，開啟 http://localhost:8765/ 即可：

- `/`：題目難度表
- `/tags.html`：標籤
- `/profile/`：解題分析（輸入 OJ 使用者 ID，列出已 AC 題目中最難的前 N 題與 class 進度）

解題分析會由這個伺服器向 OJ 讀取使用者頁面（瀏覽器無法直接跨網域讀取），結果快取 5 分鐘，並限制查詢頻率。
直接用瀏覽器開檔案或放在靜態網站上時，題目難度表照常可用，但解題分析無法查詢。

常用選項（`python3 server.py --help`）：

- `--host 0.0.0.0`：讓其他機器連線（預設只限本機）。
- `--oj-per-minute N`、`--client-per-minute N`：向 OJ 的總查詢上限與每位使用者的查詢上限（每分鐘）。
- `--trust-proxy`：放在 nginx 等反向代理後面時，依代理轉送的位址計算每位使用者的上限。
