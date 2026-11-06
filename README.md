# PayMyBill

Piattaforma dove chi è in difficoltà economica carica **bollette, affitti, rate di prestiti, spese mediche, multe** e altre spese che non riesce a pagare, e dove **benefattori e filantropi** possono saldarle per suo conto — in parte o per intero.

I soldi **non passano mai dal richiedente**: ogni richiesta indica il creditore (con IBAN e causale) e il pagamento viene effettuato direttamente a lui. Questo riduce le truffe e dà al benefattore la certezza di cosa sta pagando.

## Come funziona

1. **Chi chiede aiuto** si registra, carica la spesa con il documento (PDF o foto), l'importo, il creditore e la scadenza. Può scegliere di restare anonimo.
2. **Un verificatore** controlla il documento e approva (o respinge, con motivazione) la richiesta.
3. La richiesta diventa pubblica: **i benefattori** possono pagare tutto con un clic (“Paga tutto”) o contribuire con una parte, lasciando un messaggio e scegliendo se donare in anonimo.
4. Quando l'importo è raggiunto la richiesta passa a **Finanziata**; il verificatore effettua il bonifico al creditore e la segna come **Pagata**.

Stati di una richiesta: `pending_review → open → funded → paid` (oppure `rejected`).

### Fondazione, ricevute e Fondo generale
- I benefattori donano alla **Fondazione PayMyBill ETS**, che paga il creditore ed emette una **ricevuta di erogazione liberale** (art. 83 D.Lgs. 117/2017) per ogni donazione, con nome e codice fiscale del benefattore.
- Per donare a una richiesta specifica il benefattore deve dichiarare di **non avere legami** con chi riceve l'aiuto.
- Il **Fondo generale** raccoglie donazioni non legate a una richiesta; il verificatore le assegna alle richieste aperte ("Copri con il Fondo generale").
- **Sostienici**: contributo volontario alla piattaforma (PayMyBill S.r.l. SB), da solo o come percentuale aggiunta a una donazione. Non è deducibile e non compare sulla ricevuta.
- Pagine informative: *Come donare*, *Vantaggi fiscali* (con calcolatore detrazione/deduzione), *La Fondazione* (criteri di scelta e trasparenza).

Finché `FOUNDATION_TAX_CODE` non è impostato, le ricevute escono come **fac-simile**. Variabili per i dati reali: `FOUNDATION_NAME`, `FOUNDATION_TAX_CODE`, `FOUNDATION_RUNTS`, `FOUNDATION_ADDRESS`, `FOUNDATION_IBAN`, `FOUNDATION_EMAIL`, `PLATFORM_COMPANY` (vedi `src/foundation.js`). Le aliquote usate dal calcolatore sono in `public/app.js` (`IRPEF`, `IRES`).

Se hai un database creato con una versione precedente, cancella la cartella `data/` e riesegui `npm run seed`.

### Privacy
- IBAN, causale e documento sono visibili **solo al richiedente e ai verificatori**; i benefattori vedono il badge “Documento verificato”.
- I documenti sono salvati fuori dalla cartella pubblica e serviti solo dopo il controllo dei permessi.
- Le donazioni anonime non compaiono nella classifica dei benefattori.

## Avvio rapido

Richiede **Node.js 22.5+** (usa il modulo integrato `node:sqlite`, nessun database esterno).

```bash
npm install
npm run seed     # facoltativo: crea utenti e richieste di esempio
npm start        # http://localhost:3000
```

Account demo (password `password123`):

| Email | Ruolo |
|---|---|
| `admin@paymybill.local` | Verificatore |
| `giulia@example.com`, `marco@example.com` | Chiedono aiuto |
| `leonardo@example.com`, `aurora@example.com` | Benefattori |

Variabili d'ambiente: `PORT` (default 3000), `DATA_DIR` (default `./data`, contiene database e documenti caricati), `NODE_ENV=production` (attiva i cookie `Secure`).

Gli account verificatore non si possono creare dalla registrazione pubblica: vanno inseriti direttamente nel database (vedi `seed.js`).

## Demo senza server

`npm run build:demo` crea `demo/paymybill-demo.html`: un unico file che contiene tutta l'interfaccia e un'API simulata nel browser (`demo/mock-api.js`). Una barra in alto permette di passare in un clic da un account all'altro (richiedente, benefattore, verificatore). I dati restano solo nel browser di chi la apre.

## Test

```bash
npm test
```

## Struttura

```
server.js        avvio del server
seed.js          dati demo
src/db.js        schema SQLite
src/auth.js      password (scrypt), sessioni con cookie HttpOnly
src/app.js       API REST (Express) + upload documenti (multer)
public/          interfaccia web (HTML/CSS/JS senza framework)
test/            test delle API (node:test)
```

### API principali

| Metodo | Percorso | Chi |
|---|---|---|
| `POST` | `/api/auth/register`, `/api/auth/login`, `/api/auth/logout` | tutti |
| `GET` | `/api/requests?status=&category=&q=&sort=` | tutti |
| `GET` | `/api/requests/:id` | tutti (le richieste non pubbliche solo proprietario/verificatore) |
| `POST` | `/api/requests` (multipart, campo `document`) | richiedente |
| `POST` | `/api/requests/:id/pledges` `{amount \| cover_all, method, no_relation, tip}` | benefattore |
| `POST` | `/api/fund/donations` `{amount, method, tip}` | benefattore |
| `GET` | `/api/fund` | tutti |
| `POST` | `/api/tips` `{amount}` | tutti |
| `GET` | `/api/me/receipts/:id` | benefattore (o verificatore) |
| `PATCH` | `/api/me` `{name, tax_code}` | utente loggato |
| `POST` | `/api/admin/requests/:id/allocate-fund` | verificatore |
| `GET` | `/api/me/requests`, `/api/me/pledges` | utente loggato |
| `POST` | `/api/admin/requests/:id/approve` \| `reject` \| `mark-paid` | verificatore |
| `GET` | `/api/stats`, `/api/leaderboard` | tutti |

## Cosa manca per andare in produzione

Questo è un MVP funzionante, ma i **pagamenti sono simulati**: una “donazione” registra l'impegno del benefattore, non addebita una carta. Prima di gestire soldi veri servono:

- **Un fornitore di pagamenti** (es. Stripe, Adyen, Mangopay) per incassare dai benefattori e pagare i creditori, idealmente con un conto di pagamento segregato / escrow.
- **Verifica dell'identità (KYC)** di richiedenti e benefattori e controlli antiriciclaggio (AML) come richiesto dalla normativa.
- **Inquadramento legale e fiscale**: le donazioni tra privati, la gestione di fondi per conto terzi e l'eventuale deducibilità richiedono una consulenza (es. forma di ente del Terzo Settore o partnership con un istituto di pagamento).
- Rate limiting sul login, notifiche email, recupero password, GDPR (consenso, cancellazione dati) e backup del database.
