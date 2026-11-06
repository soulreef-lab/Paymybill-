'use strict';

// Popola il database con utenti e richieste di esempio (solo per sviluppo).
const fs = require('node:fs');
const path = require('node:path');
const { openDatabase } = require('./src/db');
const { hashPassword } = require('./src/auth');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const db = openDatabase(path.join(DATA_DIR, 'paymybill.db'));
const uploads = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(uploads, { recursive: true });

if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0) {
  console.log('Il database contiene già dati: seed saltato. Cancella la cartella data/ per ripartire da zero.');
  process.exit(0);
}

const PASSWORD = 'password123';
const pw = hashPassword(PASSWORD);
const addUser = db.prepare('INSERT INTO users (name, email, password_hash, role, bio, tax_code) VALUES (?, ?, ?, ?, ?, ?)');
const id = (r) => Number(r.lastInsertRowid);

const admin = id(addUser.run('Verificatore PayMyBill', 'admin@paymybill.local', pw, 'admin', '', ''));
const giulia = id(addUser.run('Giulia R.', 'giulia@example.com', pw, 'requester', 'Mamma di due bambini, lavoro part-time.', ''));
const marco = id(addUser.run('Marco T.', 'marco@example.com', pw, 'requester', 'Ho perso il lavoro a marzo.', ''));
const ricco = id(addUser.run('Leonardo De Paperis', 'leonardo@example.com', pw, 'donor', 'Ho avuto fortuna. Ora tocca restituire.', 'DPRLRD70A01F205X'));
const filantropa = id(addUser.run('Fondazione Aurora', 'aurora@example.com', pw, 'donor', 'Aiutiamo le famiglie a restare a galla.', '12345678901'));

// Un piccolo PDF segnaposto come documento.
const pdf = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 144]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n';

const addReq = db.prepare(`
  INSERT INTO requests (user_id, title, category, description, amount_cents, creditor_name, creditor_iban,
                        payment_ref, due_date, anonymous, status, document_file, document_name, document_mime, reviewed_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'application/pdf', datetime('now'))
`);
const iban = 'IT60X0542811101000000123456';
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
let n = 0;
function req(user, title, cat, desc, euros, creditor, due, status, anon = 0) {
  const file = `seed-${++n}.pdf`;
  fs.writeFileSync(path.join(uploads, file), pdf);
  return id(addReq.run(user, title, cat, desc, euros * 100, creditor, iban, `Fattura n. ${1000 + n}`, due, anon, status, file, 'bolletta.pdf'));
}

const r1 = req(giulia, 'Bolletta del gas dell\'inverno', 'bolletta',
  'Con il freddo di gennaio la bolletta è arrivata a più del doppio del solito. Non riesco a pagarla tutta insieme e rischio il distacco.',
  386.4, 'Gas Italia S.p.A.', day(9), 'open');
req(marco, 'Due mesi di affitto arretrati', 'affitto',
  'Ho perso il lavoro e sto facendo colloqui. Il proprietario mi ha dato tempo fino a fine mese prima di avviare lo sfratto.',
  1300, 'Immobiliare Rossi', day(21), 'open');
req(giulia, 'Apparecchio ortodontico per mia figlia', 'salute',
  'Il dentista ha detto che è necessario. Il preventivo è stato diviso in rate, questa è la prima.',
  450, 'Studio Dentistico Sorriso', day(35), 'open', 1);
req(marco, 'Rata del prestito per l\'auto', 'prestito',
  'Uso l\'auto per andare ai colloqui di lavoro fuori città. Mi manca questa rata per non finire in segnalazione.',
  289, 'Finanziaria Veloce', day(5), 'open');
const r5 = req(giulia, 'Bolletta della luce di dicembre', 'bolletta',
  'Bolletta della luce del bimestre novembre-dicembre.', 142.9, 'Energia Chiara', day(-10), 'paid');
req(marco, 'Multa per la revisione scaduta', 'multa',
  'Non avevo i soldi per la revisione e ho preso la multa.', 173, 'Comune di Milano', day(40), 'pending_review');

const addPledge = db.prepare(`
  INSERT INTO pledges (request_id, donor_id, amount_cents, method, message, anonymous, no_relation, donor_name, donor_tax_code)
  VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)
`);
addPledge.run(r1, filantropa, 15000, 'transfer', 'Coraggio, Giulia!', 1, 'Fondazione Aurora', '12345678901');
const p2 = addPledge.run(r5, ricco, 14290, 'card', 'Pagata tutta. Buone feste.', 1, 'Leonardo De Paperis', 'DPRLRD70A01F205X');
addPledge.run(null, ricco, 50000, 'transfer', 'Per chi ne ha più bisogno.', 0, 'Leonardo De Paperis', 'DPRLRD70A01F205X');
db.prepare('INSERT INTO tips (user_id, pledge_id, amount_cents) VALUES (?, ?, ?)').run(ricco, p2.lastInsertRowid, 1500);
db.prepare("UPDATE requests SET paid_at = datetime('now') WHERE id = ?").run(r5);

console.log('Dati demo creati. Password per tutti gli account:', PASSWORD);
console.log('  admin@paymybill.local  (verificatore)');
console.log('  giulia@example.com, marco@example.com  (chiedono aiuto)');
console.log('  leonardo@example.com, aurora@example.com  (benefattori)');
void admin;
