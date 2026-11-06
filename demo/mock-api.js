'use strict';

/*
 * In-browser stand-in for the PayMyBill API, used only by the standalone demo
 * (demo/build.js). It mirrors the rules in src/app.js with data kept in memory
 * (and in localStorage when available). No real money, no real accounts.
 */
(() => {
  const STORAGE_KEY = 'paymybill-demo-v1';
  const CATEGORIES = {
    bolletta: 'Bolletta (luce, gas, acqua)',
    affitto: 'Affitto / mutuo',
    prestito: 'Rata di prestito',
    salute: 'Spese mediche',
    scuola: 'Scuola e istruzione',
    multa: 'Multe e tasse',
    altro: 'Altro',
  };
  const PUBLIC = ['open', 'funded', 'paid'];
  const IBAN = 'IT60X0542811101000000123456';

  const now = (offsetDays = 0) =>
    new Date(Date.now() + offsetDays * 864e5).toISOString().slice(0, 19).replace('T', ' ');
  const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

  function seed() {
    const users = [
      { id: 1, name: 'Verificatore PayMyBill', email: 'admin@paymybill.local', role: 'admin', bio: '' },
      { id: 2, name: 'Giulia R.', email: 'giulia@example.com', role: 'requester', bio: 'Mamma di due bambini, lavoro part-time.' },
      { id: 3, name: 'Marco T.', email: 'marco@example.com', role: 'requester', bio: 'Ho perso il lavoro a marzo.' },
      { id: 4, name: 'Leonardo De Paperis', email: 'leonardo@example.com', role: 'donor', bio: 'Ho avuto fortuna. Ora tocca restituire.' },
      { id: 5, name: 'Fondazione Aurora', email: 'aurora@example.com', role: 'donor', bio: 'Aiutiamo le famiglie a restare a galla.' },
    ].map((u) => ({ ...u, password: 'password123', created_at: now(-60) }));
    let id = 0;
    const req = (user_id, title, category, description, euros, creditor_name, due, status, anonymous = false) => ({
      id: ++id, user_id, title, category, description, amount_cents: Math.round(euros * 100), creditor_name,
      creditor_iban: IBAN, payment_ref: `Fattura n. ${1000 + id}`, due_date: due, anonymous, status,
      reject_reason: '', document_name: 'bolletta.pdf', created_at: now(-10 + id),
      reviewed_at: status === 'pending_review' ? null : now(-9 + id), paid_at: status === 'paid' ? now(-1) : null,
    });
    const requests = [
      req(2, 'Bolletta del gas dell\'inverno', 'bolletta', 'Con il freddo di gennaio la bolletta è arrivata a più del doppio del solito. Non riesco a pagarla tutta insieme e rischio il distacco.', 386.4, 'Gas Italia S.p.A.', day(9), 'open'),
      req(3, 'Due mesi di affitto arretrati', 'affitto', 'Ho perso il lavoro e sto facendo colloqui. Il proprietario mi ha dato tempo fino a fine mese prima di avviare lo sfratto.', 1300, 'Immobiliare Rossi', day(21), 'open'),
      req(2, 'Apparecchio ortodontico per mia figlia', 'salute', 'Il dentista ha detto che è necessario. Il preventivo è stato diviso in rate, questa è la prima.', 450, 'Studio Dentistico Sorriso', day(35), 'open', true),
      req(3, 'Rata del prestito per l\'auto', 'prestito', 'Uso l\'auto per andare ai colloqui di lavoro fuori città. Mi manca questa rata per non finire in segnalazione.', 289, 'Finanziaria Veloce', day(5), 'open'),
      req(2, 'Bolletta della luce di dicembre', 'bolletta', 'Bolletta della luce del bimestre novembre-dicembre.', 142.9, 'Energia Chiara', day(-10), 'paid'),
      req(3, 'Multa per la revisione scaduta', 'multa', 'Non avevo i soldi per la revisione e ho preso la multa.', 173, 'Comune di Milano', day(40), 'pending_review'),
    ];
    const pledges = [
      { id: 1, request_id: 1, donor_id: 5, amount_cents: 15000, message: 'Coraggio, Giulia!', anonymous: false, created_at: now(-2) },
      { id: 2, request_id: 5, donor_id: 4, amount_cents: 14290, message: 'Pagata tutta. Buone feste.', anonymous: false, created_at: now(-3) },
    ];
    return { users, requests, pledges, sessionUserId: null, nextId: { users: 6, requests: 7, pledges: 3 } };
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) return JSON.parse(raw);
    } catch { /* storage unavailable */ }
    return seed();
  }
  let db = load();
  function save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(db)); } catch { /* ignore */ }
  }

  const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
  const me = () => db.users.find((u) => u.id === db.sessionUserId) || null;
  const publicUser = (u) => u && { id: u.id, name: u.name, email: u.email, role: u.role, bio: u.bio, created_at: u.created_at };
  const need = (...roles) => {
    const u = me();
    if (!u) fail(401, 'Devi effettuare l\'accesso.');
    if (roles.length && !roles.includes(u.role)) fail(403, 'Non hai i permessi per questa operazione.');
    return u;
  };

  function parseEuros(value) {
    const str = String(value ?? '').trim().replace(',', '.');
    if (!/^\d{1,9}(\.\d{1,2})?$/.test(str)) return null;
    const [int, dec = ''] = str.split('.');
    const cents = Number(int) * 100 + Number(dec.padEnd(2, '0'));
    return cents > 0 ? cents : null;
  }
  function normalizeIban(value) {
    const iban = String(value || '').replace(/\s+/g, '').toUpperCase();
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return null;
    const numeric = (iban.slice(4) + iban.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
    let rem = 0;
    for (const d of numeric) rem = (rem * 10 + Number(d)) % 97;
    return rem === 1 ? iban : null;
  }
  function text(value, field, min, max) {
    const s = String(value ?? '').trim();
    if (s.length < min) fail(400, `Il campo "${field}" è obbligatorio${min > 1 ? ` (almeno ${min} caratteri)` : ''}.`);
    if (s.length > max) fail(400, `Il campo "${field}" è troppo lungo (max ${max} caratteri).`);
    return s;
  }
  const bool = (v) => v === true || v === 'true' || v === 'on' || v === '1';

  const raised = (r) => db.pledges.filter((p) => p.request_id === r.id).reduce((s, p) => s + p.amount_cents, 0);
  const donors = (r) => new Set(db.pledges.filter((p) => p.request_id === r.id).map((p) => p.donor_id)).size;

  function present(r, viewer) {
    const owner = db.users.find((u) => u.id === r.user_id);
    const isOwner = viewer && viewer.id === r.user_id;
    const isAdmin = viewer && viewer.role === 'admin';
    const got = raised(r);
    const out = {
      id: r.id, title: r.title, category: r.category, category_label: CATEGORIES[r.category],
      description: r.description, amount_cents: r.amount_cents, raised_cents: got,
      remaining_cents: Math.max(0, r.amount_cents - got), donors_count: donors(r),
      creditor_name: r.creditor_name, due_date: r.due_date, status: r.status, anonymous: r.anonymous,
      requester_name: r.anonymous && !isOwner && !isAdmin ? 'Anonimo' : owner.name,
      has_document: true, created_at: r.created_at, reviewed_at: r.reviewed_at, paid_at: r.paid_at,
      is_mine: !!isOwner,
    };
    if (isOwner || isAdmin) {
      Object.assign(out, { creditor_iban: r.creditor_iban, payment_ref: r.payment_ref, reject_reason: r.reject_reason, document_name: r.document_name });
    }
    return out;
  }

  function findRequest(id, viewer) {
    const r = db.requests.find((x) => x.id === Number(id));
    const visible = r && (PUBLIC.includes(r.status) || (viewer && (viewer.id === r.user_id || viewer.role === 'admin')));
    if (!visible) fail(404, 'Richiesta non trovata.');
    return r;
  }

  const routes = [
    ['GET', /^\/me$/, () => ({ user: publicUser(me()) })],
    ['GET', /^\/meta$/, () => ({ categories: CATEGORIES })],
    ['POST', /^\/auth\/login$/, (_m, body) => {
      const u = db.users.find((x) => x.email === String(body.email || '').trim().toLowerCase());
      if (!u || u.password !== body.password) fail(401, 'Email o password non corretti.');
      db.sessionUserId = u.id;
      return { user: publicUser(u) };
    }],
    ['POST', /^\/auth\/register$/, (_m, body) => {
      const name = text(body.name, 'Nome', 2, 80);
      const email = text(body.email, 'Email', 3, 200).toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Indirizzo email non valido.');
      if (String(body.password || '').length < 8) fail(400, 'La password deve avere almeno 8 caratteri.');
      if (!['requester', 'donor'].includes(body.role)) fail(400, 'Scegli se vuoi chiedere aiuto o aiutare.');
      if (db.users.some((u) => u.email === email)) fail(409, 'Esiste già un account con questa email.');
      const u = { id: db.nextId.users++, name, email, password: body.password, role: body.role, bio: text(body.bio, 'Bio', 0, 500), created_at: now() };
      db.users.push(u);
      db.sessionUserId = u.id;
      return { user: publicUser(u) };
    }],
    ['POST', /^\/auth\/logout$/, () => { db.sessionUserId = null; return { ok: true }; }],
    ['GET', /^\/stats$/, () => ({
      donated_cents: db.pledges.reduce((s, p) => s + p.amount_cents, 0),
      bills_paid: db.requests.filter((r) => r.status === 'paid').length,
      bills_open: db.requests.filter((r) => r.status === 'open').length,
      donors: new Set(db.pledges.map((p) => p.donor_id)).size,
    })],
    ['GET', /^\/requests$/, (_m, _b, q) => {
      const status = q.get('status') || 'open';
      let list = db.requests.filter((r) => (status === 'all' ? PUBLIC.includes(r.status) : r.status === status));
      if (q.get('category')) list = list.filter((r) => r.category === q.get('category'));
      if (q.get('q')) {
        const needle = q.get('q').toLowerCase();
        list = list.filter((r) => [r.title, r.description, r.creditor_name].some((f) => f.toLowerCase().includes(needle)));
      }
      const sorts = {
        urgent: (a, b) => (a.due_date || '9999').localeCompare(b.due_date || '9999') || b.id - a.id,
        newest: (a, b) => b.id - a.id,
        smallest: (a, b) => (a.amount_cents - raised(a)) - (b.amount_cents - raised(b)) || b.id - a.id,
        largest: (a, b) => b.amount_cents - a.amount_cents || b.id - a.id,
      };
      list.sort(sorts[q.get('sort')] || sorts.urgent);
      return { requests: list.map((r) => present(r, me())) };
    }],
    ['GET', /^\/requests\/(\d+)$/, (m) => {
      const viewer = me();
      const r = findRequest(m[1], viewer);
      const pledges = db.pledges.filter((p) => p.request_id === r.id).sort((a, b) => b.id - a.id).map((p) => ({
        id: p.id, amount_cents: p.amount_cents, message: p.message, created_at: p.created_at,
        donor_name: p.anonymous && viewer?.id !== p.donor_id ? 'Benefattore anonimo' : db.users.find((u) => u.id === p.donor_id).name,
        is_mine: viewer?.id === p.donor_id,
      }));
      return { request: present(r, viewer), pledges };
    }],
    ['GET', /^\/leaderboard$/, () => {
      const totals = new Map();
      for (const p of db.pledges.filter((x) => !x.anonymous)) {
        const t = totals.get(p.donor_id) || { total_cents: 0, bills: new Set() };
        t.total_cents += p.amount_cents;
        t.bills.add(p.request_id);
        totals.set(p.donor_id, t);
      }
      const list = [...totals].map(([id, t]) => {
        const u = db.users.find((x) => x.id === id);
        return { id, name: u.name, bio: u.bio, total_cents: t.total_cents, bills_helped: t.bills.size };
      });
      return { donors: list.sort((a, b) => b.total_cents - a.total_cents) };
    }],
    ['POST', /^\/requests$/, (_m, _b, _q, form) => {
      const user = need('requester');
      const f = (k) => form.get(k);
      const title = text(f('title'), 'Titolo', 5, 120);
      const description = text(f('description'), 'Descrizione', 20, 3000);
      const creditor_name = text(f('creditor_name'), 'Creditore', 2, 120);
      const payment_ref = text(f('payment_ref'), 'Riferimento pagamento', 0, 140);
      if (!CATEGORIES[f('category')]) fail(400, 'Scegli una categoria valida.');
      const amount = parseEuros(f('amount'));
      if (!amount) fail(400, 'Importo non valido.');
      if (amount > 10000000) fail(400, 'L\'importo massimo per richiesta è 100.000 €.');
      const iban = normalizeIban(f('creditor_iban'));
      if (!iban) fail(400, 'IBAN del creditore non valido.');
      const file = f('document');
      if (!file || !file.size) fail(400, 'Allega la bolletta o il documento che prova la spesa.');
      if (file.size > 5 * 1024 * 1024) fail(400, 'Il documento supera i 5 MB.');
      const r = {
        id: db.nextId.requests++, user_id: user.id, title, category: f('category'), description,
        amount_cents: amount, creditor_name, creditor_iban: iban, payment_ref, due_date: f('due_date') || null,
        anonymous: bool(f('anonymous')), status: 'pending_review', reject_reason: '', document_name: file.name,
        created_at: now(), reviewed_at: null, paid_at: null,
      };
      db.requests.push(r);
      return { request: present(r, user) };
    }],
    ['GET', /^\/me\/requests$/, () => {
      const user = need('requester');
      return { requests: db.requests.filter((r) => r.user_id === user.id).sort((a, b) => b.id - a.id).map((r) => present(r, user)) };
    }],
    ['DELETE', /^\/requests\/(\d+)$/, (m) => {
      const user = need('requester', 'admin');
      const r = findRequest(m[1], user);
      if (user.role !== 'admin' && r.user_id !== user.id) fail(403, 'Non puoi eliminare questa richiesta.');
      if (raised(r) > 0) fail(409, 'Questa richiesta ha già ricevuto donazioni e non può essere eliminata.');
      db.requests = db.requests.filter((x) => x.id !== r.id);
      return { ok: true };
    }],
    ['POST', /^\/requests\/(\d+)\/pledges$/, (m, body) => {
      const user = need('donor');
      const message = text(body.message, 'Messaggio', 0, 300);
      const r = findRequest(m[1], user);
      if (r.status !== 'open') fail(409, 'Questa richiesta non accetta più donazioni.');
      const remaining = r.amount_cents - raised(r);
      const amount = bool(body.cover_all) ? remaining : parseEuros(body.amount);
      if (!amount) fail(400, 'Importo non valido.');
      if (amount > remaining) fail(400, `Mancano solo ${(remaining / 100).toFixed(2).replace('.', ',')} € per saldare questa spesa.`);
      db.pledges.push({ id: db.nextId.pledges++, request_id: r.id, donor_id: user.id, amount_cents: amount, message, anonymous: bool(body.anonymous), created_at: now() });
      if (amount === remaining) r.status = 'funded';
      return { pledged_cents: amount, fully_funded: amount === remaining, request: present(r, user) };
    }],
    ['GET', /^\/me\/pledges$/, () => {
      const user = need('donor');
      const list = db.pledges.filter((p) => p.donor_id === user.id).sort((a, b) => b.id - a.id).map((p) => {
        const r = db.requests.find((x) => x.id === p.request_id);
        return { ...p, request_id: r.id, title: r.title, status: r.status, category: r.category };
      });
      return { pledges: list, total_cents: list.reduce((s, p) => s + p.amount_cents, 0) };
    }],
    ['GET', /^\/admin\/requests$/, (_m, _b, q) => {
      const user = need('admin');
      const status = q.get('status') || 'pending_review';
      return { requests: db.requests.filter((r) => r.status === status).sort((a, b) => a.id - b.id).map((r) => present(r, user)) };
    }],
    ['POST', /^\/admin\/requests\/(\d+)\/(approve|reject|mark-paid)$/, (m, body) => {
      const user = need('admin');
      const r = findRequest(m[1], user);
      const [from, to] = { approve: ['pending_review', 'open'], reject: ['pending_review', 'rejected'], 'mark-paid': ['funded', 'paid'] }[m[2]];
      if (r.status !== from) fail(409, 'Lo stato della richiesta non consente questa operazione.');
      r.reject_reason = to === 'rejected' ? text(body.reason, 'Motivo', 3, 500) : '';
      r.status = to;
      if (to === 'paid') r.paid_at = now(); else r.reviewed_at = now();
      return { request: present(r, user) };
    }],
  ];

  async function api(path, { method = 'GET', body = {}, form } = {}) {
    await new Promise((res) => setTimeout(res, 60)); // feel like a network call
    const [pathname, query = ''] = path.split('?');
    for (const [verb, pattern, handler] of routes) {
      const match = verb === method && pathname.match(pattern);
      if (!match) continue;
      // Work on a copy so a failed request leaves the data untouched.
      const before = JSON.stringify(db);
      try {
        const out = handler(match, body || {}, new URLSearchParams(query), form);
        save();
        renderBar();
        return JSON.parse(JSON.stringify(out));
      } catch (err) {
        db = JSON.parse(before);
        throw err;
      }
    }
    fail(404, 'Endpoint non trovato.');
  }

  // ---------- demo bar: switch account in one click ----------

  const ACCOUNTS = [
    ['giulia@example.com', 'Giulia', 'chiede aiuto'],
    ['leonardo@example.com', 'Leonardo', 'benefattore'],
    ['admin@paymybill.local', 'Verificatore', 'approva e paga'],
  ];

  function renderBar() {
    const bar = document.getElementById('demo-bar');
    if (!bar) return;
    const u = me();
    bar.innerHTML = `
      <div class="demo-inner">
        <span class="demo-tag">Demo</span>
        <span class="demo-label">Prova come:</span>
        ${ACCOUNTS.map(([email, name, role]) => `
          <button type="button" class="demo-acc${u?.email === email ? ' on' : ''}" data-email="${email}" aria-pressed="${u?.email === email}">
            ${name} <small>${role}</small></button>`).join('')}
        <button type="button" class="demo-acc${u ? '' : ' on'}" data-email="" aria-pressed="${!u}">Ospite</button>
        <button type="button" class="demo-reset" id="demo-reset">Ripristina dati</button>
      </div>`;
    bar.querySelectorAll('[data-email]').forEach((b) => {
      b.onclick = () => {
        const target = db.users.find((x) => x.email === b.dataset.email);
        db.sessionUserId = target ? target.id : null;
        save();
        renderBar();
        window.PMB_DEMO.onSessionChange?.(publicUser(me()));
      };
    });
    bar.querySelector('#demo-reset').onclick = () => {
      db = seed();
      save();
      renderBar();
      window.PMB_DEMO.onSessionChange?.(null);
    };
  }

  window.PMB_DEMO = { api, onSessionChange: null };
  document.addEventListener('DOMContentLoaded', renderBar);
  if (document.readyState !== 'loading') renderBar();
})();
