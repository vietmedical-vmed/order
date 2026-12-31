// Xuất Excel — SheetJS nạp lười 1 lần khi cần (không ảnh hưởng tốc độ mở app).
import { $, num0, isCcdcSession } from './utils.js';
import { rpc } from './api.js';
import { state, isCcdcView } from './state.js';
import { toast } from './toast.js';
import { orderRowsForExport, bosOf } from './bo-order.js';

let _xlsxLoading = null;
export function loadSheetJS() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (_xlsxLoading) return _xlsxLoading;
  _xlsxLoading = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    // Bản trên npm/cdnjs dừng ở 0.18.5; bản vá lỗi bảo mật chỉ có ở cdn.sheetjs.com.
    s.src = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
    s.integrity = 'sha384-EnyY0/GSHQGSxSgMwaIPzSESbqoOLSexfnSMN2AP+39Ckmn92stwABZynq1JyzdT';
    s.crossOrigin = 'anonymous';
    s.onload = () => resolve(window.XLSX);
    s.onerror = () => reject(new Error('Không tải được thư viện xuất Excel (kiểm tra mạng)'));
    document.head.appendChild(s);
  });
  return _xlsxLoading;
}

const pctInt = v => Math.round(Number(v) || 0);
// Hệ số tồn kho tiêu chuẩn = Số tháng đặt + Safety stock (số tháng của nhóm SP) — như thẻ nhóm trên màn.
const stdMonths = r => {
  const n = Number(r.so_thang_dat || 0);
  return n > 0 ? n + Number(r.safety_stock || 0) : '';
};
const moi = r => {
  const th = Number(r.tb_th || 0);
  return th > 0 ? Math.floor(Number(r.tong_ton || 0) / th) : '';
};

// Chủ sở hữu ĐKLH (bảng thông tin): r.csh = { csh: số theo CSH }, key '' = Không có thông tin.
// Đang lọc 1 CSH trên màn -> chỉ xuất mã của CSH đó với số tồn/gợi ý của riêng CSH.
const CSH_NONE = '__none__';
const cshLabel = k => (k ? k : 'Không có thông tin');
function catalogRowsForExport() {
  const f = state.filters.csh;
  if (!f) return state.rows.map(r => ({ ...r, chu_so_huu: r.csh ? Object.keys(r.csh).map(cshLabel).join(', ') : '' }));
  const k = f === CSH_NONE ? '' : f;
  return state.rows.filter(r => r.csh && r.csh[k]).map(r => ({ ...r, ...r.csh[k], chu_so_huu: cshLabel(k) }));
}

// Thứ tự dòng = thứ tự màn hình đang xem (Theo bộ / A→Z, xem js/bo-order.js).
// Có dữ liệu bộ thì chèn 2 cột sau "Phân loại": Khối (khối hiển thị) + Bộ vật tư (mọi bộ chứa SP).
const BO_HEADER = ['Khối', 'Bộ vật tư'];
const BO_COLS = [{ wch: 30 }, { wch: 30 }];
const withBo = (arr, extra) => (state.boMap ? [...arr.slice(0, 5), ...extra, ...arr.slice(5)] : arr);
// Thành phần: dòng xuất đợt lấy từ server; thiếu (edge function cũ) thì tra dòng trên màn.
const thanhPhanOf = r => r.thanh_phan || ((state.rowIndex && state.rowIndex.get(r.ma_bravo)) || {}).thanh_phan || '';

// Xuất bảng thông tin (danh mục, không có đợt) từ state.rows đang hiển thị.
async function exportCatalogToExcel() {
  const btn = $('#btnExport');
  if (btn) btn.disabled = true;
  try {
    const rows = catalogRowsForExport();
    if (!rows || !rows.length) { toast('Chưa có dữ liệu để xuất', 'error'); return; }
    const XLSX = await loadSheetJS();
    const ccdcCols = isCcdcView() ? CCDC_EXPORT : [];
    const header = ['Mã Bravo','Mã NCC','Tên hàng','Nhóm hàng','Phân loại','Chủ sở hữu ĐKLH','Mức độ SD',
      'Kho DA','Ký gửi',...ccdcCols.map(c => c[0]),'Kho GU','Đi đường','Tổng tồn','Hệ số tồn kho TC (tháng)',
      'SL TH FY24','SL TH FY25','SL TH FY26 YTD',
      '% SD','TB tháng TH','TB KH','MoI (tháng)','Gợi ý'];
    const aoa = [withBo(header, BO_HEADER)];
    orderRowsForExport(rows, thanhPhanOf).forEach(({ row: r, khoi }) => {
      aoa.push(withBo([
        r.ma_bravo, r.code_ncc, r.ten_hang, r.nhom_hang, r.phan_loai, r.chu_so_huu || '', r.muc_do_sd || '',
        num0(r.ton_kho), num0(r.hang_ktv_bv), ...ccdcCols.map(c => num0(r[c[1]])), num0(r.hang_vet_thau), num0(r.hang_di_duong), num0(r.tong_ton), stdMonths(r),
        num0(r.sl_th_fy24), num0(r.sl_th_fy25), num0(r.sl_th_fy26_ytd),
        pctInt(r.ty_le_sd_pct), num0(r.tb_th), num0(r.tb_kh_3_thang), moi(r), num0(r.goi_y_dat),
      ], [khoi, bosOf(r.phan_loai).join(', ')]));
    });
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = withBo([
      { wch: 14 }, { wch: 14 }, { wch: 34 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 14 },
      { wch: 11 }, { wch: 11 }, ...ccdcCols.map(c => ({ wch: c[2] })), { wch: 12 }, { wch: 12 }, { wch: 10 }, { wch: 14 },
      { wch: 12 }, { wch: 12 }, { wch: 14 },
      { wch: 8 }, { wch: 13 }, { wch: 10 }, { wch: 11 }, { wch: 9 },
    ], BO_COLS);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Bảng thông tin');
    const mien = state.mien || 'ALL';
    const fname = `bang-thong-tin_${mien}${ccdcCols.length ? '_CCDC-TB' : ''}_${new Date().toLocaleDateString('sv-SE')}.xlsx`;
    XLSX.writeFile(wb, fname);
    toast(`Đã xuất ${rows.length} dòng ra Excel (.xlsx)`);
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

// Màn PM duyệt (tách Miền Bắc / Miền Nam): mỗi cột tồn / tiêu thụ xuất thành 2 cột theo miền.
// Số miền đợt lấy từ dòng xuất (server), số miền còn lại lấy từ dòng trên màn (r.other).
const MIEN_LABEL = { MB: 'Miền Bắc', MN: 'Miền Nam' };
const SPLIT_EXPORT = [
  ['Kho DA', 'ton_kho', 11], ['Ký gửi', 'hang_ktv_bv', 11], ['Kho GU', 'hang_vet_thau', 12],
  ['Đi đường', 'hang_di_duong', 12], ['Tổng tồn', 'tong_ton', 10],
];
const SPLIT_EXPORT_2 = [['% SD', 'ty_le_sd_pct', 8], ['TB tháng TH', 'tb_th', 13], ['TB KH', 'tb_kh_3_thang', 10]];
// Đợt CCDC/Thiết bị có thêm 2 cột kho sau Ký gửi.
const CCDC_EXPORT = [['Kho CCDC', 'kho_ccdc', 11], ['KG CCDC', 'kg_ccdc', 11]];
function regionExportCols(sess) {
  const sessMien = sess.mien;
  const stockCols = isCcdcSession(sess) ? [...SPLIT_EXPORT.slice(0, 2), ...CCDC_EXPORT, ...SPLIT_EXPORT.slice(2)] : SPLIT_EXPORT;
  const other = r => ((state.rowIndex && state.rowIndex.get(r.ma_bravo)) || {}).other || {};
  const pick = (r, m) => (m === sessMien ? r : other(r));
  const fmtV = (k, x) => (k === 'ty_le_sd_pct' ? pctInt(x[k]) : num0(x[k]));
  const split = list => list.flatMap(([h, k, wch]) => ['MB', 'MN'].map(m => ({
    h: `${h} - ${MIEN_LABEL[m]}`, wch: wch + 6, v: r => fmtV(k, pick(r, m)),
  })));
  return {
    stock: split(stockCols),
    usage: [
      ...split(SPLIT_EXPORT_2),
      ...['MB', 'MN'].map(m => ({ h: `MoI (tháng) - ${MIEN_LABEL[m]}`, wch: 17, v: r => moi(pick(r, m)) })),
    ],
    goiY: split([['Gợi ý', 'goi_y_dat', 9]]),
  };
}

// Xuất đợt đặt hàng (có session).
async function exportSessionToExcel(session) {
  const sess = session;
  const btn = $('#btnExport');
  if (btn) btn.disabled = true;
  try {
    const [data, XLSX] = await Promise.all([
      rpc('exportOrderData', sess.session_id),
      loadSheetJS(),
    ]);
    const rows = data.rows || [];
    if (!rows.length) { toast('Đợt này chưa có SKU nào', 'error'); return; }
    if (state.otherMien && state.user && state.user.role === 'PM') {
      exportSessionByRegion(XLSX, data, sess, rows);
      return;
    }
    const ccdcCols = isCcdcSession(sess) ? CCDC_EXPORT : [];
    const header = ['Mã Bravo','Mã NCC','Tên hàng','Nhóm hàng','Phân loại','Chủ sở hữu ĐKLH','Mức độ SD',
      'Kho DA','Ký gửi',...ccdcCols.map(c => c[0]),'Kho GU','Đi đường','Tổng tồn','Hệ số tồn kho TC (tháng)',
      'SL TH FY24','SL TH FY25','SL TH FY26 YTD',
      '% SD','TB tháng TH','TB KH','MoI (tháng)','Gợi ý',
      'SL yêu cầu','SL PM duyệt','SL đặt hàng','DM','PO',
      'Ghi chú yêu cầu','Ghi chú PM duyệt','Ghi chú đặt hàng'];
    const aoa = [withBo(header, BO_HEADER)];
    orderRowsForExport(rows, thanhPhanOf).forEach(({ row: r, khoi }) => {
      aoa.push(withBo([
        r.ma_bravo, r.code_ncc, r.ten_hang, r.nhom_hang, r.phan_loai, r.chu_so_huu || '', r.muc_do_sd || '',
        num0(r.ton_kho), num0(r.hang_ktv_bv), ...ccdcCols.map(c => num0(r[c[1]])), num0(r.hang_vet_thau), num0(r.hang_di_duong), num0(r.tong_ton), stdMonths(r),
        num0(r.sl_th_fy24), num0(r.sl_th_fy25), num0(r.sl_th_fy26_ytd),
        pctInt(r.ty_le_sd_pct), num0(r.tb_th), num0(r.tb_kh_3_thang), moi(r), num0(r.goi_y_dat),
        num0(r.sl_yeu_cau), num0(r.sl_pm_duyet), num0(r.sl_dat_hang), r.de_nghi_mua_hang || '', r.po || '',
        r.ghi_chu_dat || '', r.ghi_chu_duyet || '', r.ghi_chu_dat_hang || '',
      ], [khoi, bosOf(r.phan_loai).join(', ')]));
    });
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = withBo([
      { wch: 14 }, { wch: 14 }, { wch: 34 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 14 },
      { wch: 11 }, { wch: 11 }, ...ccdcCols.map(c => ({ wch: c[2] })), { wch: 12 }, { wch: 12 }, { wch: 10 }, { wch: 14 },
      { wch: 12 }, { wch: 12 }, { wch: 14 },
      { wch: 8 }, { wch: 13 }, { wch: 10 }, { wch: 11 }, { wch: 9 },
      { wch: 11 }, { wch: 12 }, { wch: 12 }, { wch: 16 }, { wch: 16 },
      { wch: 24 }, { wch: 24 }, { wch: 24 },
    ], BO_COLS);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Đặt hàng');
    const se = data.session || sess;
    const fname = `dat-hang_${String(se.ten_dot || 'dot').replace(/\s+/g, '-')}_${se.mien || ''}_${new Date().toLocaleDateString('sv-SE')}.xlsx`;
    XLSX.writeFile(wb, fname);
    toast(`Đã xuất ${rows.length} dòng ra Excel (.xlsx)`);
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

// Bản xuất của màn PM: cùng các cột như bản thường, cột tồn / tiêu thụ tách 2 miền.
function exportSessionByRegion(XLSX, data, sess, rows) {
  const { stock, usage, goiY } = regionExportCols(sess);
  const cols = [
    { h: 'Mã Bravo', wch: 14, v: r => r.ma_bravo }, { h: 'Mã NCC', wch: 14, v: r => r.code_ncc },
    { h: 'Tên hàng', wch: 34, v: r => r.ten_hang }, { h: 'Nhóm hàng', wch: 18, v: r => r.nhom_hang },
    { h: 'Phân loại', wch: 18, v: r => r.phan_loai },
    { h: 'Chủ sở hữu ĐKLH', wch: 18, v: r => r.chu_so_huu || '' }, { h: 'Mức độ SD', wch: 14, v: r => r.muc_do_sd || '' },
    ...stock,
    { h: 'Hệ số tồn kho TC (tháng)', wch: 14, v: r => stdMonths(r) },
    { h: 'SL TH FY24', wch: 12, v: r => num0(r.sl_th_fy24) }, { h: 'SL TH FY25', wch: 12, v: r => num0(r.sl_th_fy25) },
    { h: 'SL TH FY26 YTD', wch: 14, v: r => num0(r.sl_th_fy26_ytd) },
    ...usage,
    ...goiY,
    { h: 'SL yêu cầu', wch: 11, v: r => num0(r.sl_yeu_cau) }, { h: 'SL PM duyệt', wch: 12, v: r => num0(r.sl_pm_duyet) },
    { h: 'SL đặt hàng', wch: 12, v: r => num0(r.sl_dat_hang) },
    { h: 'DM', wch: 16, v: r => r.de_nghi_mua_hang || '' }, { h: 'PO', wch: 16, v: r => r.po || '' },
    { h: 'Ghi chú yêu cầu', wch: 24, v: r => r.ghi_chu_dat || '' }, { h: 'Ghi chú PM duyệt', wch: 24, v: r => r.ghi_chu_duyet || '' },
    { h: 'Ghi chú đặt hàng', wch: 24, v: r => r.ghi_chu_dat_hang || '' },
  ];
  const aoa = [withBo(cols.map(c => c.h), BO_HEADER)];
  orderRowsForExport(rows, thanhPhanOf).forEach(({ row: r, khoi }) => {
    aoa.push(withBo(cols.map(c => c.v(r)), [khoi, bosOf(r.phan_loai).join(', ')]));
  });
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = withBo(cols.map(c => ({ wch: c.wch })), BO_COLS);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Đặt hàng');
  const se = data.session || sess;
  const fname = `dat-hang_${String(se.ten_dot || 'dot').replace(/\s+/g, '-')}_${se.mien || ''}_2-mien_${new Date().toLocaleDateString('sv-SE')}.xlsx`;
  XLSX.writeFile(wb, fname);
  toast(`Đã xuất ${rows.length} dòng ra Excel (.xlsx), số tồn / tiêu thụ tách 2 miền`);
}

// Entry point: có đợt → xuất đợt, không có → xuất bảng thông tin.
export async function exportToExcel(session) {
  const sess = session || state.currentSession;
  if (sess && sess.session_id) {
    await exportSessionToExcel(sess);
  } else {
    await exportCatalogToExcel();
  }
}
