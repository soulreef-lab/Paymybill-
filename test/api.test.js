'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openDatabase } = require('../src/db');
const { createApp, parseEuros, normalizeIban } = require('../src/app');
const { hashPassword } = require('../src/auth');

const IBAN = 'IT60X0542811101000000123456';
let server;
let base;
let tmp;
let db;

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmb-test-'));
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO users (name, email, password_hash, role) VALUES ('Admin', 'admin@test.it', ?, 'admin')")
    .run(hashPassword('adminpass1'));
  const app = createApp({ db, uploadDir: path.join(tmp, 'uploads') });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});

after(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Minimal client that keeps its own session cookie. */
function client() {
  let cookie = '';
  return async function call(pathname, { method = 'GET', body, form } = {}) {
    const headers = cookie ? { cookie } : {};
    let payload;
    if (form) payload = form;
    else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + pathname, { method, headers, body: payload });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('json') ? await res.json() : await res.text();
    return { status: res.status, data };
  };
}

function billForm(overrides = {}) {
  const fields = {
    title: 'Bolletta della luce',
    category: 'bolletta',
    description: 'Non riesco a pagare la bolletta di questo mese, rischio il distacco.',
    amount: '120,50',
    creditor_name: 'Energia SpA',
    creditor_iban: 'IT60 X054 2811 1010 0000 0123 456',
    payment_ref: 'Fattura 42',
    due_date: '2030-01-31',
    ...overrides,
  };
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) form.append(k, v);
  if (overrides.noFile !== true) {
    form.append('document', new Blob(['%PDF-1.4 test'], { type: 'application/pdf' }), 'bolletta.pdf');
  }
  return form;
}

test('parseEuros and normalizeIban', () => {
  assert.equal(parseEuros('12,5'), 1250);
  assert.equal(parseEuros('0.01'), 1);
  assert.equal(parseEuros(100), 10000);
  assert.equal(parseEuros('0'), null);
  assert.equal(parseEuros('-5'), null);
  assert.equal(parseEuros('1.234'), null);
  assert.equal(parseEuros('abc'), null);
  assert.equal(normalizeIban('it60 x054 2811 1010 0000 0123 456'), IBAN);
  assert.equal(normalizeIban('IT61X0542811101000000123456'), null);
});

test('full flow: request → review → donations → paid', async () => {
  const giulia = client();
  const ricco = client();
  const altro = client();
  const admin = client();
  const anon = client();

  let r = await giulia('/auth/register', { method: 'POST', body: { name: 'Giulia', email: 'g@test.it', password: 'password1', role: 'requester' } });
  assert.equal(r.status, 201);
  r = await ricco('/auth/register', { method: 'POST', body: { name: 'Mr Ricco', email: 'r@test.it', password: 'password1', role: 'donor' } });
  assert.equal(r.status, 201);
  await altro('/auth/register', { method: 'POST', body: { name: 'Altra', email: 'a@test.it', password: 'password1', role: 'donor' } });

  // Nobody can self-register as admin.
  r = await anon('/auth/register', { method: 'POST', body: { name: 'Hacker', email: 'h@test.it', password: 'password1', role: 'admin' } });
  assert.equal(r.status, 400);

  // Donors cannot upload requests.
  r = await ricco('/requests', { method: 'POST', form: billForm() });
  assert.equal(r.status, 403);

  // Validation.
  r = await giulia('/requests', { method: 'POST', form: billForm({ noFile: true }) });
  assert.equal(r.status, 400);
  r = await giulia('/requests', { method: 'POST', form: billForm({ creditor_iban: 'IT00 1234' }) });
  assert.equal(r.status, 400);

  r = await giulia('/requests', { method: 'POST', form: billForm() });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const id = r.data.request.id;
  assert.equal(r.data.request.status, 'pending_review');
  assert.equal(r.data.request.amount_cents, 12050);
  assert.equal(r.data.request.creditor_iban, IBAN);

  // Not visible publicly until approved.
  r = await anon(`/requests/${id}`);
  assert.equal(r.status, 404);
  r = await ricco(`/requests/${id}/pledges`, { method: 'POST', body: { amount: '10' } });
  assert.equal(r.status, 404);

  r = await admin('/auth/login', { method: 'POST', body: { email: 'admin@test.it', password: 'adminpass1' } });
  assert.equal(r.status, 200);
  r = await admin('/admin/requests');
  assert.equal(r.data.requests.length, 1);
  r = await admin(`/requests/${id}/document`);
  assert.equal(r.status, 200);
  assert.match(r.data, /%PDF/);
  r = await admin(`/admin/requests/${id}/approve`, { method: 'POST' });
  assert.equal(r.data.request.status, 'open');

  // Public view hides IBAN and document.
  r = await anon(`/requests/${id}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.request.creditor_iban, undefined);
  r = await ricco(`/requests/${id}/document`);
  assert.equal(r.status, 403);

  r = await anon('/requests');
  assert.equal(r.data.requests.length, 1);

  // Partial donation, then overshoot rejected, then cover the rest.
  r = await altro(`/requests/${id}/pledges`, { method: 'POST', body: { amount: '20,50', message: 'Forza!', anonymous: true } });
  assert.equal(r.status, 201);
  assert.equal(r.data.request.raised_cents, 2050);
  r = await ricco(`/requests/${id}/pledges`, { method: 'POST', body: { amount: '1000' } });
  assert.equal(r.status, 400);
  r = await giulia(`/requests/${id}/pledges`, { method: 'POST', body: { amount: '1' } });
  assert.equal(r.status, 403);
  r = await ricco(`/requests/${id}/pledges`, { method: 'POST', body: { cover_all: true } });
  assert.equal(r.status, 201);
  assert.equal(r.data.pledged_cents, 10000);
  assert.equal(r.data.fully_funded, true);
  assert.equal(r.data.request.status, 'funded');

  // Closed to further pledges.
  r = await altro(`/requests/${id}/pledges`, { method: 'POST', body: { amount: '1' } });
  assert.equal(r.status, 409);

  // Anonymous donor name hidden publicly.
  r = await anon(`/requests/${id}`);
  assert.deepEqual(r.data.pledges.map((p) => p.donor_name).sort(), ['Benefattore anonimo', 'Mr Ricco']);

  // Cannot delete once funded.
  r = await giulia(`/requests/${id}`, { method: 'DELETE' });
  assert.equal(r.status, 409);

  r = await admin(`/admin/requests/${id}/mark-paid`, { method: 'POST' });
  assert.equal(r.data.request.status, 'paid');

  r = await anon('/stats');
  assert.deepEqual(r.data, { donated_cents: 12050, bills_paid: 1, bills_open: 0, donors: 2 });

  r = await anon('/leaderboard');
  assert.deepEqual(r.data.donors.map((d) => d.name), ['Mr Ricco']);

  r = await ricco('/me/pledges');
  assert.equal(r.data.total_cents, 10000);
  r = await giulia('/me/requests');
  assert.equal(r.data.requests[0].status, 'paid');
});

test('reject flow and owner deletion', async () => {
  const marco = client();
  const admin = client();
  await marco('/auth/register', { method: 'POST', body: { name: 'Marco', email: 'm@test.it', password: 'password1', role: 'requester' } });
  await admin('/auth/login', { method: 'POST', body: { email: 'admin@test.it', password: 'adminpass1' } });

  let r = await marco('/requests', { method: 'POST', form: billForm({ anonymous: 'true' }) });
  const id = r.data.request.id;
  r = await admin(`/admin/requests/${id}/reject`, { method: 'POST', body: {} });
  assert.equal(r.status, 400);
  r = await admin(`/admin/requests/${id}/reject`, { method: 'POST', body: { reason: 'Documento illeggibile' } });
  assert.equal(r.data.request.status, 'rejected');
  r = await marco(`/requests/${id}`);
  assert.equal(r.data.request.reject_reason, 'Documento illeggibile');
  assert.equal(r.data.request.requester_name, 'Marco');
  r = await marco(`/requests/${id}`, { method: 'DELETE' });
  assert.equal(r.status, 200);
  r = await marco(`/requests/${id}`);
  assert.equal(r.status, 404);
});

test('login errors and logout', async () => {
  const c = client();
  let r = await c('/auth/login', { method: 'POST', body: { email: 'admin@test.it', password: 'wrong-pass' } });
  assert.equal(r.status, 401);
  r = await c('/auth/login', { method: 'POST', body: { email: 'admin@test.it', password: 'adminpass1' } });
  assert.equal(r.data.user.role, 'admin');
  r = await c('/auth/logout', { method: 'POST' });
  r = await c('/me');
  assert.equal(r.data.user, null);
});
