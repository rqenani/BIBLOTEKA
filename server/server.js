import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import path from 'path';
import { fileURLToPath } from 'url';
import { Pool } from 'pg';
import dotenv from 'dotenv';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();

/* ------------ CONFIG ------------- */
const PORT = process.env.PORT || 8080;
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';

// Prefer a single DATABASE_URL; otherwise fall back to split PG* vars
const DATABASE_URL =
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL ||
  process.env.POSTGRESQL_URL ||
  process.env.PG_CONNECTION_STRING ||
  '';

const haveConnStr = Boolean(DATABASE_URL);
const havePieces = ['PGHOST','PGUSER','PGDATABASE','PGPASSWORD'].every(k => !!process.env[k]);

// SSL handling
const sslMode = (process.env.PGSSLMODE || '').toLowerCase(); // e.g. 'require', 'no-verify', 'disable'
const inProd = process.env.NODE_ENV === 'production';
let ssl = undefined;
if (sslMode && sslMode !== 'disable') {
  // 'require' or 'no-verify' -> don't reject self-signed
  ssl = { rejectUnauthorized: sslMode === 'verify-full' };
} else if (inProd) {
  // on many hosts (Railway/Neon/Render) TLS is required
  ssl = { rejectUnauthorized: false };
}

let pgConfig = null;
if (haveConnStr) {
  pgConfig = { connectionString: DATABASE_URL, ssl };
} else if (havePieces) {
  pgConfig = {
    host: process.env.PGHOST,
    port: Number(process.env.PGPORT || 5432),
    user: process.env.PGUSER,
    password: process.env.PGPASSWORD,
    database: process.env.PGDATABASE,
    ssl
  };
}

if (!pgConfig) {
  console.error('[ERROR] Nuk u gjet konfigurim Postgres. Vendos DATABASE_URL ose PGHOST/PGUSER/PGPASSWORD/PGDATABASE.');
}

const pool = pgConfig ? new Pool(pgConfig) : null;

/* ------------ SSE STATE ------------- */
const clients = new Set();
function sendSSE(res, event, data) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}
async function publishNotification(message) {
  if (!pool) return;
  try {
    const { rows } = await pool.query(
      `INSERT INTO notifications (message) VALUES ($1) RETURNING id, message, ts`,
      [message]
    );
    const payload = rows[0];
    for (const c of clients) sendSSE(c, 'notification', payload);
  } catch (e) {
    console.error('publishNotification', e);
  }
}

/* ------------ MIDDLEWARES ------------- */
app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(morgan('dev'));

/* ------------ STATIC (Frontend) ------------- */
app.use(express.static(path.join(__dirname, 'public')));

/* ------------ DB INIT ------------- */
async function initDB() {
  if (!pool) {
    console.warn('[WARN] DB s’është konfiguruar – kalojmë inicializimin. Vendos env dhe redeploy.');
    return;
  }
  const ddl = `
  CREATE TABLE IF NOT EXISTS books (
    id SERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    author TEXT NOT NULL,
    cover_url TEXT,
    isbn TEXT UNIQUE,
    created_at TIMESTAMPTZ DEFAULT now()
  );

  CREATE TABLE IF NOT EXISTS inventory (
    id SERIAL PRIMARY KEY,
    book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    quantity INTEGER NOT NULL,
    price NUMERIC(12,2) NOT NULL,
    condition TEXT DEFAULT 'good' CHECK (condition IN ('new','good','used')),
    owner_name TEXT,
    owner_phone TEXT,
    owner_email TEXT,
    created_at TIMESTAMPTZ DEFAULT now()
  );

  CREATE TABLE IF NOT EXISTS listings (
    id SERIAL PRIMARY KEY,
    type TEXT NOT NULL CHECK (type IN ('sell','rent','digital','buy')),
    book_id INTEGER REFERENCES books(id) ON DELETE SET NULL,
    price NUMERIC(12,2),
    quantity INTEGER,
    contact_name TEXT,
    contact_phone TEXT,
    contact_email TEXT,
    created_at TIMESTAMPTZ DEFAULT now()
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id BIGSERIAL PRIMARY KEY,
    message TEXT NOT NULL,
    ts TIMESTAMPTZ DEFAULT now()
  );

  CREATE INDEX IF NOT EXISTS idx_books_search ON books (lower(title), lower(author));
  CREATE INDEX IF NOT EXISTS idx_inventory_book ON inventory(book_id);
  CREATE INDEX IF NOT EXISTS idx_listings_book ON listings(book_id);
  `;
  await pool.query(ddl);
  console.log('DB ready');
}
initDB().catch(err => console.error('DB init error:', err));

/* ------------ HELPERS ------------- */
function likeQuery(term) {
  return `%${term.trim().toLowerCase()}%`;
}
function requireAdmin(req, res, next) {
  if (ADMIN_TOKEN && req.get('X-Admin-Token') === ADMIN_TOKEN) return next();
  return res.status(401).json({ error: 'Unauthorized' });
}
function requireDB(req, res) {
  if (!pool) {
    res.status(503).json({ error: 'Database not configured' });
    return false;
  }
  return true;
}

/* ------------ ROUTES ------------- */
app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

// Books
app.get('/api/books', async (req, res) => {
  if (!requireDB(req, res)) return;
  const { search, withInventory } = req.query;
  if (!search || String(search).trim() === '') return res.json([]);
  try {
    const term = likeQuery(String(search));
    if (withInventory === '1' || withInventory === 'true') {
      const { rows } = await pool.query(
        `SELECT b.id, b.title, b.author, b.cover_url, b.isbn,
                COALESCE(SUM(i.quantity),0)::int AS inventory_total
         FROM books b
         LEFT JOIN inventory i ON i.book_id = b.id
         WHERE lower(b.title) ILIKE $1 OR lower(b.author) ILIKE $1 OR b.isbn ILIKE $2
         GROUP BY b.id
         ORDER BY inventory_total DESC, b.title ASC
         LIMIT 50`, [term, term]
      );
      return res.json(rows);
    } else {
      const { rows } = await pool.query(
        `SELECT id, title, author, cover_url, isbn
         FROM books
         WHERE lower(title) ILIKE $1 OR lower(author) ILIKE $1 OR isbn ILIKE $2
         ORDER BY title ASC LIMIT 50`, [term, term]
      );
      return res.json(rows);
    }
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Search failed' });
  }
});

app.post('/api/books', async (req, res) => {
  if (!requireDB(req, res)) return;
  const { title, author, cover_url, isbn } = req.body || {};
  if (!title || !author) return res.status(400).json({ error: 'title & author required' });
  try {
    let row;
    if (isbn) {
      const q1 = await pool.query('SELECT id FROM books WHERE isbn=$1', [isbn]);
      if (q1.rowCount) row = q1.rows[0];
    }
    if (!row) {
      const q2 = await pool.query(
        'SELECT id FROM books WHERE lower(title)=lower($1) AND lower(author)=lower($2)',
        [title, author]
      );
      if (q2.rowCount) row = q2.rows[0];
    }
    if (!row) {
      const ins = await pool.query(
        'INSERT INTO books (title, author, cover_url, isbn) VALUES ($1,$2,$3,$4) RETURNING id',
        [title, author, cover_url||null, isbn||null]
      );
      row = ins.rows[0];
    }
    return res.status(201).json({ id: row.id });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Create book failed' });
  }
});

// Inventory
app.get('/api/inventory', async (req, res) => {
  if (!requireDB(req, res)) return;
  const { book_id } = req.query;
  try {
    const params = [];
    const where = [];
    if (book_id) { params.push(Number(book_id)); where.push(`i.book_id=$${params.length}`); }
    const sql = `SELECT i.id, i.book_id, i.quantity, i.price::float, i.condition,
                        i.owner_name, i.owner_phone, i.owner_email, i.created_at,
                        b.title, b.author, b.cover_url
                 FROM inventory i
                 JOIN books b ON b.id=i.book_id
                 ${where.length? 'WHERE '+where.join(' AND ') : ''}
                 ORDER BY i.created_at DESC
                 LIMIT 200`;
    const { rows } = await pool.query(sql, params);
    return res.json(rows);
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Inventory fetch failed' });
  }
});

app.post('/api/inventory', async (req, res) => {
  if (!requireDB(req, res)) return;
  const { book_id, quantity, price, condition, owner_name, owner_phone, owner_email } = req.body || {};
  if (!book_id || !quantity || price==null || !owner_name) {
    return res.status(400).json({ error: 'book_id, quantity, price, owner_name required' });
  }
  try {
    const { rows } = await pool.query(
      `INSERT INTO inventory (book_id, quantity, price, condition, owner_name, owner_phone, owner_email)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [book_id, quantity, price, condition||'good', owner_name, owner_phone||null, owner_email||null]
    );
    const b = await pool.query('SELECT title FROM books WHERE id=$1', [book_id]);
    const title = (b.rows[0] && b.rows[0].title) || 'libër';
    const msg = `${owner_name} ofroi ${quantity} kopë "${title}" - ${price} Lekë`;
    await publishNotification(msg);
    return res.status(201).json(rows[0]);
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Create inventory failed' });
  }
});

app.delete('/api/inventory/:id', requireAdmin, async (req, res) => {
  if (!requireDB(req, res)) return;
  try {
    const { rowCount } = await pool.query('DELETE FROM inventory WHERE id=$1', [Number(req.params.id)]);
    if (!rowCount) return res.status(404).json({ error: 'Not found' });
    return res.status(204).end();
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Delete failed' });
  }
});

// Listings
app.get('/api/listings', async (req, res) => {
  if (!requireDB(req, res)) return;
  const { book_id } = req.query;
  try {
    const params = [];
    let where = '';
    if (book_id) { params.push(Number(book_id)); where = `WHERE l.book_id=$${params.length}`; }
    const { rows } = await pool.query(
      `SELECT l.*, b.title, b.author
       FROM listings l
       LEFT JOIN books b ON b.id=l.book_id
       ${where}
       ORDER BY l.created_at DESC
       LIMIT 200`, params
    );
    return res.json(rows);
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Listings fetch failed' });
  }
});

app.post('/api/listings', async (req, res) => {
  if (!requireDB(req, res)) return;
  const { type, book_id, price, quantity, contact_name, contact_phone, contact_email } = req.body || {};
  if (!type || !contact_name) return res.status(400).json({ error: 'type & contact_name required' });
  if (type !== 'buy' && !book_id) return res.status(400).json({ error: 'book_id required for sell/rent/digital' });
  try {
    const { rows } = await pool.query(
      `INSERT INTO listings (type, book_id, price, quantity, contact_name, contact_phone, contact_email)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [type, book_id||null, price||null, quantity||null, contact_name, contact_phone||null, contact_email||null]
    );
    let msg = '';
    if (type === 'buy') {
      msg = `${contact_name} po kërkon një libër (${quantity||1} copë${price?`, ofertë ${price} Lekë`:''})`;
    } else {
      const b = await pool.query('SELECT title FROM books WHERE id=$1', [book_id]);
      const title = (b.rows[0] && b.rows[0].title) || 'libër';
      const act = type==='sell'?'shiti': type==='rent'?'dha me qera': 'ofroi kopje dixhitale për';
      msg = `${contact_name} ${act} "${title}"${price?` - ${price} Lekë`:''}`;
    }
    await publishNotification(msg);
    return res.status(201).json(rows[0]);
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Create listing failed' });
  }
});

app.delete('/api/listings/:id', requireAdmin, async (req, res) => {
  if (!requireDB(req, res)) return;
  try {
    const { rowCount } = await pool.query('DELETE FROM listings WHERE id=$1', [Number(req.params.id)]);
    if (!rowCount) return res.status(404).json({ error: 'Not found' });
    return res.status(204).end();
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Delete failed' });
  }
});

// Notifications
app.get('/api/notifications', async (req, res) => {
  if (!requireDB(req, res)) return;
  try {
    const { rows } = await pool.query('SELECT id, message, ts FROM notifications ORDER BY ts DESC LIMIT 30');
    return res.json(rows);
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Fetch notifications failed' });
  }
});

app.get('/api/notifications/stream', async (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
  });
  res.flushHeaders?.();

  res.write(': sse opened\n\n');

  clients.add(res);
  req.on('close', () => clients.delete(res));

  const hb = setInterval(() => {
    try { res.write(': ping\n\n'); } catch {}
  }, 25000);
  req.on('close', () => clearInterval(hb));
});

// Fallback to index.html for frontend
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Bibloteka API + Frontend gati në port ${PORT}`);
});