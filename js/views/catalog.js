// ============ MÀN DANH MỤC ĐẶT HÀNG (Admin / Manager / PM) ============
// Bố cục:
//  - Admin / Manager: cột trái là cây BU > Nhóm SP (số đang đặt / tổng), bấm để lọc.
//  - PM: hàng chip các nhóm mình phụ trách + dòng tóm tắt (backend đã giới hạn scope).
//  - Bảng: SKU nhóm theo Sản phẩm; dòng cha có checkbox cả nhóm, tiến độ, gán mức độ SD hàng loạt.
//    Chỉ vẽ dòng con của nhóm đang mở; tìm kiếm / lọc còn ít dòng thì tự mở hết.
//  - Thanh lưu dính đáy (giống tab Cấu hình): số thay đổi, Hoàn tác, Lưu.
import { $, esc, fmt, debounce, viCmp, LOAI_HANG } from '../utils.js';
import { rpc, rpcOpts } from '../api.js';
import { state, canEditCatalog } from '../state.js';
import { toast } from '../toast.js';
import { askConfirm } from '../modal.js';

// [giá trị lưu DB, nhãn nút, hậu tố class màu]
const MUC_DO = [
  ['Hay sử dụng', 'Hay', 'hay'],
  ['Ít sử dụng', 'Ít', 'it'],
  ['Hiếm khi sử dụng', 'Hiếm', 'hiem'],
];
const NO_BU = '__none__';
const NO_GRP = '__nogrp__';
const NO_SP = '(không có sản phẩm)';
const NO_PL = '__nopl__';
// Lọc còn ≤ số dòng này thì tự mở mọi nhóm Sản phẩm.
const AUTO_OPEN_MAX = 80;

let _filterBound = false;
let _groups = new Map();   // sp -> dòng đang hiển thị (lần render gần nhất)
let _allOpen = false;

const isPM = () => state.user && state.user.role === 'PM';
const rowBU = r => r.bu_code || NO_BU;
const rowGrp = r => r.nhom_san_pham || NO_GRP;
const rowSP = r => r.san_pham || NO_SP;
const rowPl = r => r.phan_loai || NO_PL;
const grpLabel = g => (g === NO_GRP ? '(Chưa có nhóm)' : g);

// ---------- Thanh lọc trên header (tồn tại suốt phiên -> bind 1 lần) ----------
function bindFilterOnce() {
  if (_filterBound) return;
  _filterBound = true;
  $('#catSearch').addEventListener('input', debounce(e => {
    if (!$('#catalogHost')) return;
    state.catFilter.search = e.target.value.trim().toLowerCase();
    state.catOpen.clear();
    renderAll();
  }, 200));
  $('#catPl').addEventListener('change', e => {
    if (!$('#catalogHost')) return;
    state.catFilter.pl = e.target.value;
    state.catOpen.clear();
    syncPlSelect();
    renderAll();
  });
  $('#catStSeg').addEventListener('click', e => {
    const b = e.target.closest('[data-cat-st]');
    if (!b || !$('#catalogHost')) return;
    state.catFilter.status = b.dataset.catSt;
    syncStatusSeg();
    renderAll();
  });
  $('#catExpandAll').addEventListener('click', toggleExpandAll);
  $('#catSelectAll').addEventListener('click', () => bulkSelectCatalog(true));
  $('#catUnselectAll').addEventListener('click', () => bulkSelectCatalog(false));
}

function syncStatusSeg() {
  document.querySelectorAll('#catStSeg [data-cat-st]').forEach(b => {
    const on = b.dataset.catSt === state.catFilter.status;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

// Ô lọc Phân loại (cột dm_vat_tu.phan_loai): chọn cả loại hàng của đợt ("loai:CCDC_TB")
// hoặc đúng 1 giá trị ("pl:CCDC"). Chỉ liệt kê loại / giá trị có trong danh mục đã tải.
function syncPlSelect() {
  const sel = $('#catPl');
  if (!sel) return;
  const opt = (v, label) => `<option value="${esc(v)}">${esc(label)}</option>`;
  const loais = Object.keys(LOAI_HANG).filter(k => state.catalog.some(r => r.loai_hang === k));
  const pls = [...new Set(state.catalog.filter(r => r.phan_loai !== undefined).map(rowPl))]
    .sort((a, b) => (a === NO_PL ? 1 : b === NO_PL ? -1 : viCmp(a, b)));
  sel.innerHTML = opt('', 'Tất cả phân loại')
    + (loais.length ? `<optgroup label="Loại hàng của đợt">${loais.map(k => opt('loai:' + k, LOAI_HANG[k])).join('')}</optgroup>` : '')
    + (pls.length ? `<optgroup label="Phân loại">${pls.map(p => opt('pl:' + p, p === NO_PL ? '(Để trống)' : p)).join('')}</optgroup>` : '');
  sel.value = state.catFilter.pl;
  sel.classList.toggle('ctl-active', !!state.catFilter.pl);
}

function matchPl(r) {
  const v = state.catFilter.pl;
  if (!v) return true;
  return v.startsWith('loai:') ? r.loai_hang === v.slice(5) : rowPl(r) === v.slice(3);
}

// ---------- Phần tử trong template (dựng lại mỗi lần vào tab -> bind mỗi lần) ----------
function bindViewEvents() {
  const host = $('#catalogHost');
  host.addEventListener('click', onHostClick);
  host.addEventListener('change', onHostChange);
  host.addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('tr[data-cat-grp]')) {
      e.preventDefault();
      toggleGroup(e.target.dataset.catGrp);
    }
  });
  $('#catTree').addEventListener('click', onScopeClick);
  $('#catPmBar').addEventListener('click', onScopeClick);
  $('#catSave').addEventListener('click', saveCatalog);
  $('#catUndo').addEventListener('click', undoCatalog);
}

export async function initCatalogView() {
  if (!canEditCatalog()) {
    $('#main').innerHTML = '<div class="empty-state">Chỉ Admin / Manager / PM mới truy cập được tab này</div>';
    return;
  }
  state.catalog = [];
  state.catalogIndex = new Map();
  state.catalogDirty = new Map();
  state.catFilter = { search: '', status: 'all', pl: '', scope: null };   // scope: null | { kind: 'bu'|'grp', value }
  state.catOpen = new Map();   // sp -> true/false do user tự mở/gập (không có = theo mặc định)
  state.catSaving = false;
  const searchEl = $('#catSearch'); if (searchEl) searchEl.value = '';
  syncStatusSeg();
  syncPlSelect();

  bindFilterOnce();
  bindViewEvents();
  await loadCatalog();
}

async function loadCatalog() {
  const host = $('#catalogHost');
  host.innerHTML = `<div class="bg-white rounded-lg border border-slate-200 p-4" aria-busy="true">
    ${'<div class="skeleton-line"></div>'.repeat(8)}</div>`;
  try {
    const list = await rpc('listCatalog');
    if (!$('#catalogHost')) return;   // đã rời tab trong lúc tải
    state.catalog = Array.isArray(list) ? list : [];
    state.catalogIndex = new Map(state.catalog.map(r => [r.ma_bravo, r]));
    syncPlSelect();
    renderAll();
  } catch (e) {
    if (!$('#catalogHost')) return;
    // 3.10: nút Thử lại gọi lại đúng loader
    host.innerHTML = `<div class="bg-white rounded-lg border border-slate-200 empty-state text-danger-600">
      <div class="mb-3">Lỗi tải danh mục: ${esc(e.message)}</div>
      <button id="catRetry" class="ctl-btn" type="button">Thử lại</button>
    </div>`;
    const retry = $('#catRetry');
    if (retry) retry.onclick = () => loadCatalog();
  }
}

// ---------- Dữ liệu ----------
function catEffective(r) {
  const d = state.catalogDirty.get(r.ma_bravo) || {};
  return {
    dat_hang: d.dat_hang !== undefined ? d.dat_hang : r.dat_hang,
    muc_do_sd: d.muc_do_sd !== undefined ? d.muc_do_sd : r.muc_do_sd,
  };
}

function markCatDirty(ma, field, value) {
  const r = state.catalogIndex.get(ma);
  if (!r) return;
  const cur = { ...(state.catalogDirty.get(ma) || {}) };
  cur[field] = value;
  const effDat = cur.dat_hang !== undefined ? cur.dat_hang : r.dat_hang;
  const effMuc = cur.muc_do_sd !== undefined ? cur.muc_do_sd : r.muc_do_sd;
  if (effDat === r.dat_hang && effMuc === r.muc_do_sd) state.catalogDirty.delete(ma);
  else state.catalogDirty.set(ma, cur);
}

function inScope(r) {
  const s = state.catFilter.scope;
  if (!s) return true;
  return s.kind === 'bu' ? rowBU(r) === s.value : rowGrp(r) === s.value;
}

function filteredCatalog() {
  const f = state.catFilter;
  return state.catalog.filter(r => {
    if (!inScope(r) || !matchPl(r)) return false;
    if (f.status === 'on' && !catEffective(r).dat_hang) return false;
    if (f.status === 'off' && catEffective(r).dat_hang) return false;
    if (f.status === 'dirty' && !state.catalogDirty.has(r.ma_bravo)) return false;
    if (f.search) {
      const hay = `${r.ma_bravo || ''} ${r.code_ncc || ''} ${r.ten_hang || ''} ${r.san_pham || ''}`.toLowerCase();
      if (!hay.includes(f.search)) return false;
    }
    return true;
  });
}

function groupBySP(rows) {
  const m = new Map();
  rows.forEach(r => {
    const sp = rowSP(r);
    if (!m.has(sp)) m.set(sp, []);
    m.get(sp).push(r);
  });
  return new Map([...m.entries()].sort((a, b) => {
    if (a[0] === NO_SP) return 1;
    if (b[0] === NO_SP) return -1;
    return viCmp(a[0], b[0]);
  }));
}

const countOn = rows => rows.reduce((n, r) => n + (catEffective(r).dat_hang ? 1 : 0), 0);
const hasDirty = rows => rows.some(r => state.catalogDirty.has(r.ma_bravo));

// Tô sáng chuỗi tìm kiếm (đã escape).
function hl(text) {
  const s = String(text || '');
  const q = state.catFilter.search;
  if (!q) return esc(s);
  const i = s.toLowerCase().indexOf(q);
  if (i < 0) return esc(s);
  return esc(s.slice(0, i)) + '<mark class="cat-hl">' + esc(s.slice(i, i + q.length)) + '</mark>' + esc(s.slice(i + q.length));
}

// ---------- Render ----------
function renderAll() {
  renderScope();
  renderBody();
  updateCounters();
}

// Cột trái (Admin/Manager) hoặc hàng chip (PM).
function renderScope() {
  if (isPM()) renderPmBar();
  else renderTree();
}

function scopeActive(kind, value) {
  const s = state.catFilter.scope;
  return kind ? !!s && s.kind === kind && s.value === value : !s;
}

function renderTree() {
  const el = $('#catTree');
  if (!el) return;
  el.classList.remove('hidden');
  const buMap = new Map();   // bu_code -> { label, grps: Map(nhom -> rows), rows }
  state.catalog.forEach(r => {
    const bu = rowBU(r);
    if (!buMap.has(bu)) buMap.set(bu, { label: bu === NO_BU ? '(Chưa gán BU)' : (r.bu || r.bu_code), grps: new Map(), rows: [] });
    const b = buMap.get(bu);
    b.rows.push(r);
    const g = rowGrp(r);
    if (!b.grps.has(g)) b.grps.set(g, []);
    b.grps.get(g).push(r);
  });
  const node = (kind, value, label, rows, cls) => {
    const active = scopeActive(kind, value);
    return `<button type="button" class="cat-tree-item ${cls}${active ? ' active' : ''}" data-cat-scope-kind="${kind}" data-cat-scope="${esc(value)}" aria-pressed="${active}" title="${esc(label)}">
      <span class="truncate">${esc(label)}</span>
      ${hasDirty(rows) ? '<span class="cat-dot" title="Có thay đổi chưa lưu"></span>' : ''}
      <span class="cat-tree-count">${fmt(countOn(rows))}/${fmt(rows.length)}</span>
    </button>`;
  };
  const bus = [...buMap.entries()].sort((a, b) => {
    if (a[0] === NO_BU) return 1;
    if (b[0] === NO_BU) return -1;
    return viCmp(a[1].label, b[1].label);
  });
  // Không có dữ liệu BU (vd. backend chưa trả bu_code) -> chỉ liệt kê nhóm.
  const flat = bus.length === 1 && bus[0][0] === NO_BU;
  let html = `<div class="cat-tree-head">Phạm vi</div>` + node('', '', 'Tất cả vật tư', state.catalog, 'cat-tree-all');
  bus.forEach(([code, b]) => {
    if (!flat) html += node('bu', code, b.label, b.rows, 'cat-tree-bu');
    [...b.grps.entries()].sort((x, y) => viCmp(grpLabel(x[0]), grpLabel(y[0])))
      .forEach(([g, rows]) => { html += node('grp', g, grpLabel(g), rows, flat ? '' : 'cat-tree-grp'); });
  });
  el.innerHTML = html;
}

function renderPmBar() {
  const el = $('#catPmBar');
  if (!el) return;
  el.classList.remove('hidden');
  const grps = new Map();
  state.catalog.forEach(r => {
    const g = rowGrp(r);
    if (!grps.has(g)) grps.set(g, []);
    grps.get(g).push(r);
  });
  if (!grps.size) {
    el.innerHTML = `<div class="bg-white rounded-lg border border-slate-200 px-4 py-3 text-[13px] text-slate-600">
      Bạn chưa được gán nhóm sản phẩm nào. Liên hệ Admin để được phân quyền.</div>`;
    return;
  }
  const chip = (kind, value, label, rows) => {
    const active = scopeActive(kind, value);
    return `<button type="button" class="cat-chip${active ? ' active' : ''}" data-cat-scope-kind="${kind}" data-cat-scope="${esc(value)}" aria-pressed="${active}">
      ${esc(label)}<span class="cat-chip-count">${fmt(countOn(rows))}/${fmt(rows.length)}</span>
      ${hasDirty(rows) ? '<span class="cat-dot" title="Có thay đổi chưa lưu"></span>' : ''}
    </button>`;
  };
  const sorted = [...grps.entries()].sort((a, b) => viCmp(grpLabel(a[0]), grpLabel(b[0])));
  el.innerHTML = `<div class="bg-white rounded-lg border border-slate-200 px-4 py-3">
    <div class="text-[13px] text-slate-700 mb-2">Bạn phụ trách <strong>${fmt(grps.size)}</strong> nhóm sản phẩm · đang đặt
      <strong>${fmt(countOn(state.catalog))}</strong>/${fmt(state.catalog.length)} SKU</div>
    <div class="flex flex-wrap gap-1.5" role="group" aria-label="Lọc theo nhóm sản phẩm">
      ${chip('', '', 'Tất cả', state.catalog)}${sorted.map(([g, rows]) => chip('grp', g, grpLabel(g), rows)).join('')}
    </div>
  </div>`;
}

function isOpen(sp, auto) {
  return state.catOpen.has(sp) ? state.catOpen.get(sp) : auto;
}

function groupHeadHtml(sp, items, open) {
  const on = countOn(items);
  const dirty = items.filter(r => state.catalogDirty.has(r.ma_bravo)).length;
  // Đang lọc 1 nhóm SP thì không cần nhắc lại tên nhóm trên từng dòng cha.
  const showGrp = !(state.catFilter.scope && state.catFilter.scope.kind === 'grp');
  const grps = showGrp ? [...new Set(items.map(r => r.nhom_san_pham).filter(Boolean))] : [];
  return `<tr class="cat-grp${open ? '' : ' collapsed'}" data-cat-grp="${esc(sp)}" tabindex="0" aria-expanded="${open}">
    <td colspan="5">
      <div class="flex items-center gap-2.5 min-w-0">
        <svg class="cat-chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
        <input type="checkbox" class="rounded cat-grp-chk" data-cat-grp-chk aria-label="Đặt hàng cả sản phẩm ${esc(sp)}"/>
        <span class="font-semibold text-[13px] text-slate-800 truncate">${hl(sp)}</span>
        ${grps.length ? `<span class="text-[11px] text-slate-500 truncate hidden sm:inline">${esc(grps.join(', '))}</span>` : ''}
        <div class="flex-1"></div>
        <span class="cat-badge-dirty${dirty ? '' : ' hidden'}">${dirty} chưa lưu</span>
        <div class="cat-prog hidden sm:block" aria-hidden="true"><div style="width:${Math.round(on / items.length * 100)}%"></div></div>
        <span class="cat-grp-count">${on}/${items.length}</span>
        <select class="ctl-select cat-grp-muc" data-cat-grp-muc aria-label="Gán mức độ sử dụng cho cả sản phẩm ${esc(sp)}">
          <option value="">Gán mức độ…</option>
          ${MUC_DO.map(([v]) => `<option value="${esc(v)}">${esc(v)}</option>`).join('')}
          <option value="__clear__">Bỏ mức độ</option>
        </select>
      </div>
    </td>
  </tr>`;
}

function rowHtml(r) {
  const e = catEffective(r);
  const dirty = state.catalogDirty.has(r.ma_bravo);
  const tags = [...new Set([r.phan_loai, r.phan_loai_1, r.phan_loai_2].filter(Boolean))].map(t => `<span class="cat-tag">${esc(t)}</span>`).join('');
  return `<tr class="cat-row${e.dat_hang ? '' : ' cat-off'}${dirty ? ' dirty' : ''}" data-cat="${esc(r.ma_bravo)}">
    <td class="c"><button type="button" role="switch" aria-checked="${e.dat_hang}" class="cat-switch${e.dat_hang ? ' on' : ''}" data-cat-dat aria-label="Đặt hàng — ${esc(r.ma_bravo)}"></button></td>
    <td>
      <div class="text-[13px] text-slate-800">${hl(r.ten_hang)}</div>
      <div class="font-mono text-[11px] text-slate-500">${hl(r.ma_bravo)} · ${r.code_ncc ? hl(r.code_ncc) : '—'}</div>
    </td>
    <td class="hidden lg:table-cell">${tags || '<span class="text-slate-400">—</span>'}</td>
    <td class="r num text-slate-600 hidden md:table-cell">${fmt(r.gia)}</td>
    <td class="c"><div class="cat-muc" role="group" aria-label="Mức độ sử dụng — ${esc(r.ma_bravo)}">
      ${MUC_DO.map(([v, label, cls]) => {
        const on = e.muc_do_sd === v;
        return `<button type="button" class="cat-pill cat-pill-${cls}${on ? ' on' : ''}" data-cat-muc="${esc(v)}" aria-pressed="${on}" title="${esc(v)}">${label}</button>`;
      }).join('')}
    </div></td>
  </tr>`;
}

function renderBody() {
  const host = $('#catalogHost');
  if (!host) return;
  const rows = filteredCatalog();
  _groups = groupBySP(rows);
  const auto = !!state.catFilter.search || rows.length <= AUTO_OPEN_MAX;
  _allOpen = _groups.size > 0 && [..._groups.keys()].every(sp => isOpen(sp, auto));
  const expBtn = $('#catExpandAll');
  if (expBtn) expBtn.textContent = _allOpen ? 'Gập tất cả' : 'Mở tất cả';

  if (!rows.length) {
    const msg = !state.catalog.length && isPM()
      ? 'Chưa có vật tư nào trong nhóm bạn phụ trách'
      : 'Không có vật tư phù hợp bộ lọc';
    host.innerHTML = `<div class="bg-white rounded-lg border border-slate-200 empty-state">${msg}</div>`;
    return;
  }

  const prev = host.querySelector('.cat-scroll');
  const prevTop = prev ? prev.scrollTop : 0;
  let body = '';
  _groups.forEach((items, sp) => {
    const open = isOpen(sp, auto);
    body += groupHeadHtml(sp, items, open);
    if (open) body += items.map(rowHtml).join('');
  });
  host.innerHTML = `<div class="cat-scroll bg-white rounded-lg border border-slate-200 overflow-auto scroll-area">
    <table class="dt">
      <thead><tr>
        <th class="c" style="width:70px">Đặt hàng</th>
        <th style="min-width:260px;text-align:left">Vật tư</th>
        <th class="hidden lg:table-cell" style="width:170px;text-align:left">Phân loại</th>
        <th class="r hidden md:table-cell" style="width:110px">Đơn giá thầu</th>
        <th class="c" style="width:180px">Mức độ SD</th>
      </tr></thead>
      <tbody>${body}</tbody>
    </table>
  </div>`;
  const sc = host.querySelector('.cat-scroll');
  if (sc) sc.scrollTop = prevTop;
  host.querySelectorAll('tr[data-cat-grp]').forEach(paintGroupHead);
}

// Cập nhật tại chỗ (giữ focus bàn phím) thay vì vẽ lại cả bảng.
function paintRow(tr) {
  const r = state.catalogIndex.get(tr.dataset.cat);
  if (!r) return;
  const e = catEffective(r);
  tr.classList.toggle('dirty', state.catalogDirty.has(r.ma_bravo));
  tr.classList.toggle('cat-off', !e.dat_hang);
  const sw = tr.querySelector('[data-cat-dat]');
  sw.classList.toggle('on', e.dat_hang);
  sw.setAttribute('aria-checked', String(e.dat_hang));
  tr.querySelectorAll('[data-cat-muc]').forEach(b => {
    const on = b.dataset.catMuc === e.muc_do_sd;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

function paintGroupHead(tr) {
  const items = _groups.get(tr.dataset.catGrp) || [];
  if (!items.length) return;
  const on = countOn(items);
  const dirty = items.filter(r => state.catalogDirty.has(r.ma_bravo)).length;
  const chk = tr.querySelector('[data-cat-grp-chk]');
  chk.checked = on === items.length;
  chk.indeterminate = on > 0 && on < items.length;
  const badge = tr.querySelector('.cat-badge-dirty');
  badge.textContent = `${dirty} chưa lưu`;
  badge.classList.toggle('hidden', !dirty);
  tr.querySelector('.cat-prog > div').style.width = Math.round(on / items.length * 100) + '%';
  tr.querySelector('.cat-grp-count').textContent = `${on}/${items.length}`;
}

function afterRowsChange(rows) {
  const host = $('#catalogHost');
  const sps = new Set();
  rows.forEach(r => {
    sps.add(rowSP(r));
    const tr = host.querySelector(`tr[data-cat="${CSS.escape(r.ma_bravo)}"]`);
    if (tr) paintRow(tr);
  });
  sps.forEach(sp => {
    const tr = host.querySelector(`tr[data-cat-grp="${CSS.escape(sp)}"]`);
    if (tr) paintGroupHead(tr);
  });
  renderScope();
  updateCounters();
}

function updateCounters() {
  const counter = $('#catCounter');
  if (counter) {
    counter.textContent = `Đang đặt ${fmt(countOn(state.catalog))}/${fmt(state.catalog.length)} · hiển thị ${fmt([..._groups.values()].reduce((n, a) => n + a.length, 0))}`;
  }
  const bar = $('#catSaveBar');
  if (!bar) return;
  const n = state.catalogDirty.size;
  bar.classList.toggle('hidden', n === 0 && !state.catSaving);
  $('#catDirtyCount').textContent = fmt(n);
  const btn = $('#catSave');
  btn.disabled = state.catSaving;
  btn.textContent = state.catSaving ? 'Đang lưu…' : `Lưu thay đổi (${fmt(n)})`;
  $('#catUndo').disabled = state.catSaving;
}

// ---------- Thao tác ----------
function onHostClick(e) {
  const sw = e.target.closest('[data-cat-dat]');
  if (sw) {
    const r = state.catalogIndex.get(sw.closest('tr').dataset.cat);
    if (!r) return;
    markCatDirty(r.ma_bravo, 'dat_hang', !catEffective(r).dat_hang);
    afterRowsChange([r]);
    return;
  }
  const pill = e.target.closest('[data-cat-muc]');
  if (pill) {
    const r = state.catalogIndex.get(pill.closest('tr').dataset.cat);
    if (!r) return;
    const v = pill.dataset.catMuc;
    // Bấm lại mức đang chọn = bỏ mức độ.
    markCatDirty(r.ma_bravo, 'muc_do_sd', catEffective(r).muc_do_sd === v ? '' : v);
    afterRowsChange([r]);
    return;
  }
  if (e.target.closest('[data-cat-grp-chk], [data-cat-grp-muc]')) return;   // xử lý ở 'change'
  const head = e.target.closest('tr[data-cat-grp]');
  if (head) toggleGroup(head.dataset.catGrp);
}

function onHostChange(e) {
  const chk = e.target.closest('[data-cat-grp-chk]');
  if (chk) {
    const items = _groups.get(chk.closest('tr').dataset.catGrp) || [];
    items.forEach(r => markCatDirty(r.ma_bravo, 'dat_hang', chk.checked));
    afterRowsChange(items);
    return;
  }
  const sel = e.target.closest('[data-cat-grp-muc]');
  if (sel && sel.value) {
    const items = _groups.get(sel.closest('tr').dataset.catGrp) || [];
    const v = sel.value === '__clear__' ? '' : sel.value;
    items.forEach(r => markCatDirty(r.ma_bravo, 'muc_do_sd', v));
    sel.value = '';
    afterRowsChange(items);
  }
}

function onScopeClick(e) {
  const b = e.target.closest('[data-cat-scope-kind]');
  if (!b) return;
  const kind = b.dataset.catScopeKind;
  state.catFilter.scope = kind ? { kind, value: b.dataset.catScope } : null;
  state.catOpen.clear();
  renderAll();
}

function toggleGroup(sp) {
  const sel = `tr[data-cat-grp="${CSS.escape(sp)}"]`;
  const tr = $('#catalogHost').querySelector(sel);
  const hadFocus = !!tr && document.activeElement === tr;
  state.catOpen.set(sp, !(tr && !tr.classList.contains('collapsed')));
  renderBody();
  // Bảng vẽ lại -> trả focus bàn phím về đúng dòng cha.
  if (hadFocus) { const again = $('#catalogHost').querySelector(sel); if (again) again.focus(); }
}

function toggleExpandAll() {
  if (!$('#catalogHost') || !_groups.size) return;
  const target = !_allOpen;
  _groups.forEach((_, sp) => state.catOpen.set(sp, target));
  renderBody();
}

async function bulkSelectCatalog(value) {
  if (!$('#catalogHost')) return;
  const all = filteredCatalog();
  if (!all.length) return;
  if (!(await askConfirm({
    title: value ? 'Đặt hết vật tư đang lọc' : 'Bỏ hết vật tư đang lọc',
    message: `${value ? 'Bật' : 'Tắt'} đặt hàng cho ${fmt(all.length)} vật tư đang lọc?`,
  }))) return;
  all.forEach(r => markCatDirty(r.ma_bravo, 'dat_hang', value));
  renderAll();
}

async function undoCatalog() {
  const n = state.catalogDirty.size;
  if (!n) return;
  if (!(await askConfirm({ title: 'Hoàn tác', message: `Bỏ ${fmt(n)} thay đổi chưa lưu?`, danger: true }))) return;
  state.catalogDirty.clear();
  renderAll();
}

async function saveCatalog() {
  if (state.catalogDirty.size === 0 || state.catSaving) return;
  const changes = Array.from(state.catalogDirty.entries()).map(([ma_bravo, v]) => ({ ma_bravo, ...v }));
  state.catSaving = true;
  updateCounters();
  try {
    const res = await rpcOpts({ timeoutMs: 60000 }, 'saveCatalog', changes);
    toast(`Đã lưu ${res.updated} vật tư vào danh mục đặt hàng`);
    changes.forEach(c => {
      const r = state.catalogIndex.get(c.ma_bravo);
      if (r) {
        if (c.dat_hang !== undefined) r.dat_hang = c.dat_hang;
        if (c.muc_do_sd !== undefined) r.muc_do_sd = c.muc_do_sd;
      }
    });
    state.catalogDirty.clear();
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    state.catSaving = false;
    if ($('#catalogHost')) renderAll();
  }
}
