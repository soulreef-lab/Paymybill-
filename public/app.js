'use strict';

(() => {
  const view = document.getElementById('view');
  const nav = document.getElementById('nav');
  const toastEl = document.getElementById('toast');

  const state = { user: null, categories: {}, methods: {}, foundation: null };

  // Demo mode (demo/build.js): the API is simulated in the page and routing stays in memory.
  const DEMO = window.PMB_DEMO || null;
  let demoHash = '#/';
  const currentHash = () => (DEMO ? demoHash : location.hash);

  // ---------- helpers ----------

  const esc = (value) =>
    String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const eur = (cents) =>
    new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', useGrouping: 'always' }).format((cents || 0) / 100);

  /** "12,50" -> 1250 cents, or 0 when empty/invalid (client-side preview only). */
  const toCents = (value) => {
    let s = String(value ?? '').trim().replace(/\s|€/g, '');
    // "1.234,56" or "1.000" use the dot for thousands; "12.50" uses it as decimal separator.
    if (s.includes(',') || /\.\d{3}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
    const n = Number(s);
    return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
  };
  const centsToInput = (cents) => (cents / 100).toFixed(2).replace('.', ',');

  const date = (iso, opts = { day: 'numeric', month: 'short', year: 'numeric' }) => {
    if (!iso) return '—';
    const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : `${iso.replace(' ', 'T')}Z`);
    return d.toLocaleDateString('it-IT', opts);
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
  const TIP_OPTIONS = [0, 5, 10, 15];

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
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 3600);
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
    let timer;
    btn.onclick = (e) => {
      e.preventDefault();
      if (armed) { clearTimeout(timer); btn.disabled = true; return fn(() => { btn.disabled = false; armed = false; btn.innerHTML = original; }); }
      armed = true;
      btn.textContent = question;
      timer = setTimeout(() => { armed = false; btn.innerHTML = original; }, 6000);
    };
  }

  function copyButtons(root = view) {
    root.querySelectorAll('[data-copy]').forEach((b) => {
      b.onclick = async () => {
        try {
          await navigator.clipboard.writeText(b.dataset.copy);
          toast('Copiato negli appunti.');
        } catch {
          const target = document.getElementById(b.dataset.target);
          if (target) {
            const range = document.createRange();
            range.selectNodeContents(target);
            const sel = getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
          }
          toast('Seleziona il testo e copialo.');
        }
      };
    });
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

  const F = () => state.foundation || { name: 'Fondazione PayMyBill ETS', platform_company: 'PayMyBill S.r.l. Società Benefit', iban: '', sample: true };

  /**
   * Shared donation fields: payment method, message, anonymity, optional tip
   * and a live summary that separates the deductible donation from the tip.
   */
  function donationFields({ prefix, withRelation }) {
    const methods = Object.entries(state.methods).map(([k, v], i) => `
      <label class="choice"><input type="radio" name="method" value="${k}" ${i === 0 ? 'checked' : ''}>
        <span><strong>${esc(v)}</strong><small>${k === 'card' ? 'Immediato' : 'Ricevi IBAN e causale'}</small></span></label>`).join('');
    const tips = TIP_OPTIONS.map((t) => `
      <label class="chip"><input type="radio" name="tip_pct" value="${t}" ${t === 10 ? 'checked' : ''}><span>${t ? `${t}%` : 'No, grazie'}</span></label>`).join('');
    const u = state.user;
    return `
      <fieldset class="field"><legend>Come vuoi pagare</legend><div class="choices">${methods}</div></fieldset>
      <div class="field"><label for="${prefix}-message">Messaggio di incoraggiamento <span class="hint">(facoltativo)</span></label>
        <textarea id="${prefix}-message" name="message" maxlength="300" style="min-height:64px"></textarea></div>
      <div class="field"><label class="check"><input type="checkbox" name="anonymous"> Dona in forma anonima (non comparirai nella pagina né in classifica)</label></div>
      <fieldset class="field tip-box"><legend>Vuoi aiutare anche PayMyBill a crescere?</legend>
        <p class="small muted">Un contributo facoltativo alla piattaforma, separato dalla donazione. Copre verifiche, pagamenti e server. <strong>Non è deducibile</strong>: va a ${esc(F().platform_company)}.</p>
        <div class="chips">${tips}</div></fieldset>
      ${withRelation ? `<div class="field"><label class="check"><input type="checkbox" name="no_relation" required>
        Dichiaro di non avere legami di parentela, convivenza o d'affari con la persona che riceve l'aiuto.</label></div>` : ''}
      ${u && !u.tax_code ? `<p class="notice small">Per una ricevuta valida ai fini fiscali aggiungi il tuo codice fiscale in <a href="#/dashboard">Le mie donazioni</a>. Puoi farlo anche dopo aver donato.</p>` : ''}
      <div class="summary" id="${prefix}-summary"></div>
      <div id="${prefix}-error"></div>`;
  }

  /** Wires the live summary; returns a function giving { amountCents, tipCents }. */
  function wireDonationSummary(form, prefix, getAmount) {
    const box = document.getElementById(`${prefix}-summary`);
    const calc = () => {
      const amount = getAmount();
      const pct = Number(form.querySelector('[name=tip_pct]:checked')?.value || 0);
      const tip = Math.round((amount * pct) / 100);
      return { amount, tip };
    };
    const update = () => {
      const { amount, tip } = calc();
      box.innerHTML = amount ? `
        <div class="sum-row"><span>Donazione alla ${esc(F().name)} <span class="tag-ok">deducibile</span></span><span class="money">${eur(amount)}</span></div>
        ${tip ? `<div class="sum-row muted"><span>Contributo a PayMyBill <span class="tag-no">non deducibile</span></span><span class="money">${eur(tip)}</span></div>` : ''}
        <div class="sum-row total"><span>Totale</span><span class="money">${eur(amount + tip)}</span></div>` : '';
    };
    form.addEventListener('input', update);
    form.addEventListener('change', update);
    form.addEventListener('submit', (e) => e.preventDefault());
    update();
    return calc;
  }

  function donationBody(form, amount, tip) {
    return {
      amount: centsToInput(amount),
      tip: tip ? centsToInput(tip) : '',
      method: form.querySelector('[name=method]:checked')?.value || 'card',
      message: form.message.value,
      anonymous: form.anonymous.checked,
      no_relation: form.no_relation ? form.no_relation.checked : undefined,
    };
  }

  // ---------- navigation ----------

  function renderNav() {
    const u = state.user;
    const route = currentHash().split('?')[0] || '#/';
    const link = (href, label) => `<a href="${href}" class="${route === href ? 'active' : ''}">${label}</a>`;
    const items = [
      link('#/', 'Richieste'),
      link('#/come-donare', 'Come donare'),
      link('#/vantaggi-fiscali', 'Vantaggi fiscali'),
      link('#/fondazione', 'Fondazione'),
    ];
    if (!u) {
      items.push(link('#/accedi', 'Accedi'), `<a href="#/registrati" class="btn">Registrati</a>`);
    } else {
      if (u.role === 'requester') items.push(link('#/nuova', '+ Carica una spesa'), link('#/dashboard', 'Le mie richieste'));
      if (u.role === 'donor') items.push(link('#/dashboard', 'Le mie donazioni'));
      if (u.role === 'admin') items.push(link('#/admin', 'Verifica'));
      items.push(`<span class="who">${esc(u.name)} · ${ROLE[u.role]}</span>`, '<button type="button" id="logout">Esci</button>');
    }
    items.push(`<a href="#/sostienici" class="support-link ${route === '#/sostienici' ? 'active' : ''}">♥ Sostienici</a>`);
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

  // ---------- home ----------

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
        : state.user.role === 'donor' ? '<div class="row"><a class="btn gold" href="#richieste">Scegli chi aiutare</a><a class="btn secondary" href="#/fondo">Dona al Fondo generale</a></div>' : '';

    render(`
      <section class="hero">
        <div>
          <h1>Non riesci a pagare una bolletta? Qualcuno può farlo per te.</h1>
          <p class="lead">Carica la bolletta, l'affitto, la rata o la spesa che non riesci a coprire. Dopo una verifica, i benefattori donano alla ${esc(F().name)}, che paga direttamente il creditore.</p>
          ${cta}
        </div>
        <div class="card">
          <h2>Come funziona</h2>
          <ol class="steps">
            <li><strong>Carichi la spesa</strong> con il documento (bolletta, contratto, avviso) e l'IBAN del creditore.</li>
            <li><strong>La verifichiamo</strong>: controlliamo che il documento sia autentico prima di pubblicarla.</li>
            <li><strong>Un benefattore dona alla Fondazione</strong>, da pochi euro fino all'intero importo, e riceve la ricevuta per le tasse.</li>
            <li><strong>La Fondazione paga il creditore</strong>: i soldi vanno all'ente, mai sul conto di chi chiede.</li>
          </ol>
        </div>
      </section>

      <section class="perks">
        <a class="perk" href="#/vantaggi-fiscali"><strong>Detraibile o deducibile</strong><span>Detrai il 30% dall'IRPEF o deduci fino al 10% del reddito. Calcola quanto risparmi →</span></a>
        <a class="perk" href="#/come-donare"><strong>Va dritto al creditore</strong><span>La Fondazione paga la bolletta all'ente: sai sempre dove finiscono i tuoi soldi →</span></a>
        <a class="perk" href="#/fondazione"><strong>Ricevuta automatica</strong><span>Per ogni donazione ricevi una ricevuta da conservare per la dichiarazione dei redditi →</span></a>
      </section>

      <section class="stats">
        <div class="card stat"><div class="value money">${eur(stats.donated_cents)}</div><div class="label">donati finora</div></div>
        <div class="card stat"><div class="value">${stats.bills_paid}</div><div class="label">spese saldate</div></div>
        <div class="card stat"><div class="value">${stats.bills_open}</div><div class="label">richieste aperte</div></div>
        <a class="card stat stat-link" href="#/fondazione"><div class="value money">${eur(stats.fund_balance_cents)}</div><div class="label">nel Fondo generale</div></a>
      </section>

      <section id="richieste">
        <div class="spread"><h2>Richieste di aiuto</h2><a class="small" href="#/fondo">Non sai chi scegliere? Dona al Fondo generale →</a></div>
        <div class="tabs">${tab('open', 'Da finanziare')}${tab('funded', 'Finanziate')}${tab('paid', 'Pagate')}${tab('all', 'Tutte')}</div>
        <form class="filters" id="filters">
          <input type="search" id="f-q" name="q" placeholder="Cerca per titolo, descrizione o creditore…" value="${esc(filters.q)}" aria-label="Cerca">
          <select id="f-category" name="category" aria-label="Categoria"><option value="">Tutte le categorie</option>${catOptions}</select>
          <select id="f-sort" name="sort" aria-label="Ordina">${sortOptions}</select>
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

  // ---------- request detail ----------

  async function detailView(id) {
    const { request: r, pledges } = await api(`/requests/${id}`);
    const u = state.user;
    const canDonate = r.status === 'open' && u?.role === 'donor';
    const isAdmin = u?.role === 'admin';
    const remaining = r.remaining_cents;
    const quick = [10, 25, 50].map((pct) => Math.round((remaining * pct) / 100)).filter((c) => c >= 100 && c < remaining);

    let side = '';
    if (r.status === 'open') {
      if (canDonate) {
        side = `
          <h2>Dona per ${esc(r.requester_name)}</h2>
          <p class="small muted">Mancano <strong class="money">${eur(remaining)}</strong>. Doni alla ${esc(F().name)}, che paga ${esc(r.creditor_name)} per conto di chi ha chiesto aiuto.</p>
          <form id="pledge-form">
            <div class="chips amount-chips">
              <label class="chip"><input type="radio" name="preset" value="${remaining}" checked><span>Tutto: ${eur(remaining)}</span></label>
              ${quick.map((c) => `<label class="chip"><input type="radio" name="preset" value="${c}"><span>${eur(c)}</span></label>`).join('')}
              <label class="chip"><input type="radio" name="preset" value="custom"><span>Altro</span></label>
            </div>
            <div class="field" id="custom-wrap" hidden><label for="amount">Importo (€)</label><input id="amount" name="amount" type="text" inputmode="decimal" placeholder="es. 50"></div>
            ${donationFields({ prefix: 'pledge', withRelation: true })}
            <button class="btn gold block" type="submit" id="pledge-submit">Dona</button>
            <p class="small muted center">Ricevi subito la ricevuta. <a href="#/vantaggi-fiscali">Quanto risparmi sulle tasse?</a></p>
          </form>`;
      } else if (!u) {
        side = `<h2>Vuoi pagarla tu?</h2><p class="muted">Registrati come benefattore: doni alla ${esc(F().name)}, che paga il creditore, e ricevi la ricevuta per detrarre o dedurre la donazione.</p>
                <a class="btn gold block" href="#/registrati?role=donor">Diventa benefattore</a>
                <p class="small muted" style="margin-top:10px">Hai già un account? <a href="#/accedi">Accedi</a> · <a href="#/come-donare">Come funziona</a></p>`;
      } else if (r.is_mine) {
        side = '<h2>La tua richiesta è online</h2><p class="muted">Condividi questa pagina: ogni contributo viene versato dalla Fondazione direttamente al tuo creditore.</p>';
      } else {
        side = '<p class="muted">Solo i benefattori possono finanziare le richieste.</p>';
      }
    } else {
      const msg = {
        pending_review: 'La richiesta è in attesa di verifica del documento.',
        rejected: `La richiesta è stata respinta${r.reject_reason ? `: <em>${esc(r.reject_reason)}</em>` : '.'}`,
        funded: `Completamente finanziata! La Fondazione sta effettuando il pagamento a ${esc(r.creditor_name)}.`,
        paid: `La Fondazione ha pagato ${esc(r.creditor_name)} il ${date(r.paid_at)}. Grazie a tutti i benefattori!`,
      }[r.status];
      side = `<h2>${STATUS[r.status]}</h2><p>${msg}</p>`;
    }

    let adminBox = '';
    if (isAdmin) {
      adminBox = `<div class="card stack" style="margin-top:16px">
        <h2>Strumenti del verificatore</h2>
        ${r.status === 'pending_review' ? `
          <button class="btn" data-admin="approve">Approva e pubblica</button>
          <form id="reject-form" class="row"><input id="reject-reason" name="reason" type="text" placeholder="Motivo del rifiuto" required style="flex:1"><button class="btn danger">Respingi</button></form>` : ''}
        ${r.status === 'open' ? `<button class="btn secondary" data-admin="allocate-fund">Copri con il Fondo generale</button>` : ''}
        ${r.status === 'funded' ? `<button class="btn" data-admin="mark-paid">Segna come pagata al creditore</button>` : ''}
        ${r.raised_cents === 0 ? '<button class="btn secondary" data-admin="delete">Elimina richiesta</button>' : ''}
      </div>`;
    }

    const showPrivate = r.is_mine || isAdmin;
    const myPledges = pledges.filter((p) => p.is_mine);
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
            <dt>Paga</dt><dd>${esc(F().name)}</dd>
            ${showPrivate ? `
              <dt>IBAN creditore</dt><dd><code>${esc(r.creditor_iban)}</code></dd>
              <dt>Causale</dt><dd>${esc(r.payment_ref) || '—'}</dd>
              <dt>ISEE</dt><dd>${r.isee ? eur(Math.round(Number(r.isee) * 100)) : 'non indicato'}</dd>
              <dt>Documento</dt><dd>${docLink(r, esc(r.document_name))}</dd>` : ''}
          </dl>
          ${showPrivate ? '<p class="small muted">IBAN, causale, ISEE e documento sono visibili solo a te e ai verificatori.</p>' : ''}
          ${r.is_mine && r.raised_cents === 0 ? '<button class="btn secondary" data-admin="delete">Ritira la richiesta</button>' : ''}
        </article>
        <aside class="side">
          <div class="card">${side}</div>
          ${myPledges.length ? `<div class="card" style="margin-top:16px"><h2>Le tue ricevute</h2>
            <ul class="plain">${myPledges.map((p) => `<li><a href="#/ricevuta/${p.id}">Ricevuta per ${eur(p.amount_cents)}</a> <span class="small muted">· ${date(p.created_at)}</span></li>`).join('')}</ul></div>` : ''}
          ${adminBox}
          <div class="card" style="margin-top:16px">
            <h2>Chi ha aiutato</h2>
            ${r.fund_cents ? `<p class="fund-line"><span><strong>Fondo generale della Fondazione</strong><br><span class="small muted">Donazioni non legate a una richiesta</span></span><span class="money">${eur(r.fund_cents)}</span></p>` : ''}
            ${pledges.length ? `<ul class="pledge-list">${pledges.map((p) => `
              <li><div class="spread"><strong>${esc(p.donor_name)}${p.is_mine ? ' (tu)' : ''}</strong><span class="money">${eur(p.amount_cents)}</span></div>
              <div class="small muted">${date(p.created_at)}</div>
              ${p.message ? `<blockquote>“${esc(p.message)}”</blockquote>` : ''}</li>`).join('')}</ul>`
              : r.fund_cents ? '' : '<p class="muted">Ancora nessuno. Potresti essere il primo!</p>'}
          </div>
        </aside>
      </div>
    `);

    const pledgeForm = document.getElementById('pledge-form');
    if (pledgeForm) {
      const customWrap = document.getElementById('custom-wrap');
      const getAmount = () => {
        const preset = pledgeForm.querySelector('[name=preset]:checked').value;
        return preset === 'custom' ? toCents(pledgeForm.amount.value) : Number(preset);
      };
      pledgeForm.addEventListener('change', () => {
        const custom = pledgeForm.querySelector('[name=preset]:checked').value === 'custom';
        customWrap.hidden = !custom;
        if (custom) pledgeForm.amount.focus();
      });
      const calc = wireDonationSummary(pledgeForm, 'pledge', getAmount);
      const submit = document.getElementById('pledge-submit');
      confirmButton(submit, 'Clicca di nuovo per confermare', async (reset) => {
        const box = document.getElementById('pledge-error');
        errorBox(box, null);
        const { amount, tip } = calc();
        if (!pledgeForm.no_relation.checked) { errorBox(box, 'Conferma la dichiarazione di assenza di legami per continuare.'); return reset(); }
        if (!amount) { errorBox(box, 'Scegli o scrivi un importo.'); return reset(); }
        try {
          const res = await api(`/requests/${r.id}/pledges`, { method: 'POST', body: donationBody(pledgeForm, amount, tip) });
          toast(res.fully_funded ? '🎉 Spesa completamente coperta! Grazie!' : `Grazie! Hai donato ${eur(res.pledged_cents)}.`);
          go(`#/ricevuta/${res.pledge_id}?nuova=1`);
        } catch (err) { errorBox(box, err); reset(); }
      });
    }

    view.querySelectorAll('[data-admin]').forEach((btn) => {
      const run = async (reset) => {
        const action = btn.dataset.admin;
        try {
          if (action === 'delete') {
            await api(`/requests/${r.id}`, { method: 'DELETE' });
            toast('Richiesta eliminata.');
            return go(isAdmin ? '#/admin' : '#/dashboard');
          }
          const res = await api(`/admin/requests/${r.id}/${action}`, { method: 'POST' });
          toast({
            approve: 'Richiesta pubblicata.',
            'mark-paid': 'Segnata come pagata.',
            'allocate-fund': `Assegnati ${eur(res.allocated_cents)} dal Fondo generale.`,
          }[action]);
          detailView(id).catch(() => {});
        } catch (err) { toast(err.message); reset?.(); btn.disabled = false; }
      };
      if (btn.dataset.admin === 'delete') confirmButton(btn, 'Clicca di nuovo per eliminare', run);
      else if (btn.dataset.admin === 'allocate-fund') confirmButton(btn, 'Clicca di nuovo per usare il Fondo', run);
      else btn.onclick = () => run();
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

  // ---------- general fund ----------

  async function fundView() {
    const fund = await api('/fund');
    const u = state.user;
    let form = '';
    if (u?.role === 'donor') {
      form = `
        <form id="fund-form">
          <div class="chips amount-chips">
            ${[2500, 5000, 10000, 25000, 50000].map((c, i) => `<label class="chip"><input type="radio" name="preset" value="${c}" ${i === 1 ? 'checked' : ''}><span>${eur(c)}</span></label>`).join('')}
            <label class="chip"><input type="radio" name="preset" value="custom"><span>Altro</span></label>
          </div>
          <div class="field" id="fund-custom" hidden><label for="fund-amount">Importo (€)</label><input id="fund-amount" name="amount" type="text" inputmode="decimal" placeholder="es. 150"></div>
          ${donationFields({ prefix: 'fund', withRelation: false })}
          <button class="btn gold block" id="fund-submit" type="submit">Dona al Fondo generale</button>
        </form>`;
    } else if (!u) {
      form = `<a class="btn gold block" href="#/registrati?role=donor">Diventa benefattore per donare</a>
              <p class="small muted center" style="margin-top:10px">Hai già un account? <a href="#/accedi">Accedi</a></p>`;
    } else {
      form = '<p class="muted">Solo i benefattori possono donare al Fondo.</p>';
    }
    render(`
      <div class="detail">
        <article class="card prose">
          <p class="eyebrow">Fondo generale</p>
          <h1>Lascia decidere a noi chi aiutare</h1>
          <p>Il Fondo generale raccoglie le donazioni non legate a una richiesta specifica. La ${esc(F().name)} lo usa per coprire le spese più urgenti, scegliendo con i criteri pubblicati nella pagina <a href="#/fondazione">La Fondazione</a>: documento verificato, ISEE, scadenza e rischio di distacco o sfratto.</p>
          <p>È il modo più semplice per donare e quello con meno passaggi per il fisco, perché la scelta del beneficiario spetta interamente alla Fondazione.</p>
          <div class="stats" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));margin:20px 0">
            <div class="stat tile"><div class="value money">${eur(fund.balance_cents)}</div><div class="label">disponibili ora</div></div>
            <div class="stat tile"><div class="value money">${eur(fund.allocated_cents)}</div><div class="label">già assegnati</div></div>
            <div class="stat tile"><div class="value">${fund.donors}</div><div class="label">benefattori del fondo</div></div>
          </div>
          <h2>Ultime assegnazioni</h2>
          ${fund.allocations.length ? `<ul class="plain">${fund.allocations.map((a) => `<li class="spread"><span><a href="#/r/${a.request_id}">${esc(a.title)}</a> <span class="small muted">· ${esc(a.category_label)} · ${date(a.created_at)}</span></span><span class="money">${eur(a.amount_cents)}</span></li>`).join('')}</ul>`
            : '<p class="muted">Ancora nessuna assegnazione.</p>'}
        </article>
        <aside class="side"><div class="card"><h2>Dona al Fondo</h2>${form}</div></aside>
      </div>
    `);
    const f = document.getElementById('fund-form');
    if (!f) return;
    const custom = document.getElementById('fund-custom');
    const getAmount = () => {
      const preset = f.querySelector('[name=preset]:checked').value;
      return preset === 'custom' ? toCents(f.amount.value) : Number(preset);
    };
    f.addEventListener('change', () => { custom.hidden = f.querySelector('[name=preset]:checked').value !== 'custom'; });
    const calc = wireDonationSummary(f, 'fund', getAmount);
    confirmButton(document.getElementById('fund-submit'), 'Clicca di nuovo per confermare', async (reset) => {
      const box = document.getElementById('fund-error');
      const { amount, tip } = calc();
      if (!amount) { errorBox(box, 'Scegli o scrivi un importo.'); return reset(); }
      try {
        const res = await api('/fund/donations', { method: 'POST', body: donationBody(f, amount, tip) });
        toast(`Grazie! Hai donato ${eur(res.pledged_cents)} al Fondo generale.`);
        go(`#/ricevuta/${res.pledge_id}?nuova=1`);
      } catch (err) { errorBox(box, err); reset(); }
    });
  }

  // ---------- receipt ----------

  async function receiptView(id, params) {
    const { receipt: rc, foundation: fd } = await api(`/me/receipts/${id}`);
    const isNew = params.get('nuova') === '1';
    const transferRef = `Donazione ricevuta ${rc.number}`;
    render(`
      ${isNew ? `<div class="card thanks">
        <h1>Grazie, ${esc(rc.donor_name)}!</h1>
        ${rc.method === 'transfer' ? `
          <p>Per completare la donazione fai un bonifico di <strong class="money">${eur(rc.amount_cents)}</strong> con questi dati:</p>
          <dl class="kv bank">
            <dt>Intestatario</dt><dd>${esc(fd.name)}</dd>
            <dt>IBAN</dt><dd><code id="iban-val">${esc(fd.iban)}</code> <button type="button" class="btn secondary tiny" data-copy="${esc(fd.iban.replace(/\s/g, ''))}" data-target="iban-val">Copia</button></dd>
            <dt>Causale</dt><dd><code id="ref-val">${esc(transferRef)}</code> <button type="button" class="btn secondary tiny" data-copy="${esc(transferRef)}" data-target="ref-val">Copia</button></dd>
          </dl>
          <p class="small muted">Appena il bonifico arriva, la Fondazione paga il creditore. Conserva la contabile della banca insieme a questa ricevuta.</p>`
          : `<p>Il pagamento con carta è andato a buon fine. La Fondazione paga il creditore appena la richiesta è coperta.</p>`}
        ${DEMO ? '<p class="small notice">Questa è una demo: nessun pagamento è stato davvero effettuato.</p>' : ''}
        <div class="row"><a class="btn secondary" href="${rc.request_id ? `#/r/${rc.request_id}` : '#/fondo'}">Torna alla richiesta</a><a class="btn secondary" href="#/dashboard">Tutte le mie donazioni</a></div>
      </div>` : `<p><a href="#/dashboard">← Le mie donazioni</a></p>`}

      <article class="receipt ${fd.sample ? 'sample' : ''}">
        ${fd.sample ? '<div class="watermark" aria-hidden="true">FAC-SIMILE</div>' : ''}
        <header class="receipt-head">
          <div>
            <div class="receipt-org">${esc(fd.name)}</div>
            <div class="small">${esc(fd.address)}<br>C.F. ${esc(fd.tax_code)} · RUNTS: ${esc(fd.runts)}<br>${esc(fd.email)}</div>
          </div>
          <div class="receipt-no">
            <div class="label">Ricevuta n.</div>
            <div class="value">${esc(rc.number)}</div>
            <div class="small">${date(rc.date, { day: '2-digit', month: '2-digit', year: 'numeric' })}</div>
          </div>
        </header>
        <h2 class="receipt-title">Ricevuta di erogazione liberale</h2>
        <p>La ${esc(fd.name)} dichiara di aver ricevuto a titolo di erogazione liberale:</p>
        <dl class="kv receipt-kv">
          <dt>Da</dt><dd><strong>${esc(rc.donor_name)}</strong></dd>
          <dt>Codice fiscale</dt><dd>${rc.donor_tax_code ? esc(rc.donor_tax_code) : '<span class="missing">non indicato: <a href="#/dashboard">aggiungilo</a></span>'}</dd>
          <dt>Importo</dt><dd><strong class="money">${eur(rc.amount_cents)}</strong></dd>
          <dt>Modalità</dt><dd>${esc(rc.method_label)} (pagamento tracciabile)</dd>
          <dt>Destinazione</dt><dd>${esc(rc.purpose)}</dd>
        </dl>
        <p class="small">Erogazione liberale a favore di un Ente del Terzo Settore, ai sensi dell'art. 83 del D.Lgs. 117/2017. La Fondazione dichiara di non aver fornito beni o servizi in cambio della donazione. Eventuali contributi alla piattaforma PayMyBill non sono compresi in questa ricevuta.</p>
        ${fd.sample ? '<p class="small sample-note">Fac-simile: i dati della Fondazione sono di esempio. La ricevuta non è valida ai fini fiscali finché la Fondazione non è registrata e configurata.</p>' : ''}
        <footer class="receipt-foot">Documento generato elettronicamente.</footer>
      </article>
      <div class="row receipt-actions">
        ${DEMO ? '<span class="small muted">Nell\'app completa puoi stampare la ricevuta o salvarla in PDF.</span>' : '<button class="btn secondary" type="button" id="print">Stampa o salva in PDF</button>'}
        <a href="#/vantaggi-fiscali">Come usare la ricevuta nella dichiarazione →</a>
      </div>
    `);
    copyButtons();
    const p = document.getElementById('print');
    if (p) p.onclick = () => window.print();
  }

  // ---------- info pages ----------

  function howToDonateView() {
    const fd = F();
    render(`
      <div class="prose-page">
        <p class="eyebrow">Per i benefattori</p>
        <h1>Come donare</h1>
        <p class="lead">Scegli una persona da aiutare o dona al Fondo generale. Il tuo denaro va alla ${esc(fd.name)}, che paga direttamente l'ente creditore. Tu ricevi una ricevuta da usare nella dichiarazione dei redditi.</p>

        <h2>Il percorso dei tuoi soldi</h2>
        <div class="flow" role="list">
          <div class="flow-step" role="listitem"><strong>Tu</strong><span>doni con carta o bonifico</span></div>
          <div class="flow-arrow" aria-hidden="true">→</div>
          <div class="flow-step accent" role="listitem"><strong>${esc(fd.name)}</strong><span>riceve la donazione e ti rilascia la ricevuta</span></div>
          <div class="flow-arrow" aria-hidden="true">→</div>
          <div class="flow-step" role="listitem"><strong>Il creditore</strong><span>gas, luce, affitto, finanziaria: riceve il bonifico</span></div>
        </div>
        <p class="small muted">Chi chiede aiuto non riceve mai denaro sul proprio conto. Così sai esattamente cosa stai pagando, e chi riceve aiuto non rischia di usarlo per altro.</p>

        <h2>Modalità di versamento</h2>
        <div class="two-col">
          <div class="card">
            <h3>Carta di pagamento</h3>
            <p>Credito, debito o prepagata. Il pagamento è immediato e la ricevuta è subito disponibile in <em>Le mie donazioni</em>.</p>
            <p class="small muted">Commissioni del circuito a carico della Fondazione.</p>
          </div>
          <div class="card">
            <h3>Bonifico bancario</h3>
            <p>Dopo aver scelto l'importo ti mostriamo IBAN e causale. Usa sempre la causale indicata, così colleghiamo il bonifico alla tua donazione.</p>
            <dl class="kv">
              <dt>Intestatario</dt><dd>${esc(fd.name)}</dd>
              <dt>IBAN</dt><dd><code id="how-iban">${esc(fd.iban)}</code> <button type="button" class="btn secondary tiny" data-copy="${esc(String(fd.iban).replace(/\s/g, ''))}" data-target="how-iban">Copia</button></dd>
            </dl>
            <p class="small muted">Adatto alle donazioni importanti e alle aziende. Il bonifico arriva in 1 giorno lavorativo (istantaneo se la tua banca lo offre).</p>
          </div>
        </div>
        <p class="notice small">Contanti, ricariche e criptovalute non sono accettati: per essere deducibile la donazione deve essere tracciabile.</p>

        <h2>Cosa succede dopo</h2>
        <ol class="steps">
          <li><strong>Subito</strong>: ricevi la ricevuta numerata, intestata a te con il tuo codice fiscale.</li>
          <li><strong>Quando la richiesta è coperta</strong>: la Fondazione fa il bonifico al creditore con la causale della bolletta.</li>
          <li><strong>A pagamento avvenuto</strong>: la richiesta risulta “Pagata” e lo vedi nella tua area personale.</li>
          <li><strong>Ogni anno</strong>: trovi il riepilogo delle donazioni per la dichiarazione dei redditi.</li>
        </ol>

        <h2>Domande frequenti</h2>
        <details><summary>Posso scegliere chi aiutare?</summary>
          <p>Sì, puoi indicare una richiesta. Per regolamento la decisione finale spetta però alla Fondazione, che verifica il bisogno con criteri pubblici. Se la richiesta viene coperta da altri prima del tuo versamento, la tua donazione va alla richiesta più urgente della stessa categoria o al Fondo generale.</p></details>
        <details><summary>Perché devo dichiarare di non avere legami con chi riceve?</summary>
          <p>Una donazione a un ente è deducibile solo se è davvero a favore dell'ente e delle sue finalità. Pagare la bolletta di un parente passando per la Fondazione sarebbe un regalo a un privato, e non darebbe diritto ad agevolazioni. La dichiarazione protegge te e la Fondazione.</p></details>
        <details><summary>Posso restare anonimo?</summary>
          <p>Sì: il tuo nome non comparirà né sulla richiesta né in classifica. La Fondazione deve comunque conoscere i tuoi dati per emettere la ricevuta.</p></details>
        <details><summary>Cos'è il contributo a PayMyBill?</summary>
          <p>Un'aggiunta facoltativa che sostiene la piattaforma (verifiche dei documenti, pagamenti, server). Va a ${esc(fd.platform_company)}, non alla Fondazione, quindi non è deducibile e non compare sulla ricevuta. Puoi anche lasciarlo a zero.</p></details>
        <details><summary>E se mi serve una ricevuta per la mia azienda?</summary>
          <p>Inserisci la partita IVA o il codice fiscale dell'azienda nel profilo e usa la ragione sociale come nome. Le aziende possono dedurre le donazioni fino al 10% del reddito.</p></details>

        <div class="cta-band">
          <a class="btn gold" href="#/">Scegli una richiesta</a>
          <a class="btn secondary" href="#/fondo">Dona al Fondo generale</a>
          <a href="#/vantaggi-fiscali">Calcola il risparmio fiscale →</a>
        </div>
      </div>
    `);
    copyButtons();
  }

  // IRPEF brackets used for the estimate (2026). Update here if the law changes.
  const IRPEF = [[28000, 23], [50000, 33], [Infinity, 43]];
  const IRES = 24;
  const marginalRate = (income) => IRPEF.find(([limit]) => income <= limit)[1];

  function taxView() {
    render(`
      <div class="prose-page">
        <p class="eyebrow">Per i benefattori</p>
        <h1>Vantaggi fiscali</h1>
        <p class="lead">Le donazioni alla ${esc(F().name)} sono erogazioni liberali a un Ente del Terzo Settore (art. 83, D.Lgs. 117/2017). Puoi recuperarne una parte nella dichiarazione dei redditi.</p>

        <div class="two-col">
          <div class="card">
            <p class="eyebrow">Persone fisiche · opzione A</p>
            <h3>Detrazione del 30%</h3>
            <p>Togli dall'IRPEF il 30% di quanto hai donato, su un massimo di 30.000 € di donazioni all'anno.</p>
            <p class="example">Doni 1.000 € → paghi <strong>300 €</strong> di imposte in meno.</p>
          </div>
          <div class="card">
            <p class="eyebrow">Persone fisiche · opzione B</p>
            <h3>Deduzione fino al 10% del reddito</h3>
            <p>Sottrai la donazione dal reddito, fino al 10% del reddito complessivo dichiarato. Il risparmio dipende dalla tua aliquota: conviene con redditi alti e donazioni importanti. L'eventuale eccedenza si può dedurre negli anni successivi, fino al quarto.</p>
            <p class="example">Reddito 200.000 €, doni 20.000 € → con aliquota del 43% risparmi <strong>8.600 €</strong>.</p>
          </div>
        </div>
        <div class="card" style="margin-top:16px">
          <p class="eyebrow">Aziende e società</p>
          <h3>Deduzione fino al 10% del reddito</h3>
          <p>Le società possono dedurre le donazioni nel limite del 10% del reddito complessivo dichiarato; l'eccedenza è riportabile fino al quarto periodo d'imposta successivo. Intestate la ricevuta alla ragione sociale con la partita IVA.</p>
        </div>
        <p class="small muted">Per la stessa donazione si può scegliere una sola delle due agevolazioni.</p>

        <h2>Calcola quanto risparmi</h2>
        <form class="card calc" id="calc">
          <div class="grid-3">
            <div class="field"><label for="c-who">Chi dona</label>
              <select id="c-who" name="who"><option value="person">Persona fisica</option><option value="company">Azienda (IRES)</option></select></div>
            <div class="field"><label for="c-amount">Donazione annua (€)</label><input id="c-amount" name="amount" type="text" inputmode="decimal" value="1.000"></div>
            <div class="field"><label for="c-income">Reddito annuo (€)</label><input id="c-income" name="income" type="text" inputmode="decimal" value="60.000"></div>
          </div>
          <div id="calc-out" aria-live="polite"></div>
          <p class="small muted">Stima indicativa basata sulle aliquote IRPEF 2026 (23% fino a 28.000 €, 33% fino a 50.000 €, 43% oltre) e sull'IRES al 24%. Non considera addizionali, altre detrazioni o la capienza dell'imposta: verifica sempre con il tuo commercialista o CAF.</p>
        </form>

        <h2>Cosa serve per non perdere il beneficio</h2>
        <ul class="checks">
          <li><strong>Pagamento tracciabile</strong>: carta o bonifico. I contanti non danno diritto all'agevolazione.</li>
          <li><strong>La ricevuta della Fondazione</strong> intestata a te, con il tuo codice fiscale. La trovi in <a href="#/dashboard">Le mie donazioni</a>.</li>
          <li><strong>La prova del pagamento</strong>: estratto conto o contabile del bonifico.</li>
          <li><strong>Nessun legame con chi riceve</strong>: la donazione deve essere a favore dell'ente, non un aiuto a un tuo familiare o socio.</li>
          <li><strong>Conserva tutto</strong> per i controlli dell'Agenzia delle Entrate (in genere fino a cinque anni dopo la dichiarazione).</li>
        </ul>
        <p class="notice small">Il contributo facoltativo alla piattaforma PayMyBill non è una donazione a un ente e non è deducibile.</p>
        <p class="small muted">Queste informazioni sono generali e non sostituiscono una consulenza fiscale. Le regole possono cambiare: fa fede la normativa in vigore nell'anno della donazione.</p>
        <div class="cta-band">
          <a class="btn gold" href="#/">Scegli una richiesta</a>
          <a class="btn secondary" href="#/come-donare">Come donare</a>
        </div>
      </div>
    `);

    const form = document.getElementById('calc');
    const out = document.getElementById('calc-out');
    const update = () => {
      const who = form.who.value;
      const amount = toCents(form.amount.value) / 100;
      const income = toCents(form.income.value) / 100;
      if (!amount || !income) { out.innerHTML = '<p class="muted">Inserisci donazione e reddito.</p>'; return; }
      const deductible = Math.min(amount, income * 0.1);
      const fmt = (n) => eur(Math.round(n * 100));
      if (who === 'company') {
        const saving = deductible * (IRES / 100);
        out.innerHTML = `
          <div class="calc-results">
            <div class="calc-res best"><span class="label">Deduzione (IRES ${IRES}%)</span><span class="value">${fmt(saving)}</span><span class="small">deduci ${fmt(deductible)} su ${fmt(amount)}</span></div>
            <div class="calc-res"><span class="label">Costo reale della donazione</span><span class="value">${fmt(amount - saving)}</span></div>
          </div>
          ${amount > deductible ? `<p class="small">L'eccedenza di ${fmt(amount - deductible)} si può riportare negli anni successivi.</p>` : ''}`;
        return;
      }
      const rate = marginalRate(income);
      const detr = Math.min(amount, 30000) * 0.3;
      const dedu = deductible * (rate / 100);
      const best = detr >= dedu ? 'detr' : 'dedu';
      out.innerHTML = `
        <div class="calc-results">
          <div class="calc-res ${best === 'detr' ? 'best' : ''}"><span class="label">Detrazione 30%</span><span class="value">${fmt(detr)}</span>${amount > 30000 ? '<span class="small">calcolata su 30.000 €</span>' : ''}</div>
          <div class="calc-res ${best === 'dedu' ? 'best' : ''}"><span class="label">Deduzione (aliquota ${rate}%)</span><span class="value">${fmt(dedu)}</span><span class="small">deduci ${fmt(deductible)}</span></div>
          <div class="calc-res"><span class="label">Costo reale della donazione</span><span class="value">${fmt(amount - Math.max(detr, dedu))}</span></div>
        </div>
        <p class="small">Ti conviene la <strong>${best === 'detr' ? 'detrazione del 30%' : 'deduzione dal reddito'}</strong>.</p>`;
    };
    form.addEventListener('input', update);
    form.addEventListener('submit', (e) => e.preventDefault());
    update();
  }

  async function foundationView() {
    const [fund, board] = await Promise.all([api('/fund'), api('/leaderboard')]);
    const fd = F();
    render(`
      <div class="prose-page">
        <p class="eyebrow">Chi siamo</p>
        <h1>${esc(fd.name)}</h1>
        <p class="lead">La Fondazione è l'ente senza scopo di lucro che riceve le donazioni e paga le spese delle persone in difficoltà. La piattaforma è gestita da ${esc(fd.platform_company)}, che non tocca mai le donazioni.</p>
        ${fd.sample ? '<p class="notice small">I dati della Fondazione mostrati qui sono di esempio, in attesa della costituzione e dell\'iscrizione al RUNTS.</p>' : ''}

        <div class="two-col">
          <div class="card">
            <h3>Dati dell'ente</h3>
            <dl class="kv">
              <dt>Denominazione</dt><dd>${esc(fd.name)}</dd>
              <dt>Codice fiscale</dt><dd>${esc(fd.tax_code)}</dd>
              <dt>RUNTS</dt><dd>${esc(fd.runts)}</dd>
              <dt>Sede</dt><dd>${esc(fd.address)}</dd>
              <dt>Contatti</dt><dd>${esc(fd.email)}</dd>
            </dl>
          </div>
          <div class="card">
            <h3>Due soggetti, ruoli separati</h3>
            <p><strong>${esc(fd.name)}</strong> riceve le donazioni, sceglie chi aiutare, paga i creditori ed emette le ricevute.</p>
            <p><strong>${esc(fd.platform_company)}</strong> sviluppa e gestisce l'app. Si sostiene con i contributi volontari alla piattaforma e con i servizi per aziende ed enti.</p>
          </div>
        </div>

        <h2>Come scegliamo chi aiutare</h2>
        <p>Il regolamento della Fondazione stabilisce criteri uguali per tutti. La decisione finale spetta sempre alla Fondazione, anche quando un benefattore indica una richiesta.</p>
        <ul class="checks">
          <li><strong>Documento verificato</strong>: la bolletta o il contratto devono essere autentici e intestati a chi chiede aiuto o al suo nucleo familiare.</li>
          <li><strong>Pagamento solo al creditore</strong>: l'IBAN deve corrispondere a quello indicato sul documento.</li>
          <li><strong>Condizione economica</strong>: la Fondazione può chiedere l'ISEE e dà la precedenza ai valori più bassi.</li>
          <li><strong>Urgenza</strong>: scadenze vicine, rischio di distacco delle utenze, sfratto o segnalazione in centrale rischi.</li>
          <li><strong>Nessun conflitto</strong>: i benefattori dichiarano di non avere legami con chi riceve, e i casi sospetti vengono controllati.</li>
        </ul>

        <h2>Trasparenza</h2>
        <div class="stats" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr))">
          <div class="card stat"><div class="value money">${eur(fund.balance_cents)}</div><div class="label">nel Fondo generale</div></div>
          <div class="card stat"><div class="value money">${eur(fund.allocated_cents)}</div><div class="label">assegnati dal Fondo</div></div>
          <div class="card stat"><div class="value">${board.donors.length}</div><div class="label">benefattori pubblici</div></div>
        </div>
        <p><a href="#/fondo">Vedi le assegnazioni del Fondo generale →</a> · <a href="#/benefattori">Classifica dei benefattori →</a></p>

        <div class="cta-band">
          <a class="btn gold" href="#/fondo">Dona al Fondo generale</a>
          <a class="btn secondary" href="#/come-donare">Come donare</a>
        </div>
      </div>
    `);
  }

  function supportView() {
    const amounts = [500, 1000, 2500, 5000];
    render(`
      <div class="detail">
        <article class="card prose">
          <p class="eyebrow">Sostieni PayMyBill</p>
          <h1>Aiutaci a crescere</h1>
          <p>Ogni euro donato per le bollette va alla Fondazione e da lì al creditore, senza commissioni trattenute da noi. Per far funzionare l'app però servono persone e strumenti:</p>
          <ul class="checks">
            <li><strong>Verifica dei documenti</strong>: ogni richiesta è controllata a mano prima di essere pubblicata.</li>
            <li><strong>Pagamenti sicuri</strong>: commissioni dei circuiti e dei bonifici verso i creditori.</li>
            <li><strong>Sviluppo e server</strong>: tenere l'app veloce, sicura e rispettosa della privacy.</li>
          </ul>
          <p>Con un piccolo contributo ci aiuti a raggiungere più famiglie.</p>
          <p class="notice small">Il contributo va a ${esc(F().platform_company)}: non è una donazione alla Fondazione e non è deducibile né detraibile. Se vuoi un beneficio fiscale, <a href="#/fondo">dona al Fondo generale</a>.</p>
        </article>
        <aside class="side"><div class="card">
          <h2>Il tuo contributo</h2>
          <form id="tip-form">
            <div class="chips amount-chips">
              ${amounts.map((c, i) => `<label class="chip"><input type="radio" name="preset" value="${c}" ${i === 1 ? 'checked' : ''}><span>${eur(c)}</span></label>`).join('')}
              <label class="chip"><input type="radio" name="preset" value="custom"><span>Altro</span></label>
            </div>
            <div class="field" id="tip-custom" hidden><label for="tip-amount">Importo (€)</label><input id="tip-amount" name="amount" type="text" inputmode="decimal" placeholder="es. 15"></div>
            <div class="field"><label for="tip-message">Un messaggio per il team <span class="hint">(facoltativo)</span></label><textarea id="tip-message" name="message" maxlength="300" style="min-height:64px"></textarea></div>
            <div id="tip-error"></div>
            <button class="btn gold block" id="tip-submit" type="submit">Sostieni PayMyBill</button>
          </form>
        </div></aside>
      </div>
    `);
    const f = document.getElementById('tip-form');
    const custom = document.getElementById('tip-custom');
    const btn = document.getElementById('tip-submit');
    const amount = () => {
      const p = f.querySelector('[name=preset]:checked').value;
      return p === 'custom' ? toCents(f.amount.value) : Number(p);
    };
    const label = () => { btn.textContent = amount() ? `Sostieni PayMyBill con ${eur(amount())}` : 'Sostieni PayMyBill'; };
    f.addEventListener('change', () => { custom.hidden = f.querySelector('[name=preset]:checked').value !== 'custom'; label(); });
    f.addEventListener('input', label);
    label();
    f.onsubmit = async (e) => {
      e.preventDefault();
      const box = document.getElementById('tip-error');
      if (!amount()) return errorBox(box, 'Scegli o scrivi un importo.');
      btn.disabled = true;
      try {
        const res = await api('/tips', { method: 'POST', body: { amount: centsToInput(amount()), message: f.message.value } });
        render(`<div class="card thanks" style="max-width:560px;margin:0 auto">
          <h1>Grazie di cuore!</h1>
          <p>Il tuo contributo di <strong>${eur(res.tip_cents)}</strong> ci aiuta a far arrivare PayMyBill a più famiglie.</p>
          ${DEMO ? '<p class="small notice">Questa è una demo: nessun pagamento è stato davvero effettuato.</p>' : ''}
          <a class="btn" href="#/">Torna alle richieste</a></div>`);
      } catch (err) { errorBox(box, err); btn.disabled = false; }
    };
  }

  // ---------- auth ----------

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
              <label><input type="radio" name="role" value="donor" ${role === 'donor' ? 'checked' : ''}><strong>Voglio aiutare</strong><span class="small muted">Dono per pagare le spese di chi è in difficoltà</span></label>
            </div>
            <div class="field"><label for="name">Nome</label><input id="name" name="name" type="text" autocomplete="name" required>
              <div class="hint" id="name-hint">Viene mostrato pubblicamente (puoi usare solo il nome e l'iniziale del cognome).</div></div>` : ''}
          <div class="field"><label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required></div>
          <div class="field"><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="${isReg ? 'new-password' : 'current-password'}" minlength="8" required></div>
          ${isReg ? `
            <div class="field" id="tax-field"><label for="tax_code">Codice fiscale o partita IVA <span class="hint">(per le ricevute, puoi aggiungerlo dopo)</span></label>
              <input id="tax_code" name="tax_code" type="text" autocomplete="off" maxlength="16" style="text-transform:uppercase"></div>
            <div class="field"><label for="bio">Qualcosa su di te <span class="hint">(facoltativo)</span></label><textarea id="bio" name="bio" maxlength="500" style="min-height:70px"></textarea></div>` : ''}
          <div id="auth-error"></div>
          <button class="btn block" type="submit">${isReg ? 'Registrati' : 'Accedi'}</button>
        </form>
        <p class="small muted" style="margin-top:14px">${isReg ? 'Hai già un account? <a href="#/accedi">Accedi</a>' : 'Non hai un account? <a href="#/registrati">Registrati</a>'}</p>
      </div>
    `);
    const form = document.getElementById('auth-form');
    const taxField = document.getElementById('tax-field');
    const syncRole = () => {
      if (!taxField) return;
      const isDonor = form.querySelector('[name=role]:checked').value === 'donor';
      taxField.hidden = !isDonor;
      document.getElementById('name-hint').textContent = isDonor
        ? 'Nome e cognome (o ragione sociale) come devono comparire sulla ricevuta.'
        : 'Viene mostrato pubblicamente (puoi usare solo il nome e l\'iniziale del cognome).';
    };
    if (isReg) { form.addEventListener('change', syncRole); syncRole(); }
    form.onsubmit = async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(form));
      if (body.role !== 'donor') delete body.tax_code;
      try {
        const { user } = await api(isReg ? '/auth/register' : '/auth/login', { method: 'POST', body });
        state.user = user;
        toast(`Ciao ${user.name}!`);
        go(user.role === 'requester' ? (isReg ? '#/nuova' : '#/dashboard') : user.role === 'admin' ? '#/admin' : '#/');
      } catch (err) { errorBox(document.getElementById('auth-error'), err); }
    };
  }

  // ---------- requester ----------

  function newRequestView() {
    if (state.user?.role !== 'requester') {
      return render(`<div class="card empty">Per caricare una spesa devi avere un account di tipo “Chiedo aiuto”. <a href="#/registrati?role=requester">Registrati</a></div>`);
    }
    const cats = Object.entries(state.categories).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
    render(`
      <div class="card" style="max-width:720px;margin:0 auto">
        <h1>Carica una spesa da pagare</h1>
        <p class="muted">Racconta la tua situazione con sincerità. La ${esc(F().name)} verificherà il documento prima di pubblicare la richiesta.</p>
        <form id="new-form">
          <div class="field"><label for="title">Titolo</label><input id="title" name="title" type="text" maxlength="120" placeholder="es. Bolletta della luce di gennaio" required></div>
          <div class="grid-2">
            <div class="field"><label for="category">Categoria</label><select id="category" name="category" required>${cats}</select></div>
            <div class="field"><label for="amount">Importo da pagare (€)</label><input id="amount" name="amount" type="text" inputmode="decimal" placeholder="es. 186,40" required></div>
          </div>
          <div class="field"><label for="description">La tua situazione</label><textarea id="description" name="description" maxlength="3000" placeholder="Perché non riesci a pagare questa spesa? Cosa succede se non viene pagata?" required></textarea><div class="hint">Almeno 20 caratteri.</div></div>
          <h2 style="margin-top:8px">A chi va il pagamento</h2>
          <p class="small muted">La Fondazione verserà il denaro raccolto direttamente al creditore, non sul tuo conto.</p>
          <div class="grid-2">
            <div class="field"><label for="creditor_name">Creditore</label><input id="creditor_name" name="creditor_name" type="text" placeholder="es. Enel Energia, proprietario di casa…" required></div>
            <div class="field"><label for="creditor_iban">IBAN del creditore</label><input id="creditor_iban" name="creditor_iban" type="text" placeholder="IT60 X054 2811 1010 0000 0123 456" required><div class="hint">Lo trovi sulla bolletta o sul bollettino.</div></div>
          </div>
          <div class="grid-2">
            <div class="field"><label for="payment_ref">Causale / codice cliente</label><input id="payment_ref" name="payment_ref" type="text" maxlength="140" placeholder="es. Fattura n. 1234, codice cliente…"></div>
            <div class="field"><label for="due_date">Scadenza</label><input id="due_date" name="due_date" type="date"></div>
          </div>
          <div class="grid-2">
            <div class="field"><label for="isee">Valore ISEE (€) <span class="hint">(facoltativo)</span></label><input id="isee" name="isee" type="text" inputmode="decimal" placeholder="es. 8500">
              <div class="hint">Aiuta la Fondazione a dare la precedenza a chi ha più bisogno. Lo vedono solo i verificatori.</div></div>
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
        const fd = new FormData(form);
        fd.set('isee', String(fd.get('isee') || '').replace(/\./g, ''));
        const { request } = await api('/requests', { method: 'POST', form: fd });
        toast('Richiesta inviata! Ti avviseremo dopo la verifica.');
        go(`#/r/${request.id}`);
      } catch (err) {
        errorBox(document.getElementById('new-error'), err);
        btn.disabled = false;
      }
    };
  }

  // ---------- dashboards ----------

  async function dashboardView() {
    const u = state.user;
    if (!u) return go('#/accedi');
    if (u.role === 'admin') return go('#/admin');

    if (u.role === 'requester') {
      const { requests } = await api('/me/requests');
      const raised = requests.reduce((s, r) => s + r.raised_cents, 0);
      return render(`
        <div class="spread"><h1>Le mie richieste</h1><a class="btn" href="#/nuova">+ Carica una spesa</a></div>
        <p class="muted">Hai ricevuto finora <strong class="money">${eur(raised)}</strong> di aiuti, versati dalla Fondazione ai tuoi creditori.</p>
        ${requests.length ? `<div class="cards">${requests.map(requestCard).join('')}</div>`
          : '<div class="card empty">Non hai ancora caricato nessuna spesa.<br><br><a class="btn" href="#/nuova">Carica la prima</a></div>'}
      `);
    }

    const { pledges, total_cents, by_year, tips_cents } = await api('/me/pledges');
    const helped = new Set(pledges.filter((p) => p.request_id).map((p) => p.request_id)).size;
    render(`
      <div class="spread"><h1>Le mie donazioni</h1><div class="row"><a class="btn gold" href="#/">Aiuta qualcuno</a><a class="btn secondary" href="#/fondo">Fondo generale</a></div></div>
      <section class="stats" style="grid-template-columns:repeat(auto-fit,minmax(170px,1fr))">
        <div class="card stat"><div class="value money">${eur(total_cents)}</div><div class="label">donati alla Fondazione</div></div>
        <div class="card stat"><div class="value">${helped}</div><div class="label">persone aiutate direttamente</div></div>
        <div class="card stat"><div class="value money">${eur(tips_cents)}</div><div class="label">contributi a PayMyBill</div></div>
      </section>

      <div class="dash-grid">
        <div class="card">
          <h2>Riepilogo per la dichiarazione</h2>
          ${by_year.length ? `<div class="table-wrap"><table>
            <thead><tr><th>Anno</th><th class="num">Donato</th><th class="num">Detrazione 30%*</th></tr></thead>
            <tbody>${by_year.map((y) => `<tr><td>${y.year}</td><td class="num">${eur(y.total_cents)}</td><td class="num">${eur(Math.round(Math.min(y.total_cents, 3000000) * 0.3))}</td></tr>`).join('')}</tbody>
          </table></div>
          <p class="small muted">* Stima. In alternativa puoi dedurre fino al 10% del reddito: <a href="#/vantaggi-fiscali">confronta le opzioni</a>. I contributi a PayMyBill non sono inclusi.</p>`
          : '<p class="muted">Le tue donazioni compariranno qui, raggruppate per anno.</p>'}
        </div>
        <form class="card" id="profile-form">
          <h2>Dati per le ricevute</h2>
          <div class="field"><label for="p-name">Nome e cognome o ragione sociale</label><input id="p-name" name="name" type="text" value="${esc(u.name)}" required></div>
          <div class="field"><label for="p-tax">Codice fiscale o partita IVA</label><input id="p-tax" name="tax_code" type="text" maxlength="16" value="${esc(u.tax_code || '')}" style="text-transform:uppercase">
            <div class="hint">Le nuove ricevute useranno questi dati. Quelle già emesse restano invariate.</div></div>
          <div id="profile-error"></div>
          <button class="btn secondary" type="submit">Salva</button>
        </form>
      </div>

      <h2 style="margin-top:24px">Storico e ricevute</h2>
      ${pledges.length ? `
        <div class="card table-wrap"><table>
          <thead><tr><th>Data</th><th>Destinazione</th><th>Stato</th><th class="num">Importo</th><th>Ricevuta</th></tr></thead>
          <tbody>${pledges.map((p) => `<tr>
            <td>${date(p.created_at)}</td>
            <td>${p.request_id ? `<a href="#/r/${p.request_id}">${esc(p.title)}</a>` : `<a href="#/fondo">${esc(p.title)}</a>`}${p.anonymous ? ' <span class="small muted">(anonima)</span>' : ''}</td>
            <td>${p.request_id ? `<span class="badge ${p.status}">${STATUS[p.status]}</span>` : '<span class="badge">Fondo</span>'}</td>
            <td class="num">${eur(p.amount_cents)}</td>
            <td><a href="#/ricevuta/${p.id}">n. ${esc(p.receipt_number)}</a></td></tr>`).join('')}</tbody>
        </table></div>`
        : '<div class="card empty">Non hai ancora fatto donazioni.<br><br><a class="btn gold" href="#/">Scegli chi aiutare</a></div>'}
    `);
    const pf = document.getElementById('profile-form');
    pf.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const { user } = await api('/me', { method: 'PATCH', body: { name: pf.name.value, tax_code: pf.tax_code.value } });
        state.user = user;
        renderNav();
        errorBox(document.getElementById('profile-error'), null);
        toast('Dati salvati.');
      } catch (err) { errorBox(document.getElementById('profile-error'), err); }
    };
  }

  async function adminView(params) {
    if (state.user?.role !== 'admin') return render('<div class="card empty">Area riservata ai verificatori.</div>');
    const status = params.get('status') || 'pending_review';
    const [{ requests }, sum] = await Promise.all([api(`/admin/requests?status=${status}`), api('/admin/summary')]);
    const tab = (s, label, n) => `<a href="#/admin?status=${s}" class="${status === s ? 'active' : ''}">${label}${n ? ` (${n})` : ''}</a>`;
    render(`
      <h1>Verifica richieste</h1>
      <section class="stats" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr))">
        <div class="card stat"><div class="value">${sum.pending_review}</div><div class="label">da verificare</div></div>
        <div class="card stat"><div class="value">${sum.to_pay}</div><div class="label">da pagare ai creditori</div></div>
        <div class="card stat"><div class="value money">${eur(sum.fund_balance_cents)}</div><div class="label">nel Fondo generale</div></div>
        <div class="card stat"><div class="value money">${eur(sum.tips_cents)}</div><div class="label">contributi alla piattaforma (${sum.tips_count})</div></div>
      </section>
      <p class="muted">Controlla che il documento sia autentico, che importo, creditore e IBAN corrispondano e che la situazione rispetti i criteri del regolamento.</p>
      <div class="tabs">${tab('pending_review', 'Da verificare', sum.pending_review)}${tab('funded', 'Da pagare al creditore', sum.to_pay)}${tab('open', 'Aperte')}${tab('paid', 'Pagate')}${tab('rejected', 'Respinte')}</div>
      ${requests.length ? `
        <div class="card table-wrap"><table>
          <thead><tr><th>#</th><th>Richiesta</th><th>Creditore / IBAN</th><th class="num">ISEE</th><th class="num">Importo</th><th></th></tr></thead>
          <tbody>${requests.map((r) => `<tr>
            <td>${r.id}</td>
            <td><a href="#/r/${r.id}">${esc(r.title)}</a><div class="small muted">${esc(r.requester_name)} · ${esc(r.category_label)} · ${date(r.created_at)}</div></td>
            <td>${esc(r.creditor_name)}<div class="small muted"><code>${esc(r.creditor_iban)}</code>${r.payment_ref ? `<br>${esc(r.payment_ref)}` : ''}</div></td>
            <td class="num">${r.isee ? eur(Math.round(Number(r.isee) * 100)) : '—'}</td>
            <td class="num">${eur(r.amount_cents)}${r.status === 'open' ? `<div class="small muted">mancano ${eur(r.remaining_cents)}</div>` : ''}</td>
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
        <thead><tr><th></th><th>Benefattore</th><th class="num">Spese aiutate</th><th class="num">Al Fondo</th><th class="num">Totale donato</th></tr></thead>
        <tbody>${donors.map((d, i) => `<tr>
          <td class="rank">${i + 1}</td>
          <td><strong>${esc(d.name)}</strong>${d.bio ? `<div class="small muted">${esc(d.bio)}</div>` : ''}</td>
          <td class="num">${d.bills_helped}</td>
          <td class="num">${eur(d.fund_cents)}</td>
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
      else if ((m = path.match(/^\/ricevuta\/(\d+)$/))) await receiptView(m[1], params);
      else if (path === '/accedi') authView('login', params);
      else if (path === '/registrati') authView('register', params);
      else if (path === '/nuova') newRequestView();
      else if (path === '/dashboard') await dashboardView();
      else if (path === '/admin') await adminView(params);
      else if (path === '/benefattori') await leaderboardView();
      else if (path === '/fondo') await fundView();
      else if (path === '/come-donare') howToDonateView();
      else if (path === '/vantaggi-fiscali') taxView();
      else if (path === '/fondazione') await foundationView();
      else if (path === '/sostienici') supportView();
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
      const [{ user }, meta] = await Promise.all([api('/me'), api('/meta')]);
      state.user = user;
      state.categories = meta.categories;
      state.methods = meta.methods;
      state.foundation = meta.foundation;
    } catch { /* offline: render anyway */ }
    route();
  })();
})();
