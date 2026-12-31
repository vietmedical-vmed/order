// ============ MÀN BÁO CÁO ĐẶT HÀNG ============
// Năm tài chính T4 → T3. Số liệu = Σ sl_dat_hang của đợt APPROVED / COMPLETED / CLOSED.
// Bố cục: thẻ KPI → biểu đồ theo tháng (chia miền) + top nhóm SP → bảng nhóm SP × tháng
// (thu/mở theo nhóm, dòng tổng) → panel chi tiết đợt khi bấm 1 vật tư.
import { $, $$, esc, fmt, debounce, viCmp, fmtVND, loaiHangLabel } from '../utils.js';
import { rpc } from '../api.js';
import { state } from '../state.js';
import { toast } from '../toast.js';
import { trapModal } from '../modal.js';
import { loadSheetJS } from '../export-excel.js';

const MONTHS = [4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 2, 3];
const QUARTERS = [['Q1', 'T4 – T6'], ['Q2', 'T7 – T9'], ['Q3', 'T10 – T12'], ['Q4', 'T1 – T3']];
const ST_LABEL = { APPROVED: 'Đã duyệt', COMPLETED: 'Hoàn thành', CLOSED: 'Đã chốt' };
const ST_CLS = { APPROVED: 'st-app', COMPLETED: 'st-done', CLOSED: 'st-done' };
const MIEN_LABEL = { MB: 'Miền Bắc', MN: 'Miền Nam' };
// Cùng màu pill miền ở màn Quản lý đặt hàng: Miền Bắc xanh, Miền Nam hổ phách.
const MIEN_CLS = { MB: 'pill-info', MN: 'pill-mid' };

let _filterBound = false;
let _data = { fy: 0, fys: [], sessions: [], rows: [], prev: { q: [], v: [] } };
let _sessMap = {};
let _unit = 'qty';
let _collapsed = new Set();
let _selectedGroups = new Set();
let _groupList = [];
let _rptBULoaded = false;
let _buList = [];

// Màu theo BU: nhóm SP cùng BU cùng màu. Tránh xanh dương / hổ phách (đã dùng cho Miền Bắc / Miền Nam).
const BU_PALETTE = [
  { bar: '#14b8a6', bg: '#ccfbf1', fg: '#115e59' }, // xanh ngọc
  { bar: '#8b5cf6', bg: '#ede9fe', fg: '#5b21b6' }, // tím
  { bar: '#ec4899', bg: '#fce7f3', fg: '#9d174d' }, // hồng
  { bar: '#22c55e', bg: '#dcfce7', fg: '#166534' }, // xanh lá
  { bar: '#06b6d4', bg: '#cffafe', fg: '#155e75' }, // xanh lơ
];
const BU_NONE = { bar: '#8a8d91', bg: '#e4e6eb', fg: '#4b4f56' };
const BU_FIXED = { chcs: 0, cttm: 1, thnk: 2 };
function buIndex(label) {
  const i = _buList.findIndex(b => (b.ten_bu || b.bu) === label || b.bu_code === label);
  if (i < 0) return -1;
  const code = _buList[i].bu_code || _buList[i].bu;
  return code in BU_FIXED ? BU_FIXED[code] : i;
}
const buColor = label => { const i = buIndex(label); return i < 0 ? BU_NONE : BU_PALETTE[i % BU_PALETTE.length]; };
const buPill = label => {
  if (!label) return '';
  const c = buColor(label);
  return `<span class="pill" style="background:${c.bg};color:${c.fg}">${esc(label)}</span>`;
};
let _view = { groups: [], tot: [] };
let _loadSeq = 0;

// ---------- Năm tài chính & định dạng ----------
const fyNow = () => {
  const d = new Date();
  return d.getMonth() + 1 >= 4 ? d.getFullYear() : d.getFullYear() - 1;
};
const fyLabel = y => `${y}–${String((y + 1) % 100).padStart(2, '0')}`;
const monthYear = (fy, i) => MONTHS[i] >= 4 ? fy : fy + 1;
// Số tháng đã qua của năm đang xem (tính cả tháng hiện tại); năm đã qua = 12, năm tương lai = 0.
function elapsedMonths(fy) {
  const now = fyNow();
  if (fy < now) return 12;
  if (fy > now) return 0;
  return (new Date().getMonth() + 1 + 8) % 12 + 1;
}

const valOf = (r, q) => q * (r.gia || 0);
const unitVal = (r, q) => _unit === 'val' ? valOf(r, q) : q;
const fmtCell = v => {
  if (!v) return '—';
  if (_unit === 'qty') return fmt(v);
  const m = v / 1e6;
  return m.toLocaleString('vi-VN', { maximumFractionDigits: m >= 100 ? 0 : 1 });
};
const fmtUnit = v => _unit === 'val' ? fmtVND(v) : fmt(v);
const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
const fmtDay = iso => {
  const d = new Date(iso);
  return isNaN(d) ? '—' : d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' });
};

// ---------- Khởi tạo bộ lọc ----------
async function loadRptBUFilter() {
  if (_rptBULoaded) return;
  _rptBULoaded = true;
  const sel = $('#rptBU');
  if (!sel) return;
  try {
    const list = await rpc('listBU');
    if (Array.isArray(list) && list.length) {
      _buList = list;
      sel.innerHTML = '<option value="ALL">Tất cả BU</option>' + list.map(b => `<option value="${esc(b.bu_code || b.bu)}">${esc(b.ten_bu || b.bu)}</option>`).join('');
    }
  } catch (e) { console.warn('[loadRptBUFilter]', e); }
  sel.addEventListener('change', () => loadReport());
}

function fillFYSelect(fys, fy) {
  const sel = $('#rptFY');
  if (!sel) return;
  const list = [...new Set([...(fys || []), fy])].sort((a, b) => b - a);
  sel.innerHTML = list.map(y => `<option value="${y}" ${y === fy ? 'selected' : ''}>Năm TC ${fyLabel(y)}</option>`).join('');
}

function segBind(selector, onPick) {
  $$(selector).forEach(btn => {
    btn.addEventListener('click', () => {
      $$(selector).forEach(b => { b.classList.remove('active'); b.setAttribute('aria-pressed', 'false'); });
      btn.classList.add('active');
      btn.setAttribute('aria-pressed', 'true');
      onPick(btn);
    });
  });
}

export async function initReportView() {
  if (!_filterBound) {
    _filterBound = true;
    fillFYSelect([], fyNow());
    $('#rptFY').addEventListener('change', () => loadReport());
    $('#rptSearch').addEventListener('input', debounce(render, 300));
    segBind('.rmien-btn', () => loadReport());
    segBind('.runit-btn', btn => { _unit = btn.dataset.runit; render(); });
    $('#rptGrpBtn').addEventListener('click', toggleGroupMenu);
    document.addEventListener('click', e => {
      const menu = $('#rptGrpMenu');
      if (menu && !menu.classList.contains('hidden') && !e.target.closest('#rptGrpWrap')) closeGroupMenu();
    });
    $('#rptExport').addEventListener('click', exportReport);
  }
  await loadRptBUFilter();
  await loadReport();
}

export async function loadReport() {
  const host = $('#reportHost');
  if (!host) return;
  const seq = ++_loadSeq;
  host.innerHTML = `<div class="bg-white rounded-lg border border-slate-200 p-4" aria-busy="true">
    ${'<div class="skeleton-line"></div>'.repeat(6)}</div>`;

  try {
    const mien = $$('.rmien-btn').find(b => b.classList.contains('active'))?.dataset.rmien || 'ALL';
    const bu = $('#rptBU')?.value || 'ALL';
    const fy = Number($('#rptFY')?.value) || fyNow();
    const groups = _selectedGroups.size ? [..._selectedGroups] : [];

    const result = await rpc('loadOrderReport', { mien, bu, groups, fy, loai_hang: state.loaiHang });
    if (seq !== _loadSeq) return;
    _data = {
      fy: result.fy || fy,
      fys: result.fys || [],
      sessions: result.sessions || [],
      rows: result.rows || [],
      prev: result.prev || { q: [], v: [] },
    };
    _sessMap = Object.fromEntries(_data.sessions.map(s => [s.id, s]));
    fillFYSelect(_data.fys, _data.fy);

    if (!_groupList.length) {
      const allGroups = await rpc('listProductGroups');
      _groupList = (allGroups || []).sort(viCmp);
      buildGroupMenu();
    }
    render();
  } catch (e) {
    if (seq !== _loadSeq) return;
    host.innerHTML = `<div class="bg-white rounded-lg border border-slate-200 empty-state text-danger-600">${esc(e.message)}</div>`;
  }
}

function buildGroupMenu() {
  const menu = $('#rptGrpMenu');
  if (!menu) return;
  menu.innerHTML = _groupList.map(g => {
    const checked = _selectedGroups.has(g) ? 'checked' : '';
    return `<label class="flex items-center gap-2 px-2 py-1.5 hover:bg-slate-50 rounded cursor-pointer text-[13px]">
      <input type="checkbox" class="rpt-grp-cb rounded" value="${esc(g)}" ${checked}/>${esc(g)}</label>`;
  }).join('');
  $$('.rpt-grp-cb', menu).forEach(cb => {
    cb.addEventListener('change', () => {
      if (cb.checked) _selectedGroups.add(cb.value);
      else _selectedGroups.delete(cb.value);
      updateGroupLabel();
      loadReport();
    });
  });
}

function toggleGroupMenu() {
  const menu = $('#rptGrpMenu');
  const open = menu.classList.toggle('hidden') === false;
  $('#rptGrpBtn').setAttribute('aria-expanded', String(open));
}
function closeGroupMenu() {
  $('#rptGrpMenu').classList.add('hidden');
  $('#rptGrpBtn').setAttribute('aria-expanded', 'false');
}

function updateGroupLabel() {
  const label = $('#rptGrpLabel');
  if (_selectedGroups.size === 0) label.textContent = 'Tất cả nhóm SP';
  else if (_selectedGroups.size === 1) label.textContent = [..._selectedGroups][0];
  else label.textContent = _selectedGroups.size + ' nhóm SP';
}

// ---------- Tính toán ----------
function searchedRows() {
  const search = ($('#rptSearch')?.value || '').trim().toLowerCase();
  if (!search) return _data.rows;
  return _data.rows.filter(r =>
    (r.ma_bravo || '').toLowerCase().includes(search) ||
    (r.code_ncc || '').toLowerCase().includes(search) ||
    (r.ten_hang || '').toLowerCase().includes(search));
}

// Gom theo nhóm SP, sắp nhóm và vật tư theo tổng (theo đơn vị đang xem) giảm dần.
function buildView(rows) {
  const map = new Map();
  for (const r of rows) {
    const g = r.nhom_san_pham || 'Chưa phân nhóm';
    if (!map.has(g)) map.set(g, { name: g, bu: r.bu || '', items: [], q: Array(12).fill(0), v: Array(12).fill(0) });
    const grp = map.get(g);
    grp.items.push(r);
    r.q.forEach((q, i) => { grp.q[i] += q; grp.v[i] += valOf(r, q); });
  }
  const sum = a => a.reduce((x, y) => x + y, 0);
  const groups = [...map.values()].map(g => ({ ...g, tq: sum(g.q), tv: sum(g.v) }));
  const key = _unit === 'val' ? 'tv' : 'tq';
  // Nhóm cùng BU đứng liền nhau: BU lớn trước, trong BU thì nhóm lớn trước.
  const buTot = {};
  groups.forEach(g => { buTot[g.bu] = (buTot[g.bu] || 0) + g[key]; });
  groups.sort((a, b) => (a.bu === b.bu ? 0 : (buTot[b.bu] - buTot[a.bu]) || viCmp(a.bu, b.bu))
    || b[key] - a[key] || viCmp(a.name, b.name));
  const rowTot = r => sum(r.q.map(q => unitVal(r, q)));
  groups.forEach(g => g.items.sort((a, b) => rowTot(b) - rowTot(a) || viCmp(a.ma_bravo, b.ma_bravo)));
  const q = Array(12).fill(0), v = Array(12).fill(0);
  groups.forEach(g => g.q.forEach((x, i) => { q[i] += x; v[i] += g.v[i]; }));
  return { groups, q, v, tq: sum(q), tv: sum(v) };
}

// Số lượng / giá trị theo tháng × miền (từ chi tiết đợt).
function byRegion(rows) {
  const out = { MB: Array(12).fill(0), MN: Array(12).fill(0), OTHER: Array(12).fill(0) };
  for (const r of rows) {
    for (const [sid, sl] of r.by || []) {
      const s = _sessMap[sid];
      if (!s) continue;
      const k = s.mien === 'MB' || s.mien === 'MN' ? s.mien : 'OTHER';
      out[k][s.mi] += unitVal(r, sl);
    }
  }
  return out;
}

// ---------- Render ----------
function render() {
  const host = $('#reportHost');
  if (!host) return;
  const rows = searchedRows();
  const fy = _data.fy;

  if (!_data.rows.length) {
    host.innerHTML = `<div class="bg-white rounded-lg border border-slate-200 empty-state">
      Chưa có hàng ${esc(loaiHangLabel(state.loaiHang))} nào được duyệt trong năm tài chính ${esc(fyLabel(fy))} với bộ lọc này.</div>`;
    return;
  }
  if (!rows.length) {
    host.innerHTML = `<div class="bg-white rounded-lg border border-slate-200 empty-state">Không có vật tư khớp từ khoá tìm kiếm.</div>`;
    return;
  }

  const view = buildView(rows);
  _view = view;
  const searching = rows !== _data.rows;

  host.innerHTML = `
    ${kpiHtml(view, rows, searching)}
    <div class="rpt-charts">
      ${monthChartHtml(rows)}
      ${topGroupsHtml(view)}
    </div>
    ${tableHtml(view, searching)}`;

  bindTable(host);
}

function yoyHtml(cur, prev, label) {
  if (!prev) return `<div class="stat-card-sub">Năm trước chưa có số cùng kỳ</div>`;
  const d = Math.round((cur - prev) / prev * 100);
  const cls = d > 0 ? 'text-success-700' : d < 0 ? 'text-danger-600' : 'text-slate-500';
  const sign = d > 0 ? '▲' : d < 0 ? '▼' : '';
  return `<div class="stat-card-sub"><span class="${cls} font-semibold">${sign} ${Math.abs(d)}%</span> so cùng kỳ ${esc(label)}</div>`;
}

function kpiHtml(view, rows, searching) {
  const fy = _data.fy;
  const n = elapsedMonths(fy);
  const sumTo = (a, k) => (a || []).slice(0, k).reduce((x, y) => x + (Number(y) || 0), 0);
  const period = n >= 12 ? 'năm trước' : `năm trước (T4 – T${MONTHS[n - 1]})`;
  const yoyV = searching || !n ? '<div class="stat-card-sub">&nbsp;</div>' : yoyHtml(sumTo(view.v, n), sumTo(_data.prev.v, n), period);
  const yoyQ = searching || !n ? '<div class="stat-card-sub">&nbsp;</div>' : yoyHtml(sumTo(view.q, n), sumTo(_data.prev.q, n), period);

  const series = _unit === 'val' ? view.v : view.q;
  const total = _unit === 'val' ? view.tv : view.tq;
  let peak = 0;
  series.forEach((x, i) => { if (x > series[peak]) peak = i; });
  const sessCount = new Set(rows.flatMap(r => (r.by || []).map(b => b[0]))).size;

  return `<div class="rpt-kpis">
    <div class="stat-card">
      <div class="stat-card-label"><span class="stat-dot bg-primary-500"></span>Tổng giá trị đặt</div>
      <div class="stat-card-value text-primary-700">${fmtVND(view.tv)}</div>
      ${yoyV}
    </div>
    <div class="stat-card">
      <div class="stat-card-label"><span class="stat-dot bg-slate-400"></span>Tổng số lượng</div>
      <div class="stat-card-value">${fmt(view.tq)}</div>
      ${yoyQ}
    </div>
    <div class="stat-card">
      <div class="stat-card-label"><span class="stat-dot bg-success-500"></span>Vật tư có đặt</div>
      <div class="stat-card-value">${fmt(rows.length)}</div>
      <div class="stat-card-sub">${view.groups.length} nhóm SP · ${sessCount} đợt đã duyệt</div>
    </div>
    <div class="stat-card">
      <div class="stat-card-label"><span class="stat-dot bg-warning-500"></span>Tháng đặt nhiều nhất</div>
      <div class="stat-card-value">${series[peak] ? `T${MONTHS[peak]}/${monthYear(fy, peak)}` : '—'}</div>
      <div class="stat-card-sub">${series[peak] ? `${fmtUnit(series[peak])} · ${pct(series[peak], total)}% cả năm` : 'Chưa có số liệu'}</div>
    </div>
  </div>`;
}

function monthChartHtml(rows) {
  const fy = _data.fy;
  const reg = byRegion(rows);
  const tot = MONTHS.map((_, i) => reg.MB[i] + reg.MN[i] + reg.OTHER[i]);
  const max = Math.max(...tot, 1);
  const n = elapsedMonths(fy);
  const hasOther = reg.OTHER.some(Boolean);
  const h = x => (x / max * 86).toFixed(2) + '%'; // chừa chỗ cho nhãn số trên cột

  const bars = MONTHS.map((m, i) => {
    const y = monthYear(fy, i);
    const tip = [`T${m}/${y}`, `Miền Bắc: ${fmtUnit(reg.MB[i])}`, `Miền Nam: ${fmtUnit(reg.MN[i])}`]
      .concat(hasOther ? [`Khác: ${fmtUnit(reg.OTHER[i])}`] : []).join('\n');
    const future = i >= n;
    return `<div class="rpt-bar-col${future ? ' is-future' : ''}" title="${esc(tip)}">
      <div class="rpt-bar-stack">
        ${tot[i] ? `<div class="rpt-bar-val">${esc(_unit === 'val' ? fmtVND(tot[i]) : fmt(tot[i]))}</div>` : ''}
        ${tot[i] ? `${reg.OTHER[i] ? `<div class="rpt-seg rpt-seg-other" style="height:${h(reg.OTHER[i])}"></div>` : ''}
        <div class="rpt-seg rpt-seg-mn" style="height:${h(reg.MN[i])}"></div>
        <div class="rpt-seg rpt-seg-mb" style="height:${h(reg.MB[i])}"></div>` : '<div class="rpt-seg-empty"></div>'}
      </div>
      <div class="rpt-bar-lbl">T${m}${m === 1 ? `<span class="block text-[10px] text-slate-400">${y}</span>` : ''}</div>
    </div>`;
  }).join('');

  return `<section class="rpt-card" aria-label="Biểu đồ theo tháng">
    <div class="rpt-card-head">
      <h3 class="rpt-card-title">${_unit === 'val' ? 'Giá trị' : 'Số lượng'} đặt theo tháng · Năm TC ${esc(fyLabel(fy))}</h3>
      <div class="rpt-legend">
        <span class="pill ${MIEN_CLS.MB}">Miền Bắc</span>
        <span class="pill ${MIEN_CLS.MN}">Miền Nam</span>
        ${hasOther ? '<span class="pill pill-low">Khác</span>' : ''}
      </div>
    </div>
    <div class="rpt-bars">${bars}</div>
  </section>`;
}

function topGroupsHtml(view) {
  const key = _unit === 'val' ? 'tv' : 'tq';
  const total = view[key] || 1;
  const TOP = 6;
  const ranked = [...view.groups].sort((a, b) => b[key] - a[key] || viCmp(a.name, b.name));
  const list = ranked.slice(0, TOP).map(g => ({ name: g.name, bu: g.bu, v: g[key], link: true }));
  const rest = ranked.slice(TOP);
  const buTot = new Map();
  view.groups.forEach(g => buTot.set(g.bu, (buTot.get(g.bu) || 0) + g[key]));
  if (rest.length) list.push({ name: `Khác (${rest.length} nhóm)`, v: rest.reduce((s, g) => s + g[key], 0), link: false });
  const max = Math.max(...list.map(x => x.v), 1);

  return `<section class="rpt-card" aria-label="Top nhóm sản phẩm">
    <div class="rpt-card-head"><h3 class="rpt-card-title">Nhóm SP theo ${_unit === 'val' ? 'giá trị' : 'số lượng'}</h3></div>
    <div class="rpt-bu-legend">${[...buTot].map(([bu, v]) => {
      const c = buColor(bu);
      return `<span class="pill" style="background:${c.bg};color:${c.fg}" title="${esc(fmtUnit(v))}">${esc(bu || 'Chưa có BU')} · ${pct(v, total)}%</span>`;
    }).join('')}</div>
    <div class="flex flex-col gap-2.5">
      ${list.map(x => `<div>
        <div class="flex items-baseline justify-between gap-2 text-[12px]">
          ${x.link
            ? `<button type="button" class="rpt-top-link truncate" data-goto="${esc(x.name)}" title="Xem trong bảng">${esc(x.name)}</button>`
            : `<span class="truncate text-slate-500">${esc(x.name)}</span>`}
          <span class="shrink-0 text-slate-500 tabular-nums">${esc(fmtUnit(x.v))} · <b class="text-slate-700">${pct(x.v, total)}%</b></span>
        </div>
        <div class="rpt-hbar"><div style="width:${(x.v / max * 100).toFixed(1)}%${x.link ? `;background:${buColor(x.bu).bar}` : ''}" class="${x.link ? '' : 'is-rest'}"></div></div>
      </div>`).join('')}
    </div>
  </section>`;
}

// Nền ô: đậm theo độ lớn so với tháng lớn nhất của chính dòng đó.
const heat = (v, max) => v && max ? ` style="background:rgba(24,119,242,${(0.06 + 0.3 * v / max).toFixed(3)})"` : '';

function tableHtml(view, searching) {
  const n = elapsedMonths(_data.fy);
  const isVal = _unit === 'val';
  const qStart = i => i % 3 === 0 ? ' rpt-q' : '';
  const fut = i => i >= n ? ' rpt-fut' : '';
  const monthCells = (vals, max, cls = '') => vals.map((v, i) =>
    `<td class="r num${qStart(i)}${fut(i)}${cls}"${cls ? '' : heat(v, max)}>${fmtCell(v)}</td>`).join('');
  const anyOpen = view.groups.some(g => !_collapsed.has(g.name)) || searching;

  const bodies = view.groups.map((g, gi) => {
    const gv = isVal ? g.v : g.q;
    const gt = isVal ? g.tv : g.tq;
    const open = searching || !_collapsed.has(g.name);
    const items = g.items.map(r => {
      const vals = r.q.map(q => unitVal(r, q));
      const tot = vals.reduce((a, b) => a + b, 0);
      return `<tr class="rpt-item" data-mb="${esc(r.ma_bravo)}" tabindex="0" title="Xem các đợt đã đặt">
        <td class="font-mono text-[11px] text-slate-700 nowrap pl-6" style="box-shadow:inset 4px 0 0 ${buColor(r.bu).bg}">${esc(r.ma_bravo)}</td>
        <td class="font-mono text-[11px] text-slate-500 nowrap">${esc(r.code_ncc || '—')}</td>
        <td class="text-slate-800 rpt-name">${esc(r.ten_hang || '')}</td>
        <td class="r num font-semibold text-primary-700 rpt-tot">${fmtCell(tot)}</td>
        ${monthCells(vals, Math.max(...vals))}
      </tr>`;
    }).join('');
    return `<tbody class="rpt-grp${open ? '' : ' is-collapsed'}" data-g="${gi}">
      <tr class="rpt-grp-row">
        <td colspan="3" style="box-shadow:inset 4px 0 0 ${buColor(g.bu).bar}">
          <button type="button" class="rpt-grp-btn" aria-expanded="${open}">
            <svg class="rpt-chev" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
            <span class="truncate">${esc(g.name)}</span>
            ${buPill(g.bu)}
            <span class="rpt-grp-meta">${g.items.length} vật tư · ${pct(gt, isVal ? view.tv : view.tq)}%</span>
          </button>
        </td>
        <td class="r num rpt-tot">${fmtCell(gt)}</td>
        ${monthCells(gv, 0, ' ')}
      </tr>
      ${items}
    </tbody>`;
  }).join('');

  const tv = isVal ? view.v : view.q;
  const tt = isVal ? view.tv : view.tq;
  const total = view.groups.reduce((s, g) => s + g.items.length, 0);

  return `<section class="rpt-card rpt-table-card" aria-label="Chi tiết theo nhóm sản phẩm">
    <div class="rpt-card-head">
      <h3 class="rpt-card-title">Chi tiết theo nhóm SP
        <span class="font-normal text-slate-500">· ${total} vật tư · ${view.groups.length} nhóm${isVal ? ' · ĐVT: triệu đồng' : ''}</span></h3>
      <div class="flex items-center gap-3 text-[12px] text-slate-500">
        <span class="hidden md:inline">Bấm vào vật tư để xem các đợt đã đặt</span>
        ${searching ? '' : `<button type="button" id="rptToggleAll" class="ctl-btn !py-1 !text-[12px]">${anyOpen ? 'Thu gọn tất cả' : 'Mở tất cả'}</button>`}
      </div>
    </div>
    <div class="rpt-scroll scroll-area">
      <table class="dt rpt-table text-[12px]">
        <thead>
          <tr>
            <th colspan="3" class="rpt-h1 text-left">Nhóm SP / vật tư</th>
            <th class="rpt-h1"></th>
            ${QUARTERS.map(([q, r]) => `<th colspan="3" class="rpt-h1 rpt-q" title="${r}">${q} <span class="font-normal normal-case text-slate-500">${r}</span></th>`).join('')}
          </tr>
          <tr>
            <th class="rpt-h2" style="min-width:120px">Mã vật tư</th>
            <th class="rpt-h2" style="min-width:90px">Mã NCC</th>
            <th class="rpt-h2" style="min-width:220px">Tên vật tư</th>
            <th class="rpt-h2 rpt-tot" style="min-width:80px">Tổng</th>
            ${MONTHS.map((m, i) => `<th class="rpt-h2${qStart(i)}${fut(i)}" style="min-width:64px">T${m}</th>`).join('')}
          </tr>
        </thead>
        ${bodies}
        <tfoot>
          <tr class="rpt-total-row">
            <td colspan="3">Tổng cộng</td>
            <td class="r num rpt-tot">${fmtCell(tt)}</td>
            ${monthCells(tv, 0, ' ')}
          </tr>
        </tfoot>
      </table>
    </div>
  </section>`;
}

function bindTable(host) {
  $$('.rpt-grp-btn', host).forEach(btn => {
    btn.addEventListener('click', () => {
      const body = btn.closest('tbody');
      const g = _view.groups[Number(body.dataset.g)];
      const open = body.classList.toggle('is-collapsed') === false;
      btn.setAttribute('aria-expanded', String(open));
      if (open) _collapsed.delete(g.name); else _collapsed.add(g.name);
      syncToggleAll();
    });
  });
  $('#rptToggleAll', host)?.addEventListener('click', () => {
    const anyOpen = _view.groups.some(g => !_collapsed.has(g.name));
    _view.groups.forEach(g => anyOpen ? _collapsed.add(g.name) : _collapsed.delete(g.name));
    $$('tbody.rpt-grp', host).forEach(b => {
      b.classList.toggle('is-collapsed', anyOpen);
      $('.rpt-grp-btn', b).setAttribute('aria-expanded', String(!anyOpen));
    });
    syncToggleAll();
  });
  $$('.rpt-top-link', host).forEach(btn => {
    btn.addEventListener('click', () => {
      const gi = _view.groups.findIndex(g => g.name === btn.dataset.goto);
      const body = $(`tbody.rpt-grp[data-g="${gi}"]`, host);
      if (!body) return;
      if (body.classList.contains('is-collapsed')) $('.rpt-grp-btn', body).click();
      const wrap = $('.rpt-scroll', host);
      wrap.scrollIntoView({ behavior: 'smooth', block: 'start' });
      const head = $('thead', wrap).offsetHeight;
      wrap.scrollTo({ top: body.offsetTop - head, behavior: 'smooth' });
      body.classList.add('rpt-flash');
      setTimeout(() => body.classList.remove('rpt-flash'), 1400);
    });
  });
  const open = tr => { const r = _data.rows.find(x => x.ma_bravo === tr.dataset.mb); if (r) openDetail(r); };
  $$('tr.rpt-item', host).forEach(tr => {
    tr.addEventListener('click', () => open(tr));
    tr.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(tr); } });
  });
}

function syncToggleAll() {
  const btn = $('#rptToggleAll');
  if (btn) btn.textContent = _view.groups.some(g => !_collapsed.has(g.name)) ? 'Thu gọn tất cả' : 'Mở tất cả';
}

// ---------- Panel chi tiết vật tư ----------
let _releaseDetail = null;

function closeDetail() {
  const el = $('#rptDetail');
  if (!el) return;
  el.classList.add('hidden');
  if (_releaseDetail) { _releaseDetail(); _releaseDetail = null; }
}

function openDetail(r) {
  let el = $('#rptDetail');
  if (!el) {
    el = document.createElement('div');
    el.id = 'rptDetail';
    el.className = 'rpt-drawer-overlay hidden';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-labelledby', 'rptDetailTitle');
    document.body.appendChild(el);
  }
  const fy = _data.fy;
  const list = (r.by || []).map(([sid, sl]) => ({ s: _sessMap[sid], sl })).filter(x => x.s)
    .sort((a, b) => +new Date(a.s.ngay_mo) - +new Date(b.s.ngay_mo));
  const tq = list.reduce((s, x) => s + x.sl, 0);
  const reg = { MB: 0, MN: 0 };
  list.forEach(x => { if (x.s.mien in reg) reg[x.s.mien] += x.sl; });

  el.innerHTML = `<aside class="rpt-drawer">
    <header class="flex items-start gap-3 px-5 py-4 border-b border-slate-200">
      <div class="min-w-0 flex-1">
        <div class="font-mono text-[12px] text-slate-500">${esc(r.ma_bravo)}${r.code_ncc ? ' · ' + esc(r.code_ncc) : ''}</div>
        <h2 id="rptDetailTitle" class="text-[15px] font-semibold text-slate-800 leading-snug">${esc(r.ten_hang || r.ma_bravo)}</h2>
        <div class="text-[12px] text-slate-500 mt-1 flex flex-wrap items-center gap-1.5">${buPill(r.bu)}<span>${esc(r.nhom_san_pham || 'Chưa phân nhóm')} · Năm TC ${esc(fyLabel(fy))}</span></div>
      </div>
      <button type="button" class="rpt-drawer-close" aria-label="Đóng">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
      </button>
    </header>
    <div class="px-5 py-4 overflow-auto flex-1">
      <div class="grid grid-cols-2 gap-2 mb-4">
        <div class="rpt-mini"><div class="rpt-mini-l">Tổng SL đặt</div><div class="rpt-mini-v">${fmt(tq)}</div></div>
        <div class="rpt-mini"><div class="rpt-mini-l">Giá trị</div><div class="rpt-mini-v text-primary-700">${fmtVND(tq * (r.gia || 0))}</div></div>
        <div class="rpt-mini"><div class="rpt-mini-l">Đơn giá thầu</div><div class="rpt-mini-v">${r.gia ? fmt(r.gia) + ' đ' : '—'}</div></div>
        <div class="rpt-mini"><div class="rpt-mini-l">Miền Bắc / Miền Nam</div><div class="rpt-mini-v"><span class="rpt-mb-txt">${fmt(reg.MB)}</span> <span class="text-slate-400">/</span> <span class="rpt-mn-txt">${fmt(reg.MN)}</span></div></div>
      </div>
      <h3 class="text-[12px] uppercase tracking-wide text-slate-500 font-semibold mb-2">${list.length} đợt đã đặt</h3>
      <table class="w-full text-[12px]">
        <thead><tr class="text-slate-500 text-left border-b border-slate-200">
          <th class="py-1.5 font-medium">Đợt</th><th class="py-1.5 font-medium">Ngày mở</th><th class="py-1.5 font-medium text-right">SL</th>
        </tr></thead>
        <tbody>${list.map(x => `<tr class="border-b border-slate-100 align-top">
          <td class="py-2 pr-2">
            <div class="text-slate-800">${esc(x.s.ten_dot || x.s.id)}</div>
            <div class="mt-0.5 flex flex-wrap gap-1 items-center text-[11px] text-slate-500">
              <span class="pill ${MIEN_CLS[x.s.mien] || 'pill-low'}">${esc(MIEN_LABEL[x.s.mien] || x.s.mien || '—')}</span>
              <span class="pill ${ST_CLS[x.s.trang_thai] || ''}">${esc(ST_LABEL[x.s.trang_thai] || x.s.trang_thai)}</span>
            </div>
          </td>
          <td class="py-2 pr-2 nowrap text-slate-600">${fmtDay(x.s.ngay_mo)}</td>
          <td class="py-2 text-right num font-semibold">${fmt(x.sl)}</td>
        </tr>`).join('')}</tbody>
      </table>
    </div>
  </aside>`;
  el.classList.remove('hidden');
  $('.rpt-drawer-close', el).addEventListener('click', closeDetail);
  if (_releaseDetail) _releaseDetail();
  _releaseDetail = trapModal(el, closeDetail);
  $('.rpt-drawer-close', el).focus();
}

// ---------- Xuất Excel: 2 sheet (Số lượng, Giá trị), có dòng tổng nhóm + tổng cộng ----------
async function exportReport() {
  const btn = $('#rptExport');
  if (btn) btn.disabled = true;
  try {
    const rows = searchedRows();
    if (!rows.length) { toast('Chưa có dữ liệu để xuất', 'error'); return; }
    const XLSX = await loadSheetJS();
    const fy = _data.fy;
    const view = buildView(rows);
    const n0 = v => { const n = Math.round(Number(v) || 0); return n ? n : ''; };
    const monthHead = MONTHS.map((m, i) => `T${m}/${monthYear(fy, i)}`);

    const sheet = isVal => {
      const pick = r => r.q.map(q => isVal ? valOf(r, q) : q);
      const sum = a => a.reduce((x, y) => x + y, 0);
      const aoa = [
        [`BÁO CÁO ĐẶT HÀNG — NĂM TÀI CHÍNH ${fyLabel(fy)} — ${isVal ? 'GIÁ TRỊ (VNĐ)' : 'SỐ LƯỢNG'}`],
        ['Nhóm SP', 'Mã vật tư', 'Mã NCC', 'Tên vật tư', 'Đơn giá', 'Tổng', ...monthHead],
      ];
      for (const g of view.groups) {
        const gv = isVal ? g.v : g.q;
        aoa.push([`${g.name} (${g.items.length} vật tư)`, '', '', '', '', n0(sum(gv)), ...gv.map(n0)]);
        for (const r of g.items) {
          const vals = pick(r);
          aoa.push([g.name, r.ma_bravo, r.code_ncc || '', r.ten_hang || '', n0(r.gia), n0(sum(vals)), ...vals.map(n0)]);
        }
      }
      const tv = isVal ? view.v : view.q;
      aoa.push(['TỔNG CỘNG', '', '', '', '', n0(sum(tv)), ...tv.map(n0)]);
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 17 } }];
      ws['!cols'] = [{ wch: 24 }, { wch: 16 }, { wch: 12 }, { wch: 38 }, { wch: 12 }, { wch: isVal ? 16 : 10 },
        ...Array(12).fill({ wch: isVal ? 14 : 9 })];
      ws['!autofilter'] = { ref: `A2:R${aoa.length - 1}` };
      return ws;
    };

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, sheet(false), 'Số lượng');
    XLSX.utils.book_append_sheet(wb, sheet(true), 'Giá trị');
    XLSX.writeFile(wb, `bao_cao_dat_hang_FY${fyLabel(fy).replace("–", "-")}.xlsx`);
    toast('Đã xuất Excel');
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}
