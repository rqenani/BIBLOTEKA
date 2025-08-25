# Bibloteka – Full Stack (Postgres + SSE + Frontend)

Projekt i plotë për t'u hedhur në **Railway** (ose Render/Heroku).
- Backend: Node + Express + **Postgres**
- Frontend: static në `public/` (UI si dizajni yt)
- SSE live ticker: `/api/notifications/stream`
- Integrim me AdSense në frontend
- Kërkim i kombinuar në frontend: **Google Books + Open Library** + lokale

## Deploy në Railway
1. Krijo projekt të ri → **Deploy from GitHub/ZIP**.
2. Shto një **PostgreSQL** add-on ose përdor DB ekzistues dhe vendos:
   - `DATABASE_URL` (nga Railway)
   - `PGSSLMODE=require` (nëse kërkohet)
   - `ADMIN_TOKEN` (sekret për fshirje)
3. Railway zbulon `Dockerfile` dhe përdor portin `8080`.
4. Hap domenin → fronti del në index, API në `/api/...`.

## Endpoints kryesore
- `GET /api/health` → kontroll
- `GET /api/books?search=...&withInventory=1`
- `POST /api/books` → krijon libër kur nuk ekziston
- `GET /api/inventory` (ops. `?book_id=...`)
- `POST /api/inventory` → shton ofertë në inventar (shton njoftim live)
- `DELETE /api/inventory/:id` (kërkon header `X-Admin-Token: <ADMIN_TOKEN>`)
- `GET /api/listings` (ops. `?book_id=...`)
- `POST /api/listings` → krijon listim (shton njoftim live)
- `DELETE /api/listings/:id` (me admin token)
- `GET /api/notifications` dhe `GET /api/notifications/stream` (SSE)

## Frontend konfigurim opsional
Nëse API vendoset në domen tjetër, hap `public/index.html` dhe vendos:
```html
<script>window.__API_BASE="https://api.yt.tld";</script>
<script>window.__gb_key="YOUR_GOOGLE_BOOKS_KEY";</script>
```

## Shënim
Në start, serveri krijon tabelat nëse mungojnë. Nuk ka migration tool – është "DDL on boot".