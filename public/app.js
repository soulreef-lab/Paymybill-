'use strict';

(() => {
  const view = document.getElementById('view');
  const nav = document.getElementById('nav');
  const toastEl = document.getElementById('toast');

  const state = { user: null, categories: {} };

  // Demo mode (demo/build.js): the API is simulated in the page and routing stays in memory.
  const DEMO = window.PMB_DEMO || null;
  let demoHash = '#/';
  const currentHash = () => (DEMO ? demoHash : location.hash);

  // ---------- helpers ----------

  const esc = (value) =>
    String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const eur = (cents) =>
    new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format((cents || 0) / 100);

  const date = (iso) => {
    if (!iso) return '—';
    const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : `${iso.replace(' ', 'T')}Z`);
    return d.toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' });
  };

  const daysUntil = (iso) => {
    if (!iso) return null;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    return Math.round((new Date(`${iso}T00:00:00`) - today) / 864e5);
  };

  const STATUS = {
    pending_review: 'In verifica',
    open: 'Aperta',
    funded: 'Finanziata · pagamento in corso',
    paid: 'Pagata ✓',
    rejected: 'Respinta',
  };
  const ROLE = { requester: 'Chiedo aiuto', donor: 'Benefattore', admin: 'Verificatore' };

  // Incremented on every navigation, so a slow page load can't overwrite a newer page.
  let routeSeq = 0;
  const STALE = Symbol('stale');

  async function api(path, { method = 'GET', body, form } = {}) {
    const startSeq = routeSeq;
    const data = await rawApi(path, { method, body, form });
    if (method === 'GET' && startSeq !== routeSeq) throw STALE;
    return data;
  }

  async function rawApi(path, { method, body, form }) {
    if (DEMO) return DEMO.api(path, { method, body, form });
    const opts = { method, headers: {}, credentials: 'same-origin' };
    if (form) opts.body = form;
    else if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(`/api${path}`, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || 'Qualcosa è andato storto.'), { status: res.status });
    return data;
  }

  let toastTimer;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 3200);
  }

  const go = (hash) => {
    if (DEMO) { demoHash = hash; route(); } else location.hash = hash;
  };

  function render(html) {
    view.innerHTML = html;
    view.focus({ preventScroll: true });
  }

  function errorBox(el, err) {
    el.innerHTML = err ? `<div class="error">${esc(err.message || err)}</div>` : '';
  }

  function progress(r) {
    const pct = Math.min(100, Math.round((r.raised_cents / r.amount_cents) * 100));
    return `
      <div class="progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>
      <div class="amounts money">
        <span><strong>${eur(r.raised_cents)}</strong> di ${eur(r.amount_cents)}</span>
        <span class="muted">${pct}%</span>
      </div>`;
  }

  function dueBadge(r) {
    if (r.status !== 'open' || !r.due_date) return '';
    const d = daysUntil(r.due_date);
    if (d < 0) return '<span class="badge urgent">Scaduta</span>';
    if (d <= 7) return `<span class="badge urgent">Scade ${d === 0 ? 'oggi' : `tra ${d} g`}</span>`;
    return '';
  }

  function docLink(r, label, cls = '') {
    if (DEMO) return `<span class="${cls}" title="Nella demo i file non vengono salvati">${label}</span>`;
    return `<a class="${cls}" href="/api/requests/${r.id}/document" target="_blank" rel="noopener">${label}</a>`;
  }

  /** Two-step button: the first click asks for confirmation, the second runs fn. */
  function confirmButton(btn, question, fn) {
    const original = btn.innerHTML;
    let armed = false;
    btn.onclick = () => {
      if (armed) { btn.disabled = true; return fn(); }
      armed = true;
      btn.textContent = question;
      setTimeout(() => { armed = false; btn.innerHTML = original; }, 5000);
    };
  }

  function requestCard(r) {
    return `
      <a class="card req-card" href="#/r/${r.id}">
        <div class="row">
          <span class="badge cat">${esc(r.category_label)}</span>
          ${r.status !== 'open' ? `<span class="badge ${r.status}">${STATUS[r.status]}</span>` : ''}
          ${dueBadge(r)}
        </div>
        <h3>${esc(r.title)}</h3>
        <p class="desc">${esc(r.description)}</p>
        <div class="small muted">Da pagare a <strong>${esc(r.creditor_name)}</strong> · ${esc(r.requester_name)}</div>
        <div class="foot">${progress(r)}</div>
      </a>`;
  }

  // ---------- navigation ----------

  function renderNav() {
    const u = state.user;
    const route = currentHash().split('?')[0] || '#/';
    const link = (href, label) => `<a href="${href}" class="${route === href ? 'active' : ''}">${label}</a>`;
    const items = [link('#/', 'Richieste'), link('#/benefattori', 'Benefattori')];
    if (!u) {
      items.push(link('#/accedi', 'Accedi'), `<a href="#/registrati" class="btn">Registrati</a>`);
    } else {
      if (u.role === 'requester') items.push(link('#/nuova', '+ Carica una spesa'), link('#/dashboard', 'Le mie richieste'));
      if (u.role === 'donor') items.push(link('#/dashboard', 'Le mie donazioni'));
      if (u.role === 'admin') items.push(link('#/admin', 'Verifica'));
      items.push(`<span class="who">${esc(u.name)} · ${ROLE[u.role]}</span>`, '<button type="button" id="logout">Esci</button>');
    }
    nav.innerHTML = items.join('');
    const btn = document.getElementById('logout');
    if (btn) btn.onclick = async () => {
      await api('/auth/logout', { method: 'POST' });
      state.user = null;
      toast('A presto!');
      go('#/');
      renderNav();
    };
  }

  // ---------- views ----------

  async function homeView(params) {
    const filters = {
      q: params.get('q') || '',
      category: params.get('category') || '',
      sort: params.get('sort') || 'urgent',
      status: params.get('status') || 'open',
    };
    const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString();
    const [stats, list] = await Promise.all([api('/stats'), api(`/requests?${qs}`)]);

    const catOptions = Object.entries(state.categories)
      .map(([k, v]) => `<option value="${k}" ${filters.category === k ? 'selected' : ''}>${esc(v)}</option>`).join('');
    const sortOptions = [['urgent', 'Più urgenti'], ['smallest', 'Quasi completate'], ['newest', 'Più recenti'], ['largest', 'Importo più alto']]
      .map(([k, v]) => `<option value="${k}" ${filters.sort === k ? 'selected' : ''}>${v}</option>`).join('');
    const tab = (s, label) => {
      const p = new URLSearchParams(qs); p.set('status', s);
      return `<a href="#/?${p}" class="${filters.status === s ? 'active' : ''}">${label}</a>`;
    };

    const cta = !state.user
      ? `<div class="row"><a class="btn" href="#/registrati?role=requester">Chiedo aiuto</a><a class="btn gold" href="#/registrati?role=donor">Voglio aiutare</a></div>`
      : state.user.role === 'requester'
        ? '<a class="btn" href="#/nuova">Carica una bolletta o un debito</a>'
        : state.user.role === 'donor' ? '<a class="btn gold" href="#richieste">Scegli chi aiutare</a>' : '';

    render(`
      <section class="hero">
        <div>
          <h1>Non riesci a pagare una bolletta? Qualcuno può farlo per te.</h1>
          <p class="lead">Carica la bolletta, l'affitto, la rata o la spesa che non riesci a coprire. Dopo una verifica, benefattori e filantropi possono saldarla — in parte o tutta — pagando direttamente il creditore.</p>
          ${cta}
        </div>
        <div class="card">
          <h2>Come funziona</h2>
          <ol class="steps">
            <li><strong>Carichi la spesa</strong> con il documento (bolletta, contratto, avviso) e l'IBAN del creditore.</li>
            <li><strong>La verifichiamo</strong>: controlliamo che il documento sia autentico prima di pubblicarla.</li>
            <li><strong>Un benefattore la finanzia</strong>, da pochi euro fino all'intero importo.</li>
            <li><strong>Paghiamo il creditore</strong>: i soldi vanno all'ente, mai sul conto di chi chiede.</li>
          </ol>
        </div>
      </section>

      <section class="stats">
        <div class="card stat"><div class="value money">${eur(stats.donated_cents)}</div><div class="label">donati finora</div></div>
        <div class="card stat"><div class="value">${stats.bills_paid}</div><div class="label">spese saldate</div></div>
        <div class="card stat"><div class="value">${stats.bills_open}</div><div class="label">richieste aperte</div></div>
        <div class="card stat"><div class="value">${stats.donors}</div><div class="label">benefattori</div></div>
      </section>

      <section id="richieste">
        <div class="spread"><h2>Richieste di aiuto</h2></div>
        <div class="tabs">${tab('open', 'Da finanziare')}${tab('funded', 'Finanziate')}${tab('paid', 'Pagate')}${tab('all', 'Tutte')}</div>
        <form class="filters" id="filters">
          <input type="search" name="q" placeholder="Cerca per titolo, descrizione o creditore…" value="${esc(filters.q)}" aria-label="Cerca">
          <select name="category" aria-label="Categoria"><option value="">Tutte le categorie</option>${catOptions}</select>
          <select name="sort" aria-label="Ordina">${sortOptions}</select>
          <input type="hidden" name="status" value="${esc(filters.status)}">
        </form>
        ${list.requests.length
          ? `<div class="cards">${list.requests.map(requestCard).join('')}</div>`
          : '<div class="card empty">Nessuna richiesta trovata con questi filtri.</div>'}
      </section>
    `);

    const form = document.getElementById('filters');
    const apply = () => {
      const p = new URLSearchParams(new FormData(form));
      for (const [k, v] of [...p]) if (!v) p.delete(k);
      go(`#/?${p}`);
    };
    form.onchange = apply;
    form.onsubmit = (e) => { e.preventDefault(); apply(); };
    if (currentHash() === '#richieste' || params.toString()) {
      document.getElementById('richieste').scrollIntoView({ block: 'start' });
    }
  }

  async function detailView(id) {
    const { request: r, pledges } = await api(`/requests/${id}`);
    const u = state.user;
    const canDonate = r.status === 'open' && u?.role === 'donor';
    const isAdmin = u?.role === 'admin';
    const remaining = r.remaining_cents;
    const quick = [10, 25, 50].map((pct) => Math.round((remaining * pct) / 100)).filter((c) => c >= 100);

    let side = '';
    if (r.status === 'open') {
      if (canDonate) {
        side = `
          <h2>Paga per conto di ${esc(r.requester_name)}</h2>
          <p class="small muted">Mancano <strong class="money">${eur(remaining)}</strong>. Il pagamento va direttamente a ${esc(r.creditor_name)}.</p>
          <button class="btn gold block" id="cover-all">Paga tutto: ${eur(remaining)}</button>
          <p class="small muted" style="text-align:center;margin:10px 0">oppure contribuisci con una parte</p>
          <form id="pledge-form">
            ${quick.length ? `<div class="quick">${quick.map((c) => `<button type="button" class="btn secondary" data-amount="${(c / 100).toFixed(2)}">${eur(c)}</button>`).join('')}</div>` : ''}
            <div class="field"><label for="amount">Importo (€)</label><input id="amount" name="amount" type="text" inputmode="decimal" placeholder="es. 50" required></div>
            <div class="field"><label for="message">Messaggio di incoraggiamento <span class="hint">(facoltativo)</span></label><textarea id="message" name="message" maxlength="300" style="min-height:70px"></textarea></div>
            <div class="field"><label class="check"><input type="checkbox" name="anonymous"> Dona in forma anonima</label></div>
            <div id="pledge-error"></div>
            <button class="btn block" type="submit">Contribuisci</button>
          </form>`;
      } else if (!u) {
        side = `<h2>Vuoi pagarla tu?</h2><p class="muted">Registrati come benefattore per saldare questa spesa.</p>
                <a class="btn gold block" href="#/registrati?role=donor">Diventa benefattore</a>
                <p class="small muted" style="margin-top:10px">Hai già un account? <a href="#/accedi">Accedi</a></p>`;
      } else if (r.is_mine) {
        side = '<h2>La tua richiesta è online</h2><p class="muted">Condividi questa pagina: ogni contributo arriva direttamente al tuo creditore.</p>';
      } else {
        side = '<p class="muted">Solo i benefattori possono finanziare le richieste.</p>';
      }
    } else {
      const msg = {
        pending_review: 'La richiesta è in attesa di verifica del documento.',
        rejected: `La richiesta è stata respinta${r.reject_reason ? `: <em>${esc(r.reject_reason)}</em>` : '.'}`,
        funded: `Completamente finanziata! Stiamo effettuando il pagamento a ${esc(r.creditor_name)}.`,
        paid: `Pagata a ${esc(r.creditor_name)} il ${date(r.paid_at)}. Grazie a tutti i benefattori!`,
      }[r.status];
      side = `<h2>${STATUS[r.status]}</h2><p>${msg}</p>`;
    }

    let adminBox = '';
    if (isAdmin) {
      adminBox = `<div class="card stack" style="margin-top:16px">
        <h2>Strumenti del verificatore</h2>
        ${r.status === 'pending_review' ? `
          <button class="btn" data-admin="approve">Approva e pubblica</button>
          <form id="reject-form" class="row"><input name="reason" type="text" placeholder="Motivo del rifiuto" required style="flex:1"><button class="btn danger">Respingi</button></form>` : ''}
        ${r.status === 'funded' ? `<button class="btn" data-admin="mark-paid">Segna come pagata al creditore</button>` : ''}
        ${r.raised_cents === 0 ? '<button class="btn secondary" data-admin="delete">Elimina richiesta</button>' : ''}
      </div>`;
    }

    const showPrivate = r.is_mine || isAdmin;
    render(`
      <p><a href="#/">← Tutte le richieste</a></p>
      <div class="detail">
        <article class="card stack">
          <div class="row">
            <span class="badge cat">${esc(r.category_label)}</span>
            <span class="badge ${r.status}">${STATUS[r.status]}</span>
            ${dueBadge(r)}
            ${r.has_document && r.status !== 'pending_review' && r.status !== 'rejected' ? '<span class="badge">Documento verificato</span>' : ''}
          </div>
          <h1>${esc(r.title)}</h1>
          <div class="big-amount money">${eur(r.amount_cents)}</div>
          ${progress(r)}
          <p style="white-space:pre-line">${esc(r.description)}</p>
          <dl class="kv">
            <dt>Richiedente</dt><dd>${esc(r.requester_name)}</dd>
            <dt>Da pagare a</dt><dd>${esc(r.creditor_name)}</dd>
            <dt>Scadenza</dt><dd>${date(r.due_date)}</dd>
            <dt>Pubblicata</dt><dd>${date(r.reviewed_at || r.created_at)}</dd>
            <dt>Benefattori</dt><dd>${r.donors_count}</dd>
            ${showPrivate ? `
              <dt>IBAN creditore</dt><dd><code>${esc(r.creditor_iban)}</code></dd>
              <dt>Causale</dt><dd>${esc(r.payment_ref) || '—'}</dd>
              <dt>Documento</dt><dd>${docLink(r, esc(r.document_name))}</dd>` : ''}
          </dl>
          ${showPrivate ? '<p class="small muted">IBAN, causale e documento sono visibili solo a te e ai verificatori.</p>' : ''}
          ${r.is_mine && r.raised_cents === 0 ? '<button class="btn secondary" data-admin="delete">Ritira la richiesta</button>' : ''}
        </article>
        <aside class="side">
          <div class="card">${side}</div>
          ${adminBox}
          <div class="card" style="margin-top:16px">
            <h2>Chi ha aiutato</h2>
            ${pledges.length ? `<ul class="pledge-list">${pledges.map((p) => `
              <li><div class="spread"><strong>${esc(p.donor_name)}${p.is_mine ? ' (tu)' : ''}</strong><span class="money">${eur(p.amount_cents)}</span></div>
              <div class="small muted">${date(p.created_at)}</div>
              ${p.message ? `<blockquote>“${esc(p.message)}”</blockquote>` : ''}</li>`).join('')}</ul>`
              : '<p class="muted">Ancora nessuno. Potresti essere il primo!</p>'}
          </div>
        </aside>
      </div>
    `);

    const donate = async (body) => {
      const box = document.getElementById('pledge-error');
      try {
        const res = await api(`/requests/${r.id}/pledges`, { method: 'POST', body });
        toast(res.fully_funded ? '🎉 Spesa completamente saldata! Grazie!' : `Grazie! Hai contribuito con ${eur(res.pledged_cents)}.`);
        detailView(id).catch(() => {});
      } catch (err) { if (box) errorBox(box, err); else toast(err.message); }
    };

    const coverAll = document.getElementById('cover-all');
    if (coverAll) confirmButton(coverAll, `Conferma: paga ${eur(remaining)} a ${r.creditor_name}`, () => {
      const form = document.getElementById('pledge-form');
      donate({ cover_all: true, message: form.message.value, anonymous: form.anonymous.checked });
    });
    const pledgeForm = document.getElementById('pledge-form');
    if (pledgeForm) {
      pledgeForm.querySelectorAll('[data-amount]').forEach((b) => { b.onclick = () => { pledgeForm.amount.value = b.dataset.amount.replace('.', ','); }; });
      pledgeForm.onsubmit = (e) => {
        e.preventDefault();
        donate({ amount: pledgeForm.amount.value, message: pledgeForm.message.value, anonymous: pledgeForm.anonymous.checked });
      };
    }

    view.querySelectorAll('[data-admin]').forEach((btn) => {
      const run = async () => {
        const action = btn.dataset.admin;
        try {
          if (action === 'delete') {
            await api(`/requests/${r.id}`, { method: 'DELETE' });
            toast('Richiesta eliminata.');
            return go(isAdmin ? '#/admin' : '#/dashboard');
          }
          await api(`/admin/requests/${r.id}/${action}`, { method: 'POST' });
          toast(action === 'approve' ? 'Richiesta pubblicata.' : 'Segnata come pagata.');
          detailView(id).catch(() => {});
        } catch (err) { toast(err.message); btn.disabled = false; }
      };
      if (btn.dataset.admin === 'delete') confirmButton(btn, 'Clicca di nuovo per eliminare', run);
      else btn.onclick = run;
    });
    const rejectForm = document.getElementById('reject-form');
    if (rejectForm) rejectForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api(`/admin/requests/${r.id}/reject`, { method: 'POST', body: { reason: rejectForm.reason.value } });
        toast('Richiesta respinta.');
        detailView(id).catch(() => {});
      } catch (err) { toast(err.message); }
    };
  }

  function authView(mode, params) {
    const isReg = mode === 'register';
    const role = params.get('role') === 'donor' ? 'donor' : 'requester';
    render(`
      <div class="card" style="max-width:480px;margin:0 auto">
        <h1>${isReg ? 'Crea un account' : 'Bentornato'}</h1>
        <form id="auth-form">
          ${isReg ? `
            <div class="role-picker">
              <label><input type="radio" name="role" value="requester" ${role === 'requester' ? 'checked' : ''}><strong>Chiedo aiuto</strong><span class="small muted">Ho spese che non riesco a pagare</span></label>
              <label><input type="radio" name="role" value="donor" ${role === 'donor' ? 'checked' : ''}><strong>Voglio aiutare</strong><span class="small muted">Pago le spese di chi è in difficoltà</span></label>
            </div>
            <div class="field"><label for="name">Nome</label><input id="name" name="name" type="text" autocomplete="name" required>
              <div class="hint">Viene mostrato pubblicamente (puoi usare solo il nome e l'iniziale del cognome).</div></div>` : ''}
          <div class="field"><label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required></div>
          <div class="field"><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="${isReg ? 'new-password' : 'current-password'}" minlength="8" required></div>
          ${isReg ? '<div class="field"><label for="bio">Qualcosa su di te <span class="hint">(facoltativo)</span></label><textarea id="bio" name="bio" maxlength="500" style="min-height:70px"></textarea></div>' : ''}
          <div id="auth-error"></div>
          <button class="btn block" type="submit">${isReg ? 'Registrati' : 'Accedi'}</button>
        </form>
        <p class="small muted" style="margin-top:14px">${isReg ? 'Hai già un account? <a href="#/accedi">Accedi</a>' : 'Non hai un account? <a href="#/registrati">Registrati</a>'}</p>
      </div>
    `);
    const form = document.getElementById('auth-form');
    form.onsubmit = async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(form));
      try {
        const { user } = await api(isReg ? '/auth/register' : '/auth/login', { method: 'POST', body });
        state.user = user;
        toast(`Ciao ${user.name}!`);
        go(user.role === 'requester' ? (isReg ? '#/nuova' : '#/dashboard') : user.role === 'admin' ? '#/admin' : '#/');
      } catch (err) { errorBox(document.getElementById('auth-error'), err); }
    };
  }

  function newRequestView() {
    if (state.user?.role !== 'requester') {
      return render(`<div class="card empty">Per caricare una spesa devi avere un account di tipo “Chiedo aiuto”. <a href="#/registrati?role=requester">Registrati</a></div>`);
    }
    const cats = Object.entries(state.categories).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
    render(`
      <div class="card" style="max-width:720px;margin:0 auto">
        <h1>Carica una spesa da pagare</h1>
        <p class="muted">Racconta la tua situazione con sincerità. Verificheremo il documento prima di pubblicare la richiesta.</p>
        <form id="new-form">
          <div class="field"><label for="title">Titolo</label><input id="title" name="title" type="text" maxlength="120" placeholder="es. Bolletta della luce di gennaio" required></div>
          <div class="grid-2">
            <div class="field"><label for="category">Categoria</label><select id="category" name="category" required>${cats}</select></div>
            <div class="field"><label for="amount">Importo da pagare (€)</label><input id="amount" name="amount" type="text" inputmode="decimal" placeholder="es. 186,40" required></div>
          </div>
          <div class="field"><label for="description">La tua situazione</label><textarea id="description" name="description" maxlength="3000" placeholder="Perché non riesci a pagare questa spesa? Cosa succede se non viene pagata?" required></textarea><div class="hint">Almeno 20 caratteri.</div></div>
          <h2 style="margin-top:8px">A chi va il pagamento</h2>
          <p class="small muted">Il denaro raccolto viene versato direttamente al creditore, non sul tuo conto.</p>
          <div class="grid-2">
            <div class="field"><label for="creditor_name">Creditore</label><input id="creditor_name" name="creditor_name" type="text" placeholder="es. Enel Energia, proprietario di casa…" required></div>
            <div class="field"><label for="creditor_iban">IBAN del creditore</label><input id="creditor_iban" name="creditor_iban" type="text" placeholder="IT60 X054 2811 1010 0000 0123 456" required><div class="hint">Lo trovi sulla bolletta o sul bollettino.</div></div>
          </div>
          <div class="grid-2">
            <div class="field"><label for="payment_ref">Causale / codice cliente</label><input id="payment_ref" name="payment_ref" type="text" maxlength="140" placeholder="es. Fattura n. 1234, codice cliente…"></div>
            <div class="field"><label for="due_date">Scadenza</label><input id="due_date" name="due_date" type="date"></div>
          </div>
          <div class="field"><label for="document">Documento (bolletta, contratto, avviso)</label><input id="document" name="document" type="file" accept="application/pdf,image/png,image/jpeg,image/webp" required>
            <div class="hint">PDF o immagine, max 5 MB. Sarà visibile solo ai verificatori, non ai benefattori.</div></div>
          <div class="field"><label class="check"><input type="checkbox" name="anonymous" value="true"> Pubblica in forma anonima (il tuo nome non sarà mostrato)</label></div>
          <div id="new-error"></div>
          <button class="btn" type="submit">Invia per la verifica</button>
        </form>
      </div>
    `);
    const form = document.getElementById('new-form');
    form.onsubmit = async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button[type=submit]');
      btn.disabled = true;
      try {
        const { request } = await api('/requests', { method: 'POST', form: new FormData(form) });
        toast('Richiesta inviata! Ti avviseremo dopo la verifica.');
        go(`#/r/${request.id}`);
      } catch (err) {
        errorBox(document.getElementById('new-error'), err);
        btn.disabled = false;
      }
    };
  }

  async function dashboardView() {
    const u = state.user;
    if (!u) return go('#/accedi');
    if (u.role === 'admin') return go('#/admin');

    if (u.role === 'requester') {
      const { requests } = await api('/me/requests');
      const raised = requests.reduce((s, r) => s + r.raised_cents, 0);
      return render(`
        <div class="spread"><h1>Le mie richieste</h1><a class="btn" href="#/nuova">+ Carica una spesa</a></div>
        <p class="muted">Hai ricevuto finora <strong class="money">${eur(raised)}</strong> di aiuti.</p>
        ${requests.length ? `<div class="cards">${requests.map(requestCard).join('')}</div>`
          : '<div class="card empty">Non hai ancora caricato nessuna spesa.<br><br><a class="btn" href="#/nuova">Carica la prima</a></div>'}
      `);
    }

    const { pledges, total_cents } = await api('/me/pledges');
    const helped = new Set(pledges.map((p) => p.request_id)).size;
    render(`
      <h1>Le mie donazioni</h1>
      <section class="stats" style="grid-template-columns:repeat(auto-fit,minmax(180px,1fr))">
        <div class="card stat"><div class="value money">${eur(total_cents)}</div><div class="label">donati in totale</div></div>
        <div class="card stat"><div class="value">${helped}</div><div class="label">persone aiutate</div></div>
      </section>
      ${pledges.length ? `
        <div class="card table-wrap"><table>
          <thead><tr><th>Data</th><th>Richiesta</th><th>Stato</th><th class="num">Importo</th></tr></thead>
          <tbody>${pledges.map((p) => `<tr>
            <td>${date(p.created_at)}</td>
            <td><a href="#/r/${p.request_id}">${esc(p.title)}</a>${p.anonymous ? ' <span class="small muted">(anonima)</span>' : ''}</td>
            <td><span class="badge ${p.status}">${STATUS[p.status]}</span></td>
            <td class="num">${eur(p.amount_cents)}</td></tr>`).join('')}</tbody>
        </table></div>`
        : '<div class="card empty">Non hai ancora pagato nessuna spesa.<br><br><a class="btn gold" href="#/">Scegli chi aiutare</a></div>'}
    `);
  }

  async function adminView(params) {
    if (state.user?.role !== 'admin') return render('<div class="card empty">Area riservata ai verificatori.</div>');
    const status = params.get('status') || 'pending_review';
    const { requests } = await api(`/admin/requests?status=${status}`);
    const tab = (s, label) => `<a href="#/admin?status=${s}" class="${status === s ? 'active' : ''}">${label}</a>`;
    render(`
      <h1>Verifica richieste</h1>
      <p class="muted">Controlla che il documento sia autentico e che importo, creditore e IBAN corrispondano prima di pubblicare.</p>
      <div class="tabs">${tab('pending_review', 'Da verificare')}${tab('funded', 'Da pagare al creditore')}${tab('open', 'Aperte')}${tab('paid', 'Pagate')}${tab('rejected', 'Respinte')}</div>
      ${requests.length ? `
        <div class="card table-wrap"><table>
          <thead><tr><th>#</th><th>Richiesta</th><th>Creditore / IBAN</th><th class="num">Importo</th><th></th></tr></thead>
          <tbody>${requests.map((r) => `<tr>
            <td>${r.id}</td>
            <td><a href="#/r/${r.id}">${esc(r.title)}</a><div class="small muted">${esc(r.requester_name)} · ${esc(r.category_label)} · ${date(r.created_at)}</div></td>
            <td>${esc(r.creditor_name)}<div class="small muted"><code>${esc(r.creditor_iban)}</code>${r.payment_ref ? `<br>${esc(r.payment_ref)}` : ''}</div></td>
            <td class="num">${eur(r.amount_cents)}</td>
            <td>${docLink(r, 'Documento', 'btn secondary')}</td>
          </tr>`).join('')}</tbody>
        </table></div>` : '<div class="card empty">Niente da fare qui. 🎉</div>'}
    `);
  }

  async function leaderboardView() {
    const { donors } = await api('/leaderboard');
    render(`
      <h1>I nostri benefattori</h1>
      <p class="muted">Chi ha scelto di restituire qualcosa. Le donazioni anonime non compaiono in classifica.</p>
      ${donors.length ? `<div class="card table-wrap"><table>
        <thead><tr><th></th><th>Benefattore</th><th class="num">Spese aiutate</th><th class="num">Totale donato</th></tr></thead>
        <tbody>${donors.map((d, i) => `<tr>
          <td class="rank">${i + 1}</td>
          <td><strong>${esc(d.name)}</strong>${d.bio ? `<div class="small muted">${esc(d.bio)}</div>` : ''}</td>
          <td class="num">${d.bills_helped}</td>
          <td class="num">${eur(d.total_cents)}</td></tr>`).join('')}</tbody>
      </table></div>` : '<div class="card empty">Ancora nessun benefattore. Diventa il primo!</div>'}
      ${!state.user ? '<p style="margin-top:20px"><a class="btn gold" href="#/registrati?role=donor">Diventa benefattore</a></p>' : ''}
    `);
  }

  // ---------- router ----------

  async function route() {
    const raw = currentHash().slice(1) || '/';
    const [path, query = ''] = raw.split('?');
    const params = new URLSearchParams(query);
    routeSeq++;
    renderNav();
    try {
      let m;
      if (path === '/' || path === 'richieste') await homeView(params);
      else if ((m = path.match(/^\/r\/(\d+)$/))) await detailView(m[1]);
      else if (path === '/accedi') authView('login', params);
      else if (path === '/registrati') authView('register', params);
      else if (path === '/nuova') newRequestView();
      else if (path === '/dashboard') await dashboardView();
      else if (path === '/admin') await adminView(params);
      else if (path === '/benefattori') await leaderboardView();
      else render('<div class="card empty">Pagina non trovata. <a href="#/">Torna alla home</a></div>');
    } catch (err) {
      if (err === STALE) return;
      if (err.status === 401) return go('#/accedi');
      render(`<div class="card empty">${esc(err.message)}<br><br><a href="#/">Torna alla home</a></div>`);
    }
    const keepScroll = path === 'richieste' || (path === '/' && query);
    if (!keepScroll) window.scrollTo(0, 0);
  }

  if (DEMO) {
    document.addEventListener('click', (e) => {
      const a = e.target.closest('a[href^="#"]');
      if (!a) return;
      e.preventDefault();
      go(a.getAttribute('href'));
    });
    DEMO.onSessionChange = (user) => {
      state.user = user;
      toast(user ? `Ciao ${user.name}! Ora sei: ${ROLE[user.role]}.` : 'Stai navigando come ospite.');
      go(user?.role === 'admin' ? '#/admin' : user?.role === 'requester' ? '#/dashboard' : '#/');
    };
  } else {
    window.addEventListener('hashchange', route);
  }

  (async () => {
    try {
      const [{ user }, { categories }] = await Promise.all([api('/me'), api('/meta')]);
      state.user = user;
      state.categories = categories;
    } catch { /* offline: render anyway */ }
    route();
  })();
})();
