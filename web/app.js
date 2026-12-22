import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

const cfg = window.APP_CONFIG;
const sb = createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
const $ = (id) => document.getElementById(id);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const store = {
  get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};

const st = {
  mode: 'missing',          // missing | phone | all
  page: 0,
  size: Number(store.get('pageSize', cfg.PAGE_SIZE || 50)),
  total: 0,
  regions: [],
  clusters: [],
};

// Источник города → группы фильтра «Город»
const GEO = {
  table: ['city_column'],
  recovered: ['zip', 'address_city', 'same_phone', 'same_address', 'same_client'],
  approx: ['state', 'area_code', 'comment_hint'],
  none: ['none'],
};
const GEO_LABEL = {
  city_column: '', zip: 'город по ZIP', address_city: 'город по адресу', same_phone: 'город по тому же телефону',
  same_address: 'город по тому же адресу', same_client: 'город по Client ID', state: 'примерно: по штату',
  area_code: 'примерно: по коду телефона', comment_hint: 'примерно: по комментарию', none: 'город не определён',
  zip_out_of_zone: 'ZIP вне зоны',
};

// ---------- утилиты ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtPhone = (d) => (d && d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : d || '');
const digits = (s) => {
  let d = String(s || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  return d;
};
const MONTHS = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const monthOf = (r) => (r.sheet_month ? `${MONTHS[r.sheet_month - 1]} ${r.sheet_year}` : r.sheet || '');
const fmtN = (n) => Number(n || 0).toLocaleString('ru');
let toastTimer;
function toast(msg, isErr = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast show' + (isErr ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = 'toast'), 2600);
}
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

// ---------- тема ----------
$('themeBtn').onclick = () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  store.set('theme', next);
};

// ---------- вход ----------
$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('loginError').textContent = '';
  const { error } = await sb.auth.signInWithPassword({ email: $('email').value.trim(), password: $('password').value });
  if (error) $('loginError').textContent = 'Не удалось войти: ' + error.message;
});
$('logout').onclick = () => sb.auth.signOut();

sb.auth.onAuthStateChange((_evt, session) => {
  if (session) setTimeout(() => start(session)); else showLogin();
});

function showLogin() {
  $('app').classList.add('hidden');
  $('login').classList.remove('hidden');
}

let started = false;
async function start(session) {
  const { data: me } = await sb.from('operators').select('email').maybeSingle();
  if (!me) {
    $('loginError').textContent = `У ${session.user.email} нет доступа. Добавьте email в таблицу operators.`;
    await sb.auth.signOut();
    return;
  }
  $('login').classList.add('hidden');
  $('app').classList.remove('hidden');
  $('userEmail').textContent = session.user.email;
  if (started) return;
  started = true;
  await loadMeta();
  bindUi();
  refreshAll();
}

// ---------- справочники ----------
async function loadMeta() {
  const [r, c] = await Promise.all([
    sb.from('regions').select('id,name').order('id'),
    sb.from('clusters').select('id,name,region_id').order('name'),
  ]);
  st.regions = r.data || [];
  st.clusters = c.data || [];
  $('fRegion').innerHTML = '<option value="">Все</option>' + st.regions.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('');
  fillClusters();
  const now = new Date();
  const opts = [];
  let y = now.getFullYear(), m = now.getMonth() + 1;
  while (y > 2023 || (y === 2023 && m >= 8)) {
    opts.push(`<option value="${y}-${m}">${MONTHS[m - 1]} ${y}</option>`);
    if (--m === 0) { m = 12; y--; }
  }
  $('fMonth').innerHTML = '<option value="">Все</option>' + opts.join('');
}

function fillClusters() {
  const reg = $('fRegion').value;
  const list = st.clusters.filter((c) => !reg || String(c.region_id) === reg);
  const cur = $('fCluster').value;
  $('fCluster').innerHTML = '<option value="">Все</option>' + list.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('');
  if (list.some((c) => String(c.id) === cur)) $('fCluster').value = cur;
}

// ---------- интерфейс ----------
function setMode(m) {
  st.mode = m;
  st.page = 0;
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.mode === m));
  $('stateWrap').classList.toggle('hidden', m !== 'missing');
  $('phoneWrap').classList.toggle('hidden', m !== 'all');
  $('progress').classList.toggle('invisible', m !== 'missing');
  loadList();
}

function bindUi() {
  const reload = () => { st.page = 0; loadList(); loadCounts(); };
  $('fRegion').onchange = () => { fillClusters(); reload(); loadProgress(); loadMasters(); };
  $('fCluster').onchange = () => { reload(); loadProgress(); loadMasters(); };
  $('fMaster').oninput = debounce(reload, 400);
  ['fGeo', 'fState', 'fMonth', 'fStatus', 'fAddr', 'fPhone'].forEach((id) => ($(id).onchange = reload));
  $('fSearch').oninput = debounce(reload, 350);
  $$('.tab').forEach((t) => (t.onclick = () => setMode(t.dataset.mode)));
  $('exportCsv').onclick = exportCsv;
  $('resetFilters').onclick = () => {
    ['fRegion', 'fGeo', 'fMonth', 'fStatus', 'fSearch', 'fAddr', 'fPhone', 'fMaster'].forEach((id) => ($(id).value = ''));
    $('fState').value = 'todo';
    fillClusters();
    $('fCluster').value = '';
    reload();
    loadProgress();
  };
  // ← → листают страницы, если курсор не в поле ввода
  document.addEventListener('keydown', (e) => {
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
    if (e.key === 'ArrowRight') goPage(st.page + 1);
    if (e.key === 'ArrowLeft') goPage(st.page - 1);
  });
}

function refreshAll() { loadList(); loadProgress(); loadCounts(); loadMasters(); }

// подсказки мастеров для выбранного кластера / региона
async function loadMasters() {
  const cl = $('fCluster').value, reg = $('fRegion').value;
  const { data, error } = await sb.rpc('masters_list', { p_cluster_id: cl ? Number(cl) : null, p_region_id: reg ? Number(reg) : null });
  if (error) return;
  $('mastersList').innerHTML = data.map((m) => `<option value="${esc(m.master)}">${fmtN(m.orders)} заказов</option>`).join('');
}

// ---------- фильтры ----------
function applyFilters(q, { withState = true } = {}) {
  const reg = $('fRegion').value, cl = $('fCluster').value, s = $('fState').value, geo = $('fGeo').value;
  const month = $('fMonth').value, status = $('fStatus').value;
  const search = $('fSearch').value.replace(/[,()*%"\\:]/g, ' ').trim();
  if (reg) q = q.eq('region_id', reg);
  if (cl) q = q.eq('cluster_id', cl);
  if (geo) q = q.in('geo_method', GEO[geo]);
  if (withState && st.mode === 'missing') {
    if (s === 'todo') q = q.in('fill_state', ['empty', 'hint']);
    else if (s) q = q.eq('fill_state', s);
  }
  if (month) { const [y, m] = month.split('-'); q = q.eq('sheet_year', y).eq('sheet_month', m); }
  if (status) q = q.eq('status', status);
  const masters = $('fMaster').value.split(/[,;|]/).map((t) => t.replace(/[()*%"\\:.]/g, ' ').trim()).filter(Boolean);
  if (masters.length) q = q.or(masters.map((t) => `master.ilike.*${t}*`).join(','));
  const addr = $('fAddr').value, ph = $('fPhone').value;
  // пустое значение может быть и NULL, и '' (зависит от способа импорта CSV)
  if (addr === 'yes') q = q.not('address', 'is', null).neq('address', '');
  if (addr === 'no') q = q.or('address.is.null,address.eq.');
  if (st.mode === 'all' && ph === 'yes') q = q.not('phone', 'is', null).neq('phone', '');
  if (st.mode === 'all' && ph === 'no') q = q.or('phone.is.null,phone.eq.');
  if (search) {
    const d = digits(search);
    const parts = [`address.ilike.*${search}*`, `client_name.ilike.*${search}*`, `client_id.ilike.*${search}*`];
    if (st.mode !== 'missing' && d.length >= 3) parts.push(`phone.like.*${d}*`);
    q = q.or(parts.join(','));
  }
  return q;
}

const baseQuery = (cols = '*', opts) =>
  st.mode === 'phone' ? sb.from('v_orders').select(cols, opts).not('phone', 'is', null).neq('phone', '')
  : st.mode === 'all' ? sb.from('v_orders').select(cols, opts)
  : sb.from('v_missing_phone').select(cols, opts);

// ---------- список ----------
let listSeq = 0;
async function loadList() {
  const seq = ++listSeq;
  $('list').classList.add('loading');
  let q = applyFilters(baseQuery('*', { count: 'exact' }))
    .order('sheet_year', { ascending: false, nullsFirst: false })
    .order('sheet_month', { ascending: false, nullsFirst: false })
    .order('id')
    .range(st.page * st.size, st.page * st.size + st.size - 1);
  const { data, count, error } = await q;
  if (seq !== listSeq) return;
  $('list').classList.remove('loading');
  if (error) {
    $('count').textContent = '';
    const msg = /timeout/i.test(error.message) ? 'Запрос не успел выполниться. Выполните в Supabase 004_performance.sql или сузьте фильтр.' : error.message;
    $('list').innerHTML = `<p class="error pad">${esc(msg)}</p>`;
    return;
  }
  st.total = count || 0;
  $('count').textContent = `Найдено: ${fmtN(st.total)}`;
  renderPagers();
  const render = st.mode === 'missing' ? missingRowHtml : phoneRowHtml;
  $('list').innerHTML = data.length ? data.map(render).join('') : '<p class="muted pad">Ничего не найдено</p>';
  bindRows($$('#list .order'));
}

// ---------- пагинация ----------
const pages = () => Math.max(1, Math.ceil(st.total / st.size));
function goPage(p) {
  p = Math.max(0, Math.min(pages() - 1, p));
  if (p === st.page) return;
  st.page = p;
  loadList();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
function renderPagers() {
  const n = pages(), p = st.page;
  const html = `
    <button class="ghost" data-go="first" ${p === 0 ? 'disabled' : ''} title="Первая">«</button>
    <button class="ghost" data-go="prev" ${p === 0 ? 'disabled' : ''} title="Назад (←)">‹</button>
    <span class="pageinfo">стр. <input class="pageinput" type="number" min="1" max="${n}" value="${p + 1}"> из ${fmtN(n)}</span>
    <button class="ghost" data-go="next" ${p >= n - 1 ? 'disabled' : ''} title="Вперёд (→)">›</button>
    <button class="ghost" data-go="last" ${p >= n - 1 ? 'disabled' : ''} title="Последняя">»</button>
    <select class="pagesize" title="Строк на странице">
      ${[25, 50, 100, 200].map((s) => `<option value="${s}" ${s === st.size ? 'selected' : ''}>${s} / стр.</option>`).join('')}
    </select>`;
  $$('[data-pager]').forEach((el) => {
    el.innerHTML = html;
    el.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => {
      const g = b.dataset.go;
      goPage(g === 'first' ? 0 : g === 'last' ? n - 1 : g === 'prev' ? p - 1 : p + 1);
    }));
    const inp = el.querySelector('.pageinput');
    inp.onchange = () => goPage(Number(inp.value) - 1);
    inp.onkeydown = (e) => { if (e.key === 'Enter') goPage(Number(inp.value) - 1); };
    el.querySelector('.pagesize').onchange = (e) => {
      st.size = Number(e.target.value);
      store.set('pageSize', st.size);
      st.page = 0;
      loadList();
    };
  });
}

// ---------- карточки ----------
function placeLine(r) {
  const place = [r.cluster, r.metro && r.metro !== r.cluster ? r.metro : '', [r.state, r.zip].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
  const geo = GEO_LABEL[r.geo_method] ? ` <span class="geo geo-${GEO.approx.includes(r.geo_method) || r.geo_method === 'none' ? 'approx' : 'rec'}">${GEO_LABEL[r.geo_method]}</span>` : '';
  return `<div class="meta muted">${esc(place)}${geo} · ${esc(monthOf(r))}${r.status ? ` · <span class="tag">${esc(r.status)}</span>` : ''}${r.lead_source ? ` · ${esc(r.lead_source)}` : ''}${r.master ? ` · мастер <b>${esc(r.master)}</b>` : ''}</div>`;
}

function leftHtml(r, note) {
  const meta = [r.client_name, r.client_id].filter(Boolean).map(esc).join(' · ');
  return `
    <div class="left">
      <div class="addr"><span class="addr-text">${esc(r.address || '— адреса нет —')}</span> ${r.address ? `<button class="icon" data-act="copy" title="Скопировать адрес">⧉</button>` : ''}</div>
      ${meta ? `<div class="meta">${meta}</div>` : ''}
      ${placeLine(r)}
      ${note ? `<div class="note muted small" title="${esc(note)}">${esc(note)}</div>` : ''}
    </div>`;
}

function phoneRowHtml(r) {
  const note = [r.work, r.price, r.comment].filter(Boolean).join(' — ');
  return `
  <article class="card order ${r.phone ? 'state-done' : 'state-empty'}" data-id="${r.id}">
    ${leftHtml(r, note)}
    <div class="right">${r.phone
      ? `<div class="phone-big"><a href="tel:+1${r.phone}">${fmtPhone(r.phone)}</a>
           <button class="icon" data-copy="${r.phone}" title="Скопировать номер">⧉</button></div>`
      : '<div class="muted">нет номера — заполнить на вкладке «Без телефона»</div>'}
    </div>
  </article>`;
}

function missingRowHtml(r) {
  const note = [r.work, r.comment].filter(Boolean).join(' — ');
  let right;
  if (r.fill_state === 'done') {
    right = `
      <div class="done">
        <div class="phone-big"><a href="tel:+1${r.phone}">${fmtPhone(r.phone)}</a>
          <button class="icon" data-copy="${r.phone}" title="Скопировать номер">⧉</button></div>
        <div class="muted small">${esc(r.entered_email || '')}</div>
        <div class="actions"><button class="ghost" data-act="edit">Изменить</button><button class="ghost" data-act="clear">Отменить</button></div>
      </div>
      <div class="editor hidden">${editorHtml(r.phone)}</div>`;
  } else {
    const hint = r.hint_id ? `
      <div class="hint">
        Подсказка: <b>${fmtPhone(r.hint_phone)}</b>
        <span class="muted small">тот же адрес в другом заказе${r.hint_seen > 1 ? `, ${r.hint_seen} раза` : ''}${r.hint_confidence === 'medium' ? ', есть другие варианты' : ''}</span>
        <button class="ghost" data-act="confirm" data-hint="${r.hint_id}">Подтвердить</button>
      </div>` : '';
    right = hint + `<div class="editor">${editorHtml('')}</div>
      <label class="row small"><input type="checkbox" data-act="nf" ${r.not_found ? 'checked' : ''}> номер не найден</label>`;
  }
  return `
  <article class="card order state-${r.fill_state}" data-id="${r.id}">
    ${leftHtml(r, note)}
    <div class="right">${right}</div>
  </article>`;
}

const editorHtml = (val) => `
  <input class="phone-input" inputmode="tel" placeholder="(___) ___-____" value="${esc(fmtPhone(val))}">
  <button class="primary" data-act="save">Сохранить</button>`;

function bindRows(els) {
  els.forEach((el) => {
    const id = Number(el.dataset.id);
    el.querySelectorAll('[data-copy]').forEach((b) => (b.onclick = async () => {
      await navigator.clipboard.writeText(fmtPhone(b.dataset.copy));
      toast('Номер скопирован');
    }));
    el.querySelectorAll('[data-act]').forEach((b) => {
      const act = b.dataset.act;
      if (act === 'nf') b.onchange = () => setNotFound(id, b.checked, el);
      else b.onclick = () => handle(act, id, el, b);
    });
    el.querySelectorAll('.phone-input').forEach((inp) => {
      inp.addEventListener('input', () => {
        const d = digits(inp.value).slice(0, 10);
        if (d.length === 10) inp.value = fmtPhone(d);
      });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); handle('save', id, el); } });
    });
  });
}

async function handle(act, id, el, btn) {
  if (act === 'copy') {
    await navigator.clipboard.writeText(el.querySelector('.addr-text').textContent.trim());
    return toast('Адрес скопирован');
  }
  if (act === 'edit') {
    el.querySelector('.editor').classList.remove('hidden');
    el.querySelector('.editor .phone-input').focus();
    return;
  }
  if (act === 'save') {
    const inp = el.querySelector('.editor:not(.hidden) .phone-input');
    if (!inp) return;
    const d = digits(inp.value);
    if (d.length !== 10 || '01'.includes(d[0])) { inp.classList.add('bad'); return toast('Нужен номер из 10 цифр (США)', true); }
    inp.classList.remove('bad');
    const { error } = await sb.rpc('save_phone', { p_order_id: id, p_phone: d });
    if (error) return toast(error.message, true);
    toast('Сохранено: ' + fmtPhone(d));
    return refreshRow(id, el, true);
  }
  if (act === 'confirm') {
    const { error } = await sb.rpc('confirm_hint', { p_candidate_id: Number(btn.dataset.hint) });
    if (error) return toast(error.message, true);
    toast('Подсказка подтверждена');
    return refreshRow(id, el, true);
  }
  if (act === 'clear') {
    const { error } = await sb.rpc('clear_phone', { p_order_id: id });
    if (error) return toast(error.message, true);
    toast('Номер убран');
    return refreshRow(id, el);
  }
}

async function setNotFound(id, value, el) {
  const { error } = await sb.rpc('set_not_found', { p_order_id: id, p_value: value });
  if (error) return toast(error.message, true);
  toast(value ? 'Отмечено: не найден' : 'Отметка снята');
  refreshRow(id, el);
}

async function refreshRow(id, el, focusNext = false) {
  const { data } = await sb.from('v_missing_phone').select('*').eq('id', id).maybeSingle();
  if (data) {
    const tmp = document.createElement('div');
    tmp.innerHTML = missingRowHtml(data);
    const fresh = tmp.firstElementChild;
    el.replaceWith(fresh);
    bindRows([fresh]);
    if (focusNext) {
      let n = fresh.nextElementSibling;
      while (n && !n.querySelector('.editor:not(.hidden) .phone-input')) n = n.nextElementSibling;
      n?.querySelector('.phone-input')?.focus();
    }
  }
  loadProgressSoon();
}

// ---------- счётчики вкладок ----------
async function loadCounts() {
  const saveMode = st.mode;
  const count = async (mode) => {
    st.mode = mode;
    const q = applyFilters(baseQuery('id', { count: 'exact', head: true }), { withState: false });
    st.mode = saveMode;
    const { count } = await q;
    return count;
  };
  const [a, b, c] = await Promise.all([count('missing'), count('phone'), count('all')]);
  $('cntMissing').textContent = a == null ? '' : fmtN(a);
  $('cntPhone').textContent = b == null ? '' : fmtN(b);
  $('cntAll').textContent = c == null ? '' : fmtN(c);
}

// ---------- прогресс заполнения ----------
async function loadProgress() {
  const reg = $('fRegion').value;
  let q = sb.from('v_fill_progress').select('*');
  if (reg) q = q.eq('region_id', reg);
  const { data, error } = await q;
  if (error) return;
  const cl = $('fCluster').value;
  const rows = cl ? data.filter((x) => String(x.cluster_id) === cl) : data;
  const sum = (k) => rows.reduce((a, x) => a + Number(x[k] || 0), 0);
  const total = sum('total'), done = sum('done'), nf = sum('not_found');
  const pct = total ? Math.round(((done + nf) / total) * 100) : 0;
  $('progressBar').style.width = pct + '%';
  $('progressText').textContent = `${fmtN(done)} заполнено · ${fmtN(nf)} не найдено · ${fmtN(total)} без номера (${pct}%)`;
  $('clusterTable').innerHTML = '<div class="muted small">Без номера по кластерам (заполнено / всего)</div>' + data
    .sort((a, b) => b.total - a.total)
    .map((x) => `<button class="cl ${String(x.cluster_id) === cl ? 'active' : ''}" data-cl="${x.cluster_id}">
        <span>${esc(x.cluster)}</span><span class="muted">${fmtN(x.done)} / ${fmtN(x.total)}</span></button>`).join('');
  $('clusterTable').querySelectorAll('.cl').forEach((b) => (b.onclick = () => {
    $('fCluster').value = $('fCluster').value === b.dataset.cl ? '' : b.dataset.cl;
    $('fCluster').onchange();
  }));
}
const loadProgressSoon = debounce(loadProgress, 1500);

// ---------- выгрузка CSV (всё по текущему фильтру и вкладке) ----------
const EXPORT_COLS = {
  phone: 'id,region,cluster,metro,state,zip,geo_method,sheet,status,lead_source,client_name,address,phone,client_id,work,price,job_date,master,comment',
  all: 'id,region,cluster,metro,state,zip,geo_method,sheet,status,lead_source,client_name,address,phone,client_id,work,price,job_date,master,comment',
  missing: 'id,region,cluster,metro,state,zip,geo_method,sheet,status,master,lead_source,client_name,address,client_id,work,comment,fill_state,phone,entered_email,hint_phone,not_found',
};
const EXPORT_LIMIT = 150000;
async function exportCsv() {
  const btn = $('exportCsv');
  btn.disabled = true;
  const out = [];
  try {
    for (let from = 0; from < EXPORT_LIMIT; from += 1000) {
      btn.textContent = `Выгружаю… ${fmtN(out.length)}`;
      const q = applyFilters(baseQuery(EXPORT_COLS[st.mode])).order('id').range(from, from + 999);
      const { data, error } = await q;
      if (error) { toast(error.message, true); return; }
      out.push(...data);
      if (data.length < 1000) break;
    }
    if (!out.length) { toast('По этому фильтру ничего нет', true); return; }
    const cols = Object.keys(out[0]);
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const phoneCols = ['phone', 'hint_phone'];
    const csv = '\uFEFF' + [cols.join(','), ...out.map((r) => cols.map((c) => cell(phoneCols.includes(c) ? fmtPhone(r[c]) : r[c])).join(','))].join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `${{ phone: 'with_phone', all: 'all_orders', missing: 'without_phone' }[st.mode]}_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    toast(`Выгружено: ${fmtN(out.length)}`);
  } finally {
    btn.disabled = false;
    btn.textContent = '⬇ Скачать CSV по фильтру';
  }
}
