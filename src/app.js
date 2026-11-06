'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const multer = require('multer');

const { transaction } = require('./db');
const {
  hashPassword,
  verifyPassword,
  createSession,
  sessionCookie,
  loadUser,
  requireAuth,
} = require('./auth');

const CATEGORIES = {
  bolletta: 'Bolletta (luce, gas, acqua)',
  affitto: 'Affitto / mutuo',
  prestito: 'Rata di prestito',
  salute: 'Spese mediche',
  scuola: 'Scuola e istruzione',
  multa: 'Multe e tasse',
  altro: 'Altro',
};

const PUBLIC_STATUSES = ['open', 'funded', 'paid'];
const ALLOWED_MIME = {
  'application/pdf': '.pdf',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
};
const MAX_AMOUNT_CENTS = 100_000_00; // 100.000 € per richiesta

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** "12,50" | "12.5" | 12.5 -> 1250. Returns null when invalid. */
function parseEuros(value) {
  const str = String(value ?? '').trim().replace(',', '.');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(str)) return null;
  const [int, dec = ''] = str.split('.');
  const cents = Number(int) * 100 + Number(dec.padEnd(2, '0'));
  return cents > 0 ? cents : null;
}

/** Basic IBAN check (format + mod-97 checksum). */
function normalizeIban(value) {
  const iban = String(value || '').replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return null;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  const numeric = rearranged.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let remainder = 0;
  for (const digit of numeric) remainder = (remainder * 10 + Number(digit)) % 97;
  return remainder === 1 ? iban : null;
}

function text(value, { field, min = 0, max = 2000 }) {
  const str = String(value ?? '').trim();
  if (str.length < min) throw new HttpError(400, `Il campo "${field}" è obbligatorio${min > 1 ? ` (almeno ${min} caratteri)` : ''}.`);
  if (str.length > max) throw new HttpError(400, `Il campo "${field}" è troppo lungo (max ${max} caratteri).`);
  return str;
}

function bool(value) {
  return value === true || value === 'true' || value === '1' || value === 'on' || value === 1;
}

function createApp({ db, uploadDir, secureCookies = false }) {
  fs.mkdirSync(uploadDir, { recursive: true });

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));
  app.use(loadUser(db));
  app.use((_req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'same-origin');
    next();
  });

  const upload = multer({
    storage: multer.diskStorage({
      destination: uploadDir,
      filename: (_req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + ALLOWED_MIME[file.mimetype]),
    }),
    limits: { fileSize: 5 * 1024 * 1024, files: 1 },
    fileFilter: (_req, file, cb) => {
      if (ALLOWED_MIME[file.mimetype]) cb(null, true);
      else cb(new HttpError(400, 'Formato del documento non supportato. Usa PDF, PNG, JPG o WEBP.'));
    },
  });

  // ---------- query helpers ----------

  const raisedSql = '(SELECT COALESCE(SUM(p.amount_cents), 0) FROM pledges p WHERE p.request_id = r.id)';
  const donorsSql = '(SELECT COUNT(DISTINCT p.donor_id) FROM pledges p WHERE p.request_id = r.id)';
  const baseSelect = `
    SELECT r.*, u.name AS owner_name, ${raisedSql} AS raised_cents, ${donorsSql} AS donors_count
    FROM requests r JOIN users u ON u.id = r.user_id
  `;
  const getRequestRow = db.prepare(`${baseSelect} WHERE r.id = ?`);

  /** Shapes a request row for the given viewer, hiding private fields. */
  function present(row, viewer) {
    const isOwner = viewer && viewer.id === row.user_id;
    const isAdmin = viewer && viewer.role === 'admin';
    const out = {
      id: row.id,
      title: row.title,
      category: row.category,
      category_label: CATEGORIES[row.category] || row.category,
      description: row.description,
      amount_cents: row.amount_cents,
      raised_cents: row.raised_cents,
      remaining_cents: Math.max(0, row.amount_cents - row.raised_cents),
      donors_count: row.donors_count,
      creditor_name: row.creditor_name,
      due_date: row.due_date,
      status: row.status,
      anonymous: !!row.anonymous,
      requester_name: row.anonymous && !isOwner && !isAdmin ? 'Anonimo' : row.owner_name,
      has_document: !!row.document_file,
      created_at: row.created_at,
      reviewed_at: row.reviewed_at,
      paid_at: row.paid_at,
      is_mine: !!isOwner,
    };
    if (isOwner || isAdmin) {
      out.creditor_iban = row.creditor_iban;
      out.payment_ref = row.payment_ref;
      out.reject_reason = row.reject_reason;
      out.document_name = row.document_name;
    }
    return out;
  }

  function loadRequest(id, viewer) {
    const row = getRequestRow.get(Number(id));
    if (!row) throw new HttpError(404, 'Richiesta non trovata.');
    const canSee =
      PUBLIC_STATUSES.includes(row.status) ||
      (viewer && (viewer.id === row.user_id || viewer.role === 'admin'));
    if (!canSee) throw new HttpError(404, 'Richiesta non trovata.');
    return row;
  }

  const wrap = (fn) => (req, res, next) => {
    try {
      const out = fn(req, res);
      if (out !== undefined) res.json(out);
    } catch (err) {
      next(err);
    }
  };

  const router = express.Router();

  // ---------- auth ----------

  router.post('/auth/register', wrap((req, res) => {
    const name = text(req.body.name, { field: 'Nome', min: 2, max: 80 });
    const email = text(req.body.email, { field: 'Email', min: 3, max: 200 }).toLowerCase();
    const password = String(req.body.password || '');
    const role = req.body.role;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Indirizzo email non valido.');
    if (password.length < 8) throw new HttpError(400, 'La password deve avere almeno 8 caratteri.');
    if (!['requester', 'donor'].includes(role)) throw new HttpError(400, 'Scegli se vuoi chiedere aiuto o aiutare.');
    const bio = text(req.body.bio, { field: 'Bio', max: 500 });

    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
      throw new HttpError(409, 'Esiste già un account con questa email.');
    }
    const { lastInsertRowid } = db
      .prepare('INSERT INTO users (name, email, password_hash, role, bio) VALUES (?, ?, ?, ?, ?)')
      .run(name, email, hashPassword(password), role, bio);
    const token = createSession(db, lastInsertRowid);
    res.set('Set-Cookie', sessionCookie(token, { secure: secureCookies }));
    res.status(201);
    return { user: { id: Number(lastInsertRowid), name, email, role, bio } };
  }));

  router.post('/auth/login', wrap((req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!user || !verifyPassword(String(req.body.password || ''), user.password_hash)) {
      throw new HttpError(401, 'Email o password non corretti.');
    }
    const token = createSession(db, user.id);
    res.set('Set-Cookie', sessionCookie(token, { secure: secureCookies }));
    return { user: { id: user.id, name: user.name, email: user.email, role: user.role, bio: user.bio } };
  }));

  router.post('/auth/logout', wrap((req, res) => {
    if (req.sessionToken) db.prepare('DELETE FROM sessions WHERE token = ?').run(req.sessionToken);
    res.set('Set-Cookie', sessionCookie('', { secure: secureCookies }));
    return { ok: true };
  }));

  router.get('/me', wrap((req) => ({ user: req.user })));

  // ---------- public ----------

  router.get('/meta', wrap(() => ({ categories: CATEGORIES })));

  router.get('/stats', wrap(() => {
    const s = db.prepare(`
      SELECT
        (SELECT COALESCE(SUM(amount_cents), 0) FROM pledges)                    AS donated_cents,
        (SELECT COUNT(*) FROM requests WHERE status = 'paid')                    AS bills_paid,
        (SELECT COUNT(*) FROM requests WHERE status = 'open')                    AS bills_open,
        (SELECT COUNT(DISTINCT donor_id) FROM pledges)                           AS donors
    `).get();
    return s;
  }));

  router.get('/requests', wrap((req) => {
    const where = [];
    const params = [];
    const status = req.query.status || 'open';
    if (status === 'all') where.push(`r.status IN ('open', 'funded', 'paid')`);
    else if (PUBLIC_STATUSES.includes(status)) { where.push('r.status = ?'); params.push(status); }
    else throw new HttpError(400, 'Stato non valido.');

    if (req.query.category) {
      if (!CATEGORIES[req.query.category]) throw new HttpError(400, 'Categoria non valida.');
      where.push('r.category = ?');
      params.push(req.query.category);
    }
    if (req.query.q) {
      where.push('(r.title LIKE ? OR r.description LIKE ? OR r.creditor_name LIKE ?)');
      const like = `%${String(req.query.q).slice(0, 100)}%`;
      params.push(like, like, like);
    }
    const orders = {
      urgent: "CASE WHEN r.due_date IS NULL THEN 1 ELSE 0 END, r.due_date ASC, r.id DESC",
      newest: 'r.id DESC',
      smallest: `(r.amount_cents - ${raisedSql}) ASC, r.id DESC`,
      largest: 'r.amount_cents DESC, r.id DESC',
    };
    const order = orders[req.query.sort] || orders.urgent;
    const rows = db.prepare(`${baseSelect} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT 200`).all(...params);
    return { requests: rows.map((r) => present(r, req.user)) };
  }));

  router.get('/requests/:id', wrap((req) => {
    const row = loadRequest(req.params.id, req.user);
    const pledges = db.prepare(`
      SELECT p.id, p.amount_cents, p.message, p.anonymous, p.created_at, p.donor_id, u.name AS donor_name
      FROM pledges p JOIN users u ON u.id = p.donor_id
      WHERE p.request_id = ? ORDER BY p.id DESC
    `).all(row.id).map((p) => ({
      id: p.id,
      amount_cents: p.amount_cents,
      message: p.message,
      created_at: p.created_at,
      donor_name: p.anonymous && req.user?.id !== p.donor_id ? 'Benefattore anonimo' : p.donor_name,
      is_mine: req.user?.id === p.donor_id,
    }));
    return { request: present(row, req.user), pledges };
  }));

  router.get('/leaderboard', wrap(() => {
    const rows = db.prepare(`
      SELECT u.id, u.name, u.bio,
             SUM(p.amount_cents) AS total_cents,
             COUNT(DISTINCT p.request_id) AS bills_helped
      FROM pledges p JOIN users u ON u.id = p.donor_id
      WHERE p.anonymous = 0
      GROUP BY u.id ORDER BY total_cents DESC LIMIT 20
    `).all();
    return { donors: rows };
  }));

  // ---------- requester ----------

  router.post('/requests', requireAuth('requester'), (req, res, next) => {
    upload.single('document')(req, res, (uploadErr) => {
      const cleanup = () => req.file && fs.rm(req.file.path, { force: true }, () => {});
      if (uploadErr) { cleanup(); return next(uploadErr); }
      try {
        const b = req.body || {};
        const title = text(b.title, { field: 'Titolo', min: 5, max: 120 });
        const description = text(b.description, { field: 'Descrizione', min: 20, max: 3000 });
        const creditorName = text(b.creditor_name, { field: 'Creditore', min: 2, max: 120 });
        const paymentRef = text(b.payment_ref, { field: 'Riferimento pagamento', max: 140 });
        if (!CATEGORIES[b.category]) throw new HttpError(400, 'Scegli una categoria valida.');
        const amount = parseEuros(b.amount);
        if (!amount) throw new HttpError(400, 'Importo non valido.');
        if (amount > MAX_AMOUNT_CENTS) throw new HttpError(400, 'L\'importo massimo per richiesta è 100.000 €.');
        const iban = normalizeIban(b.creditor_iban);
        if (!iban) throw new HttpError(400, 'IBAN del creditore non valido.');
        let dueDate = null;
        if (b.due_date) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(b.due_date) || Number.isNaN(Date.parse(b.due_date))) {
            throw new HttpError(400, 'Data di scadenza non valida.');
          }
          dueDate = b.due_date;
        }
        if (!req.file) throw new HttpError(400, 'Allega la bolletta o il documento che prova la spesa.');

        const { lastInsertRowid } = db.prepare(`
          INSERT INTO requests (user_id, title, category, description, amount_cents, creditor_name,
                                creditor_iban, payment_ref, due_date, anonymous,
                                document_file, document_name, document_mime)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          req.user.id, title, b.category, description, amount, creditorName,
          iban, paymentRef, dueDate, bool(b.anonymous) ? 1 : 0,
          req.file.filename, path.basename(req.file.originalname).slice(0, 200), req.file.mimetype,
        );
        res.status(201).json({ request: present(getRequestRow.get(lastInsertRowid), req.user) });
      } catch (err) {
        cleanup();
        next(err);
      }
    });
  });

  router.get('/me/requests', requireAuth('requester'), wrap((req) => {
    const rows = db.prepare(`${baseSelect} WHERE r.user_id = ? ORDER BY r.id DESC`).all(req.user.id);
    return { requests: rows.map((r) => present(r, req.user)) };
  }));

  router.delete('/requests/:id', requireAuth('requester', 'admin'), wrap((req) => {
    const row = loadRequest(req.params.id, req.user);
    if (req.user.role !== 'admin' && row.user_id !== req.user.id) throw new HttpError(403, 'Non puoi eliminare questa richiesta.');
    if (row.raised_cents > 0) throw new HttpError(409, 'Questa richiesta ha già ricevuto donazioni e non può essere eliminata.');
    db.prepare('DELETE FROM requests WHERE id = ?').run(row.id);
    if (row.document_file) fs.rm(path.join(uploadDir, row.document_file), { force: true }, () => {});
    return { ok: true };
  }));

  router.get('/requests/:id/document', requireAuth(), (req, res, next) => {
    try {
      const row = loadRequest(req.params.id, req.user);
      if (req.user.role !== 'admin' && row.user_id !== req.user.id) {
        throw new HttpError(403, 'Il documento è visibile solo al richiedente e ai verificatori.');
      }
      if (!row.document_file) throw new HttpError(404, 'Nessun documento allegato.');
      res.set('Content-Type', row.document_mime);
      res.set('Content-Disposition', `inline; filename="${row.document_name.replace(/[^\w.\- ]/g, '_')}"`);
      res.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
      res.sendFile(path.join(uploadDir, row.document_file));
    } catch (err) {
      next(err);
    }
  });

  // ---------- donor ----------

  router.post('/requests/:id/pledges', requireAuth('donor'), wrap((req, res) => {
    const message = text(req.body.message, { field: 'Messaggio', max: 300 });
    const anonymous = bool(req.body.anonymous) ? 1 : 0;

    const result = transaction(db, () => {
      const row = loadRequest(req.params.id, req.user);
      if (row.status !== 'open') throw new HttpError(409, 'Questa richiesta non accetta più donazioni.');
      const remaining = row.amount_cents - row.raised_cents;
      const amount = bool(req.body.cover_all) ? remaining : parseEuros(req.body.amount);
      if (!amount) throw new HttpError(400, 'Importo non valido.');
      if (amount > remaining) {
        throw new HttpError(400, `Mancano solo ${(remaining / 100).toFixed(2).replace('.', ',')} € per saldare questa spesa.`);
      }
      db.prepare('INSERT INTO pledges (request_id, donor_id, amount_cents, message, anonymous) VALUES (?, ?, ?, ?, ?)')
        .run(row.id, req.user.id, amount, message, anonymous);
      if (amount === remaining) db.prepare("UPDATE requests SET status = 'funded' WHERE id = ?").run(row.id);
      return { amount, fullyFunded: amount === remaining, id: row.id };
    });

    res.status(201);
    return {
      pledged_cents: result.amount,
      fully_funded: result.fullyFunded,
      request: present(getRequestRow.get(result.id), req.user),
    };
  }));

  router.get('/me/pledges', requireAuth('donor'), wrap((req) => {
    const rows = db.prepare(`
      SELECT p.id, p.amount_cents, p.message, p.anonymous, p.created_at,
             r.id AS request_id, r.title, r.status, r.category
      FROM pledges p JOIN requests r ON r.id = p.request_id
      WHERE p.donor_id = ? ORDER BY p.id DESC
    `).all(req.user.id);
    const total = rows.reduce((sum, p) => sum + p.amount_cents, 0);
    return { pledges: rows.map((p) => ({ ...p, anonymous: !!p.anonymous })), total_cents: total };
  }));

  // ---------- admin ----------

  router.get('/admin/requests', requireAuth('admin'), wrap((req) => {
    const status = req.query.status || 'pending_review';
    const valid = ['pending_review', 'open', 'funded', 'paid', 'rejected'];
    if (!valid.includes(status)) throw new HttpError(400, 'Stato non valido.');
    const rows = db.prepare(`${baseSelect} WHERE r.status = ? ORDER BY r.id ASC`).all(status);
    return { requests: rows.map((r) => present(r, req.user)) };
  }));

  function transition(from, to, extra = '') {
    return wrap((req) => {
      const row = loadRequest(req.params.id, req.user);
      if (row.status !== from) throw new HttpError(409, 'Lo stato della richiesta non consente questa operazione.');
      let reason = '';
      if (to === 'rejected') reason = text(req.body.reason, { field: 'Motivo', min: 3, max: 500 });
      db.prepare(`UPDATE requests SET status = ?, reject_reason = ?${extra} WHERE id = ?`).run(to, reason, row.id);
      return { request: present(getRequestRow.get(row.id), req.user) };
    });
  }

  router.post('/admin/requests/:id/approve', requireAuth('admin'),
    transition('pending_review', 'open', ", reviewed_at = datetime('now')"));
  router.post('/admin/requests/:id/reject', requireAuth('admin'),
    transition('pending_review', 'rejected', ", reviewed_at = datetime('now')"));
  router.post('/admin/requests/:id/mark-paid', requireAuth('admin'),
    transition('funded', 'paid', ", paid_at = datetime('now')"));

  app.use('/api', router);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Endpoint non trovato.' }));

  app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof multer.MulterError) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Il documento supera i 5 MB.' : 'Errore nel caricamento del file.';
      return res.status(400).json({ error: msg });
    }
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Richiesta non valida.' });
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Errore interno del server.' : err.message });
  });

  return app;
}

module.exports = { createApp, parseEuros, normalizeIban, CATEGORIES };
