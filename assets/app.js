/* MedChronOrbit — 100% browser-local DRAFT medical chronology workbench.
   All data stays in this browser tab / IndexedDB; no upload endpoint. Optional Google Analytics 4 only after consent. */
(function () {
  'use strict';

  const DISCLAIMER = 'DRAFT medical chronology workbench — not legal advice, medical opinion, or HIPAA-certified EHR/BAA service. Everything runs 100% locally in your browser; zero patient data is uploaded or transmitted.';
  const HIPAA_NOTE = 'Not a HIPAA-certified EHR and no business associate agreement (BAA) is offered: no server is involved and patient data is never transmitted. CPT® is a registered trademark of the American Medical Association — enter CPT code numbers only; descriptions are not reproduced. ICD-10-CM is public.';
  const LOCAL_NOTE = '100% browser-local: nothing you type or reference is sent to any server. There is no account and no advertising; analytics only with your consent and never PHI.';
  const APP_VERSION = 'medchronorbit-v1';

  const VISIT_TYPES = ['ER', 'PT', 'Imaging', 'Surgery', 'Follow-up', 'Rx', 'Inpatient', 'Lab', 'Other'];
  const DOC_TYPES = ['ER records', 'Imaging report', 'Operative report', 'Office visit / progress notes', 'PT notes', 'Billing / ledger', 'Prescription history', 'Lab / diagnostics', 'Mental health records', 'Other'];
  const FLAG_TYPES = ['Treatment gap', 'Missing record', 'Contradiction', 'Verification'];
  const FLAG_STATUS = ['Open', 'Reviewed'];
  const CASE_TYPES = { 'personal-injury': 'Personal injury', 'medical-malpractice': 'Medical malpractice', 'workers-comp': "Workers' compensation", 'insurance-claim': 'Insurance claim', 'disability': 'Disability', 'other': 'Other' };

  const CASE_FIELDS = {
    'case-name': 'caseName', 'claim-number': 'claimNumber', 'patient-id': 'patientId', 'doi': 'doi',
    'report-date': 'reportDate', 'case-type': 'caseType', 'jurisdiction': 'jurisdiction',
    'author-name': 'authorName', 'author-title': 'authorTitle', 'firm': 'firm',
    'firm-contact': 'firmContact', 'case-notes': 'caseNotes'
  };

  /* ------------------------------------------------------------------ *
   * Helpers
   * ------------------------------------------------------------------ */
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const norm = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  function uid(prefix) { return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function slug(s) { return String(s || 'case').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'case'; }
  let toastTimer = null;
  function toast(msg, isError) {
    const t = $('toast'); if (!t) return;
    t.textContent = msg; t.hidden = false; t.classList.toggle('is-error', !!isError);
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3400);
  }
  function optionsHtml(list, current, placeholder) {
    let h = placeholder != null ? '<option value="">' + esc(placeholder) + '</option>' : '';
    for (const o of list) h += '<option value="' + esc(o) + '"' + (o === current ? ' selected' : '') + '>' + esc(o) + '</option>';
    return h;
  }
  function typeClass(t) { return 'tb-' + String(t || 'other').toLowerCase().replace(/[^a-z0-9]+/g, '-'); }

  function parseCost(v) {
    const n = parseFloat(String(v == null ? '' : v).replace(/[$,\s]/g, ''));
    return isFinite(n) && n > 0 ? n : 0;
  }
  function fmtMoney(n) {
    const v = Number(n) || 0;
    return '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function toDay(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').trim());
    if (!m) return null;
    const d = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return isFinite(d) ? d : null;
  }
  function isoFromDay(day) { return new Date(day).toISOString().slice(0, 10); }
  function diffDays(a, b) { return Math.round((toDay(b) - toDay(a)) / 86400000); }
  function normTime(t) { return String(t == null ? '' : t).trim().toLowerCase(); }
  function fmtDate(iso) {
    if (!iso) return '';
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    if (!m) return iso;
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    return months[Number(m[2]) - 1] + ' ' + Number(m[3]) + ', ' + m[1];
  }

  /* ------------------------------------------------------------------ *
   * State
   * ------------------------------------------------------------------ */
  function blankCase() {
    return { caseName: '', claimNumber: '', patientId: '', doi: '', reportDate: '', caseType: '', jurisdiction: '', authorName: '', authorTitle: '', firm: '', firmContact: '', caseNotes: '' };
  }
  function blankEvent() {
    return { id: uid('e'), date: '', time: '', type: '', provider: '', facility: '', diagnosis: '', procedure: '', cost: '', pageRef: '', document: '', important: false, summary: '' };
  }
  function blankDoc() {
    return { id: uid('d'), name: '', file: '', type: '', pages: '', dateRange: '', ref: '', notes: '' };
  }
  function blankFlag() {
    return { id: uid('f'), type: 'Verification', date: '', note: '', pageRef: '', status: 'Open' };
  }
  function blankState() {
    return { version: APP_VERSION, caseInfo: blankCase(), events: [], documents: [], flags: [], gapDays: 30 };
  }

  let state = blankState();
  let filters = { q: '', type: '', facility: '', star: false };

  function normalizeState(raw) {
    const base = blankState();
    if (!raw || typeof raw !== 'object') return base;
    const c = raw.caseInfo || {};
    for (const k of Object.keys(base.caseInfo)) base.caseInfo[k] = c[k] == null ? '' : String(c[k]);
    const str = v => (v == null ? '' : String(v));
    base.events = (Array.isArray(raw.events) ? raw.events : []).map(x => {
      x = x || {};
      return {
        id: str(x.id) || uid('e'), date: str(x.date), time: str(x.time), type: str(x.type), provider: str(x.provider),
        facility: str(x.facility), diagnosis: str(x.diagnosis), procedure: str(x.procedure), cost: str(x.cost),
        pageRef: str(x.pageRef), document: str(x.document), important: !!x.important, summary: str(x.summary)
      };
    });
    base.documents = (Array.isArray(raw.documents) ? raw.documents : []).map(x => {
      x = x || {};
      return { id: str(x.id) || uid('d'), name: str(x.name), file: str(x.file), type: str(x.type), pages: str(x.pages), dateRange: str(x.dateRange), ref: str(x.ref), notes: str(x.notes) };
    });
    base.flags = (Array.isArray(raw.flags) ? raw.flags : []).map(x => {
      x = x || {};
      return { id: str(x.id) || uid('f'), type: str(x.type) || 'Verification', date: str(x.date), note: str(x.note), pageRef: str(x.pageRef), status: str(x.status) || 'Open' };
    });
    const g = parseInt(raw.gapDays, 10);
    base.gapDays = isFinite(g) && g >= 1 && g <= 3650 ? g : 30;
    return base;
  }

  function gapThreshold() {
    const n = parseInt(state.gapDays, 10);
    return isFinite(n) && n >= 1 ? n : 30;
  }

  /* ------------------------------------------------------------------ *
   * Sorting / filtering / statistics (pure over state)
   * ------------------------------------------------------------------ */
  function sortedEvents() {
    return state.events.map((e, i) => ({ e, i })).sort((a, b) => {
      const da = toDay(a.e.date), db = toDay(b.e.date);
      if (da == null && db == null) return a.i - b.i;
      if (da == null) return 1;
      if (db == null) return -1;
      if (da !== db) return da - db;
      const ta = normTime(a.e.time), tb = normTime(b.e.time);
      if (ta && tb && ta !== tb) return ta < tb ? -1 : 1;
      if (ta && !tb) return -1;
      if (!ta && tb) return 1;
      return a.i - b.i;
    }).map(x => x.e);
  }

  function getFilteredEvents() {
    const q = (filters.q || '').trim().toLowerCase();
    return sortedEvents().filter(ev => {
      if (filters.type && (ev.type || '') !== filters.type) return false;
      if (filters.facility && (ev.facility || '').trim() !== filters.facility) return false;
      if (filters.star && !ev.important) return false;
      if (q) {
        const hay = [ev.date, ev.time, ev.type, ev.provider, ev.facility, ev.diagnosis, ev.procedure, ev.summary, ev.pageRef, ev.document, ev.cost].join(' ').toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
  }

  function aggregate(list, field) {
    const map = new Map();
    let total = 0;
    for (const ev of list) {
      const name = String(ev[field] || '').trim() || 'Unspecified';
      const c = parseCost(ev.cost);
      total += c;
      const row = map.get(name) || { name, count: 0, cost: 0 };
      row.count++; row.cost += c; map.set(name, row);
    }
    const rows = Array.from(map.values()).sort((a, b) => (b.cost - a.cost) || (b.count - a.count) || a.name.localeCompare(b.name));
    for (const r of rows) r.share = total > 0 ? (r.cost / total) * 100 : 0;
    return { rows, total, count: list.length };
  }

  function computeStats(list) {
    let totalCost = 0, star = 0;
    const dated = [];
    for (const ev of list) {
      totalCost += parseCost(ev.cost);
      if (ev.important) star++;
      const d = toDay(ev.date);
      if (d != null) dated.push(d);
    }
    let first = '', last = '', periodDays = 0;
    if (dated.length) {
      const mn = Math.min.apply(null, dated), mx = Math.max.apply(null, dated);
      periodDays = Math.round((mx - mn) / 86400000) + 1;
      first = isoFromDay(mn); last = isoFromDay(mx);
    }
    return { count: list.length, totalCost, star, first, last, periodDays, facilities: aggregate(list, 'facility'), providers: aggregate(list, 'provider') };
  }

  function eventLabel(ev) {
    return [ev.date || 'undated', ev.type || 'entry', ev.provider || ev.facility || ''].filter(Boolean).join(' ');
  }

  function detectGaps(list, threshold) {
    const dated = sortedEvents().filter(ev => toDay(ev.date) != null);
    const gaps = [];
    for (let i = 1; i < dated.length; i++) {
      const a = dated[i - 1], b = dated[i];
      const days = diffDays(a.date, b.date);
      if (days > threshold) gaps.push({ from: a.date, to: b.date, days, after: eventLabel(a), next: eventLabel(b) });
    }
    return gaps;
  }

  /* ------------------------------------------------------------------ *
   * Rendering
   * ------------------------------------------------------------------ */
  function renderCaseForm() {
    const c = state.caseInfo;
    for (const [id, key] of Object.entries(CASE_FIELDS)) {
      const el = $(id); if (!el) continue;
      el.value = c[key] || '';
    }
  }

  function docOptionsHtml(current) {
    const names = [];
    for (const d of state.documents) { const n = (d.name || '').trim(); if (n && names.indexOf(n) < 0) names.push(n); }
    if (current && names.indexOf(current) < 0) names.push(current);
    let h = '<option value="">— None —</option>';
    for (const n of names) h += '<option value="' + esc(n) + '"' + (n === current ? ' selected' : '') + '>' + esc(n) + '</option>';
    return h;
  }

  function eventCardHtml(ev, idx) {
    const id = esc(ev.id);
    const t = ev.type || '';
    return '<div class="item-card event-card" data-id="' + id + '">' +
      '<div class="item-card-head"><strong>Entry ' + (idx + 1) +
        (t ? ' <span class="type-badge ' + typeClass(t) + '">' + esc(t) + '</span>' : '') +
        (ev.important ? ' <span class="star-badge" aria-label="Important">★</span>' : '') +
        '<span class="event-date-label">' + esc(ev.date || 'Undated') + (ev.time ? ' · ' + esc(ev.time) : '') + '</span></strong>' +
      '<div class="event-tools"><label class="star-toggle"><input type="checkbox" data-list="events" data-id="' + id + '" data-field="important"' + (ev.important ? ' checked' : '') + ' /> ★ Important</label>' +
      '<button type="button" class="btn-mini btn-danger" data-action="remove" data-list="events" data-id="' + id + '">Remove</button></div></div>' +
      '<div class="form-grid four">' +
        '<div class="row-field"><label>Date</label><input type="date" data-list="events" data-id="' + id + '" data-field="date" value="' + esc(ev.date) + '" /></div>' +
        '<div class="row-field"><label>Time</label><input type="text" data-list="events" data-id="' + id + '" data-field="time" value="' + esc(ev.time) + '" placeholder="14:30" autocomplete="off" /></div>' +
        '<div class="row-field"><label>Visit type</label><select data-list="events" data-id="' + id + '" data-field="type">' + optionsHtml(VISIT_TYPES, ev.type, 'Select…') + '</select></div>' +
        '<div class="row-field"><label>Cost (USD)</label><input type="number" min="0" step="0.01" inputmode="decimal" data-list="events" data-id="' + id + '" data-field="cost" value="' + esc(ev.cost) + '" placeholder="0.00" /></div>' +
      '</div>' +
      '<div class="form-grid" style="margin-top:10px">' +
        '<div class="row-field"><label>Provider / clinician</label><input type="text" data-list="events" data-id="' + id + '" data-field="provider" value="' + esc(ev.provider) + '" placeholder="Dr. Emily Chen, MD" autocomplete="off" /></div>' +
        '<div class="row-field"><label>Facility</label><input type="text" list="facility-options" data-list="events" data-id="' + id + '" data-field="facility" value="' + esc(ev.facility) + '" placeholder="Mercy General Hospital" autocomplete="off" /></div>' +
      '</div>' +
      '<div class="row-field" style="margin-top:10px"><label>Summary</label><textarea data-list="events" data-id="' + id + '" data-field="summary" placeholder="What happened at this visit">' + esc(ev.summary) + '</textarea></div>' +
      '<div class="form-grid" style="margin-top:10px">' +
        '<div class="row-field"><label>Diagnosis / ICD-10 notes</label><textarea data-list="events" data-id="' + id + '" data-field="diagnosis" placeholder="e.g. S42.0 — fracture of left clavicle">' + esc(ev.diagnosis) + '</textarea></div>' +
        '<div class="row-field"><label>Procedure / CPT notes (code numbers only)</label><textarea data-list="events" data-id="' + id + '" data-field="procedure" placeholder="e.g. CPT 23515 ORIF left clavicle">' + esc(ev.procedure) + '</textarea></div>' +
      '</div>' +
      '<div class="form-grid" style="margin-top:10px">' +
        '<div class="row-field"><label>PDF page reference</label><input type="text" data-list="events" data-id="' + id + '" data-field="pageRef" value="' + esc(ev.pageRef) + '" placeholder="e.g. p. 14 or Bates 0142" autocomplete="off" /></div>' +
        '<div class="row-field"><label>Source document</label><select data-list="events" data-id="' + id + '" data-field="document">' + docOptionsHtml(ev.document) + '</select></div>' +
      '</div>' +
      '</div>';
  }

  function renderAggTable(table, agg, emptyText) {
    const tbody = table.querySelector('tbody');
    let tfoot = table.querySelector('tfoot');
    if (!agg.rows.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="muted">' + esc(emptyText) + '</td></tr>';
      if (tfoot) tfoot.remove();
      return;
    }
    tbody.innerHTML = agg.rows.map(r =>
      '<tr><td><div>' + esc(r.name) + '</div><div class="agg-bar"><span style="width:' + Math.max(0, Math.min(100, r.share)).toFixed(1) + '%"></span></div></td>' +
      '<td class="num">' + r.count + '</td><td class="num">' + fmtMoney(r.cost) + '</td><td class="num">' + r.share.toFixed(1) + '%</td></tr>'
    ).join('');
    if (!tfoot) { tfoot = document.createElement('tfoot'); table.appendChild(tfoot); }
    tfoot.innerHTML = '<tr><td>Total</td><td class="num">' + agg.count + '</td><td class="num">' + fmtMoney(agg.total) + '</td><td class="num">100%</td></tr>';
  }

  function updateTimelinePanels() {
    const allStats = computeStats(state.events);
    const filtered = getFilteredEvents();
    const fStats = computeStats(filtered);

    $('stat-cost').textContent = fmtMoney(allStats.totalCost);
    $('stat-visits').textContent = String(allStats.count);
    $('stat-period').textContent = allStats.count ? (allStats.periodDays + (allStats.periodDays === 1 ? ' day' : ' days')) : '0 days';
    $('period-range').textContent = allStats.first ? (allStats.first + ' → ' + allStats.last) : 'no dated entries';
    $('stat-star').textContent = String(allStats.star);

    $('filter-summary').innerHTML = 'Showing <strong>' + filtered.length + '</strong> of <strong>' + state.events.length + '</strong> entries · <strong>' + fmtMoney(fStats.totalCost) + '</strong> of <strong>' + fmtMoney(allStats.totalCost) + '</strong> total cost';

    renderAggTable($('facility-cost'), fStats.facilities, 'No entries match the filters.');
    renderAggTable($('provider-cost'), fStats.providers, 'No entries match the filters.');

    const facs = Array.from(new Set(state.events.map(e => (e.facility || '').trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b));
    const sel = $('filter-facility');
    sel.innerHTML = '<option value="">All facilities</option>' + facs.map(f => '<option value="' + esc(f) + '">' + esc(f) + '</option>').join('');
    if (facs.indexOf(filters.facility) >= 0) sel.value = filters.facility;
    else { filters.facility = ''; sel.value = ''; }
    $('facility-options').innerHTML = facs.map(f => '<option value="' + esc(f) + '"></option>').join('');

    $('events-count').textContent = state.events.length + (state.events.length === 1 ? ' entry' : ' entries');
    const emptyEl = $('events-empty');
    if (filtered.length === 0) {
      emptyEl.hidden = false;
      emptyEl.textContent = state.events.length ? 'No entries match the current filters.' : 'No timeline entries yet — add one below or load the sample case.';
    } else emptyEl.hidden = true;
  }

  function renderEvents() {
    const filtered = getFilteredEvents();
    $('event-list').innerHTML = filtered.map((ev, i) => eventCardHtml(ev, i)).join('');
    updateTimelinePanels();
  }

  function renderDocs() {
    $('doc-list').innerHTML = state.documents.map((d, i) => {
      const name = (d.name || '').trim();
      const cite = name ? state.events.filter(ev => (ev.document || '').trim() === name).length : 0;
      const id = esc(d.id);
      return '<div class="item-card" data-id="' + id + '">' +
        '<div class="item-card-head"><strong>Document ' + (i + 1) + (cite ? ' <span class="count-pill">' + cite + ' cited</span>' : '') + '</strong>' +
        '<button type="button" class="btn-mini btn-danger" data-action="remove" data-list="documents" data-id="' + id + '">Remove</button></div>' +
        '<div class="form-grid">' +
          '<div class="row-field"><label>Document name</label><input type="text" data-list="documents" data-id="' + id + '" data-field="name" value="' + esc(d.name) + '" placeholder="Mercy General — Emergency Department Records" autocomplete="off" /></div>' +
          '<div class="row-field"><label>File name</label><input type="text" data-list="documents" data-id="' + id + '" data-field="file" value="' + esc(d.file) + '" placeholder="Mercy_ED_Records.pdf" autocomplete="off" /></div>' +
        '</div>' +
        '<div class="form-grid four" style="margin-top:10px">' +
          '<div class="row-field"><label>Type</label><select data-list="documents" data-id="' + id + '" data-field="type">' + optionsHtml(DOC_TYPES, d.type, 'Select…') + '</select></div>' +
          '<div class="row-field"><label>Pages</label><input type="text" data-list="documents" data-id="' + id + '" data-field="pages" value="' + esc(d.pages) + '" placeholder="pp. 1–48" autocomplete="off" /></div>' +
          '<div class="row-field"><label>Date range</label><input type="text" data-list="documents" data-id="' + id + '" data-field="dateRange" value="' + esc(d.dateRange) + '" placeholder="2025-01-03 – 2025-02-11" autocomplete="off" /></div>' +
          '<div class="row-field"><label>Bates / ref</label><input type="text" data-list="documents" data-id="' + id + '" data-field="ref" value="' + esc(d.ref) + '" placeholder="Bates 0001–0048" autocomplete="off" /></div>' +
        '</div>' +
        '<div class="row-field" style="margin-top:10px"><label>Notes</label><input type="text" data-list="documents" data-id="' + id + '" data-field="notes" value="' + esc(d.notes) + '" placeholder="Optional" autocomplete="off" /></div>' +
        '</div>';
    }).join('');
    $('docs-empty').hidden = state.documents.length > 0;
    $('docs-count').textContent = state.documents.length + (state.documents.length === 1 ? ' document' : ' documents');
  }

  function renderFlags() {
    const gEl = $('gap-days');
    if (document.activeElement !== gEl) gEl.value = String(gapThreshold());
    const gaps = detectGaps(state.events, gapThreshold());
    $('gap-summary').textContent = gaps.length
      ? (gaps.length + (gaps.length === 1 ? ' gap longer than ' : ' gaps longer than ') + gapThreshold() + ' days between dated entries.')
      : ('No gaps longer than ' + gapThreshold() + ' days detected between dated entries.');
    const tbody = $('gap-table').querySelector('tbody');
    if (!gaps.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="muted">' + (state.events.some(e => toDay(e.date) != null) ? 'No treatment gaps above the threshold.' : 'No dated entries yet.') + '</td></tr>';
    } else {
      tbody.innerHTML = gaps.map(g => '<tr><td>' + esc(g.from) + '</td><td>' + esc(g.to) + '</td><td class="num gap-days">' + g.days + '</td><td>' + esc('After: ' + g.after + ' → Next: ' + g.next) + '</td></tr>').join('');
    }

    $('flag-list').innerHTML = state.flags.map((f, i) => {
      const id = esc(f.id);
      return '<div class="item-card" data-id="' + id + '">' +
        '<div class="item-card-head"><strong>Flag ' + (i + 1) + ' <span class="flag-badge">' + esc(f.type || 'Verification') + '</span> ' +
        '<span class="' + (f.status === 'Reviewed' ? 'flag-status-reviewed' : 'flag-status-open') + '">' + esc(f.status || 'Open') + '</span></strong>' +
        '<button type="button" class="btn-mini btn-danger" data-action="remove" data-list="flags" data-id="' + id + '">Remove</button></div>' +
        '<div class="form-grid four">' +
          '<div class="row-field"><label>Type</label><select data-list="flags" data-id="' + id + '" data-field="type">' + optionsHtml(FLAG_TYPES, f.type || 'Verification') + '</select></div>' +
          '<div class="row-field"><label>Date</label><input type="date" data-list="flags" data-id="' + id + '" data-field="date" value="' + esc(f.date) + '" /></div>' +
          '<div class="row-field"><label>Status</label><select data-list="flags" data-id="' + id + '" data-field="status">' + optionsHtml(FLAG_STATUS, f.status || 'Open') + '</select></div>' +
          '<div class="row-field"><label>PDF page ref</label><input type="text" data-list="flags" data-id="' + id + '" data-field="pageRef" value="' + esc(f.pageRef) + '" placeholder="e.g. p. 14" autocomplete="off" /></div>' +
        '</div>' +
        '<div class="row-field" style="margin-top:10px"><label>Note</label><textarea data-list="flags" data-id="' + id + '" data-field="note" placeholder="What the reviewer must check">' + esc(f.note) + '</textarea></div>' +
        '</div>';
    }).join('');
    $('flags-empty').hidden = state.flags.length > 0;
    $('flags-count').textContent = state.flags.length + (state.flags.length === 1 ? ' flag' : ' flags');
  }

  /* ------------------------------------------------------------------ *
   * Review checklist + indicators
   * ------------------------------------------------------------------ */
  function computeChecks() {
    const c = state.caseInfo, out = [];
    const push = (id, label, level, detail) => out.push({ id, label, level, detail });
    const has = v => !!(v && String(v).trim());

    push('case', 'Case name & claim number',
      has(c.caseName) && has(c.claimNumber) ? 'ok' : ((has(c.caseName) || has(c.claimNumber)) ? 'warn' : 'bad'),
      has(c.caseName) && has(c.claimNumber) ? (c.caseName + ' · ' + c.claimNumber) : 'Add the case / matter name and claim number (tab 1).');
    push('doi', 'Date of injury (DOI)', has(c.doi) ? 'ok' : 'warn', has(c.doi) ? fmtDate(c.doi) : 'Add the date of injury (tab 1).');
    push('preparer', 'Preparer & law firm',
      has(c.authorName) && has(c.firm) ? 'ok' : ((has(c.authorName) || has(c.firm)) ? 'warn' : 'bad'),
      has(c.authorName) && has(c.firm) ? [c.authorName, c.firm].join(' · ') : 'Add the preparer name and law firm (tab 1).');

    const n = state.events.length;
    push('entries', 'Timeline entries', n > 0 ? 'ok' : 'bad', n > 0 ? (n + ' timeline ' + (n === 1 ? 'entry' : 'entries')) : 'Add timeline entries in tab 2.');

    const undated = state.events.filter(ev => toDay(ev.date) == null).length;
    push('dated', 'Every entry dated', (n > 0 && undated === 0) ? 'ok' : (undated === n ? 'bad' : 'warn'),
      n === 0 ? 'No entries yet.' : (undated === 0 ? 'All ' + n + ' entries have a date' : undated + ' of ' + n + ' entries have no date — undated entries appear last.'));

    const missingRef = state.events.filter(ev => !has(ev.pageRef)).length;
    push('cited', 'PDF page reference on every entry', (n > 0 && missingRef === 0) ? 'ok' : 'warn',
      n === 0 ? 'No entries yet.' : (missingRef === 0 ? 'All ' + n + ' entries cite a page reference' : missingRef + ' of ' + n + ' entries have no page reference.'));

    push('docs', 'Source documents registered', state.documents.length > 0 ? 'ok' : 'warn',
      state.documents.length > 0 ? (state.documents.length + ' source ' + (state.documents.length === 1 ? 'document' : 'documents') + ' registered') : 'Register the record PDFs by file name and page range (tab 3).');

    const withCost = state.events.filter(ev => parseCost(ev.cost) > 0).length;
    push('costs', 'Costs recorded', withCost > 0 ? 'ok' : 'warn', withCost > 0 ? (withCost + ' of ' + n + ' entries carry a cost' + (withCost < n ? ' — ' + (n - withCost) + ' have none' : '')) : 'Enter billed costs (or leave them blank if not relevant).');

    const openFlags = state.flags.filter(f => (f.status || 'Open') !== 'Reviewed').length;
    const gaps = detectGaps(state.events, gapThreshold());
    push('flags', 'Review flags resolved', (n > 0 && openFlags === 0) ? 'ok' : 'warn',
      n === 0 ? 'No timeline entries yet — nothing to review.' : (openFlags === 0 ? ('0 open review flags · ' + gaps.length + ' treatment ' + (gaps.length === 1 ? 'gap' : 'gaps') + ' detected') : (openFlags + ' review ' + (openFlags === 1 ? 'flag is' : 'flags are') + ' still Open')));

    return out;
  }

  function updateIndicators() {
    const checks = computeChecks();
    const okCount = checks.filter(c => c.level === 'ok').length;
    const total = checks.length;
    const pct = total ? Math.round((okCount / total) * 100) : 0;
    $('progress-text').textContent = okCount + ' of ' + total + ' checks · ' + pct + '%';
    $('progress-bar').style.width = pct + '%';

    const list = $('completeness-list');
    if (list) {
      list.innerHTML = checks.map(c => {
        const icon = c.level === 'ok' ? '✓' : (c.level === 'warn' ? '!' : '✗');
        return '<div class="check-item ' + c.level + '" data-check="' + c.id + '"><span class="icon" aria-hidden="true">' + icon + '</span><div class="ci-body"><strong>' + esc(c.label) + '</strong><span>' + esc(c.detail) + '</span></div></div>';
      }).join('');
      $('completeness-summary').textContent = okCount + ' of ' + total + ' checks passed';
    }

    const cntE = $('cnt-events');
    cntE.textContent = String(state.events.length);
    cntE.classList.toggle('done', state.events.length > 0);

    const cntD = $('cnt-docs');
    cntD.textContent = String(state.documents.length);
    cntD.classList.toggle('done', state.documents.length > 0);

    const gaps = detectGaps(state.events, gapThreshold());
    const openFlags = state.flags.filter(f => (f.status || 'Open') !== 'Reviewed').length;
    const openItems = gaps.length + openFlags;
    const cntF = $('cnt-flags');
    cntF.textContent = String(openItems);
    cntF.classList.toggle('done', openItems === 0);

    const allStats = computeStats(state.events);
    $('stat-events-2').textContent = String(allStats.count);
    $('stat-cost-2').textContent = fmtMoney(allStats.totalCost);
    $('stat-period-2').textContent = allStats.count ? (allStats.periodDays + (allStats.periodDays === 1 ? ' day' : ' days')) : '0 days';
    $('stat-docs-2').textContent = String(state.documents.length);
  }

  function afterChange() {
    updateTimelinePanels();
    updateIndicators();
    scheduleSave();
  }

  function refreshAll() {
    renderCaseForm();
    renderEvents();
    renderDocs();
    renderFlags();
    updateIndicators();
  }

  /* ------------------------------------------------------------------ *
   * Persistence: IndexedDB autosave (off by default) + JSON save/restore
   * ------------------------------------------------------------------ */
  const DB_NAME = 'medchronorbit', STORE = 'kv', DRAFT_KEY = 'draft', AUTOSAVE_PREF = 'medchronorbit_autosave';
  const PRO_STORE = 'cases';
  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 2);
      req.onupgradeneeded = () => { const db = req.result; if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE); if (!db.objectStoreNames.contains(PRO_STORE)) db.createObjectStore(PRO_STORE, { keyPath: 'id' }); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function idbGet(key) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      tx.onsuccess = () => resolve(tx.result);
      tx.onerror = () => reject(tx.error);
    });
  }
  async function idbSet(key, val) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const t = db.transaction(STORE, 'readwrite');
      t.objectStore(STORE).put(val, key);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
  }
  async function idbDel(key) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const t = db.transaction(STORE, 'readwrite');
      t.objectStore(STORE).delete(key);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
  }

  let saveTimer = null;
  function autosaveEnabled() { const cb = $('autosave'); return !!(cb && cb.checked); }
  function scheduleSave() {
    if (!autosaveEnabled()) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveDraft, 350);
  }
  async function saveDraft() {
    if (!autosaveEnabled()) return;
    try {
      await idbSet(DRAFT_KEY, { app: 'MedChronOrbit', version: APP_VERSION, savedAt: new Date().toISOString(), state: state });
    } catch (e) { /* storage unavailable — stay quiet */ }
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function saveJson() {
    const payload = { app: 'MedChronOrbit', version: APP_VERSION, savedAt: new Date().toISOString(), disclaimer: DISCLAIMER, state: state };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const name = 'medchronorbit-' + slug(state.caseInfo.caseName || state.caseInfo.claimNumber || 'case') + '.json';
    downloadBlob(blob, name);
    toast('Chronology JSON saved to your downloads (' + name + ')');
  }

  function loadJsonFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result || ''));
        const raw = data && data.state ? data.state : ((data && (data.caseInfo || data.events)) ? data : null);
        if (!raw || typeof raw !== 'object' || (!raw.caseInfo && !Array.isArray(raw.events))) throw new Error('not a MedChronOrbit backup');
        state = normalizeState(raw);
        filters = { q: '', type: '', facility: '', star: false };
        resetFilterControls();
        refreshAll();
        saveDraft();
        toast('Chronology restored from ' + file.name);
      } catch (e) {
        toast('Could not load that JSON file — it is not a valid MedChronOrbit backup.', true);
      }
    };
    reader.onerror = () => toast('Could not read that file.', true);
    reader.readAsText(file);
  }

  function resetFilterControls() {
    const s = $('filter-search'); if (s) s.value = '';
    const t = $('filter-type'); if (t) t.value = '';
    const st = $('filter-star'); if (st) st.checked = false;
  }

  function clearAll() {
    state = blankState();
    filters = { q: '', type: '', facility: '', star: false };
    resetFilterControls();
    refreshAll();
    idbDel(DRAFT_KEY).catch(() => {});
    toast('Draft cleared from this browser.');
  }

  /* ------------------------------------------------------------------ *
   * Sample case
   * ------------------------------------------------------------------ */
  function loadSample() {
    const s = blankState();
    Object.assign(s.caseInfo, {
      caseName: 'Doe v. Mercy General Hospital', claimNumber: 'PI-2026-0417', patientId: 'J.D.', doi: '2025-01-03',
      reportDate: '2026-12-19', caseType: 'personal-injury', jurisdiction: 'CA — Los Angeles County Superior Court',
      authorName: 'Jordan Alvarez, RN, BSN', authorTitle: 'Legal Nurse Consultant', firm: 'Harbor & West LLP',
      firmContact: '(213) 555-0142 · j.alvarez@example.com',
      caseNotes: 'Records received: Mercy General ER, imaging, operative report, orthopedic clinic notes, PT and billing. Period reviewed: 2025-01-03 to 2026-02-11.'
    });
    const docs = [
      ['Mercy General — Emergency Department Records', 'Mercy_ED_Records.pdf', 'ER records', 'pp. 1–48', '2025-01-03', 'Bates 0001–0048', 'ED note, triage and radiology reads included.'],
      ['Pacific Imaging — CT & MRI Reports', 'Pacific_Imaging_CT_MRI.pdf', 'Imaging report', 'pp. 49–62', '2025-01-03 – 2025-02-20', 'Bates 0049–0062', 'CT left clavicle; MRI left shoulder.'],
      ['Operative Report — ORIF Left Clavicle', 'Operative_Report_ORIF.pdf', 'Operative report', 'pp. 63–70', '2025-01-10', 'Bates 0063–0070', ''],
      ['Sunrise Physical Therapy — Progress Notes', 'Sunrise_PT_Notes.pdf', 'PT notes', 'pp. 71–112', '2025-01-24 – 2026-02-11', 'Bates 0071–0112', '36 sessions.'],
      ['Mercy General — Billing Ledger', 'Mercy_Billing_Ledger.pdf', 'Billing / ledger', 'pp. 113–140', '2025-01-03 – 2026-02-11', 'Bates 0113–0140', 'Billed charges.'],
      ['Riverside Pharmacy — Prescription History', 'Riverside_Pharmacy_Rx.pdf', 'Prescription history', 'pp. 141–146', '2025-01-03 – 2025-06-30', 'Bates 0141–0146', ''],
      ['Mercy General — Orthopedic Clinic Notes', 'Mercy_Ortho_Clinic_Notes.pdf', 'Office visit / progress notes', 'pp. 147–160', '2025-02-07 – 2026-02-11', 'Bates 0147–0160', 'Post-operative follow-up visits.']
    ];
    s.documents = docs.map(d => ({ id: uid('d'), name: d[0], file: d[1], type: d[2], pages: d[3], dateRange: d[4], ref: d[5], notes: d[6] }));
    const D = n => s.documents[n].name;

    const evs = [
      ['2025-01-03', '02:15', 'ER', 'Dr. Emily Chen, MD', 'Mercy General Hospital', 'S42.0 — Fracture of left clavicle', '', 3450.00, 'p. 12', D(0), true, 'Fall at work; left shoulder pain and deformity. X-ray confirms displaced midshaft left clavicle fracture.'],
      ['2025-01-03', '04:00', 'Imaging', 'Dr. Priya Nair, MD', 'Mercy General Hospital', 'S42.0 — Fracture of left clavicle', 'X-ray, left clavicle', 420.00, 'p. 21', D(0), false, 'Displaced midshaft left clavicle fracture; no other acute findings.'],
      ['2025-01-10', '08:30', 'Surgery', 'Dr. Marcus Webb, MD', 'Mercy General Hospital', 'S42.0 — Fracture of left clavicle', 'CPT 23515 — open reduction internal fixation, clavicle', 18400.00, 'p. 64', D(2), true, 'ORIF of left clavicle with a 6-hole plate; intraoperative findings noted; no complications.'],
      ['2025-01-24', '10:00', 'PT', 'Alicia Park, DPT', 'Sunrise Physical Therapy', 'S42.0 — Fracture of left clavicle', 'CPT 97110, 97140', 1500.00, 'p. 72', D(3), false, 'Initial PT evaluation; range of motion restricted; passive and active modalities initiated.'],
      ['2025-02-07', '14:00', 'Follow-up', 'Dr. Marcus Webb, MD', 'Mercy General Hospital', 'S42.0 — Fracture of left clavicle', 'CPT 99213', 310.00, 'p. 148', D(6), false, 'Post-operative visit; incision healed; sling discontinued; PT continued.'],
      ['2025-02-20', '09:00', 'Imaging', 'Dr. Priya Nair, MD', 'Pacific Imaging Center', 'S42.0 — Fracture of left clavicle', 'CPT 73221 — MRI left shoulder', 1780.00, 'p. 55', D(1), false, 'Post-operative MRI; hardware in place; mild rotator cuff tendinopathy.'],
      ['2025-03-07', '10:00', 'PT', 'Alicia Park, DPT', 'Sunrise Physical Therapy', 'S42.0 — Fracture of left clavicle', 'CPT 97110', 1500.00, 'p. 85', D(3), false, 'PT session 6/36 — strengthening exercises; tolerated well.'],
      ['2025-04-11', '16:20', 'Rx', 'Dr. Marcus Webb, MD', 'Riverside Pharmacy', 'S42.0 — Fracture of left clavicle', 'Rx: oxycodone 5 mg, acetaminophen', 86.40, 'p. 142', D(5), false, 'Prescription filled; 14-day supply.'],
      ['2025-09-12', '11:00', 'Follow-up', 'Dr. Marcus Webb, MD', 'Mercy General Hospital', 'S42.0 — Fracture of left clavicle', 'CPT 99214', 340.00, 'p. 152', D(6), false, 'Final orthopedic follow-up; fracture healed; discharged from clinic.'],
      ['2026-01-15', '09:00', 'PT', 'Alicia Park, DPT', 'Sunrise Physical Therapy', 'M25.512 — Pain in left shoulder', 'CPT 97110', 900.00, 'p. 108', D(3), false, 'Resumed PT due to persistent stiffness; 6 sessions.'],
      ['2026-02-11', '10:30', 'Follow-up', 'Dr. Marcus Webb, MD', 'Mercy General Hospital', 'S42.0 — Fracture of left clavicle', 'CPT 99213', 310.00, 'p. 158', D(6), true, 'Range of motion improved; slight residual weakness; discharged from PT.']
    ];
    s.events = evs.map(e => ({
      id: uid('e'), date: e[0], time: e[1], type: e[2], provider: e[3], facility: e[4], diagnosis: e[5], procedure: e[6],
      cost: String(e[7]), pageRef: e[8], document: e[9], important: e[10], summary: e[11]
    }));
    s.flags = [
      { id: uid('f'), type: 'Treatment gap', date: '2025-04-11', note: 'No records received between 2025-04-11 and 2025-09-12 — confirm whether any treatment occurred.', pageRef: 'p. 142', status: 'Reviewed' },
      { id: uid('f'), type: 'Contradiction', date: '2025-01-03', note: 'ED note records left clavicle fracture; later PT note lists left shoulder pain — verify diagnosis linkage.', pageRef: 'p. 12', status: 'Open' }
    ];
    s.gapDays = 30;
    state = s;
    filters = { q: '', type: '', facility: '', star: false };
    resetFilterControls();
    refreshAll();
    saveDraft();
    toast('Sample case loaded — explore the tabs, then download the PDF.');
  }

  /* ------------------------------------------------------------------ *
   * CSV / TSV export
   * ------------------------------------------------------------------ */
  const EXPORT_COLS = [
    ['date', 'Date'], ['time', 'Time'], ['type', 'Type'], ['provider', 'Provider'], ['facility', 'Facility'],
    ['diagnosis', 'Diagnosis / ICD-10 notes'], ['procedure', 'Procedure / CPT notes'], ['summary', 'Summary'],
    ['cost', 'Cost (USD)'], ['pageRef', 'Page ref'], ['document', 'Document'], ['important', 'Important']
  ];
  function exportValue(ev, key, tsv) {
    if (key === 'cost') return (ev.cost === '' || ev.cost == null) ? '' : parseCost(ev.cost).toFixed(2);
    if (key === 'important') return ev.important ? 'yes' : '';
    const s = String(ev[key] == null ? '' : ev[key]).replace(/\r\n?/g, '\n');
    if (tsv) return s.replace(/\t/g, ' ').replace(/\n/g, ' ');
    return s;
  }
  function buildCsv() {
    const lines = [EXPORT_COLS.map(c => c[1]).join(',')];
    for (const ev of sortedEvents()) {
      lines.push(EXPORT_COLS.map(([k]) => {
        let s = exportValue(ev, k, false);
        if (/[",\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
        return s;
      }).join(','));
    }
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }
  function buildTsv() {
    const lines = [EXPORT_COLS.map(c => c[1]).join('\t')];
    for (const ev of sortedEvents()) {
      lines.push(EXPORT_COLS.map(([k]) => exportValue(ev, k, true)).join('\t'));
    }
    return '\uFEFF' + lines.join('\n') + '\n';
  }
  function exportBaseName() { return 'medchronorbit-chronology-' + slug(state.caseInfo.caseName || state.caseInfo.claimNumber || 'case'); }
  function downloadCsv() {
    downloadBlob(new Blob([buildCsv()], { type: 'text/csv;charset=utf-8' }), exportBaseName() + '.csv');
    toast('CSV downloaded (' + state.events.length + ' entries).');
  }
  function downloadTsv() {
    downloadBlob(new Blob([buildTsv()], { type: 'text/tab-separated-values;charset=utf-8' }), exportBaseName() + '.tsv');
    toast('TSV downloaded — opens directly in Excel (' + state.events.length + ' entries).');
  }

  /* ------------------------------------------------------------------ *
   * PDF builder (pdf-lib, Letter 612 x 792)
   * ------------------------------------------------------------------ */
  function pdfSanitize(s) {
    let out = String(s == null ? '' : s).replace(/\r\n?/g, '\n');
    out = out.replace(/[\u2013\u2014]/g, '-').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"')
      .replace(/\u2022/g, '-').replace(/\u2026/g, '...').replace(/\u00a0/g, ' ').replace(/\u2192/g, '->')
      .replace(/\u00d7/g, 'x').replace(/\u2605/g, '*').replace(/\u00ae/g, '(R)').replace(/\u00a9/g, '(C)');
    let r = '';
    for (const ch of out) {
      const c = ch.codePointAt(0);
      if (c === 10) { r += '\n'; continue; }
      if (c >= 32 && c <= 126) { r += ch; continue; }
      if (c >= 0xA0 && c <= 0xFF) { r += ch; continue; }
      if (c === 0x20AC) { r += 'EUR'; continue; }
      if (c === 0x2122) { r += 'TM'; continue; }
      r += '?';
    }
    return r;
  }

  async function buildPdf() {
    const { PDFDocument, StandardFonts, rgb } = window.PDFLib;
    const doc = await PDFDocument.create();
    const c = state.caseInfo;
    const caseTitle = c.caseName || c.claimNumber || 'Medical Chronology';
    doc.setTitle('Medical Chronology DRAFT - ' + caseTitle);
    doc.setAuthor(c.authorName || 'MedChronOrbit user');
    doc.setSubject('DRAFT medical chronology - not legal advice, medical opinion, or HIPAA-certified EHR/BAA service');
    doc.setCreator('MedChronOrbit - browser-local medical chronology workbench');

    const fonts = {
      regular: await doc.embedFont(StandardFonts.Helvetica),
      bold: await doc.embedFont(StandardFonts.HelveticaBold),
      italic: await doc.embedFont(StandardFonts.HelveticaOblique)
    };
    const C = {
      ink: rgb(0.09, 0.11, 0.16), muted: rgb(0.36, 0.40, 0.46), accent: rgb(0.36, 0.25, 0.72),
      line: rgb(0.74, 0.77, 0.83), soft: rgb(0.94, 0.94, 0.99), band: rgb(0.25, 0.19, 0.58),
      warnBg: rgb(1, 0.97, 0.92), warnBorder: rgb(0.86, 0.60, 0.25), warnText: rgb(0.45, 0.22, 0.04), white: rgb(1, 1, 1)
    };
    const PW = 612, PH = 792, M = 54, CW = PW - 2 * M, TOP = PH - 58, BOTTOM = 92;

    function wrap(text, font, size, maxWidth) {
      const lines = [];
      const paras = pdfSanitize(text).split('\n');
      for (const para of paras) {
        const words = para.split(/\s+/).filter(w => w.length);
        if (!words.length) { lines.push(''); continue; }
        let line = '';
        for (const w of words) {
          const test = line ? line + ' ' + w : w;
          if (font.widthOfTextAtSize(test, size) <= maxWidth) { line = test; }
          else {
            if (line) lines.push(line);
            if (font.widthOfTextAtSize(w, size) > maxWidth) {
              let chunk = '';
              for (const ch of w) {
                if (font.widthOfTextAtSize(chunk + ch, size) > maxWidth) { lines.push(chunk); chunk = ch; } else chunk += ch;
              }
              line = chunk;
            } else line = w;
          }
        }
        if (line) lines.push(line);
      }
      if (!lines.length) lines.push('');
      return lines;
    }

    const pages = [];
    let page = null, cursor = TOP;
    let tocPage = null;

    function newPage() {
      page = doc.addPage([PW, PH]);
      pages.push(page);
      cursor = TOP;
      return page;
    }
    function ensure(h) { if (!page || cursor - h < BOTTOM) newPage(); }
    function drawLineText(p, str, x, y, font, size, color) { p.drawText(pdfSanitize(str), { x, y, size, font, color }); }

    function textBlock(str, opts) {
      const o = opts || {};
      const size = o.size || 10, font = o.font || fonts.regular, color = o.color || C.ink;
      const lh = o.lineH || size * 1.35, width = o.width || CW, x = o.x != null ? o.x : M;
      const gap = o.gapAfter != null ? o.gapAfter : 6;
      const lines = wrap(str, font, size, width);
      for (const line of lines) {
        ensure(lh);
        cursor -= lh;
        if (line) drawLineText(page, line, x, cursor + (lh - size) * 0.55, font, size, color);
      }
      cursor -= gap;
    }

    function heading(text, level) {
      const lvl = level || 1;
      if (lvl === 1) {
        if (page && cursor < BOTTOM + 150) newPage();
        else ensure(60);
        cursor -= 6;
        page.drawRectangle({ x: M, y: cursor - 16, width: 4, height: 18, color: C.accent });
        drawLineText(page, text, M + 12, cursor - 12, fonts.bold, 15, C.ink);
        cursor -= 24;
        page.drawLine({ start: { x: M, y: cursor }, end: { x: M + CW, y: cursor }, thickness: 1, color: C.line });
        cursor -= 14;
      } else if (lvl === 2) {
        ensure(34);
        cursor -= 4;
        drawLineText(page, text, M, cursor - 10, fonts.bold, 11.5, C.accent);
        cursor -= 19;
      } else {
        ensure(28);
        cursor -= 2;
        drawLineText(page, text, M, cursor - 9, fonts.bold, 9.5, C.ink);
        cursor -= 16;
      }
    }

    function drawRowUnits(cellsLines, rowH, size, lh, padY, padX, isHeader) {
      const cols = drawRowUnits.cols;
      let x = M;
      for (let i = 0; i < cols.length; i++) {
        const w = cols[i].width;
        if (isHeader) page.drawRectangle({ x, y: cursor - rowH, width: w, height: rowH, color: C.soft });
        page.drawRectangle({ x, y: cursor - rowH, width: w, height: rowH, borderColor: C.line, borderWidth: 0.5 });
        const lines = cellsLines[i] || [];
        for (let k = 0; k < lines.length; k++) {
          const yBase = cursor - padY - k * lh - size;
          if (lines[k]) drawLineText(page, lines[k], x + padX, yBase, isHeader ? fonts.bold : fonts.regular, size, C.ink);
        }
        x += w;
      }
      cursor -= rowH;
    }

    function drawTable(cols, rows, opts) {
      const o = opts || {};
      const size = o.size || 8.5, lh = size * 1.3, padX = 4, padY = 4;
      drawRowUnits.cols = cols;
      const maxFit = Math.max(1, Math.floor((TOP - BOTTOM - padY * 2) / lh));
      function header() {
        const lines = cols.map(cl => wrap(cl.label, fonts.bold, size, cl.width - padX * 2));
        const h = Math.max.apply(null, lines.map(l => l.length).concat([1])) * lh + padY * 2;
        ensure(h);
        drawRowUnits(lines, h, size, lh, padY, padX, true);
      }
      header();
      for (const row of rows) {
        const cells = cols.map((cl, i) => {
          const v = row[i];
          const txt = (v == null || v === '') ? (o.empty == null ? '-' : o.empty) : String(v);
          return wrap(txt, fonts.regular, size, cl.width - padX * 2);
        });
        let remaining = Math.max.apply(null, cells.map(l => l.length).concat([1]));
        while (remaining > 0) {
          const chunk = Math.min(remaining, maxFit);
          const rowH = chunk * lh + padY * 2;
          if (cursor - rowH < BOTTOM) { newPage(); header(); }
          const chunkCells = cells.map(l => l.slice(0, chunk));
          drawRowUnits(chunkCells, rowH, size, lh, padY, padX, false);
          for (const l of cells) l.splice(0, chunk);
          remaining = Math.max.apply(null, cells.map(l => l.length).concat([0]));
          if (remaining > 0) { newPage(); header(); }
        }
      }
      cursor -= 8;
    }

    function boxed(p, x, top, w, text, opts) {
      const o = opts || {};
      const size = o.size || 8.5, font = o.font || fonts.regular, lh = o.lineH || size * 1.38, pad = o.pad || 8;
      const lines = wrap(text, font, size, w - pad * 2);
      const h = lines.length * lh + pad * 2;
      if (o.bg) p.drawRectangle({ x, y: top - h, width: w, height: h, color: o.bg });
      if (o.border) p.drawRectangle({ x, y: top - h, width: w, height: h, borderColor: o.border, borderWidth: 0.8 });
      for (let i = 0; i < lines.length; i++) {
        drawLineText(p, lines[i], x + pad, top - pad - i * lh - size, font, size, o.color || C.ink);
      }
      return h;
    }

    /* ================= COVER PAGE ================= */
    const cover = doc.addPage([PW, PH]);
    cover.drawRectangle({ x: 0, y: PH - 16, width: PW, height: 16, color: C.band });
    cover.drawRectangle({ x: 0, y: 0, width: PW, height: 8, color: C.band });
    drawLineText(cover, 'MedChronOrbit', M, PH - 44, fonts.bold, 11, C.accent);
    const draftW = fonts.bold.widthOfTextAtSize('DRAFT — MEDICAL CHRONOLOGY', 8.5) + 16;
    cover.drawRectangle({ x: PW - M - draftW, y: PH - 52, width: draftW, height: 18, color: C.warnBg, borderColor: C.warnBorder, borderWidth: 0.8 });
    drawLineText(cover, 'DRAFT — MEDICAL CHRONOLOGY', PW - M - draftW + 8, PH - 46, fonts.bold, 8.5, C.warnText);

    // Pro: custom firm logo and header line on the cover page
    const _brand = activeBrand();
    const _coverLogo = await embedBrandImage(doc, _brand.logo);
    if (_coverLogo) {
      const _lsc = Math.min(120 / (_coverLogo.width || 200), 30 / (_coverLogo.height || 60));
      const _lw = (_coverLogo.width || 200) * _lsc, _lh = (_coverLogo.height || 60) * _lsc;
      cover.drawImage(_coverLogo, { x: PW - M - draftW - 12 - _lw, y: PH - 28 - _lh, width: _lw, height: _lh });
    }
    if (_brand.header) drawLineText(cover, _brand.header, M, PH - 60, fonts.bold, 10, C.ink);

    let cy = PH - 130;
    for (const l of wrap('MEDICAL CHRONOLOGY', fonts.bold, 25, CW)) { drawLineText(cover, l, M, cy, fonts.bold, 25, C.ink); cy -= 30; }
    cy -= 2;
    drawLineText(cover, 'CHRONOLOGICAL MEDICAL RECORD SUMMARY', M, cy, fonts.bold, 11, C.accent);
    cy -= 30;
    cover.drawLine({ start: { x: M, y: cy + 6 }, end: { x: M + CW, y: cy + 6 }, thickness: 1.2, color: C.line });
    cy -= 14;

    for (const l of wrap(caseTitle, fonts.bold, 16, CW)) { drawLineText(cover, l, M, cy, fonts.bold, 16, C.ink); cy -= 21; }
    const subParts = [];
    if (c.claimNumber) subParts.push('Claim No. ' + c.claimNumber);
    if (c.patientId) subParts.push('Patient ID ' + c.patientId);
    if (c.doi) subParts.push('DOI ' + c.doi);
    if (subParts.length) {
      for (const l of wrap(subParts.join('  ·  '), fonts.regular, 10, CW)) { drawLineText(cover, l, M, cy, fonts.regular, 10, C.muted); cy -= 14; }
    }
    cy -= 20;

    const allStats = computeStats(state.events);
    const meta = [
      ['Report date', c.reportDate ? fmtDate(c.reportDate) : ''],
      ['Case type', CASE_TYPES[c.caseType] || c.caseType || ''],
      ['Jurisdiction', c.jurisdiction],
      ['Prepared by', [c.authorName, c.authorTitle].filter(Boolean).join(', ')],
      ['Firm', c.firm],
      ['Contact', c.firmContact],
      ['Timeline entries', String(allStats.count)],
      ['Total medical cost', fmtMoney(allStats.totalCost)],
      ['Treatment period', allStats.count ? (allStats.periodDays + ' days (' + allStats.first + ' to ' + allStats.last + ')') : '0 days']
    ];
    for (const [k, v] of meta) {
      if (!v) continue;
      drawLineText(cover, k + ':', M, cy, fonts.bold, 9.5, C.accent);
      const vl = wrap(v, fonts.regular, 9.5, CW - 120);
      for (let i = 0; i < vl.length; i++) {
        drawLineText(cover, vl[i], M + 120, cy, fonts.regular, 9.5, C.ink);
        cy -= 14;
      }
      cy -= 2;
    }

    let by = 228;
    const dh = boxed(cover, M, by, CW, DISCLAIMER, { size: 8.5, bg: C.warnBg, border: C.warnBorder, color: C.warnText, pad: 9 });
    const hn = boxed(cover, M, by - dh - 8, CW, HIPAA_NOTE, { size: 7.5, color: C.muted, pad: 0 });
    boxed(cover, M, by - dh - 8 - hn - 4, CW, LOCAL_NOTE, { size: 7.5, color: C.muted, pad: 0 });

    /* ================= TOC PAGE ================= */
    tocPage = doc.addPage([PW, PH]);
    pages.push(cover);
    pages.push(tocPage);

    /* ================= CONTENT ================= */
    page = null;
    const tocEntries = [];
    function startSection(num, title) {
      if (!page) newPage();
      heading(num + '. ' + title, 1);
      tocEntries.push({ num, title, page: pages.length });
    }

    /* ---------- 1. Case Summary ---------- */
    startSection('1', 'Case Summary');
    textBlock('This DRAFT medical chronology was compiled from the source records and timeline entries identified in this document. Every entry should be verified against the cited record page before it is used in litigation, mediation or a claim. This document is not legal advice, medical opinion, or a HIPAA-certified EHR/BAA service.');
    const caseRows = [
      ['Case / matter name', c.caseName],
      ['Claim / file number', c.claimNumber],
      ['Patient identifier', c.patientId],
      ['Date of injury (DOI)', c.doi ? fmtDate(c.doi) : ''],
      ['Report date', c.reportDate ? fmtDate(c.reportDate) : ''],
      ['Case type', CASE_TYPES[c.caseType] || c.caseType || ''],
      ['Jurisdiction / venue', c.jurisdiction],
      ['Prepared by', [c.authorName, c.authorTitle].filter(Boolean).join(', ')],
      ['Law firm / company', c.firm],
      ['Contact', c.firmContact],
      ['Scope notes', c.caseNotes]
    ].filter(r => r[1] && String(r[1]).trim());
    if (caseRows.length) drawTable([{ label: 'Field', width: 150 }, { label: 'Detail', width: CW - 150 }], caseRows);
    else textBlock('No case details have been entered yet.', { font: fonts.italic, color: C.muted });

    heading('At a glance', 2);
    const gaps = detectGaps(state.events, gapThreshold());
    const openFlags = state.flags.filter(f => (f.status || 'Open') !== 'Reviewed').length;
    const glanceRows = [
      ['Timeline entries', String(allStats.count)],
      ['Total medical cost', fmtMoney(allStats.totalCost)],
      ['Treatment period', allStats.count ? (allStats.periodDays + ' days (' + allStats.first + ' to ' + allStats.last + ')') : '0 days'],
      ['Starred (important) entries', String(allStats.star)],
      ['Source documents registered', String(state.documents.length)],
      ['Treatment gaps over ' + gapThreshold() + ' days', String(gaps.length)],
      ['Review flags', state.flags.length + ' recorded · ' + openFlags + ' open']
    ];
    drawTable([{ label: 'Item', width: 190 }, { label: 'Value', width: CW - 190 }], glanceRows);

    /* ---------- 2. Chronological Medical Timeline ---------- */
    startSection('2', 'Chronological Medical Timeline');
    const evs = sortedEvents();
    if (!evs.length) {
      textBlock('No timeline entries have been recorded in this draft.', { font: fonts.italic, color: C.muted });
    } else {
      textBlock(allStats.count + ' timeline ' + (allStats.count === 1 ? 'entry' : 'entries') + ' in chronological order. Total medical cost: ' + fmtMoney(allStats.totalCost) + '. Treatment period: ' + allStats.periodDays + ' days (' + allStats.first + ' to ' + allStats.last + '). An asterisk (*) in the asterisk column marks an entry flagged as important (starred in the workbench); Page is the PDF page reference in the cited source document.');
      const rows = evs.map(ev => {
        const dateCell = (ev.date || 'Undated') + (ev.time ? '\n' + ev.time : '');
        const pf = [ev.provider, ev.facility].filter(Boolean).join('\n');
        const parts = [];
        if (ev.summary) parts.push(ev.summary);
        if (ev.diagnosis) parts.push('Dx: ' + ev.diagnosis);
        if (ev.procedure) parts.push('Tx: ' + ev.procedure);
        if (ev.document) parts.push('Src: ' + ev.document);
        return [dateCell, ev.important ? '*' : '', ev.type || '', pf, parts.join('\n'), parseCost(ev.cost) > 0 ? fmtMoney(parseCost(ev.cost)) : '', ev.pageRef || ''];
      });
      drawTable([
        { label: 'Date', width: 52 }, { label: '*', width: 18 }, { label: 'Type', width: 46 },
        { label: 'Provider / Facility', width: 104 }, { label: 'Summary / clinical notes', width: 162 },
        { label: 'Cost', width: 56 }, { label: 'Page', width: 66 }
      ], rows, { size: 7.8, empty: '' });
      textBlock('* = flagged important (starred). Page = PDF page reference in the cited source document. Cost is the billed or stated charge entered by the preparer; no statement is made that a charge is reasonable, paid or owed.', { size: 7.5, font: fonts.italic, color: C.muted });
    }

    /* ---------- 3. Cost Summary ---------- */
    startSection('3', 'Cost Summary by Facility and Provider');
    if (!state.events.length) {
      textBlock('No timeline entries have been recorded in this draft.', { font: fonts.italic, color: C.muted });
    } else {
      textBlock('Total medical cost: ' + fmtMoney(allStats.totalCost) + ' across ' + allStats.count + ' entries. The tables below group the entries by the facility and provider text as entered; blank cost fields count as zero. This summary does not evaluate whether charges are reasonable, customary, paid or owed.');
      heading('Cost by facility', 2);
      const facRows = allStats.facilities.rows.map(r => [r.name, String(r.count), fmtMoney(r.cost), r.share.toFixed(1) + '%']);
      facRows.push(['Total', String(allStats.facilities.count), fmtMoney(allStats.facilities.total), '100%']);
      drawTable([{ label: 'Facility', width: 220 }, { label: 'Entries', width: 64 }, { label: 'Total cost', width: 110 }, { label: 'Share', width: CW - 394 }], facRows);
      heading('Cost by provider', 2);
      const provRows = allStats.providers.rows.map(r => [r.name, String(r.count), fmtMoney(r.cost), r.share.toFixed(1) + '%']);
      provRows.push(['Total', String(allStats.providers.count), fmtMoney(allStats.providers.total), '100%']);
      drawTable([{ label: 'Provider', width: 220 }, { label: 'Entries', width: 64 }, { label: 'Total cost', width: 110 }, { label: 'Share', width: CW - 394 }], provRows);
    }

    /* ---------- 4. Source Records Referenced ---------- */
    startSection('4', 'Source Records Referenced');
    textBlock('Source documents registered for this chronology. Only file names and page ranges are recorded; the PDF files themselves were not read or uploaded.');
    if (!state.documents.length) {
      textBlock('No source documents have been registered in this draft.', { font: fonts.italic, color: C.muted });
    } else {
      const docRows = state.documents.map(d => [d.name + (d.file ? '\n' + d.file : ''), d.type, d.pages ? (d.pages + (d.ref ? '\n' + d.ref : '')) : (d.ref || ''), d.dateRange, d.notes]);
      drawTable([
        { label: 'Document / file name', width: 188 }, { label: 'Type', width: 62 },
        { label: 'Pages / ref', width: 78 }, { label: 'Date range', width: 62 }, { label: 'Notes', width: CW - 390 }
      ], docRows, { size: 7.8 });
      const docNames = state.documents.map(d => (d.name || '').trim()).filter(Boolean);
      const cited = state.events.filter(ev => (ev.document || '').trim() && docNames.indexOf((ev.document || '').trim()) >= 0).length;
      textBlock(cited + ' of ' + state.events.length + ' timeline entries cite a registered source document; entries without a source document show only the page reference.', { size: 8, color: C.muted });
    }

    /* ---------- 5. Treatment Gaps and Review Flags ---------- */
    startSection('5', 'Treatment Gaps and Review Flags');
    heading('Treatment gaps (threshold: ' + gapThreshold() + ' days)', 2);
    if (!gaps.length) {
      textBlock('No treatment gaps longer than ' + gapThreshold() + ' days were detected between dated timeline entries.');
    } else {
      textBlock(gaps.length + ' ' + (gaps.length === 1 ? 'gap' : 'gaps') + ' longer than ' + gapThreshold() + ' days between consecutive dated entries:');
      drawTable([
        { label: 'From', width: 66 }, { label: 'To', width: 66 }, { label: 'Days', width: 40 }, { label: 'Between entries', width: CW - 172 }
      ], gaps.map(g => [g.from, g.to, String(g.days), 'After: ' + g.after + ' / Next: ' + g.next]));
    }
    heading('Review flags', 2);
    if (!state.flags.length) {
      textBlock('No manual review flags were recorded.', { font: fonts.italic, color: C.muted });
    } else {
      drawTable([
        { label: 'Type', width: 72 }, { label: 'Date', width: 60 }, { label: 'Note', width: 276 }, { label: 'Page', width: 44 }, { label: 'Status', width: 52 }
      ], state.flags.map(f => [f.type, f.date || '', f.note, f.pageRef, f.status || 'Open']), { size: 7.8 });
    }

    /* ---------- 6. Preparer Statement and Signatures ---------- */
    startSection('6', 'Preparer Statement and Signatures');
    const statement = 'PREPARER STATEMENT (DRAFT): This DRAFT medical chronology was compiled from the source records identified in Section 4. Each entry should be verified against the cited record page before it is used in litigation, mediation or a claim. This document is not legal advice, medical opinion, or a HIPAA-certified EHR/BAA service.';
    ensure(120);
    {
      const sl = wrap(statement, fonts.regular, 8.5, CW - 16);
      boxed(page, M, cursor, CW, statement, { size: 8.5, bg: C.soft, border: C.line, pad: 8 });
      cursor -= (sl.length * 8.5 * 1.38 + 16 + 10);
    }
    drawTable([{ label: 'Field', width: 150 }, { label: 'Detail', width: CW - 150 }], [
      ['Prepared by', [c.authorName, c.authorTitle].filter(Boolean).join(', ')],
      ['Law firm / company', c.firm],
      ['Contact', c.firmContact],
      ['Report date', c.reportDate ? fmtDate(c.reportDate) : ''],
      ['Entries reviewed', String(allStats.count)],
      ['Documents registered', String(state.documents.length)]
    ].filter(r => r[1]));
    cursor -= 12;
    ensure(110);
    drawLineText(page, 'SIGNATURES', M, cursor - 10, fonts.bold, 10, C.accent);
    cursor -= 24;
    const sigRows = [
      ['Prepared by (legal nurse consultant / paralegal)', '____________________________________', 'Date: ______________'],
      ['Reviewed by (attorney)', '____________________________________', 'Date: ______________']
    ];
    for (const [label, line, date] of sigRows) {
      ensure(34);
      drawLineText(page, label, M, cursor - 9, fonts.regular, 8.5, C.muted);
      drawLineText(page, line, M, cursor - 24, fonts.regular, 10, C.ink);
      drawLineText(page, date, M + 340, cursor - 24, fonts.regular, 10, C.ink);
      cursor -= 38;
    }
    cursor -= 8;
    ensure(70);
    {
      const dl = wrap(DISCLAIMER, fonts.regular, 8.5, CW - 16);
      boxed(page, M, cursor, CW, DISCLAIMER, { size: 8.5, bg: C.warnBg, border: C.warnBorder, color: C.warnText, pad: 8 });
      cursor -= (dl.length * 8.5 * 1.38 + 16 + 6);
    }

    /* ================= TOC (draw into tocPage) ================= */
    {
      const t = tocPage;
      let ty = PH - 78;
      t.drawRectangle({ x: M, y: ty - 4, width: 4, height: 20, color: C.accent });
      drawLineText(t, 'Table of Contents', M + 12, ty, fonts.bold, 17, C.ink);
      ty -= 14;
      t.drawLine({ start: { x: M, y: ty }, end: { x: M + CW, y: ty }, thickness: 1, color: C.line });
      ty -= 30;
      for (const e of tocEntries) {
        const label = e.num + '. ' + e.title;
        drawLineText(t, label, M, ty, fonts.regular, 10.5, C.ink);
        const numStr = String(e.page);
        const w = fonts.bold.widthOfTextAtSize(numStr, 10.5);
        drawLineText(t, numStr, M + CW - w, ty, fonts.bold, 10.5, C.ink);
        const lw = fonts.regular.widthOfTextAtSize(pdfSanitize(label), 10.5);
        const dotStart = M + lw + 8, dotEnd = M + CW - w - 8;
        if (dotEnd > dotStart) {
          let dots = '';
          const dotW = fonts.regular.widthOfTextAtSize('.', 10.5);
          const n = Math.floor((dotEnd - dotStart) / (dotW + 1.5));
          for (let k = 0; k < n; k++) dots += '.';
          drawLineText(t, dots, dotStart, ty, fonts.regular, 10.5, C.muted);
        }
        ty -= 24;
      }
      ty -= 6;
      const tbox = boxed(t, M, ty, CW, 'This document is a DRAFT medical chronology generated with MedChronOrbit. ' + DISCLAIMER, { size: 8, bg: C.warnBg, border: C.warnBorder, color: C.warnText, pad: 8 });
      boxed(t, M, ty - tbox - 8, CW, HIPAA_NOTE, { size: 7.5, color: C.muted, pad: 0 });
    }

    /* ================= HEADERS + FOOTERS (all pages) ================= */
    const totalPages = doc.getPageCount();
    const shortTitle = 'Medical Chronology — DRAFT — ' + pdfSanitize(caseTitle);
    const footLines = wrap(DISCLAIMER, fonts.regular, 6.6, CW - 64);
    for (let i = 0; i < totalPages; i++) {
      const pg = doc.getPage(i);
      if (i >= 2) {
        let ht = shortTitle;
        const _bh = activeBrand().header;
        if (_bh) ht = _bh + ' - ' + ht;
        const maxW = CW - 40;
        while (fonts.regular.widthOfTextAtSize(ht, 7.5) > maxW && ht.length > 4) ht = ht.slice(0, -2);
        if (ht !== shortTitle) ht += '...';
        drawLineText(pg, ht, M, PH - 34, fonts.regular, 7.5, C.muted);
        const dr = 'DRAFT';
        const dw = fonts.bold.widthOfTextAtSize(dr, 7.5);
        drawLineText(pg, dr, M + CW - dw, PH - 34, fonts.bold, 7.5, C.accent);
        pg.drawLine({ start: { x: M, y: PH - 42 }, end: { x: M + CW, y: PH - 42 }, thickness: 0.5, color: C.line });
      }
      pg.drawLine({ start: { x: M, y: 80 }, end: { x: M + CW, y: 80 }, thickness: 0.5, color: C.line });
      for (let k = 0; k < footLines.length; k++) {
        drawLineText(pg, footLines[k], M, 72 - k * 8.2, fonts.regular, 6.6, C.muted);
      }
      const pnum = 'Page ' + (i + 1) + ' of ' + totalPages;
      const pw = fonts.regular.widthOfTextAtSize(pnum, 7.5);
      drawLineText(pg, pnum, M + CW - pw, 32, fonts.regular, 7.5, C.muted);
    }

    return doc.save();
  }

  async function downloadPdf() {
    const btn = $('download-pdf');
    const old = btn.textContent;
    btn.disabled = true; btn.textContent = 'Building PDF…';
    try {
      const bytes = await buildPdf();
      downloadBlob(new Blob([bytes], { type: 'application/pdf' }), exportBaseName() + '-DRAFT.pdf');
      track('pdf_export', { kind: 'chronology', pro: isPro() });
      toast('DRAFT chronology PDF downloaded (built in your browser).');
    } catch (e) {
      toast('Could not build the PDF: ' + (e && e.message ? e.message : 'unknown error'), true);
    } finally {
      btn.disabled = false; btn.textContent = old;
    }
  }

  /* ------------------------------------------------------------------ *
   * Pro: case library, firm header & logo, DOCX, XLSX, batch ZIP
   * ------------------------------------------------------------------ */
  const PRO_LIMIT = 1;
  const PRO_BRAND_KEY = 'medchronorbit_brand_v1';
  function isPro() { return !!(window.MedChronPro && window.MedChronPro.isActive()); }
  function track(name, params) {
    try { if (typeof window.rltTrack === 'function') window.rltTrack(name, params || {}); } catch (e) {}
  }
  function gate(feature, message) {
    track('pro_gate_click', { feature: feature });
    toast(message || 'This is a Pro feature. Activate a license to use it.', true);
    if (window.MedChronPro) window.MedChronPro.openModal();
  }
  function readBrand() {
    try {
      const raw = localStorage.getItem(PRO_BRAND_KEY);
      const b = raw ? JSON.parse(raw) : null;
      return b && typeof b === 'object' ? { logo: typeof b.logo === 'string' ? b.logo : '', header: typeof b.header === 'string' ? b.header : '' } : { logo: '', header: '' };
    } catch (e) { return { logo: '', header: '' }; }
  }
  function activeBrand() { return isPro() ? readBrand() : { logo: '', header: '' }; }
  function writeBrand(b) { try { localStorage.setItem(PRO_BRAND_KEY, JSON.stringify(b)); return true; } catch (e) { return false; } }

  async function embedBrandImage(doc, dataUrl) {
    if (!dataUrl) return null;
    const m = /^data:image\/(png|jpe?g);base64,(.+)$/i.exec(dataUrl);
    if (!m) return null;
    try {
      const bin = atob(m[2]);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return m[1].toLowerCase() === 'png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    } catch (e) { return null; }
  }

  /* local ZIP writer (Store / Deflate-raw via CompressionStream) */
  var CRC_TABLE = null;
  function crcTable() {
    if (CRC_TABLE) return CRC_TABLE;
    var table = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c >>> 0;
    }
    CRC_TABLE = table;
    return table;
  }
  function crc32(bytes) {
    var table = crcTable();
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ table[(crc ^ bytes[i]) & 0xFF];
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  function dosDateTime(d) {
    var time = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((Math.floor(d.getSeconds() / 2)) & 31);
    var date = (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
    return { time: time, date: date };
  }
  async function deflateRaw(bytes) {
    if (typeof CompressionStream === "undefined" || typeof Response === "undefined") return null;
    try {
      var stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch (e) { return null; }
  }
  async function buildZip(entries) {
    var encoder = new TextEncoder();
    var stamp = dosDateTime(new Date());
    var parts = [], central = [], offset = 0;
    for (var i = 0; i < entries.length; i++) {
      var nameBytes = encoder.encode(entries[i].name);
      var raw = entries[i].data instanceof Uint8Array ? entries[i].data : new Uint8Array(entries[i].data);
      var crc = crc32(raw);
      var method = 0, payload = raw;
      if (raw.length > 512) {
        var deflated = await deflateRaw(raw);
        if (deflated && deflated.length < raw.length) { method = 8; payload = deflated; }
      }
      var local = new Uint8Array(30 + nameBytes.length);
      var lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, method, true); lv.setUint16(10, stamp.time, true); lv.setUint16(12, stamp.date, true);
      lv.setUint32(14, crc, true); lv.setUint32(18, payload.length, true); lv.setUint32(22, raw.length, true);
      lv.setUint16(26, nameBytes.length, true); lv.setUint16(28, 0, true);
      local.set(nameBytes, 30);
      parts.push(local, payload);
      var cd = new Uint8Array(46 + nameBytes.length);
      var cv = new DataView(cd.buffer);
      cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, method, true); cv.setUint16(12, stamp.time, true); cv.setUint16(14, stamp.date, true);
      cv.setUint32(16, crc, true); cv.setUint32(20, payload.length, true); cv.setUint32(24, raw.length, true);
      cv.setUint16(28, nameBytes.length, true); cv.setUint16(30, 0, true); cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true); cv.setUint16(36, 0, true); cv.setUint32(38, 0, true); cv.setUint32(42, offset, true);
      cd.set(nameBytes, 46);
      central.push(cd);
      offset += local.length + payload.length;
    }
    var centralSize = 0;
    for (var j = 0; j < central.length; j++) centralSize += central[j].length;
    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(4, 0, true); ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true); ev.setUint32(16, offset, true); ev.setUint16(20, 0, true);
    var total = offset + centralSize + eocd.length;
    var out = new Uint8Array(total), pos = 0;
    for (var a = 0; a < parts.length; a++) { out.set(parts[a], pos); pos += parts[a].length; }
    for (var b = 0; b < central.length; b++) { out.set(central[b], pos); pos += central[b].length; }
    out.set(eocd, pos);
    return out;
  }

  function idbCasesAll() {
    return openDb().then(db => new Promise((resolve, reject) => {
      const req = db.transaction(PRO_STORE, 'readonly').objectStore(PRO_STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    }));
  }
  function idbCasePut(obj) {
    return openDb().then(db => new Promise((resolve, reject) => {
      const t = db.transaction(PRO_STORE, 'readwrite');
      t.objectStore(PRO_STORE).put(obj);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    }));
  }
  function idbCaseDel(id) {
    return openDb().then(db => new Promise((resolve, reject) => {
      const t = db.transaction(PRO_STORE, 'readwrite');
      t.objectStore(PRO_STORE).delete(id);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    }));
  }
  function fmtSavedAt(iso) {
    try { const d = new Date(iso); return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch (e) { return iso || ''; }
  }
  async function proRefreshCases() {
    const listEl = $('proCaseList'), emptyEl = $('proCaseEmpty'), hintEl = $('proLibraryHint');
    if (!listEl) return;
    let list = [];
    try { list = await idbCasesAll(); } catch (e) { list = []; }
    list.sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || '')));
    if (hintEl) hintEl.textContent = isPro()
      ? 'Pro: unlimited saved cases in this browser.'
      : 'Free saves ' + PRO_LIMIT + ' case slot. Pro unlocks unlimited cases.';
    if (emptyEl) emptyEl.hidden = list.length > 0;
    listEl.innerHTML = list.map(rec => {
      const c = rec.state && rec.state.caseInfo ? rec.state.caseInfo : {};
      const sub = [c.claimNumber, (rec.state && rec.state.events ? rec.state.events.length : 0) + ' entries', 'saved ' + fmtSavedAt(rec.savedAt)].filter(Boolean).join(' · ');
      return '<div class="pro-item" data-id="' + esc(rec.id) + '">' +
        '<div><strong>' + esc(rec.name || 'Untitled case') + '</strong><br /><span class="muted small">' + esc(sub) + '</span></div>' +
        '<div class="tool-actions"><button type="button" class="btn-secondary btn-sm" data-pro-load="' + esc(rec.id) + '">Load</button>' +
        '<button type="button" class="btn-ghost btn-sm" data-pro-del="' + esc(rec.id) + '">Delete</button></div></div>';
    }).join('');
  }
  async function proSaveCurrentCase() {
    const nameEl = $('proCaseName');
    const name = (nameEl && nameEl.value.trim()) || state.caseInfo.caseName || state.caseInfo.claimNumber || ('Case ' + new Date().toLocaleDateString());
    let list = [];
    try { list = await idbCasesAll(); } catch (e) { list = []; }
    if (!isPro() && list.length >= PRO_LIMIT) { gate('case_library', 'Free saves 1 case. Activate Pro to keep unlimited cases.'); return; }
    const id = 'case_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    try { await idbCasePut({ id: id, name: name, savedAt: new Date().toISOString(), state: JSON.parse(JSON.stringify(state)) }); }
    catch (e) { toast('Could not save the case (browser storage may be full).', true); return; }
    if (nameEl) nameEl.value = '';
    await proRefreshCases();
    toast('Case saved to this browser: ' + name);
  }
  async function proLoadCase(id) {
    let list = [];
    try { list = await idbCasesAll(); } catch (e) { list = []; }
    const rec = list.find(x => x.id === id);
    if (!rec) { toast('That saved case was not found.', true); return; }
    state = normalizeState(rec.state);
    refreshAll();
    afterChange();
    toast('Loaded case: ' + (rec.name || 'Untitled case'));
  }
  async function proDeleteCase(id) {
    try { await idbCaseDel(id); } catch (e) { toast('Could not delete the saved case.', true); return; }
    await proRefreshCases();
    toast('Saved case deleted from this browser.');
  }
  function proRenderBrand() {
    const b = readBrand();
    const img = $('proLogoPreview');
    if (img) {
      if (b.logo) { img.src = b.logo; img.hidden = false; } else { img.removeAttribute('src'); img.hidden = true; }
    }
    const hi = $('proHeaderInput');
    if (hi && b.header) hi.value = b.header;
  }
  function proLogoPicked(file) {
    if (!file) return;
    if (!isPro()) { gate('logo', 'The firm logo is a Pro feature. Activate a license to use it.'); return; }
    if (file.size > 1024 * 1024) { toast('Logo is too large (max 1 MB).', true); return; }
    if (!/^image\/(png|jpeg)$/i.test(file.type)) { toast('Upload a PNG or JPG logo.', true); return; }
    const fr = new FileReader();
    fr.onload = () => {
      const b = readBrand(); b.logo = String(fr.result || '');
      if (!writeBrand(b)) { toast('Could not save the logo in this browser.', true); return; }
      proRenderBrand();
      toast('Logo saved — it will be drawn on the chronology cover page.');
    };
    fr.readAsDataURL(file);
  }
  function proSaveHeader() {
    if (!isPro()) { gate('firm_header', 'The firm header is a Pro feature. Activate a license to use it.'); return; }
    const b = readBrand();
    b.header = $('proHeaderInput') ? $('proHeaderInput').value.trim() : '';
    if (!writeBrand(b)) { toast('Could not save the header in this browser.', true); return; }
    toast('Firm header saved — shown on the cover and every content page header.');
  }

  function xmlEsc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function docxParagraph(text, opts) {
    const o = opts || {};
    const rpr = (o.bold ? '<w:b/>' : '') + (o.size ? '<w:sz w:val="' + o.size + '"/><w:szCs w:val="' + o.size + '"/>' : '');
    const pr = rpr ? '<w:rPr>' + rpr + '</w:rPr>' : '';
    return '<w:p><w:pPr>' + pr + '</w:pPr><w:r>' + pr + '<w:t xml:space="preserve">' + xmlEsc(text) + '</w:t></w:r></w:p>';
  }
  async function buildDocxBytes() {
    const c = state.caseInfo;
    const all = computeStats(state.events);
    const paras = [];
    const H = t => paras.push(docxParagraph(t, { bold: true, size: 32 }));
    const H2 = t => paras.push(docxParagraph(t, { bold: true, size: 26 }));
    const P = t => { if (String(t == null ? '' : t).trim()) paras.push(docxParagraph(String(t))); };
    H('MEDICAL CHRONOLOGY — DRAFT');
    P(DISCLAIMER);
    P(HIPAA_NOTE);
    H2('1. Case Summary');
    P('Case: ' + (c.caseName || c.claimNumber || 'Medical Chronology') + (c.claimNumber ? ' · Claim No. ' + c.claimNumber : '') + (c.patientId ? ' · Patient ID ' + c.patientId : ''));
    [['Date of injury', c.doi ? fmtDate(c.doi) : ''], ['Report date', c.reportDate ? fmtDate(c.reportDate) : ''], ['Case type', CASE_TYPES[c.caseType] || c.caseType || ''], ['Jurisdiction', c.jurisdiction], ['Prepared by', [c.authorName, c.authorTitle].filter(Boolean).join(', ')], ['Law firm / company', c.firm], ['Contact', c.firmContact], ['Scope notes', c.caseNotes]].forEach(([k, v]) => { if (v) P(k + ': ' + v); });
    P('Timeline entries: ' + all.count + ' · Total medical cost: ' + fmtMoney(all.totalCost) + ' · Treatment period: ' + all.periodDays + ' days' + (all.count ? ' (' + all.first + ' to ' + all.last + ')' : ''));
    H2('2. Chronological Medical Timeline');
    const evs = sortedEvents();
    if (!evs.length) P('No timeline entries recorded.');
    evs.forEach((ev, i) => {
      const head = (i + 1) + '. ' + (ev.date || 'Undated') + (ev.time ? ' ' + ev.time : '') + ' — ' + (ev.type || 'Entry') + (ev.important ? ' [IMPORTANT]' : '');
      P(head);
      const detail = [ev.provider, ev.facility].filter(Boolean).join(' · ');
      if (detail) P('   ' + detail);
      if (ev.summary) P('   Summary: ' + ev.summary);
      if (ev.diagnosis) P('   Diagnosis / ICD-10 notes: ' + ev.diagnosis);
      if (ev.procedure) P('   Procedure / CPT notes: ' + ev.procedure);
      const meta = [];
      if (parseCost(ev.cost) > 0) meta.push('Cost: ' + fmtMoney(parseCost(ev.cost)));
      if (ev.pageRef) meta.push('Page ref: ' + ev.pageRef);
      if (ev.document) meta.push('Document: ' + ev.document);
      if (meta.length) P('   ' + meta.join(' · '));
    });
    H2('3. Cost Summary');
    P('Total medical cost: ' + fmtMoney(all.totalCost));
    if (all.facilities.rows.length) {
      P('By facility:');
      all.facilities.rows.forEach(r => P('   ' + r.name + ' — ' + r.count + ' entries — ' + fmtMoney(r.cost) + ' (' + r.share.toFixed(1) + '%)'));
    }
    if (all.providers.rows.length) {
      P('By provider:');
      all.providers.rows.forEach(r => P('   ' + r.name + ' — ' + r.count + ' entries — ' + fmtMoney(r.cost) + ' (' + r.share.toFixed(1) + '%)'));
    }
    H2('4. Source Records Referenced');
    if (!state.documents.length) P('No source documents registered.');
    state.documents.forEach((d, i) => P((i + 1) + '. ' + [d.name, d.file, d.type, d.pages ? 'pp. ' + d.pages : '', d.ref, d.dateRange, d.notes].filter(Boolean).join(' — ')));
    H2('5. Treatment Gaps and Review Flags');
    const gaps = detectGaps(state.events, gapThreshold());
    if (gaps.length) gaps.forEach(g => P('Gap: ' + g.from + ' → ' + g.to + ' (' + g.days + ' days) — after ' + g.after + ' / next ' + g.next));
    else P('No treatment gaps longer than ' + gapThreshold() + ' days.');
    state.flags.forEach((f, i) => P('Flag ' + (i + 1) + ': [' + f.type + '] ' + (f.date || '') + ' ' + f.note + (f.pageRef ? ' (' + f.pageRef + ')' : '') + ' — ' + (f.status || 'Open')));
    H2('6. Preparer Statement');
    P('DRAFT medical chronology — not legal advice, medical opinion, or HIPAA-certified EHR/BAA service. Verify each entry against the cited record page.');

    const docXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + paras.join('') +
      '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>';
    const contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
    const rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
    const enc = new TextEncoder();
    return await buildZip([
      { name: '[Content_Types].xml', data: enc.encode(contentTypes) },
      { name: '_rels/.rels', data: enc.encode(rels) },
      { name: 'word/document.xml', data: enc.encode(docXml) }
    ]);
  }

  function colRef(n) {
    let s = '';
    while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
    return s;
  }
  function xlsxSheetXml(rows) {
    let out = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>';
    rows.forEach((row, r) => {
      out += '<row r="' + (r + 1) + '">';
      row.forEach((val, cIdx) => {
        const ref = colRef(cIdx + 1) + (r + 1);
        if (typeof val === 'number' && isFinite(val)) out += '<c r="' + ref + '"><v>' + val + '</v></c>';
        else {
          const s = String(val == null ? '' : val);
          if (s !== '') out += '<c r="' + ref + '" t="inlineStr"><is><t xml:space="preserve">' + xmlEsc(s) + '</t></is></c>';
        }
      });
      out += '</row>';
    });
    out += '</sheetData></worksheet>';
    return out;
  }
  async function buildXlsxBytes() {
    const evs = sortedEvents();
    const all = computeStats(evs);
    const timeline = [['Date', 'Time', 'Type', 'Provider', 'Facility', 'Diagnosis / ICD-10 notes', 'Procedure / CPT notes', 'Summary', 'Cost (USD)', 'Page ref', 'Document', 'Important']];
    evs.forEach(ev => timeline.push([ev.date, ev.time, ev.type, ev.provider, ev.facility, ev.diagnosis, ev.procedure, ev.summary, parseCost(ev.cost), ev.pageRef, ev.document, ev.important ? 'Yes' : '']));
    const fac = [['Facility', 'Entries', 'Total cost (USD)', 'Share %']];
    all.facilities.rows.forEach(r => fac.push([r.name, r.count, Math.round(r.cost * 100) / 100, Math.round(r.share * 10) / 10]));
    fac.push(['Total', all.facilities.count, Math.round(all.facilities.total * 100) / 100, 100]);
    const prov = [['Provider', 'Entries', 'Total cost (USD)', 'Share %']];
    all.providers.rows.forEach(r => prov.push([r.name, r.count, Math.round(r.cost * 100) / 100, Math.round(r.share * 10) / 10]));
    prov.push(['Total', all.providers.count, Math.round(all.providers.total * 100) / 100, 100]);

    const contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '</Types>';
    const rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';
    const wb = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      '<sheet name="Timeline" sheetId="1" r:id="rId1"/><sheet name="Cost by Facility" sheetId="2" r:id="rId2"/><sheet name="Cost by Provider" sheetId="3" r:id="rId3"/></sheets></workbook>';
    const wbRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
      '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/></Relationships>';
    const enc = new TextEncoder();
    return await buildZip([
      { name: '[Content_Types].xml', data: enc.encode(contentTypes) },
      { name: '_rels/.rels', data: enc.encode(rels) },
      { name: 'xl/workbook.xml', data: enc.encode(wb) },
      { name: 'xl/_rels/workbook.xml.rels', data: enc.encode(wbRels) },
      { name: 'xl/worksheets/sheet1.xml', data: enc.encode(xlsxSheetXml(timeline)) },
      { name: 'xl/worksheets/sheet2.xml', data: enc.encode(xlsxSheetXml(fac)) },
      { name: 'xl/worksheets/sheet3.xml', data: enc.encode(xlsxSheetXml(prov)) }
    ]);
  }

  async function proDownloadDocx() {
    if (!isPro()) { gate('docx_export', 'DOCX export is a Pro feature. Activate a license to use it.'); return; }
    const btn = $('proDocxBtn');
    const old = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = 'Building DOCX…'; }
    try {
      const bytes = await buildDocxBytes();
      downloadBlob(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), exportBaseName() + '-DRAFT.docx');
      track('pdf_export', { kind: 'docx', pro: true });
      toast('DOCX export downloaded.');
    } catch (e) {
      toast('Could not build the DOCX: ' + (e && e.message ? e.message : 'unknown error'), true);
    } finally { if (btn) { btn.disabled = false; btn.textContent = old; } }
  }
  async function proDownloadXlsx() {
    if (!isPro()) { gate('xlsx_export', 'XLSX export is a Pro feature. Activate a license to use it.'); return; }
    const btn = $('proXlsxBtn');
    const old = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = 'Building XLSX…'; }
    try {
      const bytes = await buildXlsxBytes();
      downloadBlob(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), exportBaseName() + '-DRAFT.xlsx');
      track('pdf_export', { kind: 'xlsx', pro: true });
      toast('XLSX export downloaded.');
    } catch (e) {
      toast('Could not build the XLSX: ' + (e && e.message ? e.message : 'unknown error'), true);
    } finally { if (btn) { btn.disabled = false; btn.textContent = old; } }
  }
  async function proDownloadBatchZip() {
    if (!isPro()) { gate('batch_zip', 'The batch ZIP export is a Pro feature. Activate a license to use it.'); return; }
    const btn = $('proBatchZipBtn');
    const old = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = 'Building ZIP…'; }
    try {
      const base = exportBaseName();
      const enc = new TextEncoder();
      const pdf = await buildPdf();
      const docx = await buildDocxBytes();
      const xlsx = await buildXlsxBytes();
      const csv = buildCsv();
      const json = JSON.stringify({ app: 'MedChronOrbit', version: APP_VERSION, savedAt: new Date().toISOString(), disclaimer: DISCLAIMER, state: state }, null, 2);
      const zip = await buildZip([
        { name: base + '-DRAFT.pdf', data: pdf },
        { name: base + '-DRAFT.docx', data: docx },
        { name: base + '-DRAFT.xlsx', data: xlsx },
        { name: base + '.csv', data: enc.encode(csv) },
        { name: base + '.json', data: enc.encode(json) }
      ]);
      downloadBlob(new Blob([zip], { type: 'application/zip' }), 'medchronorbit-' + slug(state.caseInfo.caseName || state.caseInfo.claimNumber || 'case') + '-exports.zip');
      track('pdf_export', { kind: 'batch_zip', pro: true });
      toast('Case ZIP downloaded — PDF, DOCX, XLSX, CSV and JSON.');
    } catch (e) {
      toast('Could not build the case ZIP: ' + (e && e.message ? e.message : 'unknown error'), true);
    } finally { if (btn) { btn.disabled = false; btn.textContent = old; } }
  }

  function proWire() {
    if ($('proSaveCaseBtn')) $('proSaveCaseBtn').addEventListener('click', proSaveCurrentCase);
    if ($('proCaseList')) $('proCaseList').addEventListener('click', e => {
      const load = e.target.closest ? e.target.closest('[data-pro-load]') : null;
      const del = e.target.closest ? e.target.closest('[data-pro-del]') : null;
      if (load) proLoadCase(load.getAttribute('data-pro-load'));
      else if (del) proDeleteCase(del.getAttribute('data-pro-del'));
    });
    if ($('proLogoBtn')) $('proLogoBtn').addEventListener('click', () => {
      if (!isPro()) { gate('logo', 'The firm logo is a Pro feature. Activate a license to use it.'); return; }
      $('proLogoInput').click();
    });
    if ($('proLogoInput')) $('proLogoInput').addEventListener('change', e => { proLogoPicked(e.target.files && e.target.files[0]); e.target.value = ''; });
    if ($('proLogoClearBtn')) $('proLogoClearBtn').addEventListener('click', () => {
      if (!isPro()) { gate('logo', 'The firm logo is a Pro feature. Activate a license to use it.'); return; }
      const b = readBrand(); b.logo = ''; writeBrand(b); proRenderBrand(); toast('Logo removed.');
    });
    if ($('proHeaderSaveBtn')) $('proHeaderSaveBtn').addEventListener('click', proSaveHeader);
    if ($('proDocxBtn')) $('proDocxBtn').addEventListener('click', proDownloadDocx);
    if ($('proXlsxBtn')) $('proXlsxBtn').addEventListener('click', proDownloadXlsx);
    if ($('proBatchZipBtn')) $('proBatchZipBtn').addEventListener('click', proDownloadBatchZip);
    window.__toast = function (msg) { toast(msg); };
    if (window.MedChronPro) window.MedChronPro.onChange(function () { proRefreshCases(); proRenderBrand(); });
  }

  /* ------------------------------------------------------------------ *
   * Wiring
   * ------------------------------------------------------------------ */
  function activateTab(name) {
    document.querySelectorAll('.tab').forEach(t => {
      const on = t.dataset.tab === name;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    document.querySelectorAll('.tab-panel').forEach(p => { p.hidden = p.id !== 'panel-' + name; });
  }

  function onListField(e) {
    const t = e.target;
    if (!t || !t.dataset || !t.dataset.list || t.dataset.field == null) return;
    const listName = t.dataset.list, field = t.dataset.field;
    if (listName === 'events') {
      const ev = state.events.find(x => x.id === t.dataset.id);
      if (!ev) return;
      ev[field] = t.type === 'checkbox' ? t.checked : t.value;
      if (e.type === 'change' && (field === 'date' || field === 'important' || field === 'type')) renderEvents();
      afterChange();
    } else if (listName === 'documents') {
      const d = state.documents.find(x => x.id === t.dataset.id);
      if (!d) return;
      d[field] = t.value;
      if (e.type === 'change' && field === 'name') { renderEvents(); }
      afterChange();
    } else if (listName === 'flags') {
      const f = state.flags.find(x => x.id === t.dataset.id);
      if (!f) return;
      f[field] = t.value;
      if (e.type === 'change' && (field === 'status' || field === 'type')) renderFlags();
      afterChange();
    }
  }

  function wire() {
    document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => activateTab(t.dataset.tab)));

    for (const [id, key] of Object.entries(CASE_FIELDS)) {
      const el = $(id); if (!el) continue;
      const ev = el.tagName === 'SELECT' || el.type === 'date' ? 'change' : 'input';
      el.addEventListener(ev, () => { state.caseInfo[key] = el.value; afterChange(); });
    }

    document.addEventListener('input', onListField);
    document.addEventListener('change', onListField);

    document.addEventListener('click', e => {
      const btn = e.target.closest ? e.target.closest('[data-action="remove"]') : null;
      if (!btn) return;
      const listName = btn.dataset.list, id = btn.dataset.id;
      if (listName === 'events') { state.events = state.events.filter(x => x.id !== id); renderEvents(); renderFlags(); afterChange(); }
      else if (listName === 'documents') { state.documents = state.documents.filter(x => x.id !== id); renderDocs(); renderEvents(); afterChange(); }
      else if (listName === 'flags') { state.flags = state.flags.filter(x => x.id !== id); renderFlags(); afterChange(); }
    });

    $('add-event').addEventListener('click', () => { state.events.push(blankEvent()); renderEvents(); renderFlags(); afterChange(); });
    $('add-doc').addEventListener('click', () => { state.documents.push(blankDoc()); renderDocs(); afterChange(); });
    $('add-flag').addEventListener('click', () => { state.flags.push(blankFlag()); renderFlags(); afterChange(); });

    $('capture-pdf').addEventListener('click', () => $('capture-pdf-input').click());
    $('capture-pdf-input').addEventListener('change', e => {
      const f = e.target.files && e.target.files[0];
      if (f) {
        const nm = f.name || 'record.pdf';
        state.documents.push({ id: uid('d'), name: nm.replace(/\.pdf$/i, ''), file: nm, type: '', pages: '', dateRange: '', ref: '', notes: '' });
        renderDocs(); renderEvents(); afterChange();
        toast('Filename recorded — the PDF was not opened, read or uploaded.');
      }
      e.target.value = '';
    });

    // filters
    $('filter-search').addEventListener('input', e => { filters.q = e.target.value; renderEvents(); });
    $('filter-type').addEventListener('change', e => { filters.type = e.target.value; renderEvents(); });
    $('filter-facility').addEventListener('change', e => { filters.facility = e.target.value; renderEvents(); });
    $('filter-star').addEventListener('change', e => { filters.star = e.target.checked; renderEvents(); });
    $('filter-clear').addEventListener('click', () => { filters = { q: '', type: '', facility: '', star: false }; resetFilterControls(); renderEvents(); });

    // gap threshold
    $('gap-days').addEventListener('input', e => {
      const n = parseInt(e.target.value, 10);
      state.gapDays = isFinite(n) && n >= 1 && n <= 3650 ? n : (e.target.value === '' ? 30 : state.gapDays);
      renderFlags(); afterChange();
    });

    $('load-sample').addEventListener('click', loadSample);
    $('save-json').addEventListener('click', saveJson);
    $('save-json-2').addEventListener('click', saveJson);
    $('load-json-btn').addEventListener('click', () => $('load-json-file').click());
    $('load-json-file').addEventListener('change', e => { const f = e.target.files && e.target.files[0]; if (f) loadJsonFile(f); e.target.value = ''; });
    $('clear-all').addEventListener('click', clearAll);
    $('autosave').addEventListener('change', e => {
      try { localStorage.setItem(AUTOSAVE_PREF, e.target.checked ? '1' : '0'); } catch (err) {}
      if (e.target.checked) { saveDraft(); toast('Autosave on — the draft is stored in this browser only.'); }
      else { idbDel(DRAFT_KEY).catch(() => {}); toast('Autosave off — the stored draft was removed from this browser.'); }
    });

    $('download-pdf').addEventListener('click', downloadPdf);
    $('download-csv').addEventListener('click', downloadCsv);
    $('download-tsv').addEventListener('click', downloadTsv);
    proWire();

    window.MedChronOrbit = {
      version: APP_VERSION,
      disclaimer: DISCLAIMER,
      getState: () => JSON.parse(JSON.stringify(state)),
      computeStats: () => computeStats(state.events),
      getFilteredEvents: () => JSON.parse(JSON.stringify(getFilteredEvents())),
      computeChecks: () => computeChecks(),
      detectGaps: () => detectGaps(state.events, gapThreshold())
    };
  }

  /* ------------------------------------------------------------------ *
   * Boot
   * ------------------------------------------------------------------ */
  async function init() {
    wire();
    let prefOn = false;
    try { prefOn = localStorage.getItem(AUTOSAVE_PREF) === '1'; } catch (e) {}
    $('autosave').checked = prefOn;
    if (prefOn) {
      try {
        const saved = await idbGet(DRAFT_KEY);
        if (saved && saved.state) state = normalizeState(saved.state);
      } catch (e) { /* no stored draft */ }
    }
    refreshAll();
    proRefreshCases();
    proRenderBrand();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
