// ============ MÀN ĐẶT HÀNG (Chi tiết) ============
import { $, $$, esc, fmt, dash0, fmtVND, debounce, viCmp, splitGroups, loaiHangLabel, loaiHangOfSession, LOAI_HANG_DEFAULT } from '../utils.js';
import { DRAFT_KEY } from '../config.js';
import { rpc } from '../api.js';
import { state, canCreateSession, canApprove, userMiens, isCcdcView } from '../state.js';
import { toast } from '../toast.js';
import { askConfirm, trapModal } from '../modal.js';
import { loadSessions } from '../session.js';
import { renderView } from '../router.js';
import { syncLoaiSeg } from '../loai-hang.js';
import { setupOrderTable, lockColumnWidths, applyStickyCols, syncScrollWidths, invalidateTableMetrics, didDrag } from '../table-sticky.js';
import { exportToExcel } from '../export-excel.js';
import { normKey, bosOf, useBoView, splitByBo, splitByDong, skipSharedWrap, SHARED_LABEL, SHARED_DONG_LABEL, SHARED_IN_DONG_LABEL, OTHER_LABEL } from '../bo-order.js';

// ============ ĐỊNH NGHĨA CỘT (nguồn duy nhất cho thead + dòng con + dòng tổng phân loại) ============
// Gộp 1 chỗ để header, ô dữ liệu và khoá sắp xếp (3.7) không bao giờ lệch nhau.
const NUM = 'num', TXT = 'text';

const QTY_LABELS = { sl_dat: 'SL yêu cầu', sl_duyet: 'SL PM duyệt', sl_dat_hang: 'SL đặt hàng' };

const qtyCell = (r, field, colorCls, ctx) => {
  const currentValue = r[field];
  const display = currentValue == null ? '—' : fmt(currentValue);
  const canEdit = ctx.editFields && ctx.editFields.has(field);
  if (canEdit && r.editable !== false) {
    // Điền sẵn gợi ý CHỈ cho cột chính của bước có bật prefill (AM xác nhận / PM / Manager).
    // Chế độ sửa-ô-đã-chỉnh (admin, AM cập nhật khi SUBMITTED): giữ nguyên giá trị đã lưu.
    const prefill = field === ctx.primaryField && ctx.prefill;
    const def = prefill ? qtyDefault(r, field) : 0;
    const saved = currentValue != null ? Number(currentValue) : null;
    const change = state.changes.get(r.ma_bravo);
    const shown = (change && change[field] !== undefined) ? Number(change[field] || 0)
                : (saved != null ? saved : (prefill ? def : ''));
    const baseline = prefill ? def : (saved != null ? saved : 0);
    const adjusted = shown !== '' && Number(shown || 0) !== baseline;
    return `<td class="c"><input type="number" class="qty-input ${adjusted ? 'dirty' : ''}" min="0" value="${shown === '' ? '' : (shown || '')}"
      data-field="${field}" data-id="${esc(r.ma_bravo)}" data-default="${def}" data-prefill="${prefill ? 1 : 0}" aria-label="${esc(QTY_LABELS[field] || 'Số lượng')} — ${esc(r.ma_bravo)}"/></td>`;
  }
  const lockTitle = (canEdit && r.editable === false) ? ' title="Ngoài scope của bạn"' : '';
  return `<td class="c num font-medium ${currentValue != null ? colorCls : 'text-slate-300'}"${lockTitle}>${display}</td>`;
};

const noteCell = (r, field, ctx) => {
  const isEdit = ctx.editNoteFields && ctx.editNoteFields.has(field) && r.editable !== false;
  if (isEdit) {
    const ch = state.changes.get(r.ma_bravo);
    const val = (ch && ch[field] !== undefined) ? ch[field] : (r[field] || '');
    return `<td class="note-cell"><textarea class="note-input note-textarea" rows="1" placeholder="—" data-field="${field}" data-id="${esc(r.ma_bravo)}" aria-label="Ghi chú — ${esc(r.ma_bravo)}">${esc(val)}</textarea></td>`;
  }
  const val = r[field] || '';
  return `<td class="note-cell text-[11.5px] text-slate-500 italic">${esc(val || '—')}</td>`;
};

// MoI = Tổng tồn (DA + ký gửi; đợt CCDC/Thiết bị cộng kho CCDC + KG CCDC) / TB tháng TH, làm tròn XUỐNG. Không có mức dùng (TB tháng TH = 0)
// thì không tính được -> null (hiển thị '—'), tránh chia cho 0.
const moiOf = (x) => {
  const th = Number(x.tb_th || 0);
  if (th <= 0) return null;
  return Math.floor(Number(x.tong_ton || 0) / th);
};

// Hệ số tồn kho tiêu chuẩn = Số tháng đặt + Safety stock (số tháng của nhóm sản phẩm).
const stdMonthsOf = (x) => {
  const n = Number(x.so_thang_dat || 0);
  return n > 0 ? n + Number(x.safety_stock || 0) : null;
};

// Ô MoI: số nguyên + "tháng", so với hệ số tồn kho tiêu chuẩn (std = null -> không so):
// lớn hơn = thừa hàng -> tô cam; nhỏ hơn = thiếu hàng -> tô đỏ; bằng -> không tô.
const moiCell = (moi, std) => {
  if (moi == null) return `<td class="c num text-slate-300">—</td>`;
  const over = std != null && moi > std;
  const under = std != null && moi < std;
  const cls = over ? 'bg-warning-100 text-warning-800 font-semibold'
    : under ? 'bg-danger-100 text-danger-800 font-semibold' : 'text-slate-600';
  const t = over ? ` title="Thừa hàng: MoI lớn hơn hệ số tồn kho tiêu chuẩn (${std} tháng)"`
    : under ? ` title="Thiếu hàng: MoI nhỏ hơn hệ số tồn kho tiêu chuẩn (${std} tháng)"` : '';
  return `<td class="c num text-[11px] ${cls}"${t}>${moi} tháng</td>`;
};

// Cột số căn giữa để thẳng với tiêu đề cột (tiêu đề luôn căn giữa).
const numCol = (key, label, width, opts = {}) => ({
  key, label, sort: NUM, cls: opts.cls || 'c', width,
  aggKey: opts.aggKey || key,
  cell: r => `<td class="${opts.cls || 'c'} num ${opts.cellCls || 'text-slate-600'}">${dash0(r[key])}</td>`,
  agg: a => `<td class="${opts.cls || 'c'} num ${opts.aggCls || ''}">${dash0(a[opts.aggKey || key])}</td>`,
  ...opts.override,
});

const BASE_COLUMNS = [
  {
    // Dòng tổng sản phẩm: mũi tên thu / mở nằm ở ô Mã Bravo (đã bỏ cột số thứ tự).
    key: 'ma_bravo', label: 'Mã Bravo', width: 130, sort: TXT,
    cell: r => `<td class="font-mono text-[11px] text-slate-700 nowrap">${esc(r.ma_bravo)}</td>`,
    agg: () => `<td class="c"><svg class="chev" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></td>`,
  },
  {
    key: 'code_ncc', label: 'Mã NCC', width: 100, sort: TXT,
    cell: r => `<td class="font-mono text-[11px] text-slate-500 nowrap">${esc(r.code_ncc || '—')}</td>`,
    agg: () => `<td class="text-slate-400">—</td>`,
  },
  {
    key: 'ten_hang', label: 'Tên hàng', minWidth: 240, sort: TXT,
    cell: r => `<td class="font-medium text-slate-800 leading-snug">${esc(r.ten_hang || '')}</td>`,
    agg: (a, ctx) => `<td class="text-slate-900"><strong>${esc(ctx.pl)}</strong> <span class="text-[11px] text-slate-500 font-normal">(${ctx.count} SKU)</span>${ctx.boTag || ''}</td>`,
  },
  {
    key: 'muc_do_sd', label: 'Mức độ', cls: 'c', width: 62, sort: TXT,
    cell: r => {
      const pillCls = r.muc_do_sd === 'Hay sử dụng' ? 'pill-hot' : r.muc_do_sd === 'Ít sử dụng' ? 'pill-mid' : 'pill-low';
      const pillText = r.muc_do_sd === 'Hay sử dụng' ? 'Hay' : r.muc_do_sd === 'Ít sử dụng' ? 'Ít' : 'Hiếm';
      return `<td class="c"><span class="pill ${pillCls}">${pillText}</span></td>`;
    },
    agg: () => `<td></td>`,
  },
  numCol('ton_kho', 'Kho DA', 80),
  numCol('hang_ktv_bv', 'Ký gửi', 90),
  numCol('hang_vet_thau', 'Kho GU', 80),
  numCol('hang_di_duong', 'Đi đường', 90),
  numCol('tong_ton', 'Tổng tồn', 80, { cellCls: 'font-semibold text-slate-800', aggCls: 'text-slate-900', override: { title: 'Tổng tồn = Kho DA + Ký gửi' } }),
  {
    key: 'ty_le_sd_pct', label: '% SD', cls: 'c', width: 80, sort: NUM,
    title: '% sử dụng = SL TH mã bravo ÷ SL TH sản phẩm × 100 (cùng cửa sổ TH)',
    cell: r => `<td class="c num text-slate-700">${r.ty_le_sd_pct ? `${Math.round(r.ty_le_sd_pct)}%<div class="mini-bar"><i style="width:${Math.min(100, r.ty_le_sd_pct * 5)}%"></i></div>` : '—'}</td>`,
    agg: () => `<td class="c num text-slate-400">—</td>`,
  },
  numCol('sl_th_fy24', 'SL TH FY24', 90, { override: { title: 'SL thực hiện FY24 (T04/2024 – T03/2025)' } }),
  numCol('sl_th_fy25', 'SL TH FY25', 90, { override: { title: 'SL thực hiện FY25 (T04/2025 – T03/2026)' } }),
  numCol('sl_th_fy26_ytd', 'SL TH FY26', 95, { override: { title: 'SL thực hiện FY26 YTD (từ T04/2026)' } }),
  // TB tháng TH = TB SL thực hiện, chỉ chia cho SỐ THÁNG CÓ PHÁT SINH (gộp CKNT + YTD cũ).
  numCol('tb_th', 'TB tháng TH', 95, { override: { title: 'TB tháng thực hiện = tổng SL TH ÷ số tháng có phát sinh (gộp CKNT + YTD)' } }),
  {
    // TB KH là số ở mức sản phẩm (phân loại) — dòng SKU không có giá trị riêng nên không sắp xếp được.
    key: 'tb_kh_3_thang', label: 'TB tháng KH', cls: 'c', width: 95, sort: null,
    title: 'TB tháng kế hoạch = trung bình SL kế hoạch 3 tháng gần nhất (ở mức sản phẩm)',
    cell: () => `<td class="c num text-slate-300">—</td>`,
    agg: a => `<td class="c num">${dash0(a.tb_kh_3_thang)}</td>`,
  },
  {
    // MoI (Month of Inventory) = Tổng tồn / TB tháng TH — tồn hiện có đủ dùng mấy tháng.
    // So với hệ số tồn kho tiêu chuẩn (Số tháng đặt + Safety stock): lớn hơn = thừa (cam), nhỏ hơn = thiếu (đỏ).
    key: 'moi', label: 'MoI', cls: 'c', width: 80, sort: NUM,
    title: 'Month of Inventory = Tổng tồn (Kho DA + Ký gửi) ÷ TB tháng TH — tồn hiện có đủ dùng bao nhiêu tháng (làm tròn xuống). So với hệ số tồn kho tiêu chuẩn = Số tháng đặt + Safety stock: cam = lớn hơn (thừa hàng), đỏ = nhỏ hơn (thiếu hàng).',
    cell: r => moiCell(moiOf(r), stdMonthsOf(r)),
    agg: a => moiCell(moiOf(a), null),   // dòng tổng: có thể gộp nhiều nhóm -> chỉ hiện số
  },
  {
    key: 'goi_y_dat', label: 'Gợi ý', cls: 'c', width: 60, sort: NUM,
    title: 'Gợi ý đặt = max(0, (k1·TB tháng TH + k2·TB tháng KH) × (Số tháng đặt + Safety stock) − Tổng tồn)',
    cell: r => `<td class="c num"><span class="font-bold text-primary-700">${dash0(r.goi_y_dat)}</span></td>`,
    agg: a => `<td class="c num text-primary-700">${dash0(a.goi_y_dat)}</td>`,
  },
];

// Các cột chỉ hiện khi đang xem 1 đợt (chế độ "bảng thông tin" thì ẩn).
const SESSION_COLUMNS = [
  {
    key: 'sl_dat', label: 'SL yêu cầu', cls: 'c', width: 80, sort: NUM, qty: true,
    cell: (r, ctx) => qtyCell(r, 'sl_dat', 'text-warning-700', ctx),
    agg: (a, ctx) => `<td class="c num text-warning-700" data-pl-sum="sl_dat:${ctx.plId}">${fmt(a.sl_dat)}</td>`,
  },
  {
    key: 'sl_duyet', label: 'SL PM duyệt', cls: 'c', width: 80, sort: NUM, qty: true,
    cell: (r, ctx) => qtyCell(r, 'sl_duyet', 'text-primary-700', ctx),
    agg: (a, ctx) => `<td class="c num text-primary-700" data-pl-sum="sl_duyet:${ctx.plId}">${a.sl_duyet > 0 ? fmt(a.sl_duyet) : '—'}</td>`,
  },
  {
    key: 'sl_dat_hang', label: 'SL đặt hàng', cls: 'c', width: 80, sort: NUM, qty: true,
    cell: (r, ctx) => qtyCell(r, 'sl_dat_hang', 'text-primary-800 font-bold', ctx),
    agg: (a, ctx) => `<td class="c num text-primary-800 font-bold" data-pl-sum="sl_dat_hang:${ctx.plId}">${a.sl_dat_hang > 0 ? fmt(a.sl_dat_hang) : '—'}</td>`,
  },
  {
    key: 'de_nghi_mua_hang', label: 'DM', cls: 'c', width: 120, sort: null, title: 'Đề nghị mua hàng',
    cell: () => `<td class="c text-[11.5px] text-slate-600">${(state.currentSession && state.currentSession.de_nghi_mua_hang) ? esc(state.currentSession.de_nghi_mua_hang) : '—'}</td>`,
    agg: () => `<td class="c text-slate-300">—</td>`,
  },
  {
    key: 'po', label: 'PO', cls: 'c', width: 120, sort: null, title: 'Số PO',
    cell: () => `<td class="c text-[11.5px] text-slate-600">${(state.currentSession && state.currentSession.po) ? esc(state.currentSession.po) : '—'}</td>`,
    agg: () => `<td class="c text-slate-300">—</td>`,
  },
  {
    key: 'ghi_chu_dat', label: 'Ghi chú yêu cầu', minWidth: 120, sort: null,
    cell: (r, ctx) => noteCell(r, 'ghi_chu_dat', ctx),
    agg: () => `<td></td>`,
  },
  {
    key: 'ghi_chu_duyet', label: 'Ghi chú PM duyệt', minWidth: 120, sort: null,
    cell: (r, ctx) => noteCell(r, 'ghi_chu_duyet', ctx),
    agg: () => `<td></td>`,
  },
  {
    key: 'ghi_chu_dat_hang', label: 'Ghi chú đặt hàng', minWidth: 120, sort: null,
    cell: (r, ctx) => noteCell(r, 'ghi_chu_dat_hang', ctx),
    agg: () => `<td></td>`,
  },
];

// Đợt CCDC/Thiết bị: chèn cột Kho CCDC + KG CCDC sau Ký gửi, sửa tooltip của các cột dùng Tổng tồn.
const CCDC_STOCK_TEXT = 'Kho DA + Ký gửi + Kho CCDC + KG CCDC';
const CCDC_COLUMNS = BASE_COLUMNS.flatMap(c => {
  if (c.key === 'hang_ktv_bv') return [c, numCol('kho_ccdc', 'Kho CCDC', 80), numCol('kg_ccdc', 'KG CCDC', 80)];
  if (c.key === 'tong_ton' || c.key === 'moi') return [{ ...c, title: c.title.replace('Kho DA + Ký gửi', CCDC_STOCK_TEXT) }];
  return [c];
});
const baseColumns = () => (isCcdcView() ? CCDC_COLUMNS : BASE_COLUMNS);

function columns() {
  if (!state.currentSession) return baseColumns();
  return regionMode() ? regionColumns() : baseColumns().concat(SESSION_COLUMNS);
}

// ============ MÀN PM DUYỆT: TÁCH CỘT MIỀN BẮC / MIỀN NAM ============
// Đợt chỉ thuộc 1 miền (ô nhập SL theo miền đợt). PM xem đợt thì server kèm số của miền còn lại
// (r.other) để so 2 miền: các cột tồn / tiêu thụ / Gợi ý tách 2 cột con Bắc - Nam, cột con của
// miền đợt tô nổi bật, miền kia chỉ tham khảo. Mức độ không tách (danh mục chỉ có 1 giá trị).
// Nhóm "Thông tin thêm" (FY — số của miền đợt —, DM, PO,
// Gợi ý 2 miền) mặc định ẩn, gom thành 1 nút trên header ngay trước SL yêu cầu; bấm để hiện / ẩn
// (nhớ trong localStorage).
const SPLIT_KEYS = new Set(['ton_kho', 'hang_ktv_bv', 'kho_ccdc', 'kg_ccdc', 'hang_vet_thau', 'hang_di_duong', 'tong_ton', 'ty_le_sd_pct', 'tb_th', 'tb_kh_3_thang', 'moi']);
// Thứ tự trong nhóm ẩn; Gợi ý (tách 2 miền) đứng cuối, sát SL yêu cầu để dễ so.
const HIDE_ORDER = ['sl_th_fy24', 'sl_th_fy25', 'sl_th_fy26_ytd', 'de_nghi_mua_hang', 'po'];
const HIDE_KEYS = new Set([...HIDE_ORDER, 'goi_y_dat']);
const HIDE_GROUP = 'Thông tin thêm';
const KH_SHOW_KEY = 'order_show_kh';
const MIENS = ['MB', 'MN'];
const MIEN_LABEL = { MB: 'Miền Bắc', MN: 'Miền Nam' };

export const regionMode = () => !!(state.currentSession && state.otherMien && state.user && state.user.role === 'PM');

// Số của 1 miền cho 1 dòng (hoặc dòng tổng): miền đợt = chính dòng, miền kia = r.other.
export function regRow(x, m) {
  return m === state.currentSession.mien ? x : { ...x, ...(x.other || {}) };
}

// Đánh dấu ô của miền đợt (tô nền nhạt) mà không phải sửa từng hàm cell của cột gốc.
const markCur = (html, cur) => (cur ? html.replace('<td', '<td data-cur="1"') : html);

// 1 cột gốc -> 2 cột con Miền Bắc / Miền Nam (cột của miền đợt có class reg-cur).
function splitByMien(c, labelHtml) {
  const sess = state.currentSession.mien;
  return MIENS.map(m => {
    const cur = m === sess;
    return {
      ...c, key: `${c.key}@${m}`, label: MIEN_LABEL[m], group: c.label, width: 80,
      thHtml: labelHtml ? labelHtml(m) : undefined,
      cls: (c.cls || '') + (cur ? ' reg-cur' : ''),
      title: `${c.label} — ${MIEN_LABEL[m]}${cur ? ' (miền của đợt)' : ' (tham khảo)'}`,
      cell: (r, ctx) => markCur(c.cell(regRow(r, m), ctx), cur),
      agg: (a, ctx) => markCur(c.agg(regRow(a, m), ctx), cur),
    };
  });
}

function regionColumns() {
  const all = baseColumns().concat(SESSION_COLUMNS);
  const byKey = k => all.find(c => c.key === k);
  const hidden = [
    // DM / PO: ô thường chỉ có "—" nên auto layout ép rất hẹp -> giữ tối thiểu 90px cho dễ đọc.
    ...HIDE_ORDER.map(byKey).map(c => (c.key === 'de_nghi_mua_hang' || c.key === 'po' ? { ...c, width: undefined, minWidth: 90 } : c)),
    ...splitByMien(byKey('goi_y_dat'), m => `Gợi ý<br>${MIEN_LABEL[m]}`),
  ].map(c => ({
    ...c, group: HIDE_GROUP,
    groupHtml: `<button type="button" class="kh-toggle on" data-kh-toggle aria-expanded="true" title="Ẩn nhóm cột">${HIDE_GROUP} · Ẩn</button>`,
  }));
  const names = hidden.map(c => c.key.includes('@') ? `Gợi ý ${c.label}` : c.label).join(', ');
  const toggleCol = {
    key: '__kh', label: '', cls: 'c', width: 80, sort: null, toggle: true,
    thHtml: `<button type="button" class="kh-toggle" data-kh-toggle aria-expanded="false" title="${esc('Hiện ' + hidden.length + ' cột: ' + names)}">${HIDE_GROUP}<br><span class="kh-toggle-sub">${hidden.length} cột ▸</span></button>`,
    cell: () => '<td class="kh-gap"></td>',
    agg: () => '<td class="kh-gap"></td>',
  };
  const out = [];
  for (const c of all) {
    if (HIDE_KEYS.has(c.key)) continue;
    if (c.key === 'sl_dat') out.push(...(state.showKh ? hidden : [toggleCol]));
    if (SPLIT_KEYS.has(c.key)) out.push(...splitByMien(c));
    else out.push(c);
  }
  return out;
}

function loadShowKh() {
  try { state.showKh = localStorage.getItem(KH_SHOW_KEY) === '1'; } catch (_) { /* private mode */ }
}

// Đổi số cột phải dựng lại bảng; giữ nguyên nhóm đang mở, khối / sản phẩm đang mở-thu và vị trí
// cuộn để bấm nút không làm mất chỗ đang xem (id khối / sản phẩm ổn định giữa các lần render).
function toggleKh() {
  state.showKh = !state.showKh;
  try { localStorage.setItem(KH_SHOW_KEY, state.showKh ? '1' : '0'); } catch (_) { /* private mode */ }
  const host = $('#orderTableHost');
  const open = $$('.group-card', host).filter(c => {
    const b = c.querySelector('[data-scroll-body]');
    return b && !b.classList.contains('hidden');
  }).map(c => ({ grp: c.dataset.grp, sx: c.querySelector('[data-scroll-body]').scrollLeft }));
  const openSecs = new Set($$('tr.sec-row:not(.collapsed)', host).map(r => r.dataset.secToggle));
  const closedPls = new Set($$('tr.pl-parent.collapsed', host).map(r => r.dataset.plToggle));
  const y = window.scrollY;

  renderOrderBody();

  const cardOf = grp => $$('.group-card', host).find(c => c.dataset.grp === grp);
  for (const { grp } of open) {
    const card = cardOf(grp);
    if (!card) continue;
    // Mở nhóm trước (lần mở đầu dựng tbody lười), rồi mở lại các khối / thu lại các sản phẩm.
    if (card.querySelector('[data-scroll-body]').classList.contains('hidden')) card.querySelector('[data-toggle]').click();
    const tbody = card.querySelector('tbody');
    $$('tr.sec-row.collapsed', tbody).forEach(r => { if (openSecs.has(r.dataset.secToggle)) toggleSection(r); });
    $$('tr.pl-parent', tbody).forEach(r => {
      if (!closedPls.has(r.dataset.plToggle)) return;
      r.classList.add('collapsed');
      $$(`.pl-child-${r.dataset.plToggle}`, tbody).forEach(c => c.classList.add('hidden'));
    });
  }
  window.scrollTo(0, y);
  for (const { grp, sx } of open) {
    const card = cardOf(grp);
    const body = card && card.querySelector('[data-scroll-body]');
    if (body) { body.scrollLeft = sx; body.dispatchEvent(new Event('scroll')); }
  }
  invalidateTableMetrics();
}

// ============ KHỞI TẠO MÀN HÌNH ============
let _filterBound = false;

function bindFilterBarOnce() {
  if (_filterBound) return;
  _filterBound = true;
  // Nút "Chỉ số KH" trên header nổi (clone nằm ngoài #orderTableHost).
  document.addEventListener('click', e => {
    if (e.target.closest('.floating-thead-container [data-kh-toggle]')) toggleKh();
  });
  $('#btnNewSession').addEventListener('click', openCreateSessionModal);
  const btnExport = $('#btnExport');
  if (btnExport) btnExport.onclick = () => exportToExcel();
  $('#fCsh').addEventListener('change', e => { state.filters.csh = e.target.value; renderOrderBody(); updateOrderStats(); });
  $('#fBU').addEventListener('change', e => { state.filters.bu = e.target.value; populateGrpAndPLOptions(); refreshOrderView(); });
  initDropdown('fGrpWrap', 'fGrpBtn', 'fGrpMenu');
  initDropdown('fPLWrap', 'fPLBtn', 'fPLMenu');
  initDropdown('fBoWrap', 'fBoBtn', 'fBoMenu');
  $$('#viewSeg .view-btn').forEach(b => b.addEventListener('click', () => {
    if (state.viewMode === b.dataset.view) return;
    state.viewMode = b.dataset.view;
    try { localStorage.setItem(VIEW_KEY, state.viewMode); } catch (_) { /* private mode */ }
    syncViewButtons();
    renderOrderBody();
  }));
  $$('#fOnlyQty .view-btn').forEach(b => b.addEventListener('click', () => {
    const on = b.dataset.only === '1';
    if (state.filters.onlyWithQty === on) return;
    state.filters.onlyWithQty = on;
    syncOnlyQtyButton();
    renderOrderBody();
    updateOrderStats();
  }));
  $('#fSearch').addEventListener('input', debounce(e => { state.filters.search = e.target.value.toLowerCase(); renderOrderBody(); updateOrderStats(); }, 250));

  // Dropdown miền: AM chỉ thấy miền mình phụ trách (không có "Tất cả"); vai trò khác mặc định "Tất cả".
  const selMien = $('#fMien');
  const isAMRole = state.user.role === 'AM';
  [...selMien.options].forEach(o => {
    const ok = o.value === 'ALL' ? !isAMRole : (!isAMRole || userMiens().includes(o.value));
    if (!ok) o.remove();
  });
  selMien.addEventListener('change', async () => {
    const m = selMien.value;
    if (m === state.mien) return;
    if (state.changes.size > 0 && !(await askConfirm({ title: 'Chuyển miền', message: 'Có thay đổi chưa lưu. Chuyển miền sẽ mất. Tiếp tục?', danger: true }))) {
      selMien.value = state.mien;
      return;
    }
    state.mien = m;
    state.changes.clear();
    state.pinnedSessionId = null;
    await loadSessions();
    await loadOrderData();
  });
}

// ============ BỘ LỌC CHUNG PHÂN LOẠI (js/loai-hang.js) ============
// Mỗi đợt chỉ có 1 loại hàng -> đổi loại (ở bất kỳ tab nào) là thoát đợt đang mở, giống đổi miền.
export async function leaveSessionForLoai() {
  if (state.changes.size > 0 && !(await askConfirm({ title: 'Chuyển phân loại', message: 'Có thay đổi chưa lưu. Chuyển phân loại sẽ thoát đợt và mất thay đổi. Tiếp tục?', danger: true }))) return false;
  state.changes.clear();
  state.pinnedSessionId = null;
  return true;
}

// ============ CHẾ ĐỘ XEM: THEO BỘ / A→Z ============
const VIEW_KEY = 'order_view_mode';

function loadViewMode() {
  let v = null;
  try { v = localStorage.getItem(VIEW_KEY); } catch (_) { /* private mode */ }
  state.viewMode = v === 'abc' ? 'abc' : 'bo';
}

function syncViewButtons() {
  const seg = $('#viewSeg');
  if (!seg) return;
  seg.classList.toggle('hidden', !state.boMap);
  $$('.view-btn', seg).forEach(b => {
    const on = b.dataset.view === state.viewMode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

function syncMienSelect() {
  const sel = $('#fMien');
  if (sel) sel.value = state.mien;
}

export async function initOrderView() {
  loadViewMode();
  loadShowKh();
  bindOrderInputs();
  bindPLToggles();
  bindSortHeaders();

  bindFilterBarOnce();
  syncMienSelect();

  await loadOrderData();
}

let _loadSeq = 0;
export async function loadOrderData(pinSessionId) {
  const seq = ++_loadSeq;
  const host = $('#orderTableHost');
  host.innerHTML = tableSkeleton();
  $('#orderStats').innerHTML = '';
  const bannerHost = $('#sessionBanner');
  if (bannerHost) bannerHost.innerHTML = '';
  try {
    const sid = pinSessionId || state.pinnedSessionId || null;
    const data = await rpc('loadOrderScreen', sid, state.mien, state.loaiHang);
    if (seq !== _loadSeq) return;   // đã đổi Phân loại / miền trong lúc tải
    if (!data || typeof data !== 'object') {
      throw new Error('Server trả về dữ liệu rỗng (' + (data === null ? 'null' : typeof data) + '). Xem log Supabase Edge Function order-api.');
    }
    state.rows = Array.isArray(data.rows) ? data.rows : [];
    state.rowIndex = new Map(state.rows.map(r => [r.ma_bravo, r]));
    state.boMap = data.bo_map && typeof data.bo_map === 'object' ? data.bo_map : null;
    state.boDong = data.bo_dong && typeof data.bo_dong === 'object' ? data.bo_dong : null;
    syncViewButtons();
    state.readOnly = !!data.readOnly;
    state.currentSession = data.session || null;
    // Mở đợt (từ Quản lý, email, vừa tạo) -> thẻ Phân loại theo loại của đợt.
    if (data.session) { state.loaiHang = loaiHangOfSession(data.session); syncLoaiSeg(); }
    state.otherMien = data.session && data.other_mien ? data.other_mien : null;
    // Giữ đúng đợt đang xem cho các lần tải lại sau (đến khi đổi miền).
    state.pinnedSessionId = data.session ? data.session.session_id : null;
    state.currentAction = data.action || null;
    // Các cột số lượng được sửa trực tiếp (admin: cả 3; AM/PM/Manager: 1 cột của bước).
    // Fallback về cột của action cho tương thích payload cũ chưa có editFields.
    state.editFields = Array.isArray(data.editFields) && data.editFields.length
      ? data.editFields
      : (state.currentAction && state.currentAction.editField
          ? [{ field: state.currentAction.editField, noteField: state.currentAction.editNoteField }]
          : []);
    state.stockAsof = data.stock_asof || '';
    // Mặc định thu gọn "chỉ mã có số lượng" theo bước (trừ lúc AM nhập ở DRAFT thì hiện đủ).
    state.filters.onlyWithQty = defaultOnlyWithQty();
    syncOnlyQtyButton();
    await tryRestoreDraft();
    populateGrpAndPLOptions();
    renderSessionBanner();
    renderOrderBody();
    updateOrderStats();
    updateDraftIndicator();
  } catch (e) {
    if (seq !== _loadSeq) return;
    console.error('[loadOrderData] error:', e);
    host.innerHTML = errorBox('Lỗi tải dữ liệu: ' + e.message, 'orderRetry');
    const retry = $('#orderRetry');
    if (retry) retry.onclick = () => loadOrderData(pinSessionId);
    state.currentSession = null;
    state.otherMien = null;
    state.currentAction = null;
    state.editFields = [];
    state.filters.onlyWithQty = false;
    syncOnlyQtyButton();
    renderSessionBanner();
  }
}

// 3.8: skeleton xám thay dòng chữ "Đang tải…" — cảm giác nhanh hơn khi bảng lớn.
function tableSkeleton(rows = 8) {
  const line = '<div class="skeleton-line"></div>';
  return `<div class="bg-white rounded-lg border border-slate-200 p-4" aria-busy="true" aria-label="Đang tải dữ liệu">
    ${line.repeat(rows)}
  </div>`;
}

// 3.10: khối lỗi kèm nút Thử lại (id truyền vào để caller gắn handler đúng loader).
function errorBox(msg, retryId) {
  return `<div class="bg-white rounded-lg border border-slate-200 empty-state text-danger-600">
    <div class="mb-3">${esc(msg)}</div>
    <button id="${retryId}" class="ctl-btn" type="button">Thử lại</button>
  </div>`;
}

function renderSessionBanner() {
  const host = $('#sessionBanner');
  if (!host) return;
  const sess = state.currentSession;

  // Cập nhật tag ngày tồn kho trên thanh lọc
  const asof = state.stockAsof;
  const tag = $('#stockAsofTag');
  const tagDate = $('#stockAsofDate');
  if (tag && tagDate) {
    if (asof) { tagDate.textContent = 'Tồn kho đến ' + asof; tag.classList.remove('hidden'); }
    else { tag.classList.add('hidden'); }
  }

  if (!sess) {
    host.innerHTML = '';
    return;
  }

  // Đợt đã hủy: không hiển thị stepper (đã kết thúc) — chỉ báo trạng thái Đã hủy.
  if (sess.trang_thai === 'CANCELED') {
    host.innerHTML = `<div class="bg-danger-50 border border-danger-200 rounded-lg px-4 py-3 flex items-center gap-2 text-[13px] text-danger-800">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>
        <span>Đợt <strong>${esc(sess.ten_dot)}</strong> đã bị <strong>hủy</strong> — chỉ xem, không thao tác được.</span>
      </div>`;

    return;
  }

  // Mỗi bước = việc cần làm khi đợt đang ở trạng thái đó; COMPLETED là trạng thái cuối.
  const statusOrder = ['DRAFT', 'SUBMITTED', 'PM_APPROVED', 'APPROVED', 'COMPLETED'];
  const stepLabels = { DRAFT: 'AM xác nhận', SUBMITTED: 'PM xác nhận', PM_APPROVED: 'Manager phê duyệt', APPROVED: 'Mua hàng nhập PO', COMPLETED: 'Hoàn thành' };
  const stepHints = {
    DRAFT: 'AM nhập số lượng yêu cầu rồi bấm xác nhận',
    SUBMITTED: 'PM rà soát và điều chỉnh số lượng duyệt',
    PM_APPROVED: 'Manager phê duyệt lần cuối (hoặc từ chối trả về AM)',
    APPROVED: 'Đợt đã duyệt — Mua hàng nhập số PO (và DM) để hoàn thành đợt',
    COMPLETED: 'Mua hàng đã nhập PO — đợt hoàn thành',
  };
  const currIdx = statusOrder.indexOf(sess.trang_thai);
  const isDone = sess.trang_thai === 'COMPLETED';

  const stepsHtml = statusOrder.map((st, i) => {
    let circleCls, content;
    if (isDone && i === currIdx) {
      circleCls = 'bg-success-600 text-white';
      content = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
    } else if (i < currIdx) {
      circleCls = 'bg-primary-500 text-white';
      content = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
    } else if (i === currIdx) {
      circleCls = 'bg-warning-500 text-white ring-2 ring-warning-200';
      content = String(i + 1);
    } else {
      circleCls = 'bg-slate-200 text-slate-500';
      content = String(i + 1);
    }
    const labelCls = (isDone && i === currIdx) ? 'text-success-700 font-semibold'
      : i <= currIdx ? 'text-slate-800 font-medium' : 'text-slate-500';
    const conn = i < statusOrder.length - 1 ?`<div class="w-6 h-px ${i < currIdx ? 'bg-primary-400' : 'bg-slate-200'}"></div>` : '';
    // 4.4: tooltip giải thích từng bước cho người dùng mới
    return `<div class="flex items-center gap-1.5" title="${esc(stepHints[st])}">
      <div class="w-5 h-5 rounded-full ${circleCls} flex items-center justify-center text-[10px] font-semibold flex-shrink-0">${content}</div>
      <span class="text-[11px] ${labelCls} whitespace-nowrap">${stepLabels[st]}</span>
    </div>${conn}`;
  }).join('');

  const created = sess.ngay_mo ? new Date(sess.ngay_mo).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '';
  const mienCls = sess.mien === 'MB' ? 'pill-info' : 'pill-mid';

  const rejectAlert = (sess.trang_thai === 'DRAFT' && sess.ly_do_tu_choi)
    ? `<div class="bg-danger-50 border border-danger-200 rounded-lg px-4 py-2.5 flex items-start gap-2 text-[13px] text-danger-800">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="mt-0.5 flex-shrink-0"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
        <span><strong>Đợt bị từ chối${sess.tu_choi_o_buoc ? ' bởi ' + esc(sess.tu_choi_o_buoc) : ''}${sess.nguoi_tu_choi ? ' (' + esc(sess.nguoi_tu_choi) + ')' : ''}:</strong> ${esc(sess.ly_do_tu_choi)}<br>Vui lòng chỉnh sửa và xác nhận lại.</span>
      </div>`
    : '';

  host.innerHTML = rejectAlert + `
    <div class="bg-white rounded-lg border border-slate-200 px-4 py-3 flex items-center gap-4 flex-wrap shadow-sm">
      <div class="flex items-center gap-2.5 min-w-0">
        <div class="w-9 h-9 rounded-lg bg-gradient-to-br from-primary-500 to-primary-700 flex items-center justify-center text-white flex-shrink-0">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="9" y1="13" x2="15" y2="13"/><line x1="9" y1="17" x2="15" y2="17"/></svg>
        </div>
        <div class="min-w-0">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-[10px] uppercase tracking-wide text-slate-500 font-semibold">Đang xem</span>
            <h2 class="font-semibold text-[14px] text-slate-900 truncate">${esc(sess.ten_dot)}</h2>
            ${sess.bu ? `<span class="pill">${esc(sess.bu_label || sess.bu)}</span>` : ''}
            <span class="pill ${mienCls}">${sess.mien === 'MB' ? 'Miền Bắc' : 'Miền Nam'}</span>
            ${sess.loai_hang ? `<span class="pill" title="Đợt chỉ gồm vật tư thuộc loại hàng này">${esc(loaiHangLabel(sess.loai_hang))}</span>` : ''}
            ${splitGroups(sess.nhom_san_pham).map(g => `<span class="pill pill-info" title="Đợt chỉ gồm danh mục các nhóm sản phẩm này">${esc(g)}</span>`).join('')}
            ${sess.csh_dklh ? `<span class="pill pill-hot" title="Kho DA / Kho GU / Tổng tồn / Gợi ý chỉ tính lô của chủ sở hữu này">CSH: ${esc(sess.csh_dklh)}</span>` : ''}
          </div>
          <div class="text-[11px] text-slate-500 mt-0.5">Tạo bởi <span class="font-medium">${esc(sess.tao_boi || '—')}</span> · ${created}</div>
        </div>
      </div>
      <div class="flex-1"></div>
      <div class="flex items-center gap-1.5 flex-wrap">${stepsHtml}</div>
      <button id="btnExitSession" class="ctl-btn flex-shrink-0" type="button">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
        Thoát đợt
      </button>
    </div>
  `;


  const btnExit = $('#btnExitSession');
  if (btnExit) btnExit.onclick = async () => {
    if (state.changes.size > 0 && !(await askConfirm({ title: 'Thoát đợt', message: 'Có thay đổi chưa lưu. Thoát đợt sẽ mất. Tiếp tục?', danger: true }))) return;
    state.pinnedSessionId = null;
    state.changes.clear();
    await loadOrderData();
  };
}

// ============ BỘ LỌC ============
// 4.3: điều hướng bàn phím cho dropdown lọc (↑↓ chuyển option, Enter/Space chọn, Esc đóng).
function bindMenuKeyboard(btn, menu, openMenu, closeMenu) {
  const items = () => $$('input[type=checkbox], button', menu).filter(el => el.offsetParent !== null);
  btn.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openMenu();
      const first = items()[0];
      if (first) first.focus();
    } else if (e.key === 'Escape') closeMenu();
  });
  menu.addEventListener('keydown', e => {
    const list = items();
    const i = list.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); (list[i + 1] || list[0]).focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); (list[i - 1] || list[list.length - 1]).focus(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeMenu(); btn.focus(); }
  });
}


// Bộ lọc nhiều tầng: BU -> Nhóm sản phẩm -> Sản phẩm -> Chủ sở hữu ĐKLH (chọn nhiều nhóm / sản phẩm).
// Tick nhóm thì danh sách Sản phẩm và Chủ sở hữu chỉ còn giá trị thuộc các nhóm đã chọn;
// tick sản phẩm thì danh sách Chủ sở hữu thu hẹp tiếp theo sản phẩm.
const inSel = (sel, v) => !sel || !sel.length || sel.includes(v);
const uniqSorted = vals => [...new Set(vals.filter(Boolean))].sort(viCmp);
const inBU = r => !state.filters.bu || r.bu === state.filters.bu;
const rowsInBU = () => state.rows.filter(inBU);
const rowsInGrp = () => rowsInBU().filter(r => inSel(state.filters.grp, r.nhom_hang));
const refreshOrderView = () => { renderOrderBody(); updateOrderStats(); };

// BU lấy từ r.bu của các dòng đang tải; không dòng nào có BU (payload cũ) thì ẩn filter.
function populateBUOptions() {
  const sel = $('#fBU');
  if (!sel) return;
  const bus = uniqSorted(state.rows.map(r => r.bu));
  if (state.filters.bu && !bus.includes(state.filters.bu)) state.filters.bu = '';
  sel.classList.toggle('hidden', !bus.length);
  sel.classList.toggle('ctl-active', !!state.filters.bu);
  sel.innerHTML = '<option value="">Tất cả BU</option>'
    + bus.map(b => `<option value="${esc(b)}" ${state.filters.bu === b ? 'selected' : ''}>${esc(b)}</option>`).join('');
}

function populateGrpAndPLOptions() {
  populateBUOptions();
  const grps = uniqSorted(rowsInBU().map(r => r.nhom_hang));
  state.filters.grp = (state.filters.grp || []).filter(g => grps.includes(g));
  renderMultiMenu({
    key: 'grp', values: grps, menu: $('#fGrpMenu'), label: $('#fGrpLabel'), btn: $('#fGrpBtn'),
    allText: 'Tất cả nhóm sản phẩm', unit: 'nhóm sản phẩm', emptyText: 'Không có nhóm sản phẩm',
    onChange: () => { renderPLOptions(); refreshOrderView(); },
  });
  renderPLOptions();
}

// Filter "Chủ sở hữu ĐKLH": chỉ hiện khi server trả r.csh (Miền Nam, nhóm được bật).
// Giá trị: '' = tất cả, CSH_NONE = lô/mã chưa có thông tin chủ sở hữu (key '' trong r.csh).
const CSH_NONE = '__none__';
const cshKey = v => (v === CSH_NONE ? '' : v);

function populateCshOptions() {
  const sel = $('#fCsh');
  if (!sel) return;
  const hasCsh = state.rows.some(r => r.csh);
  // Chỉ liệt kê chủ sở hữu có lô thuộc nhóm sản phẩm / sản phẩm đang chọn
  const keys = new Set();
  rowsInGrp().filter(r => inSel(state.filters.pl, r.phan_loai))
    .forEach(r => { if (r.csh) Object.keys(r.csh).forEach(k => keys.add(k)); });
  const owners = [...keys].filter(Boolean).sort(viCmp);
  const opts = owners.concat(keys.has('') ? [CSH_NONE] : []);
  if (state.filters.csh && !opts.includes(state.filters.csh)) state.filters.csh = '';
  sel.classList.toggle('hidden', !hasCsh);
  sel.innerHTML = '<option value="">Tất cả chủ sở hữu</option>'
    + opts.map(v => `<option value="${esc(v)}" ${state.filters.csh === v ? 'selected' : ''}>${v === CSH_NONE ? 'Không có thông tin' : esc(v)}</option>`).join('');
}

// Danh sách sản phẩm (phân loại) — chỉ gồm sản phẩm thuộc các nhóm đang chọn, sắp ABC, chọn nhiều.
function renderPLOptions() {
  const pls = uniqSorted(rowsInGrp().map(r => r.phan_loai));
  // Bỏ các sản phẩm đã chọn nhưng không còn thuộc nhóm hiện tại
  state.filters.pl = (state.filters.pl || []).filter(p => pls.includes(p));
  renderMultiMenu({
    key: 'pl', values: pls, menu: $('#fPLMenu'), label: $('#fPLLabel'), btn: $('#fPLBtn'),
    allText: 'Tất cả sản phẩm', unit: 'sản phẩm', emptyText: 'Không có sản phẩm',
    onChange: () => { renderBoOptions(); populateCshOptions(); refreshOrderView(); },
  });
  renderBoOptions();
  populateCshOptions();
}

// Danh sách bộ vật tư — gồm các bộ có sản phẩm thuộc nhóm / sản phẩm đang chọn, sắp A→Z.
// Chọn bộ = hiện MỌI sản phẩm thuộc bộ đó (kể cả hàng dùng chung với bộ khác).
function renderBoOptions() {
  const wrap = $('#fBoWrap');
  const names = new Map();   // normKey -> tên hiển thị (bản gặp đầu)
  rowsInGrp().filter(r => inSel(state.filters.pl, r.phan_loai))
    .forEach(r => bosOf(r.phan_loai).forEach(b => { const k = normKey(b); if (!names.has(k)) names.set(k, b); }));
  const bos = [...names.values()].sort(viCmp);
  state.filters.bo = (state.filters.bo || []).filter(b => bos.includes(b));
  if (wrap) wrap.classList.toggle('hidden', !state.boMap || !bos.length);
  renderMultiMenu({
    key: 'bo', values: bos, menu: $('#fBoMenu'), label: $('#fBoLabel'), btn: $('#fBoBtn'),
    allText: 'Tất cả bộ vật tư', unit: 'bộ', emptyText: 'Không có bộ vật tư',
    onChange: () => { populateCshOptions(); refreshOrderView(); },
  });
}

// Menu checkbox chọn nhiều, ghi vào state.filters[key] (mảng; rỗng = tất cả).
function renderMultiMenu({ key, values, menu, label, btn, allText, unit, emptyText, onChange }) {
  if (!menu) return;
  const updateLabel = () => {
    const sel = state.filters[key];
    if (label) label.textContent = !sel.length ? allText : (sel.length === 1 ? sel[0] : sel.length + ' ' + unit);
    if (btn) btn.classList.toggle('ctl-active', sel.length > 0);
  };
  const sel = state.filters[key];
  menu.innerHTML = values.length ? (
    values.map(v => `
      <label class="flex items-center gap-2 px-2 py-1.5 text-[13px] rounded hover:bg-slate-50 cursor-pointer">
        <input type="checkbox" class="rounded mm-opt shrink-0" value="${esc(v)}" ${sel.includes(v) ? 'checked' : ''}/>
        <span class="truncate">${esc(v)}</span>
      </label>`).join('') +
    `<div class="border-t border-slate-100 mt-1 pt-1 sticky bottom-0 bg-white">
       <button type="button" class="mm-clear w-full text-left px-2 py-1.5 text-[12px] text-slate-500 rounded hover:bg-slate-50">Bỏ chọn tất cả</button>
     </div>`
  ) : `<div class="px-2 py-3 text-[12px] text-slate-500 text-center">${esc(emptyText)}</div>`;

  const opts = $$('.mm-opt', menu);
  opts.forEach(o => {
    o.onchange = () => {
      state.filters[key] = opts.filter(x => x.checked).map(x => x.value);
      updateLabel();
      onChange();
    };
  });
  const clr = $('.mm-clear', menu);
  if (clr) clr.onclick = (e) => {
    e.stopPropagation();
    state.filters[key] = [];
    opts.forEach(x => { x.checked = false; });
    updateLabel();
    onChange();
  };
  updateLabel();
}

// Mở/đóng dropdown lọc; click ra ngoài thì đóng; hỗ trợ bàn phím.
function initDropdown(wrapId, btnId, menuId) {
  const btn = $('#' + btnId); const menu = $('#' + menuId);
  if (!btn || !menu) return;
  const openMenu = () => { menu.classList.remove('hidden'); btn.setAttribute('aria-expanded', 'true'); };
  const closeMenu = () => { menu.classList.add('hidden'); btn.setAttribute('aria-expanded', 'false'); };
  btn.onclick = (e) => { e.stopPropagation(); menu.classList.contains('hidden') ? openMenu() : closeMenu(); };
  bindMenuKeyboard(btn, menu, openMenu, closeMenu);
  document.addEventListener('click', (e) => { const w = $('#' + wrapId); if (w && !w.contains(e.target)) closeMenu(); });
}

// Mã đã thực sự có trong đợt: ít nhất 1 cột SL đã lưu > 0 (bỏ null/0/điền sẵn gợi ý).
function hasSavedQty(r) {
  return Number(r.sl_dat || 0) > 0 || Number(r.sl_duyet || 0) > 0 || Number(r.sl_dat_hang || 0) > 0;
}

// Bước AM đang NHẬP ở DRAFT: cần thấy toàn danh mục để nhập/thêm mã -> mặc định KHÔNG thu gọn.
// Các bước còn lại (PM/Manager duyệt, admin, xem lại đợt đã duyệt): mặc định chỉ hiện mã có SL.
function defaultOnlyWithQty() {
  if (!state.currentSession) return false;
  const a = state.currentAction;
  const amEntry = a && a.editField === 'sl_dat' && state.currentSession.trang_thai === 'DRAFT';
  return !amEntry;
}

// Đồng bộ nhóm nút Xem toàn bộ / Chỉ mã có số lượng: chỉ hiện khi đang xem 1 đợt.
function syncOnlyQtyButton() {
  const seg = $('#fOnlyQty');
  if (!seg) return;
  const active = !!(state.currentSession && state.filters.onlyWithQty);
  seg.classList.toggle('hidden', !state.currentSession);
  $$('.view-btn', seg).forEach(b => {
    const on = (b.dataset.only === '1') === active;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

function filteredOrderRows() {
  const f = state.filters;
  const csh = f.csh ? cshKey(f.csh) : null;
  const rows = csh == null ? state.rows
    // Chọn 1 chủ sở hữu: chỉ giữ mã có lô của CSH đó, thay Tồn kho / Vét thầu / Tổng tồn / Gợi ý
    // bằng số của riêng CSH (bản sao — state.rows giữ số tổng cho "Tất cả").
    : state.rows.filter(r => r.csh && r.csh[csh]).map(r => ({ ...r, ...r.csh[csh] }));
  const sel = $('#fCsh');
  if (sel) sel.classList.toggle('ctl-active', !!f.csh);
  return rows.filter(r => {
    if (!inBU(r)) return false;
    if (!inSel(f.grp, r.nhom_hang)) return false;
    if (!inSel(f.pl, r.phan_loai)) return false;
    if (f.bo && f.bo.length) {
      const mine = new Set(bosOf(r.phan_loai).map(normKey));
      if (!f.bo.some(b => mine.has(normKey(b)))) return false;
    }
    // "Chỉ mã có số lượng": chỉ khi đang xem 1 đợt, lọc theo giá trị ĐÃ LƯU (không tính điền
    // sẵn gợi ý) — mã có ít nhất 1 trong SL yêu cầu / PM duyệt / đặt hàng > 0.
    if (f.onlyWithQty && state.currentSession && !hasSavedQty(r)) return false;
    if (f.search) {
      const hay = ((r.ma_bravo || '') + ' ' + (r.code_ncc || '') + ' ' + (r.ten_hang || '')
        + ' ' + (r.phan_loai || '') + ' ' + (r.nhom_hang || '') + ' ' + bosOf(r.phan_loai).join(' ')).toLowerCase();
      if (!hay.includes(f.search)) return false;
    }
    return true;
  });
}

// ============ 3.7: SẮP XẾP CỘT ============
function sortValue(r, key) {
  if (key.includes('@')) {   // cột tách miền (màn PM): "ton_kho@MN"
    const [k, m] = key.split('@');
    return sortValue(regRow(r, m), k);
  }
  if (key === 'sl_dat' || key === 'sl_duyet' || key === 'sl_dat_hang') return qtyEffective(r, key);
  if (key === 'moi') return moiOf(r) ?? -1;   // không tính được -> xuống cuối khi xếp giảm dần
  return r[key];
}

function sortItems(items) {
  const { key, dir } = state.sort;
  if (!key) return items;
  const col = columns().find(c => c.key === key);
  if (!col || !col.sort) return items;
  const isNum = col.sort === NUM;
  return items.slice().sort((a, b) => {
    if (isNum) return (Number(sortValue(a, key) || 0) - Number(sortValue(b, key) || 0)) * dir;
    return viCmp(sortValue(a, key) ?? '', sortValue(b, key) ?? '') * dir;
  });
}

function bindSortHeaders() {
  $('#orderTableHost').addEventListener('click', e => {
    const th = e.target.closest('th[data-sort-key]');
    if (!th) return;
    if (didDrag()) return;   // vừa kéo ngang thead để cuộn, không phải click sắp xếp
    const key = th.dataset.sortKey;
    const numeric = th.dataset.sortType === NUM;
    if (state.sort.key === key) {
      // cùng cột: đảo chiều, chiều thứ 3 = bỏ sắp xếp (về thứ tự gốc)
      if ((numeric && state.sort.dir === 1) || (!numeric && state.sort.dir === -1)) state.sort = { key: null, dir: 1 };
      else state.sort = { key, dir: -state.sort.dir };
    } else {
      state.sort = { key, dir: numeric ? -1 : 1 };   // số: lớn→nhỏ trước; chữ: A→Z trước
    }
    renderOrderBody();
  });
}

// Header 1 hàng; có cột thuộc nhóm (c.group, màn PM) thì 2 hàng: hàng trên = tên nhóm (colspan)
// + các cột không nhóm (rowspan 2), hàng dưới = cột con. data-col-idx luôn là chỉ số cột lá.
function theadHtml(cols) {
  const leaf = (c, i, extra = '') => {
    const w = c.width ? `width:${c.width}px` : (c.minWidth ? `min-width:${c.minWidth}px` : '');
    const title = c.title ? ` title="${esc(c.title)}"` : '';
    const handle = `<span class="col-resize-handle" data-col-idx="${i}"></span>`;
    return `<th class="${c.cls || ''}" style="${w}"${title}${extra}>${c.thHtml || esc(c.label)}${handle}</th>`;
  };
  if (!cols.some(c => c.group)) return `<thead><tr>${cols.map((c, i) => leaf(c, i)).join('')}</tr></thead>`;
  let top = '', sub = '';
  for (let i = 0; i < cols.length;) {
    const c = cols[i];
    if (!c.group) { top += leaf(c, i, ' rowspan="2"'); i++; continue; }
    let j = i;
    while (j < cols.length && cols[j].group === c.group) { sub += leaf(cols[j], j); j++; }
    top += `<th class="th-group" colspan="${j - i}">${c.groupHtml || esc(c.group)}</th>`;
    i = j;
  }
  return `<thead><tr>${top}</tr><tr class="th-sub">${sub}</tr></thead>`;
}

// ============ RENDER BẢNG ============
export function renderOrderBody() {
  const host = $('#orderTableHost');
  const rows = filteredOrderRows();
  updateFilterCount(rows.length);
  if (!rows.length) {
    const msg = !state.currentSession
      ? (canCreateSession() ? 'Đang xem danh mục — bấm "+ Tạo đặt hàng" ở trên để bắt đầu' : 'Đang xem danh mục — chưa có đợt nào để đặt hàng')
      : 'Không có SKU nào phù hợp với bộ lọc';
    host.innerHTML = `<div class="bg-white rounded-lg border border-slate-200 empty-state">${emptySvg()}${esc(msg)}</div>`;
    return;
  }

  // Group 2 cấp: nhom_hang → phan_loai
  const byGroup = new Map();
  rows.forEach(r => {
    const g = r.nhom_hang || 'Khác';
    if (!byGroup.has(g)) byGroup.set(g, new Map());
    const pl = r.phan_loai || '(không phân loại)';
    if (!byGroup.get(g).has(pl)) byGroup.get(g).set(pl, []);
    byGroup.get(g).get(pl).push(r);
  });

  // Sắp xếp nhóm hàng (ABC) và trong mỗi nhóm sắp xếp phân loại/sản phẩm (ABC) theo tiếng Việt
  const sortedGroups = Array.from(byGroup.entries())
    .sort((a, b) => viCmp(a[0], b[0]))
    .map(([grp, plMap]) => [grp, new Map(Array.from(plMap.entries()).sort((a, b) => viCmp(a[0], b[0])))]);

  // Cache plMap theo tên nhóm để render lười: nhóm đóng chỉ dựng tbody khi mở lần đầu
  // (xem bindGroupToggles) — placeOrder() không phụ thuộc DOM nên an toàn (xem 3.4).
  state.orderGroupsCache = new Map(sortedGroups);

  // Admin/Manager/PM: group nhom_hang theo BU, hiện banner BU phía trên
  const buValues = new Set(rows.map(r => r.bu).filter(Boolean));
  const showBU = ['ADMIN', 'MANAGER', 'PM'].includes(state.user.role) && buValues.size >= 1;
  if (showBU) {
    const byBU = new Map();
    sortedGroups.forEach(([grp, plMap]) => {
      const buSet = new Set(Array.from(plMap.values()).flat().map(r => r.bu || '(không có BU)'));
      for (const bu of buSet) {
        if (!byBU.has(bu)) byBU.set(bu, []);
        byBU.get(bu).push([grp, plMap]);
      }
    });
    const sortedBUs = Array.from(byBU.entries()).sort((a, b) => viCmp(a[0], b[0]));
    let gIdx = 0;
    host.innerHTML = sortedBUs.map(([bu, groups]) => {
      const buSku = groups.reduce((s, [, pm]) => s + Array.from(pm.values()).flat().length, 0);
      const html = `<div class="bu-banner"><div class="bu-banner-inner">${esc(bu)} <span class="bu-banner-count">${buSku} SKU</span></div></div>`
        + groups.map(([grp, plMap]) => groupCardHtml(grp, plMap, gIdx++)).join('');
      return html;
    }).join('');
  } else {
    host.innerHTML = sortedGroups.map(([grp, plMap], gIdx) => groupCardHtml(grp, plMap, gIdx)).join('');
  }
  bindGroupToggles();
  setupOrderTable();
  host.querySelectorAll('textarea.note-textarea').forEach(ta => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; });
}

// 4.4: empty state có hình minh hoạ nhẹ thay vì chỉ chữ.
function emptySvg() {
  return `<svg width="46" height="46" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2"
    stroke-linecap="round" stroke-linejoin="round" class="mx-auto mb-3 text-slate-300" aria-hidden="true">
    <path d="M3 7h18v13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M3 7l2-4h14l2 4"/><path d="M9 11h6"/></svg>`;
}

function updateFilterCount(shown) {
  const el = $('#fCount');
  if (!el) return;
  const total = state.rows.length;
  const filtering = shown !== total;
  el.textContent = filtering ? `Đang hiện ${fmt(shown)}/${fmt(total)} SKU` : `${fmt(total)} SKU`;
  el.classList.toggle('text-primary-700', filtering);
  el.classList.toggle('font-medium', filtering);
}

// Nguồn "gợi ý mặc định" để điền sẵn cho mỗi ô số lượng theo bước:
//  SL PM duyệt ← SL yêu cầu · SL đặt hàng ← SL PM duyệt.
//  SL yêu cầu KHÔNG tự điền từ gợi ý — AM tự nhập.
const QTY_DEFAULT_SRC = { sl_duyet: 'sl_dat', sl_dat_hang: 'sl_duyet' };

// Giá trị điền sẵn (gợi ý) cho 1 ô số lượng của 1 dòng.
function qtyDefault(r, field) {
  const src = QTY_DEFAULT_SRC[field];
  return src ? Number(r[src] || 0) : 0;
}

// Giá trị hiệu lực của 1 ô số lượng: đang sửa > đã lưu > điền sẵn theo gợi ý.
// Chỉ điền sẵn cho cột đang nhập của bước hiện tại (và dòng trong phạm vi của user).
function qtyEffective(r, field) {
  const ch = state.changes.get(r.ma_bravo);
  if (ch && ch[field] !== undefined) return Number(ch[field] || 0);
  if (r[field] != null) return Number(r[field]);
  const action = state.currentAction;
  // Điền sẵn gợi ý chỉ khi bước có bật prefill (không áp dụng cho admin / AM cập nhật SUBMITTED).
  if (action && action.editField === field && action.prefill !== false && r.editable !== false) return qtyDefault(r, field);
  return 0;
}

// Ghi chú hiệu lực của 1 dòng: đang sửa > đã lưu (đúng field) > ghi chú các bước trước.
function noteEffective(r, field) {
  const ch = state.changes.get(r.ma_bravo);
  if (ch && ch[field] !== undefined) return ch[field];
  return r[field] || r.ghi_chu_dat || r.ghi_chu_duyet || r.ghi_chu_dat_hang || '';
}

function rowContext() {
  const action = state.currentAction;
  const fields = state.editFields || [];
  const noteFields = new Set(fields.map(f => f.noteField).filter(Boolean));
  if (action && action.editNoteField) noteFields.add(action.editNoteField);
  return {
    editFields: new Set(fields.map(f => f.field)),          // cột số lượng sửa được
    primaryField: action ? action.editField : null,         // cột chính (điền sẵn gợi ý)
    prefill: action ? action.prefill !== false : false,     // bước có điền sẵn gợi ý không
    editNoteFields: noteFields,                             // các cột ghi chú sửa được
    editNoteField: action ? action.editNoteField : null,    // cột ghi chú chính (cho submit non-changesOnly)
    editLabel: action ? action.label : null,
  };
}

function groupCardHtml(grp, plMap, gIdx) {
  const allItems = Array.from(plMap.values()).flat();
  const totalSku = allItems.length;
  const totalStock = allItems.reduce((s, r) => s + Number(r.tong_ton || 0), 0);
  const totalOrdered = allItems.reduce((s, r) => s + qtyEffective(r, 'sl_dat'), 0);
  const totalApproved = allItems.reduce((s, r) => s + qtyEffective(r, 'sl_duyet'), 0);
  const totalFinal = allItems.reduce((s, r) => s + qtyEffective(r, 'sl_dat_hang'), 0);
  // Hệ số tồn kho tiêu chuẩn = Số tháng đặt + Safety stock: cấu hình theo nhóm -> mọi SKU cùng giá trị.
  const stdVals = allItems.map(stdMonthsOf).filter(v => v != null);
  const stdTxt = stdVals.length ? `${Math.max(...stdVals)} tháng` : '—';
  const open = false;
  const cols = columns();

  return `<div class="group-card" data-grp="${esc(grp)}">
    <button class="group-header" data-toggle type="button" aria-expanded="${open}">
      <svg class="chev text-slate-500 ${open ? '' : '-rotate-90'} transition-transform" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
      <div class="flex-1 min-w-0">
        <div class="group-title">${esc(grp)}</div>
        <div class="group-meta md:hidden">${totalSku} SKU · Tồn ${fmt(Math.round(totalStock))} · Tồn TC ${stdTxt}</div>
      </div>
      <div class="hidden md:flex items-center gap-0">
        <div class="group-stat" style="min-width:60px"><div class="group-stat-label">SKU</div><div class="group-stat-value text-slate-700">${totalSku}</div></div>
        <div class="group-stat" style="min-width:90px"><div class="group-stat-label">Tồn</div><div class="group-stat-value text-slate-700">${fmt(Math.round(totalStock))}</div></div>
        <div class="group-stat" style="min-width:110px" title="Hệ số tồn kho tiêu chuẩn = Số tháng đặt + Safety stock — mốc so sánh với MoI"><div class="group-stat-label">Hệ số tồn kho TC</div><div class="group-stat-value text-slate-700">${stdTxt}</div></div>
        <div class="group-stat" style="min-width:80px"><div class="group-stat-label">SL yêu cầu</div><div class="group-stat-value text-warning-700">${fmt(Math.round(totalOrdered))}</div></div>
        <div class="group-stat" style="min-width:80px"><div class="group-stat-label">SL PM duyệt</div><div class="group-stat-value text-primary-700">${fmt(Math.round(totalApproved))}</div></div>
        <div class="group-stat" style="min-width:80px"><div class="group-stat-label">SL đặt hàng</div><div class="group-stat-value text-primary-800 font-bold">${fmt(Math.round(totalFinal))}</div></div>
      </div>
    </button>
    <div class="scroll-top-bar ${open ? '' : 'hidden'}" data-scroll-top>
      <div class="scroll-top-inner"></div>
    </div>
    <div class="group-body ${open ? '' : 'hidden'} border-t border-slate-100" data-scroll-body>
      <table class="dt">
        ${theadHtml(cols)}
        <tbody${open ? '' : ' data-lazy="1"'}>${open ? groupBodyHtml(plMap, grp) : ''}</tbody>
      </table>
    </div>
  </div>`;
}

// Thân bảng của 1 nhóm SP: A→Z (từng sản phẩm) hoặc nhóm theo bộ vật tư.
function groupBodyHtml(plMap, grp) {
  return useBoView() ? boSectionsHtml(plMap, grp) : plBlocksHtml(plMap, grp);
}

function plBlocksHtml(plMap, grp) {
  return Array.from(plMap.entries()).map(([pl, items]) => plBlockHtml(pl, items, grp)).join('');
}

// Chế độ "Theo bộ" — cách chia khối ở js/bo-order.js (dùng chung với Excel). Mỗi sản phẩm
// hiện đúng 1 lần nên tổng nhóm / ô nhập không bị đếm 2 lần.
// Cấu trúc: [Dòng ->] Bộ / Dùng chung (-> thành phần) / Riêng lẻ. Nhóm không có bộ nào gán dòng
// thì bỏ cấp Dòng.
// Mở thẻ nhóm: mặc định mọi khối thu gọn -> chỉ thấy các khối cấp 1, bấm khối nào mở khối đó.
// Đang tìm kiếm / lọc sản phẩm / lọc bộ thì mở sẵn để thấy kết quả.
function boSectionsHtml(plMap, grp) {
  const f = state.filters;
  const ctx = {
    grp,
    fold: !(f.search || (f.pl && f.pl.length) || (f.bo && f.bo.length)),
    colspan: columns().length,
  };
  const entries = [...plMap.entries()];
  const byDong = splitByDong(entries);
  if (!byDong) return splitHtml(splitByBo(entries), ctx, [], 1, SHARED_LABEL, '');

  let html = '';
  for (const [dong, sp] of byDong.dongs) {
    const id = _plId(grp, '\u0001dong|' + dong);
    html += secRowHtml('dong', id, 'Dòng: ' + dong, secMeta(splitEntries(sp)), '', ctx.colspan, ctx.fold)
      + splitHtml(sp, ctx, [id], 2, skipSharedWrap(sp) ? '' : SHARED_IN_DONG_LABEL, dong);
  }
  return html + splitHtml(byDong.rest, ctx, [], 1, SHARED_DONG_LABEL, '');
}

const splitEntries = sp => [...sp.single.flatMap(([, l]) => l), ...sp.shared.flatMap(([, l]) => l), ...sp.other];
const secMeta = list => `${list.length} sản phẩm · ${list.reduce((s, [, it]) => s + it.length, 0)} SKU`;

// HTML các khối của 1 kết quả splitByBo.
//  anc: id các khối cha (mỗi dòng con mang class sec-child-<id> của MỌI khối cha -> thu khối cha
//       là ẩn hết bên trong); depth: cấp thụt lề; sharedLabel '' = không bọc khối Dùng chung,
//       hiện thẳng các thành phần; scope: tên dòng, để id khối không trùng giữa các dòng.
function splitHtml(sp, ctx, anc, depth, sharedLabel, scope) {
  const { grp, fold, colspan } = ctx;
  // Khi mặc định thu gọn: mọi dòng nằm trong ít nhất 1 khối cha đều ẩn.
  const cls = ids => ids.map(i => `sec-child-${i}`).join(' ') + (fold && ids.length ? ' sec-hidden' : '');
  const dcls = d => (d > 1 ? ` sec-d${Math.min(d, 3)}` : '');
  const key = (kind, name) => _plId(grp, `\u0001${kind}|${scope}|${name}`);
  const blocks = (list, ids) => list.map(([pl, items]) => plBlockHtml(pl, items, grp, { secCls: cls(ids) })).join('');
  let html = '';

  for (const [bo, list] of sp.single) {
    const id = key('bo', bo);
    html += secRowHtml('bo', id, 'Bộ: ' + bo, secMeta(list), cls(anc) + dcls(depth), colspan, fold) + blocks(list, [...anc, id]);
  }
  if (sp.shared.length) {
    let compAnc = anc, compDepth = depth;
    if (sharedLabel) {
      const sid = key('shared', '');
      html += secRowHtml('shared', sid, sharedLabel, secMeta(sp.shared.flatMap(([, l]) => l)), cls(anc) + dcls(depth), colspan, fold);
      compAnc = [...anc, sid];
      compDepth = depth + 1;
    }
    for (const [comp, list] of sp.shared) {
      const cid = key('comp', comp);
      html += secRowHtml('comp', cid, comp, secMeta(list), cls(compAnc) + dcls(compDepth), colspan, fold)
        + blocks(list, [...compAnc, cid]);
    }
  }
  if (sp.other.length) {
    const oid = key('other', '');
    html += secRowHtml('other', oid, OTHER_LABEL, secMeta(sp.other), cls(anc) + dcls(depth), colspan, fold) + blocks(sp.other, [...anc, oid]);
  }
  return html;
}

function secRowHtml(kind, id, label, meta, extraCls, colspan, collapsed) {
  return `<tr class="sec-row sec-${kind} ${extraCls}${collapsed ? ' collapsed' : ''}" data-sec-toggle="${id}" aria-expanded="${collapsed ? 'false' : 'true'}"><td colspan="${colspan}"><span class="sec-label">`
    + `<svg class="chev" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`
    + `${esc(label)}<span class="sec-meta">${esc(meta)}</span></span></td></tr>`;
}

// Nhãn "N bộ" cho sản phẩm dùng trong nhiều bộ (rê chuột xem danh sách bộ).
function boTagHtml(pl) {
  const bos = bosOf(pl);
  if (bos.length < 2) return '';
  return ` <span class="bo-tag" title="${esc('Dùng trong: ' + bos.join(', '))}">${bos.length} bộ</span>`;
}

// Tạo plId hợp lệ cho CSS class & attribute: cấp số tăng dần cho mỗi cặp (nhóm, khoá) và nhớ lại,
// nên cùng khoá luôn ra cùng id giữa các lần render (kể cả render lười) và 2 khoá khác nhau không
// bao giờ trùng id. (Cách cũ cắt chuỗi mã ký tự còn 40 ký tự -> sản phẩm cùng tiền tố tên bị trùng
// id, thu/mở và ô tổng phân loại dính nhau.)
const _plIds = new Map();
function _plId(grp, pl) {
  const k = grp + '\u0000' + pl;
  let id = _plIds.get(k);
  if (!id) { id = 'pl' + (_plIds.size + 1).toString(36); _plIds.set(k, id); }
  return id;
}

function plBlockHtml(pl, items, grp, opts = {}) {
  const plId = _plId(grp, pl);
  const cols = columns();
  const secCls = opts.secCls || '';
  const ctx = { ...rowContext(), plId, pl, count: items.length, secCls, boTag: boTagHtml(pl) };

  const agg = items.reduce((a, r) => {
    a.ton_kho += Number(r.ton_kho || 0);
    a.hang_ktv_bv += Number(r.hang_ktv_bv || 0);
    a.kho_ccdc += Number(r.kho_ccdc || 0);
    a.kg_ccdc += Number(r.kg_ccdc || 0);
    a.hang_vet_thau += Number(r.hang_vet_thau || 0);
    a.hang_di_duong += Number(r.hang_di_duong || 0);
    a.tong_ton += Number(r.tong_ton || 0);
    a.sl_th_fy24 += Number(r.sl_th_fy24 || 0);
    a.sl_th_fy25 += Number(r.sl_th_fy25 || 0);
    a.sl_th_fy26_ytd += Number(r.sl_th_fy26_ytd || 0);
    a.tb_th += Number(r.tb_th || 0);
    // TB KH ở mức san_pham (mọi mã bravo cùng phân loại chia sẻ 1 giá trị) -> KHÔNG cộng dồn,
    // lấy đúng giá trị đó (max phòng dòng lệch/0) để tổng phân loại không bị nhân số SKU.
    a.tb_kh_3_thang = Math.max(a.tb_kh_3_thang, Number(r.tb_kh_3_thang || 0));
    a.goi_y_dat += Number(r.goi_y_dat || 0);
    a.sl_dat += qtyEffective(r, 'sl_dat');
    a.sl_duyet += qtyEffective(r, 'sl_duyet');
    a.sl_dat_hang += qtyEffective(r, 'sl_dat_hang');
    return a;
  }, { ton_kho: 0, hang_ktv_bv: 0, kho_ccdc: 0, kg_ccdc: 0, hang_vet_thau: 0, hang_di_duong: 0, tong_ton: 0, sl_th_fy24: 0, sl_th_fy25: 0, sl_th_fy26_ytd: 0, tb_th: 0, tb_kh_3_thang: 0, goi_y_dat: 0, sl_dat: 0, sl_duyet: 0, sl_dat_hang: 0 });

  if (regionMode()) {
    agg.other = items.reduce((o, r) => {
      const x = r.other || {};
      for (const k of ['ton_kho', 'hang_ktv_bv', 'kho_ccdc', 'kg_ccdc', 'hang_vet_thau', 'hang_di_duong', 'tong_ton', 'tb_th', 'goi_y_dat']) o[k] += Number(x[k] || 0);
      o.tb_kh_3_thang = Math.max(o.tb_kh_3_thang, Number(x.tb_kh_3_thang || 0));   // mức sản phẩm, không cộng
      return o;
    }, { ton_kho: 0, hang_ktv_bv: 0, kho_ccdc: 0, kg_ccdc: 0, hang_vet_thau: 0, hang_di_duong: 0, tong_ton: 0, tb_th: 0, tb_kh_3_thang: 0, goi_y_dat: 0 });
  }

  const parentRow = `<tr class="pl-parent ${secCls}" data-pl-toggle="${plId}">${cols.map(c => c.agg(agg, ctx)).join('')}</tr>`;
  const childRows = sortItems(items).map(r => productRowHtml(r, plId, cols, ctx)).join('');
  return parentRow + childRows;
}

function productRowHtml(r, plId, cols, ctx) {
  const dirty = state.changes.has(r.ma_bravo);
  return `<tr class="pl-child pl-child-${plId} ${ctx.secCls || ''} ${dirty ? 'dirty' : ''}" data-id="${esc(r.ma_bravo)}" data-pl="${plId}">
    ${cols.map(c => c.cell(r, ctx)).join('')}
  </tr>`;
}

// ============ NHẬP LIỆU ============
// 1 listener delegation trên host (thay vì gắn cho từng input — bảng có thể có hàng nghìn ô)
// + tra dòng qua state.rowIndex (Map) thay vì state.rows.find() O(n) mỗi phím gõ.
function bindOrderInputs() {
  const host = $('#orderTableHost');
  host.addEventListener('input', e => {
    const inp = e.target.closest('input[data-id], textarea[data-id]');
    if (!inp) return;
    const id = inp.dataset.id;
    const field = inp.dataset.field;
    const row = state.rowIndex.get(id);
    if (!row) return;
    // Auto-resize textarea khi nội dung thay đổi
    if (inp.tagName === 'TEXTAREA') { inp.style.height = 'auto'; inp.style.height = inp.scrollHeight + 'px'; }
    const existing = state.changes.get(id) || {};
    existing[field] = inp.type === 'number' ? Number(inp.value || 0) : inp.value;
    // Còn "chỉnh" hay không: xét MỌI field đã đụng vào so với baseline của nó (cột chính so
    // với gợi ý, cột khác/ghi chú so với giá trị đã lưu) — hỗ trợ admin sửa nhiều cột cùng lúc.
    if (isRowUnchanged(row, existing)) state.changes.delete(id);
    else state.changes.set(id, existing);

    const tr = inp.closest('tr');
    tr.classList.toggle('dirty', state.changes.has(id));
    if (inp.type === 'number') {
      // Baseline highlight: cột có điền sẵn so với gợi ý (data-default); còn lại so giá trị đã lưu.
      const usePrefill = inp.dataset.prefill === '1';
      const base = usePrefill ? Number(inp.dataset.default || 0) : (row[field] != null ? Number(row[field]) : 0);
      inp.classList.toggle('dirty', Number(inp.value || 0) !== base);
      const plId = tr.dataset.pl;
      if (plId) updatePLSum(plId, field);
    }
    updateOrderStats();
    updateDraftIndicator();
  });

  // 3.6: Enter/↓ nhảy xuống ô cùng cột dòng dưới (như Excel), ↑ nhảy lên, Esc bỏ focus.
  host.addEventListener('keydown', e => {
    const inp = e.target.closest('input.qty-input[data-field]');
    if (!inp) return;
    if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); focusAdjacentQtyInput(inp, 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); focusAdjacentQtyInput(inp, -1); }
    else if (e.key === 'Escape') { inp.blur(); }
  });
  // Focus vào ô số -> tự select toàn bộ, gõ đè ngay không phải xoá tay.
  host.addEventListener('focusin', e => {
    const inp = e.target.closest('input.qty-input[data-field]');
    if (inp) inp.select();
  });
  // Chặn scroll-wheel đổi giá trị input số ngoài ý muốn khi đang cuộn bảng.
  host.addEventListener('wheel', e => {
    if (e.target.matches('input[type=number]') && document.activeElement === e.target) e.target.blur();
  }, { passive: true });
}

// Nhảy focus tới ô cùng data-field ở dòng kế tiếp/trước đó đang hiển thị (dir: 1 xuống, -1 lên).
function focusAdjacentQtyInput(current, dir) {
  const field = current.dataset.field;
  const all = $$(`#orderTableHost input.qty-input[data-field="${field}"]`).filter(el => el.offsetParent !== null);
  const idx = all.indexOf(current);
  if (idx === -1) return;
  const next = all[idx + dir];
  if (next) { next.focus(); next.select(); }
}

// Dòng có còn chỉnh so với baseline không? So từng field trong `existing`:
//  - ghi chú: so với giá trị đã lưu (row[field]).
//  - cột chính (điền sẵn gợi ý): so với gợi ý mặc định.
//  - cột khác (admin): so với giá trị đã lưu (row[field]).
function isRowUnchanged(row, existing) {
  const action = state.currentAction;
  const primary = action ? action.editField : null;
  const prefill = action ? action.prefill !== false : false;
  for (const key of Object.keys(existing)) {
    if (key.startsWith('ghi_chu')) {
      if ((existing[key] || '') !== (row[key] || '')) return false;
    } else {
      const base = (key === primary && prefill) ? qtyDefault(row, key) : (row[key] != null ? Number(row[key]) : 0);
      if (Number(existing[key] || 0) !== base) return false;
    }
  }
  return true;
}

// Cập nhật ô tổng của phân loại cho MỘT cột (mặc định: cột chính của bước hiện tại).
function updatePLSum(plId, field) {
  field = field || (state.currentAction && state.currentAction.editField);
  if (!field) return;
  let sum = 0;
  $$(`.pl-child-${plId} input[data-field="${field}"]`).forEach(inp => { sum += Number(inp.value || 0); });
  const cell = $(`[data-pl-sum="${field}:${plId}"]`);
  if (cell) cell.textContent = fmt(sum);
}

function bindGroupToggles() {
  $$('.group-card [data-toggle]').forEach(btn => {
    btn.onclick = () => {
      const card = btn.closest('.group-card');
      const body = card.querySelector('[data-scroll-body]');
      const scrollTop = card.querySelector('[data-scroll-top]');
      const chev = btn.querySelector('.chev');
      const isHidden = body.classList.contains('hidden');
      body.classList.toggle('hidden');
      if (scrollTop) scrollTop.classList.toggle('hidden');
      chev.classList.toggle('-rotate-90', !isHidden);
      btn.setAttribute('aria-expanded', isHidden ? 'true' : 'false');
      if (isHidden) {   // vừa mở
        const tbody = body.querySelector('tbody[data-lazy]');
        if (tbody) {   // lần đầu mở nhóm này -> dựng tbody bây giờ (render lười, xem 1.4)
          const plMap = state.orderGroupsCache && state.orderGroupsCache.get(card.dataset.grp);
          if (plMap) tbody.innerHTML = groupBodyHtml(plMap, card.dataset.grp);
          tbody.removeAttribute('data-lazy');
        }
        lockColumnWidths(card);
        syncScrollWidths();
        applyStickyCols(card);
        setupOrderTable();   // dựng lại header nổi cho đúng bề rộng cột vừa đo
      } else {
        invalidateTableMetrics();
      }
    };
  });
}

// 1 listener delegation trên host (không phải bind từng dòng mỗi lần render) — nhóm render
// lười (1.4) dựng tbody sau khi mở vẫn hoạt động đúng vì không cần bind lại.
function bindPLToggles() {
  $('#orderTableHost').addEventListener('click', e => {
    if (e.target.closest('[data-kh-toggle]')) { toggleKh(); return; }
    if (e.target.closest('input, button, a, th')) return;
    const sec = e.target.closest('[data-sec-toggle]');
    if (sec) { toggleSection(sec); return; }
    const row = e.target.closest('[data-pl-toggle]');
    if (!row) return;
    const plId = row.dataset.plToggle;
    const children = $$(`.pl-child-${plId}`);
    const isOpen = children.length && !children[0].classList.contains('hidden');
    children.forEach(c => c.classList.toggle('hidden', isOpen));
    row.classList.toggle('collapsed', isOpen);
    invalidateTableMetrics();
  });
}

// Thu/mở 1 khối bộ / Dùng chung / thành phần. Dùng class riêng (sec-hidden) nên không đụng
// trạng thái thu gọn của từng sản phẩm (pl-child.hidden). Mở khối cha thì khối con nào đang
// thu gọn vẫn giữ thu gọn.
function toggleSection(sec) {
  const id = sec.dataset.secToggle;
  const tbody = sec.closest('tbody');
  const rows = $$(`.sec-child-${id}`, tbody);
  const collapse = !sec.classList.contains('collapsed');
  sec.classList.toggle('collapsed', collapse);
  sec.setAttribute('aria-expanded', collapse ? 'false' : 'true');
  rows.forEach(r => r.classList.toggle('sec-hidden', collapse));
  if (!collapse) {
    rows.filter(r => r.matches('.sec-row.collapsed'))
      .forEach(sub => $$(`.sec-child-${sub.dataset.secToggle}`, tbody).forEach(r => r.classList.add('sec-hidden')));
  }
  invalidateTableMetrics();
}

// ============ THỐNG KÊ ============
function statCard({ label, value, sub, accent }) {
  const dot = ({ primary: '#1877f2', warning: '#f59e0b', danger: '#fa383e', slate: '#8a8d91' })[accent] || '#8a8d91';
  const txt = ({ primary: '#0c5dc7', warning: '#b45309', danger: '#c81f3d', slate: '#242526' })[accent] || '#242526';
  return `<div class="stat-card">
    <div class="stat-card-label"><span class="stat-dot" style="background:${dot}"></span>${esc(label)}</div>
    <div class="stat-card-value" style="color:${txt}">${value}</div>
    <div class="stat-card-sub">${esc(sub || '')}</div>
  </div>`;
}

function updateOrderStats() {
  // Thống kê theo phần đang HIỂN THỊ (đã áp bộ lọc, gồm "chỉ mã có số lượng").
  const rows = filteredOrderRows();
  const eff = (r, field) => qtyEffective(r, field);
  const stockOf = r => Number(r.tong_ton || 0);

  // Tổng sản phẩm = số phân loại (sản phẩm) khác nhau; SKU cùng sản phẩm gộp 1.
  const totalProducts = new Set(rows.map(r => (r.nhom_hang || '') + '|' + (r.phan_loai || ''))).size;
  const totalSku = rows.length;
  const totalStock = rows.reduce((s, r) => s + stockOf(r), 0);
  const totalReqQty = rows.reduce((s, r) => s + eff(r, 'sl_dat'), 0);
  const totalReqValue = rows.reduce((s, r) => s + eff(r, 'sl_dat') * Number(r.gia || 0), 0);
  const totalOrderValue = rows.reduce((s, r) => s + eff(r, 'sl_dat_hang') * Number(r.gia || 0), 0);

  const fmtInt = n => fmt(Math.round(Number(n) || 0));

  $('#orderStats').innerHTML = [
    statCard({ label: 'Tổng SKU', value: fmtInt(totalSku), sub: 'trong danh mục', accent: 'slate' }),
    statCard({ label: 'Tổng tồn', value: fmtInt(totalStock), sub: isCcdcView() ? 'DA + Ký gửi + CCDC + KG CCDC' : 'DA + Ký gửi', accent: 'primary' }),
    statCard({ label: 'Tổng SL yêu cầu', value: fmtInt(totalReqQty), sub: 'SL yêu cầu', accent: 'primary' }),
    statCard({ label: 'Tổng giá trị yêu cầu', value: fmtVND(totalReqValue), sub: 'SL yêu cầu × đơn giá', accent: 'warning' }),
    statCard({ label: 'Tổng giá trị đặt hàng', value: fmtVND(totalOrderValue), sub: 'SL đặt hàng × đơn giá', accent: 'warning' }),
  ].join('');
}

// ============ NHÁP CỤC BỘ (3.2) ============
// Tự lưu nháp state.changes vào localStorage (debounce 1s) — khôi phục được nếu mất mạng/
// token hết hạn giữa chừng. Khoá theo session_id, chỉ 1 đợt gần nhất/trình duyệt.
export function saveDraftLocalNow() {
  const sess = state.currentSession;
  if (sess && state.changes.size > 0) {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({
        sessionId: sess.session_id,
        changes: Array.from(state.changes.entries()),
        savedAt: Date.now(),
      }));
    } catch {}
    return;
  }
  // changes trống (hoặc chưa mở đợt nào) -> chỉ xoá nháp cũ nếu nó ĐÚNG là của đợt đang xem
  // (tránh xoá nhầm nháp của đợt khác khi vừa mở 1 đợt/màn khác mà chưa kịp gõ gì).
  if (!sess) return;
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return;
    const draft = JSON.parse(raw);
    if (draft && draft.sessionId === sess.session_id) localStorage.removeItem(DRAFT_KEY);
  } catch {}
}
const saveDraftLocal = debounce(saveDraftLocalNow, 1000);

// Hỏi khôi phục nếu có nháp khớp đúng đợt đang mở và chưa có thay đổi nào trong phiên hiện tại.
async function tryRestoreDraft() {
  const sess = state.currentSession;
  if (!sess || state.changes.size > 0) return;
  let draft;
  try { draft = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); } catch { draft = null; }
  if (!draft || draft.sessionId !== sess.session_id || !Array.isArray(draft.changes) || !draft.changes.length) return;
  const ok = await askConfirm({ title: 'Khôi phục thay đổi', message: `Khôi phục ${draft.changes.length} thay đổi chưa gửi từ lần trước?` });
  if (ok) draft.changes.forEach(([k, v]) => state.changes.set(k, v));
  else { try { localStorage.removeItem(DRAFT_KEY); } catch {} }
}

export function updateDraftIndicator() {
  saveDraftLocal();
  const n = state.changes.size;
  const draftActions = $('#draftActions');
  const status = $('#saveStatus');
  const action = state.currentAction;

  if (!action) {
    draftActions.classList.add('hidden');
    draftActions.classList.remove('flex');
    status.textContent = state.currentSession
      ? `Đợt ở trạng thái ${state.currentSession.trang_thai} · không có thao tác cho vai trò của bạn`
      : 'Danh mục · chỉ xem';
    return;
  }

  // Chế độ sửa-ô-đã-chỉnh (admin, AM cập nhật khi SUBMITTED): nút bật khi có ô đã sửa;
  // không điền sẵn hàng loạt, chỉ gửi những gì thay đổi.
  if (action.changesOnly) {
    if (n > 0) {
      draftActions.classList.remove('hidden');
      draftActions.classList.add('flex');
      $('#btnPlaceLabel').textContent = `${action.label} (${n} chỉnh)`;
      status.textContent = '';
      $('#btnPlace').disabled = false;
    } else {
      draftActions.classList.add('hidden');
      draftActions.classList.remove('flex');
      status.textContent = action.hint || 'Sửa ô cần thay đổi rồi bấm lưu';
    }
    return;
  }

  // Số dòng sẽ gửi = có qty > 0 HOẶC có ghi chú.
  const fillN = state.rows.reduce((a, r) => a + ((qtyEffective(r, action.editField) > 0 || noteEffective(r, action.editNoteField)) ? 1 : 0), 0);

  if (fillN > 0) {
    draftActions.classList.remove('hidden');
    draftActions.classList.add('flex');
    if (n > 0) {
      $('#btnPlaceLabel').textContent = `${action.label} (${fillN} · ${n} chỉnh)`;
      status.textContent = '';
    } else {
      $('#btnPlaceLabel').textContent = `${action.label} theo gợi ý (${fillN})`;
      status.textContent = 'Đã điền sẵn theo gợi ý — chỉnh tay ở ô cần thay đổi rồi bấm xác nhận';
    }
    $('#btnPlace').disabled = false;
  } else {
    draftActions.classList.add('hidden');
    draftActions.classList.remove('flex');
    status.textContent = `Sẵn sàng — bấm "${action.label}" sau khi nhập`;
  }
}

// ============ GỬI ĐẶT HÀNG ============
async function placeOrder() {
  const action = state.currentAction;
  if (!action) return;
  const items = [];
  if (action.changesOnly) {
    // Chỉ gửi các dòng CÓ chỉnh (trong state.changes), mỗi dòng gồm đúng các field vừa sửa
    // — không đụng dòng/cột khác, không điền sẵn hàng loạt (admin & AM cập nhật SUBMITTED).
    const noteOf = {};
    (state.editFields || []).forEach(f => { if (f.noteField) noteOf[f.field] = f.noteField; });
    for (const [id, ch] of state.changes) {
      const r = state.rowIndex.get(id);
      if (!r || r.editable === false) continue;
      const item = { ma_bravo: id };
      let has = false;
      (state.editFields || []).forEach(f => {
        if (ch[f.field] !== undefined) { item[f.field] = Number(ch[f.field] || 0); has = true; }
        const nf = noteOf[f.field];
        if (nf && ch[nf] !== undefined) { item[nf] = ch[nf]; has = true; }
      });
      if (has) items.push(item);
    }
  } else {
    // Gom từ state (không phải DOM): mọi dòng có SL hiệu lực > 0 (đã gồm giá trị điền sẵn
    // theo gợi ý, không chỉ các dòng chỉnh tay) — không phụ thuộc dòng có đang render hay
    // không (bộ lọc ẩn dòng, nhóm đang đóng…), tránh sót thay đổi khi dòng không có trong DOM.
    state.rows.forEach(r => {
      if (r.editable === false) return;
      const qty = qtyEffective(r, action.editField);
      const note = noteEffective(r, action.editNoteField);
      if (qty <= 0 && !note) return;
      const item = { ma_bravo: r.ma_bravo };
      item[action.editField] = Math.max(0, qty);
      item[action.editNoteField] = note;
      items.push(item);
    });
  }
  if (!items.length) return;
  // Bước có hệ quả cần báo trước (vd PM sửa đợt đã duyệt -> đợt quay về chờ Manager duyệt lại).
  if (action.confirm && !(await askConfirm({ title: action.label, message: action.confirm, okLabel: 'Tiếp tục' }))) return;
  const keepId = state.currentSession && state.currentSession.session_id;
  $('#btnPlace').disabled = true;
  $('#btnPlaceLabel').textContent = 'Đang lưu…';
  try {
    const res = await rpc(action.endpoint, keepId, items);
    toast(`Đã ${action.label.toLowerCase()}: +${res.created} ~${res.updated} -${res.deleted}. Trạng thái → ${res.newStatus}`);
    state.changes.clear();
    saveDraftLocalNow();
    await loadSessions();
    await loadOrderData(keepId);   // ở lại đúng đợt vừa xác nhận, không nhảy sang đợt khác
  } catch (e) {
    toast(e.message, 'error');
    $('#btnPlace').disabled = false;
    updateDraftIndicator();
  }
}

export function bindGlobalDraftActions() {
  $('#btnPlace').onclick = placeOrder;
  $('#btnReset').onclick = async () => {
    if (state.changes.size === 0) return;
    if (!(await askConfirm({ title: 'Huỷ thay đổi', message: 'Huỷ toàn bộ thay đổi chưa lưu?', danger: true, okLabel: 'Huỷ thay đổi' }))) return;
    state.changes.clear();
    saveDraftLocalNow();
    renderOrderBody();
    updateOrderStats();
    updateDraftIndicator();
  };
}

// ============ MODAL TẠO ĐỢT ============
// Nạp danh sách nhóm sản phẩm thành checkbox (chọn nhiều). Lỗi -> báo nhẹ, vẫn tạo được đợt
// "tất cả nhóm" (không tick gì).
async function populateSessionGroupOptions(bu) {
  const box = $('#modalSessNhomList');
  if (!box) return;
  box.innerHTML = '<div class="px-2 py-1.5 text-slate-400">Đang tải…</div>';
  try {
    const groups = await rpc('listProductGroups', { bu: bu || '' });
    let list = Array.isArray(groups) ? groups : [];
    if (state.user.role === 'PM' && state.user.scope) {
      const pmScope = new Set(state.user.scope.split(/[;,]/).map(s => s.trim().toLowerCase()).filter(Boolean));
      list = list.filter(g => pmScope.has(g.trim().toLowerCase()));
    }
    box.innerHTML = list.length
      ? list.map(g => `
        <label class="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-slate-50 cursor-pointer">
          <input type="checkbox" class="rounded msn-opt shrink-0" value="${esc(g)}"/>
          <span class="truncate">${esc(g)}</span>
        </label>`).join('')
      : '<div class="px-2 py-1.5 text-slate-400">Không có nhóm sản phẩm</div>';
  } catch (e) {
    console.warn('[populateSessionGroupOptions]', e);
    box.innerHTML = '<div class="px-2 py-1.5 text-danger-600">Không tải được danh sách nhóm — có thể tạo đợt cho tất cả nhóm</div>';
  }
}

async function populateSessionBUOptions() {
  const sel = $('#modalSessBU');
  if (!sel) return;
  const role = state.user.role;
  if (role === 'AM' && state.user.bu) {
    sel.innerHTML = `<option value="${esc(state.user.bu)}">${esc(state.user.bu)}</option>`;
    sel.disabled = true;
    return;
  }
  sel.disabled = false;
  try {
    const list = await rpc('listBU');
    if (Array.isArray(list) && list.length) {
      sel.innerHTML = list.map(b => `<option value="${esc(b.bu_code || b.bu)}">${esc(b.ten_bu || b.bu)}</option>`).join('');
      if (state.user.bu) sel.value = state.user.bu;
    } else {
      sel.innerHTML = '<option value="">Không có BU</option>';
    }
  } catch (e) {
    console.warn('[populateSessionBUOptions]', e);
    sel.innerHTML = '<option value="">Lỗi tải BU</option>';
  }
}

// Chủ sở hữu ĐKLH (xuất xứ): bắt buộc khi đợt có miền + nhóm đang bật CSH (server trả về
// miens/groups). Không tick nhóm nào = mọi nhóm của BU -> xét toàn bộ danh sách nhóm.
let _cshOpts = null;
async function loadCshOptions() {
  if (_cshOpts) return _cshOpts;
  try { _cshOpts = await rpc('listCshOptions', 'MN'); }
  catch (e) { console.warn('[listCshOptions]', e); _cshOpts = { miens: [], groups: [], owners_by_group: {} }; }
  return _cshOpts;
}

// Loại hàng đang chọn trên form (bắt buộc; mở form luôn về mặc định Tiêu hao).
function sessionLoaiHang() {
  const r = document.querySelector('input[name="modalSessLoai"]:checked');
  return r ? r.value : '';
}

// Nhóm sản phẩm của đợt đang tạo (chữ thường); không tick nhóm nào = mọi nhóm của BU.
function sessionGroupKeys() {
  const all = $$('#modalSessNhomList .msn-opt');
  const ticked = all.filter(x => x.checked);
  return (ticked.length ? ticked : all).map(x => x.value.trim().toLowerCase());
}

// CSH chỉ áp cho đợt Tiêu hao; đợt CCDC/Thiết bị không chọn CSH.
function sessionCshNeeded() {
  if (sessionLoaiHang() !== LOAI_HANG_DEFAULT) return false;
  const o = _cshOpts;
  if (!o || !o.groups || !o.groups.length) return false;
  const targetMiens = state.user.role === 'AM' ? [state.mien] : ['MB', 'MN'];
  if (!targetMiens.some(m => o.miens.includes(m))) return false;
  return sessionGroupKeys().some(g => o.groups.includes(g));
}

// Chỉ hiện CSH có lô Tiêu hao thuộc nhóm của đợt; đổi nhóm mà CSH đang chọn không còn hợp lệ thì bỏ chọn.
function renderSessionCshOptions() {
  const sel = $('#modalSessCsh');
  if (!sel) return;
  // Server chưa trả owners_by_group (frontend lên trước edge function) -> dùng danh sách gộp.
  const o = _cshOpts || {}, byGroup = o.owners_by_group;
  const owners = byGroup
    ? [...new Set(sessionGroupKeys().flatMap(g => byGroup[g] || []))].sort((a, b) => a.localeCompare(b, 'vi'))
    : (o.owners || []);
  const cur = sel.value;
  sel.innerHTML = '<option value="">— Chọn chủ sở hữu —</option>'
    + owners.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
  sel.value = owners.includes(cur) ? cur : '';
}

function syncSessionCshField() {
  renderSessionCshOptions();
  const wrap = $('#modalSessCshWrap');
  if (!wrap) return;
  const need = sessionCshNeeded();
  wrap.classList.toggle('hidden', !need);
  const note = $('#modalSessCshNote');
  if (note) note.textContent = need
    ? `Áp dụng cho miền ${(_cshOpts.miens || []).join(', ')} · nhóm ${(_cshOpts.groups || []).join(', ')}: màn hình và Excel chỉ tính tồn kho của chủ sở hữu này.`
    : '';
}

async function populateSessionCshOptions() {
  if (!$('#modalSessCsh')) return;
  await loadCshOptions();
  syncSessionCshField();
}

// Tên đợt theo mẫu cố định — SERVER tự đặt khi tạo (buildSessionName trong order-api),
// form chỉ hiển thị bản xem trước, không sửa được:
//   T{tháng}/{năm} · {MÃ BU} · {MIỀN} · {nhóm SP | Tất cả nhóm} [· CCDC/Thiết bị | · CSH {chủ sở hữu}] · Đợt {n}
// AM tạo cho miền của mình; vai trò khác tạo cả 2 miền -> xem trước ghi "MB/MN" (server đặt
// 2 tên riêng, chung số n). n = số thứ tự kế tiếp trong các đợt đã có cùng phần đầu. Client chỉ
// thấy các đợt mình được xem nên n trên form có thể lệch; tên thật lấy theo server.
function suggestSessionName() {
  const now = new Date();
  const head = `T${now.getMonth() + 1}/${now.getFullYear()}`;
  const bu = ($('#modalSessBU') || {}).value || '';
  const miens = state.user.role === 'AM' ? [String(state.mien || '').toUpperCase()] : ['MB', 'MN'];
  const nhom = $$('#modalSessNhomList .msn-opt').filter(x => x.checked).map(x => x.value.trim());
  const grpLabel = !nhom.length ? 'Tất cả nhóm' : nhom.length <= 3 ? nhom.join(', ') : `${nhom.slice(0, 2).join(', ')} +${nhom.length - 2}`;
  const loai = sessionLoaiHang();
  const csh = sessionCshNeeded() ? (($('#modalSessCsh') || {}).value || '') : '';
  const baseOf = (mienLabel) => {
    const parts = [head];
    if (bu) parts.push(bu.toUpperCase());
    parts.push(mienLabel);
    parts.push(grpLabel);
    if (loai && loai !== LOAI_HANG_DEFAULT) parts.push(loaiHangLabel(loai));
    if (csh) parts.push(`CSH ${csh}`);
    return parts.join(' · ');
  };
  let max = 0;
  miens.forEach(m => {
    const prefix = (baseOf(m) + ' · Đợt ').toLowerCase();
    (state.sessions || []).forEach(s => {
      const name = String(s.ten_dot || '').trim().toLowerCase();
      if (!name.startsWith(prefix)) return;
      const n = parseInt(name.slice(prefix.length), 10);
      if (n > max) max = n;
    });
  });
  return `${baseOf(miens.join('/'))} · Đợt ${max + 1}`;
}

function refreshSuggestedName() {
  const input = $('#modalSessName');
  if (input) input.value = suggestSessionName();
}

function openCreateSessionModal() {
  const modal = $('#modalCreateSession');
  modal.classList.remove('hidden');
  $('#modalSessName').value = '';
  const nameInput = $('#modalSessName');
  if (!nameInput._suggestBound) {
    nameInput._suggestBound = true;
    $('#modalSessNhomList').addEventListener('change', refreshSuggestedName);
    $('#modalSessBU').addEventListener('change', refreshSuggestedName);
    $('#modalSessCsh').addEventListener('change', refreshSuggestedName);
    // Đợt CCDC/Thiết bị không chọn CSH -> đổi loại hàng thì ẩn / hiện ô CSH và đổi tên xem trước.
    $$('input[name="modalSessLoai"]').forEach(r => r.addEventListener('change', () => { syncSessionCshField(); refreshSuggestedName(); }));
  }
  $$('input[name="modalSessLoai"]').forEach(r => { r.checked = r.value === LOAI_HANG_DEFAULT; });
  refreshSuggestedName();
  $('#modalErr').textContent = '';
  $('#modalSessCshWrap').classList.add('hidden');
  $('#modalSessCsh').value = '';   // mở lại form: không giữ CSH của lần trước
  const nhomBox = $('#modalSessNhomList');
  if (nhomBox && !nhomBox._cshBound) {
    nhomBox._cshBound = true;
    // Đổi nhóm có thể bỏ chọn CSH -> cập nhật lại tên xem trước.
    nhomBox.addEventListener('change', () => { syncSessionCshField(); refreshSuggestedName(); });
  }
  populateSessionBUOptions().then(async () => {
    const buSel = $('#modalSessBU');
    await populateSessionGroupOptions(buSel ? buSel.value : '');
    await populateSessionCshOptions();
    refreshSuggestedName();
    if (buSel && !buSel._grpBound) {
      buSel._grpBound = true;
      buSel.addEventListener('change', () => populateSessionGroupOptions(buSel.value).then(() => { syncSessionCshField(); refreshSuggestedName(); }));
    }
  });

  const role = state.user.role;
  const noteEl = $('#modalNote');
  if (noteEl) {
    noteEl.innerHTML = role === 'AM'
      ? `Đợt sẽ được tạo riêng cho miền <strong>${state.mien}</strong> (miền đang chọn).`
      : role === 'PM'
      ? `Đợt sẽ được tạo cho <strong>cả miền Bắc và miền Nam</strong> ở trạng thái <strong>Chờ PM duyệt</strong>. Bạn điền cột SL PM duyệt.`
      : `Đợt sẽ được tạo cho <strong>cả miền Bắc và miền Nam</strong> với cùng tên. Sale manager mỗi miền có thể bắt đầu nhập đặt hàng ngay.`;
  }
  setTimeout(() => $('#modalSessBU').focus(), 50);

  const release = trapModal(modal, () => close());
  const close = () => { modal.classList.add('hidden'); release(); };
  $('#modalClose').onclick = close;
  $('#modalCancel').onclick = close;

  $('#modalSubmit').onclick = async () => {
    const name = $('#modalSessName').value.trim();   // chỉ để tham khảo; server tự đặt tên
    const buSel = $('#modalSessBU');
    const bu = buSel ? buSel.value : '';
    if (!bu) { $('#modalErr').textContent = 'Vui lòng chọn BU'; return; }
    const loai = sessionLoaiHang();
    if (!loai) { $('#modalErr').textContent = 'Vui lòng chọn loại hàng'; return; }
    const csh = sessionCshNeeded() ? $('#modalSessCsh').value : '';
    if (sessionCshNeeded() && !csh) { $('#modalErr').textContent = 'Vui lòng chọn chủ sở hữu ĐKLH (xuất xứ)'; return; }
    const btn = $('#modalSubmit');
    btn.disabled = true; btn.textContent = 'Đang tạo…';
    try {
      let toastMsg;
      const nhom = $$('#modalSessNhomList .msn-opt').filter(x => x.checked).map(x => x.value);
      if (role === 'AM') {
        const s = await rpc('createSession', name, state.mien, '', nhom, bu, csh, loai);
        state.pinnedSessionId = (s && s.session_id) || null;
        toastMsg = `Đã tạo đợt "${(s && s.ten_dot) || name}" cho miền ${state.mien}`;
      } else {
        const r = await rpc('createSessionBoth', name, '', nhom, bu, csh, loai);
        toastMsg = `Đã tạo đợt "${(r && r.mb && r.mb.ten_dot) || name}" cho cả 2 miền`;
        // Hiển thị + mở đợt mới tạo của 1 miền cụ thể (ALL không xem chi tiết đợt được).
        const targetMien = state.mien === 'MN' ? 'MN' : 'MB';
        const created = targetMien === 'MN' ? (r && r.mn) : (r && r.mb);
        state.mien = targetMien;
        state.pinnedSessionId = (created && created.session_id) || null;
        syncMienSelect();
      }
      toast(toastMsg);
      close();
      await loadSessions();
      renderView();
    } catch (e) {
      $('#modalErr').textContent = e.message;
    } finally {
      btn.disabled = false; btn.textContent = 'Tạo đợt';
    }
  };
}
