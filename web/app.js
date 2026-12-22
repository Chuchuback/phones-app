import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

const cfg = window.APP_CONFIG;
const sb = createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
const PAGE = cfg.PAGE_SIZE || 50;
const $ = (id) => document.getElementById(id);

const st = { page: 0, total: 0, regions: [], clusters: [], progress: [], mode: 'missing' };

// ---------- утилиты ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtPhone = (d) => (d && d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : d || '');
const digits = (s) => {
  let d = String(s || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  return d;
};
const MONTHS = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
let toastTimer;
function toast(msg, isErr = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast show' + (isErr ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = 'toast'), 2600);
}
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

// ---------- вход ----------
$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('loginError').textContent = '';
  const { error } = await sb.auth.signInWithPassword({ email: $('email').value.trim(), password: $('password').value });
  if (error) $('loginError').textContent = 'Не удалось войти: ' + error.message;
});
$('logout').onclick = () => sb.auth.signOut();

sb.auth.onAuthStateChange((_evt, session) => {
  if (session) start(session); else showLogin();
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
  bindFilters();
  await Promise.all([loadList(), loadProgress()]);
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
  for (let y = now.getFullYear(), m = now.getMonth() + 1; y > 2023 || (y === 2023 && m >= 8); m--) {
    if (m === 0) { m = 12; y--; }
    opts.push(`<option value="${y}-${m}">${MONTHS[m - 1]} ${y}</option>`);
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

function bindFilters() {
  const reload = () => { st.page = 0; loadList(); };
  $('fRegion').onchange = () => { fillClusters(); reload(); loadProgress(); };
  $('fCluster').onchange = () => { reload(); loadProgress(); };
  ['fState', 'fMonth', 'fStatus', 'fOnlyAddr', 'fOnlyPhone'].forEach((id) => ($(id).onchange = reload));
  const setMode = (m) => {
    st.mode = m;
    $('tabMissing').classList.toggle('active', m === 'missing');
    $('tabAll').classList.toggle('active', m === 'all');
    $('stateWrap').classList.toggle('hidden', m === 'all');
    $('exportCsv').textContent = m === 'all' ? 'Скачать заказы с телефонами (CSV)' : 'Скачать заполненные (CSV)';
    $('fOnlyPhone').parentElement.classList.toggle('hidden', m !== 'all');
    $('fOnlyAddr').checked = m === 'missing';
    reload();
  };
  $('tabMissing').onclick = () => setMode('missing');
  $('tabAll').onclick = () => setMode('all');
  $('fOnlyPhone').parentElement.classList.add('hidden');
  $('fSearch').oninput = debounce(reload, 350);
  $('prev').onclick = () => { if (st.page > 0) { st.page--; loadList(); } };
  $('next').onclick = () => { if ((st.page + 1) * PAGE < st.total) { st.page++; loadList(); } };
  $('exportCsv').onclick = exportCsv;
}

// ---------- запрос с фильтрами ----------
function applyFilters(q, { withState = true } = {}) {
  const reg = $('fRegion').value, cl = $('fCluster').value, s = $('fState').value;
  const month = $('fMonth').value, status = $('fStatus').value;
  const search = $('fSearch').value.replace(/[,()*%"\\:]/g, ' ').trim();
  const all = st.mode === 'all';
  if (reg) q = all ? q.in('cluster_id', st.clusters.filter((c) => String(c.region_id) === reg).map((c) => c.id)) : q.eq('region_id', reg);
  if (cl) q = q.eq('cluster_id', cl);
  if (withState && !all) {
    if (s === 'todo') q = q.in('fill_state', ['empty', 'hint']);
    else if (s) q = q.eq('fill_state', s);
  }
  if (month) { const [y, m] = month.split('-'); q = q.eq('sheet_year', y).eq('sheet_month', m); }
  if (status) q = q.eq('status', status);
  if ($('fOnlyAddr').checked) q = q.not('address', 'is', null);
  if (all && $('fOnlyPhone').checked) q = q.not('phone', 'is', null);
  if (search) {
    const d = digits(search);
    const parts = [`address.ilike.*${search}*`, `client_name.ilike.*${search}*`, `client_id.ilike.*${search}*`];
    if (all && d.length >= 3) parts.push(`phone.like.*${d}*`);
    q = q.or(parts.join(','));
  }
  return q;
}

async function loadList() {
  $('list').innerHTML = '<p class="muted pad">Загрузка…</p>';
  const view = st.mode === 'all' ? 'v_orders' : 'v_missing_phone';
  let q = sb.from(view).select('*', { count: 'exact' });
  q = applyFilters(q)
    .order('sheet_year', { ascending: false, nullsFirst: false })
    .order('sheet_month', { ascending: false, nullsFirst: false })
    .order('id')
    .range(st.page * PAGE, st.page * PAGE + PAGE - 1);
  const { data, count, error } = await q;
  if (error) { $('list').innerHTML = `<p class="error pad">${esc(error.message)}</p>`; return; }
  st.total = count || 0;
  $('count').textContent = `Найдено: ${st.total.toLocaleString('ru')}`;
  const pages = Math.max(1, Math.ceil(st.total / PAGE));
  $('page').textContent = `${st.page + 1} / ${pages}`;
  const render = st.mode === 'all' ? allRowHtml : rowHtml;
  $('list').innerHTML = data.length ? data.map(render).join('') : '<p class="muted pad">Ничего не найдено</p>';
  bindRows($('list').querySelectorAll('.order'));
}

// ---------- карточка заказа ----------
function rowHtml(r) {
  const month = r.sheet_month ? `${MONTHS[r.sheet_month - 1]} ${r.sheet_year}` : (r.sheet || '');
  const place = [r.cluster, r.metro && r.metro !== r.cluster ? r.metro : '', [r.state, r.zip].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
  const meta = [r.client_name, r.client_id].filter(Boolean).map(esc).join(' · ');
  const note = [r.work, r.comment].filter(Boolean).join(' — ');

  let right;
  if (r.fill_state === 'done') {
    right = `
      <div class="done">
        <div class="phone-big">${fmtPhone(r.phone)}</div>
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
    <div class="left">
      <div class="addr">${esc(r.address || '— адреса нет —')} ${r.address ? `<button class="icon" data-act="copy" title="Скопировать адрес">⧉</button>` : ''}</div>
      ${meta ? `<div class="meta">${meta}</div>` : ''}
      <div class="meta muted">${esc(place)} · ${esc(month)}${r.status ? ` · <span class="tag">${esc(r.status)}</span>` : ''}</div>
      ${note ? `<div class="note muted small" title="${esc(note)}">${esc(note)}</div>` : ''}
    </div>
    <div class="right">${right}</div>
  </article>`;
}

function allRowHtml(r) {
  const month = r.sheet_month ? `${MONTHS[r.sheet_month - 1]} ${r.sheet_year}` : (r.sheet || '');
  const place = [r.cluster, r.metro && r.metro !== r.cluster ? r.metro : '', [r.state, r.zip].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
  const meta = [r.client_name, r.client_id].filter(Boolean).map(esc).join(' · ');
  const note = [r.work, r.price, r.master, r.comment].filter(Boolean).join(' — ');
  return `
  <article class="card order ${r.phone ? 'state-done' : ''}" data-id="${r.id}">
    <div class="left">
      <div class="addr">${esc(r.address || '— адреса нет —')}</div>
      ${meta ? `<div class="meta">${meta}</div>` : ''}
      <div class="meta muted">${esc(place)} · ${esc(month)}${r.status ? ` · <span class="tag">${esc(r.status)}</span>` : ''}${r.lead_source ? ` · ${esc(r.lead_source)}` : ''}</div>
      ${note ? `<div class="note muted small" title="${esc(note)}">${esc(note)}</div>` : ''}
    </div>
    <div class="right">${r.phone
      ? `<div class="phone-big"><a href="tel:+1${r.phone}">${fmtPhone(r.phone)}</a> <button class="icon" data-copy="${r.phone}" title="Скопировать">⧉</button></div>`
      : '<div class="muted">нет телефона</div>'}</div>
  </article>`;
}

const editorHtml = (val) => `
  <input class="phone-input" inputmode="tel" placeholder="(___) ___-____" value="${esc(fmtPhone(val))}">
  <button class="primary" data-act="save">Сохранить</button>`;

function bindRows(els) {
  els.forEach((el) => {
    el.querySelectorAll('[data-copy]').forEach((b) => (b.onclick = async () => {
      await navigator.clipboard.writeText(fmtPhone(b.dataset.copy));
      toast('Номер скопирован');
    }));
    const id = Number(el.dataset.id);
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
    const addr = el.querySelector('.addr').childNodes[0].textContent.trim();
    await navigator.clipboard.writeText(addr);
    return toast('Адрес скопирован');
  }
  if (act === 'edit') {
    el.querySelector('.editor').classList.remove('hidden');
    el.querySelector('.phone-input').focus();
    return;
  }
  if (act === 'save') {
    const inp = el.querySelector('.editor:not(.hidden) .phone-input') || el.querySelector('.phone-input');
    const d = digits(inp.value);
    if (d.length !== 10 || '01'.includes(d[0])) { inp.classList.add('bad'); return toast('Нужен номер из 10 цифр (США)', true); }
    inp.classList.remove('bad');
    const { error } = await sb.rpc('save_phone', { p_order_id: id, p_phone: d });
    if (error) return toast(error.message, true);
    toast('Сохранено: ' + fmtPhone(d));
    await refreshRow(id, el, true);
  }
  if (act === 'confirm') {
    const { error } = await sb.rpc('confirm_hint', { p_candidate_id: Number(btn.dataset.hint) });
    if (error) return toast(error.message, true);
    toast('Подсказка подтверждена');
    await refreshRow(id, el, true);
  }
  if (act === 'clear') {
    const { error } = await sb.rpc('clear_phone', { p_order_id: id });
    if (error) return toast(error.message, true);
    toast('Номер убран');
    await refreshRow(id, el);
  }
}

async function setNotFound(id, value, el) {
  const { error } = await sb.rpc('set_not_found', { p_order_id: id, p_value: value });
  if (error) return toast(error.message, true);
  toast(value ? 'Отмечено: не найден' : 'Отметка снята');
  await refreshRow(id, el);
}

async function refreshRow(id, el, focusNext = false) {
  const { data } = await sb.from('v_missing_phone').select('*').eq('id', id).maybeSingle();
  if (data) {
    const tmp = document.createElement('div');
    tmp.innerHTML = rowHtml(data);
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

// ---------- прогресс ----------
async function loadProgress() {
  const reg = $('fRegion').value;
  let q = sb.from('v_fill_progress').select('*');
  if (reg) q = q.eq('region_id', reg);
  const { data, error } = await q;
  if (error) return;
  st.progress = data;
  const cl = $('fCluster').value;
  const rows = cl ? data.filter((x) => String(x.cluster_id) === cl) : data;
  const sum = (k) => rows.reduce((a, x) => a + Number(x[k] || 0), 0);
  const total = sum('total'), done = sum('done'), nf = sum('not_found');
  const pct = total ? Math.round(((done + nf) / total) * 100) : 0;
  $('progressBar').style.width = pct + '%';
  $('progressText').textContent = `${done.toLocaleString('ru')} заполнено · ${nf} не найдено · ${total.toLocaleString('ru')} всего (${pct}%)`;
  $('clusterTable').innerHTML = '<div class="muted small">Кластеры (заполнено / без номера)</div>' + data
    .sort((a, b) => b.total - a.total)
    .map((x) => `<button class="cl ${String(x.cluster_id) === cl ? 'active' : ''}" data-cl="${x.cluster_id}">
        <span>${esc(x.cluster)}</span><span class="muted">${x.done} / ${x.total}</span></button>`).join('');
  $('clusterTable').querySelectorAll('.cl').forEach((b) => (b.onclick = () => {
    $('fCluster').value = $('fCluster').value === b.dataset.cl ? '' : b.dataset.cl;
    $('fCluster').onchange();
  }));
}
const loadProgressSoon = debounce(loadProgress, 1500);

// ---------- экспорт ----------
async function exportCsv() {
  if (st.mode === 'all') return exportAll();
  toast('Готовлю CSV…');
  const out = [];
  for (let from = 0; ; from += 1000) {
    let q = sb.from('v_missing_phone').select('id,region,cluster,metro,sheet,status,client_name,address,client_id,phone,entered_email,phone_updated_at');
    q = applyFilters(q, { withState: false }).eq('fill_state', 'done').order('id').range(from, from + 999);
    const { data, error } = await q;
    if (error) return toast(error.message, true);
    out.push(...data);
    if (data.length < 1000) break;
  }
  if (!out.length) return toast('Заполненных по этому фильтру нет', true);
  const cols = Object.keys(out[0]);
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = '\uFEFF' + [cols.join(','), ...out.map((r) => cols.map((c) => cell(c === 'phone' ? fmtPhone(r[c]) : r[c])).join(','))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `phones_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  toast(`Выгружено: ${out.length}`);
}

async function exportAll() {
  toast('Готовлю CSV…');
  const out = [];
  for (let from = 0; ; from += 1000) {
    let q = sb.from('v_orders').select('id,region,cluster,metro,sheet,status,lead_source,client_name,address,phone,client_id,work,price,master,comment');
    q = applyFilters(q).not('phone', 'is', null).order('id').range(from, from + 999);
    const { data, error } = await q;
    if (error) return toast(error.message, true);
    out.push(...data);
    if (data.length < 1000 || out.length >= 200000) break;
  }
  if (!out.length) return toast('Нет заказов с телефоном по этому фильтру', true);
  const cols = Object.keys(out[0]);
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = '\uFEFF' + [cols.join(','), ...out.map((r) => cols.map((c) => cell(c === 'phone' ? fmtPhone(r[c]) : r[c])).join(','))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `orders_with_phones_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  toast(`Выгружено: ${out.length}`);
}
