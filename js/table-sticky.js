// ============ ĐÔNG CỨNG CỘT + HEADER NỔI (bảng màn đặt hàng) ============
// 1.5: vẫn giữ cách cuộn theo cả trang (không chuyển .group-body thành khung cuộn dọc riêng),
// nhưng bỏ hẳn kiểu "mỗi tick cuộn gọi getBoundingClientRect cho mọi card":
//   · IntersectionObserver lọc trước các card đang thực sự nằm trong viewport;
//   · toạ độ bảng được ĐO 1 LẦN rồi cache (chỉ đo lại khi resize / mở nhóm / render lại),
//     nên handler cuộn chỉ còn phép tính số học + đổi display/transform, không đọc layout;
//   · scrollLeft cache theo listener của chính khung cuộn ngang.
import { $$ } from './utils.js';

// { card, body, table, container, cloneTable, top, bottom, left, width, sx, visible }
let registry = [];
let observer = null;
let rafId = 0;
let headerOffset = 96;
let metricsDirty = true;
let dragMoved = false;

// Cho phép màn đặt hàng phân biệt "click để sắp xếp" với "kéo ngang thead để cuộn".
export function didDrag() { return dragMoved; }

// Ô header của từng cột lá, theo thứ tự cột. Header 1 hàng: chính hàng đó. Header 2 hàng (màn PM):
// ô hàng trên có rowspan 2 là cột lá; ô nhóm (colspan n) thay bằng n ô kế tiếp của hàng dưới.
export function leafHeaderCells(tbl) {
  const rows = tbl && tbl.tHead ? tbl.tHead.rows : [];
  if (!rows.length) return [];
  if (rows.length === 1) return [...rows[0].cells];
  const sub = [...rows[1].cells];
  const out = [];
  let k = 0;
  for (const c of rows[0].cells) {
    if (c.rowSpan > 1) out.push(c);
    else for (let n = 0; n < c.colSpan; n++) out.push(sub[k++]);
  }
  return out.filter(Boolean);
}

// ============ ĐO & KHOÁ BỀ RỘNG CỘT ============
// Đo bề rộng thực (table-layout auto) rồi ghim bằng <colgroup> + table-layout fixed.
// Nhờ đó header (kể cả clone nổi) và thân bảng luôn khớp cột, không bị co lệch.
// Cột Mã Bravo, Mã NCC, Tên hàng (index 1..3) không bao giờ hẹp hơn bề rộng tự nhiên đo được
// (đủ hiện hết mã / tên), kể cả khi user kéo chỉnh độ rộng cột.
const KEEP_COLS = [1, 2, 3];
const minFor = (tbl, i) => (KEEP_COLS.includes(i) && tbl && tbl.__minCols && tbl.__minCols[i]) || 0;

export function lockColumnWidths(root, opts = {}) {
  const scope = (root && root.querySelectorAll) ? root : document;
  scope.querySelectorAll('.group-body table.dt').forEach(tbl => {
    const leaves = leafHeaderCells(tbl);
    if (!leaves.length) return;
    if (opts.keepFixed && tbl.style.tableLayout === 'fixed') return; // giữ độ rộng user đã kéo
    // Đo khi đang auto (tạm bỏ fixed nếu đã set từ lần trước) để lấy bề rộng tự nhiên
    tbl.style.tableLayout = 'auto';
    tbl.style.width = '';
    const existing = tbl.querySelector('colgroup');
    if (existing) existing.remove();
    // Tạm hiện mọi dòng đang thu gọn (khối bộ/dòng, sản phẩm) để đo theo nội dung đầy đủ.
    // Không làm vậy thì khi các khối mặc định thu gọn, cột chỉ rộng bằng header; mở khối ra
    // cột giãn thêm nhưng header nổi (clone) vẫn giữ bề rộng cũ -> lệch cột.
    tbl.classList.add('measuring');
    const widths = [];
    for (const c of leaves) widths.push(Math.round(c.getBoundingClientRect().width));
    tbl.classList.remove('measuring');
    if (widths.some(w => !w)) return; // bảng ẩn → bỏ qua, sẽ khoá lại khi mở
    const cg = document.createElement('colgroup');
    widths.forEach(w => {
      const col = document.createElement('col');
      col.style.minWidth = w + 'px';
      cg.appendChild(col);
    });
    tbl.insertBefore(cg, tbl.firstChild);
    tbl.style.tableLayout = 'auto';
    tbl.style.width = '';
    tbl.__colWidths = widths; // clone nổi dùng lại
    tbl.__minCols = widths.slice();
  });
  metricsDirty = true;
}

// Tính left offset cho các cột đông cứng theo bề rộng cột đã khoá.
// Ghi vào CSS var trên từng <table> để mọi cell con dùng chung; clone nổi copy lại các var này.
export function applyStickyCols(root) {
  const scope = (root && root.querySelectorAll) ? root : document;
  scope.querySelectorAll('.group-body table.dt').forEach(tbl => {
    const w = tbl.__colWidths;
    let w1, w2, w3;
    if (w && w.length >= 3) {
      [w1, w2, w3] = w;
    } else {
      const lc = leafHeaderCells(tbl);
      if (lc.length < 4) return;
      w1 = lc[0].getBoundingClientRect().width;
      w2 = lc[1].getBoundingClientRect().width;
      w3 = lc[2].getBoundingClientRect().width;
    }
    if (!w1) return; // bảng đang ẩn
    tbl.style.setProperty('--l1', '0px');
    tbl.style.setProperty('--l2', w1 + 'px');
    tbl.style.setProperty('--l3', (w1 + w2) + 'px');
    tbl.style.setProperty('--l4', (w1 + w2 + w3) + 'px');
  });
  // Đồng bộ var sang các clone nổi đang tồn tại
  document.querySelectorAll('.floating-thead-container table.dt').forEach(clone => {
    const card = clone.__srcCard;
    const src = card && card.querySelector('.group-body table.dt');
    if (!src) return;
    ['--l1', '--l2', '--l3', '--l4'].forEach(v => {
      const val = src.style.getPropertyValue(v);
      if (val) clone.style.setProperty(v, val);
    });
  });
}

// Đồng bộ chiều rộng inner của scroll-top-bar với table.scrollWidth
export function syncScrollWidths() {
  $$('.group-card').forEach(card => {
    const body = card.querySelector('[data-scroll-body]');
    const top = card.querySelector('[data-scroll-top]');
    if (!body || !top) return;
    const table = body.querySelector('table');
    const inner = top.querySelector('.scroll-top-inner');
    if (!table || !inner) return;
    inner.style.width = table.scrollWidth + 'px';
  });
}

// ============ HEADER NỔI ============
function applyCloneX(entry, sx) {
  entry.sx = sx;
  entry.container.style.setProperty('--sx', sx + 'px');
  entry.cloneTable.style.transform = 'translateX(' + (-sx) + 'px)';
}

// Ghi bề rộng cột THỰC của bảng gốc sang clone nổi. Bảng gốc là auto layout + width 100%, nên
// cột có thể đổi sau khi dựng clone (đổi cỡ cửa sổ / zoom trình duyệt, mở khối…); clone bề rộng
// cố định thì phải chép lại, nếu không header nổi lệch so với thân bảng.
function syncCloneWidths(e) {
  const leaves = leafHeaderCells(e.table);
  const cg = e.cloneTable.querySelector('colgroup');
  if (!leaves.length || !cg) return;
  const w = [];
  for (const c of leaves) w.push(Math.round(c.getBoundingClientRect().width));
  if (!w.length || w.some(x => !x)) return; // bảng đang ẩn
  const old = e.cloneTable.__colWidths || [];
  if (w.length === old.length && w.every((x, i) => x === old[i])) return;
  for (let i = 0; i < cg.children.length && i < w.length; i++) cg.children[i].style.width = w[i] + 'px';
  e.cloneTable.style.width = w.reduce((a, b) => a + b, 0) + 'px';
  e.cloneTable.__colWidths = w;
  if (e.fInner) e.fInner.style.width = e.table.scrollWidth + 'px';
}

function pageHeaderHeight() {
  const h = document.querySelector('header.sticky') || document.querySelector('header');
  return h ? h.offsetHeight : 96;
}

function measure() {
  const y = window.scrollY;
  // Khung trên có thể cao lên / thấp xuống khi đổi cỡ cửa sổ (bộ lọc xuống dòng) -> đo lại.
  const ho = pageHeaderHeight();
  if (ho !== headerOffset) {
    headerOffset = ho;
    registry.forEach(e => { e.container.style.top = ho + 'px'; });
  }
  registry.forEach(e => {
    syncCloneWidths(e);
    const r = e.body.getBoundingClientRect();
    e.top = r.top + y;
    e.bottom = r.bottom + y;
    e.left = r.left;
    e.width = r.width;
  });
  metricsDirty = false;
}

function update() {
  if (!registry.length) return;
  if (metricsDirty) measure();
  const y = window.scrollY;
  registry.forEach(e => {
    const show = e.visible && (e.top - y) < headerOffset && (e.bottom - y) > headerOffset + 40;
    if (!show) {
      if (e.shown) { e.container.style.display = 'none'; e.shown = false; }
      return;
    }
    if (!e.shown) { e.container.style.display = 'block'; e.shown = true; }
    if (e.appliedLeft !== e.left) { e.container.style.left = e.left + 'px'; e.appliedLeft = e.left; }
    if (e.appliedWidth !== e.width) { e.container.style.width = e.width + 'px'; e.appliedWidth = e.width; }
  });
}

function scheduleUpdate() {
  if (rafId) return;
  rafId = requestAnimationFrame(() => { rafId = 0; update(); });
}

// Đánh dấu cần đo lại (mở/đóng nhóm, render lại thân bảng…) rồi vẽ lại header nổi.
export function invalidateTableMetrics() {
  metricsDirty = true;
  scheduleUpdate();
}

export function destroyOrderTable() {
  document.querySelectorAll('.floating-thead-container').forEach(el => el.remove());
  if (observer) { observer.disconnect(); observer = null; }
  registry = [];
  if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
}

// ============ KÉO CHỈNH ĐỘ RỘNG CỘT ============
let colResizeTarget = null; // { table, colIdx, startX, startWidth, col, cloneCol, entry }

// Chuyển bảng auto → fixed khi user bắt đầu resize (đo bề rộng thực tại thời điểm đó).
function switchToFixed(tbl) {
  if (tbl.style.tableLayout === 'fixed') return;
  const leaves = leafHeaderCells(tbl);
  if (!leaves.length) return;
  const cg = tbl.querySelector('colgroup');
  if (!cg) return;
  const widths = [];
  for (const c of leaves) widths.push(Math.max(Math.round(c.getBoundingClientRect().width), minFor(tbl, widths.length)));
  for (let i = 0; i < cg.children.length && i < widths.length; i++) {
    cg.children[i].style.width = widths[i] + 'px';
    cg.children[i].style.minWidth = '';
  }
  tbl.__colWidths = widths;
  tbl.style.tableLayout = 'fixed';
  tbl.style.width = widths.reduce((a, b) => a + b, 0) + 'px';
}

function applyColWidth(tbl, idx, w) {
  const cg = tbl.querySelector('colgroup');
  if (!cg) return;
  const col = cg.children[idx];
  if (!col) return;
  col.style.width = w + 'px';
  if (tbl.__colWidths) {
    tbl.__colWidths[idx] = w;
    tbl.style.width = tbl.__colWidths.reduce((a, b) => a + b, 0) + 'px';
  }
}

function bindColResizeGlobal() {
  document.addEventListener('mousemove', e => {
    if (!colResizeTarget) return;
    e.preventDefault();
    const dx = e.pageX - colResizeTarget.startX;
    const newW = Math.max(40, minFor(colResizeTarget.table, colResizeTarget.colIdx), colResizeTarget.startWidth + dx);
    applyColWidth(colResizeTarget.table, colResizeTarget.colIdx, newW);
    if (colResizeTarget.cloneTable) applyColWidth(colResizeTarget.cloneTable, colResizeTarget.colIdx, newW);
  });
  document.addEventListener('mouseup', () => {
    if (!colResizeTarget) return;
    const handle = colResizeTarget.handle;
    if (handle) handle.classList.remove('active');
    document.body.style.cursor = '';
    colResizeTarget = null;
    applyStickyCols();
    syncScrollWidths();
    syncFloatingScrollWidths();
    invalidateTableMetrics();
  });
}
bindColResizeGlobal();

function bindColResize(card) {
  const body = card.querySelector('[data-scroll-body]');
  if (!body) return;
  const thead = body.querySelector('thead');
  if (!thead) return;
  thead.addEventListener('mousedown', e => {
    const handle = e.target.closest('.col-resize-handle');
    if (!handle) return;
    e.preventDefault();
    e.stopPropagation();
    const colIdx = parseInt(handle.dataset.colIdx, 10);
    const table = body.querySelector('table');
    if (!table) return;
    switchToFixed(table);
    if (!table.__colWidths) return;
    const entry = registry.find(x => x.body === body);
    handle.classList.add('active');
    document.body.style.cursor = 'col-resize';
    colResizeTarget = {
      table, colIdx,
      startX: e.pageX,
      startWidth: table.__colWidths[colIdx],
      cloneTable: entry ? entry.cloneTable : null,
      handle,
    };
  });
}

function buildFloatingHeaders() {
  headerOffset = pageHeaderHeight();

  observer = new IntersectionObserver(entries => {
    entries.forEach(en => {
      const e = registry.find(x => x.body === en.target);
      if (e) e.visible = en.isIntersecting;
    });
    invalidateTableMetrics();
  });

  $$('.group-card').forEach(card => {
    const body = card.querySelector('[data-scroll-body]');
    if (!body) return;
    const table = body.querySelector('table');
    const thead = table && table.querySelector('thead');
    if (!table || !thead) return;

    const container = document.createElement('div');
    container.className = 'floating-thead-container';
    container.style.cssText = `position: fixed; top: ${headerOffset}px; overflow: hidden; z-index: 15; display: none; pointer-events: none;`;
    container.setAttribute('aria-hidden', 'true');

    const cloneTable = document.createElement('table');
    cloneTable.className = 'dt';
    cloneTable.__srcCard = card;
    ['--l1', '--l2', '--l3', '--l4'].forEach(v => {
      const val = table.style.getPropertyValue(v);
      if (val) cloneTable.style.setProperty(v, val);
    });
    // Clone header phải khớp chính xác bề rộng cột thực tế của bảng gốc (auto layout).
    const leaves = leafHeaderCells(table);
    if (leaves.length) {
      const cg = document.createElement('colgroup');
      const actualW = [];
      for (const c of leaves) actualW.push(Math.round(c.getBoundingClientRect().width));
      actualW.forEach(w => { const col = document.createElement('col'); col.style.width = w + 'px'; cg.appendChild(col); });
      cloneTable.appendChild(cg);
      cloneTable.style.tableLayout = 'fixed';
      cloneTable.style.width = actualW.reduce((a, b) => a + b, 0) + 'px';
      cloneTable.__colWidths = actualW;
    }
    cloneTable.appendChild(thead.cloneNode(true));
    container.appendChild(cloneTable);

    // Floating scrollbar dính dưới header nổi
    const fScroll = document.createElement('div');
    fScroll.className = 'floating-scrollbar';
    const fInner = document.createElement('div');
    fInner.className = 'floating-scrollbar-inner';
    fInner.style.width = (table.scrollWidth || 0) + 'px';
    fScroll.appendChild(fInner);
    container.appendChild(fScroll);

    document.body.appendChild(container);

    // Sync floating scrollbar ↔ body scroll
    let fSyncing = false;
    fScroll.addEventListener('scroll', () => {
      if (fSyncing) return; fSyncing = true;
      body.scrollLeft = fScroll.scrollLeft;
      const topBar = card.querySelector('[data-scroll-top]');
      if (topBar) topBar.scrollLeft = fScroll.scrollLeft;
      requestAnimationFrame(() => { fSyncing = false; });
    });

    const entry = { card, body, table, container, cloneTable, fScroll, fInner, visible: true, shown: false, sx: 0, top: 0, bottom: 0, left: 0, width: 0 };
    registry.push(entry);
    observer.observe(body);
    applyCloneX(entry, body.scrollLeft);
  });

  metricsDirty = true;
  update();
}

// ============ CUỘN NGANG ĐỒNG BỘ + KÉO THEAD ============
// Listener cấp document chỉ gắn 1 lần cho cả vòng đời trang (trước đây mỗi lần render bảng
// lại gắn thêm 1 cặp mousemove/mouseup mới → tích tụ dần).
let dragTarget = null;   // { body, thead, startX, startScrollLeft }

function bindGlobalDragHandlers() {
  document.addEventListener('mousemove', e => {
    if (!dragTarget) return;
    e.preventDefault();
    const dx = e.pageX - dragTarget.startX;
    if (Math.abs(dx) > 3) dragMoved = true;
    dragTarget.body.scrollLeft = dragTarget.startScrollLeft - dx;
  });
  document.addEventListener('mouseup', () => {
    if (!dragTarget) return;
    dragTarget.thead.classList.remove('grabbing');
    dragTarget = null;
  });
  window.addEventListener('scroll', scheduleUpdate, { passive: true });
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      lockColumnWidths(null, { keepFixed: true });   // đo lại theo bề rộng khung mới
      syncScrollWidths();
      applyStickyCols();
      invalidateTableMetrics();                      // measure() chép bề rộng mới sang header nổi
    }, 150);
  }, { passive: true });
}
bindGlobalDragHandlers();

function bindCardScroll(card) {
  // setupOrderTable() còn được gọi lại khi mở nhóm (card cũ vẫn nguyên) → chống bind chồng.
  if (card.__scrollBound) return;
  const body = card.querySelector('[data-scroll-body]');
  const top = card.querySelector('[data-scroll-top]');
  if (!body || !top) return;
  card.__scrollBound = true;

  // 2-way sync scrollLeft (top bar ↔ body)
  let syncing = false;
  top.addEventListener('scroll', () => {
    if (syncing) return; syncing = true;
    body.scrollLeft = top.scrollLeft;
    requestAnimationFrame(() => { syncing = false; });
  });
  body.addEventListener('scroll', () => {
    if (!syncing) {
      syncing = true;
      top.scrollLeft = body.scrollLeft;
      requestAnimationFrame(() => { syncing = false; });
    }
    const e = registry.find(x => x.body === body);
    if (e) {
      applyCloneX(e, body.scrollLeft);
      if (e.fScroll) e.fScroll.scrollLeft = body.scrollLeft;
    }
  });

  // Kéo ngang trên thead để cuộn bảng
  const thead = body.querySelector('thead');
  if (!thead) return;
  thead.addEventListener('mousedown', e => {
    if (e.target.closest('input, button, a, select, .col-resize-handle')) return;
    dragMoved = false;
    dragTarget = { body, thead, startX: e.pageX, startScrollLeft: body.scrollLeft };
    thead.classList.add('grabbing');
    e.preventDefault();
  });
}

function syncFloatingScrollWidths() {
  registry.forEach(e => {
    if (e.fInner && e.table) e.fInner.style.width = e.table.scrollWidth + 'px';
  });
}

// Gọi sau mỗi lần render lại thân bảng đặt hàng.
export function setupOrderTable() {
  destroyOrderTable();
  $$('.group-card').forEach(card => {
    bindCardScroll(card);
    bindColResize(card);
  });
  lockColumnWidths();
  syncScrollWidths();
  applyStickyCols();
  buildFloatingHeaders();
}
