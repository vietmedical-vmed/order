// Xuất Excel — SheetJS nạp lười 1 lần khi cần (không ảnh hưởng tốc độ mở app).
import { $, num0 } from './utils.js';
import { rpc } from './api.js';
import { state } from './state.js';
import { toast } from './toast.js';
import { orderRowsForExport, bosOf } from './bo-order.js';

let _xlsxLoading = null;
export function loadSheetJS() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (_xlsxLoading) return _xlsxLoading;
  _xlsxLoading = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
    s.onload = () => resolve(window.XLSX);
    s.onerror = () => reject(new Error('Không tải được thư viện xuất Excel (kiểm tra mạng)'));
    document.head.appendChild(s);
  });
  return _xlsxLoading;
}

const pctInt = v => Math.round(Number(v) || 0);
const moi = r => {
  const th = Number(r.tb_th || 0);
  return th > 0 ? Math.floor(Number(r.ton_kho || 0) / th) : '';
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
const withBo = (arr, extra) => (state.boMap ? [...arr.slice(0, 6), ...extra, ...arr.slice(6)] : arr);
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
    const header = ['STT','Mã Bravo','Mã NCC','Tên hàng','Nhóm hàng','Phân loại','Chủ sở hữu ĐKLH','Mức độ SD',
      'Tồn kho (DA)','Hàng ký gửi','Vét thầu (GU)','Hàng đi đường','Tổng tồn',
      'SL TH FY24','SL TH FY25','SL TH FY26 YTD',
      '% SD','TB tháng TH','TB KH','Safety stock','MoI (tháng)','Số tháng đặt','Leadtime (tháng)','Gợi ý'];
    const aoa = [withBo(header, BO_HEADER)];
    orderRowsForExport(rows, thanhPhanOf).forEach(({ row: r, khoi }, i) => {
      aoa.push(withBo([
        i + 1, r.ma_bravo, r.code_ncc, r.ten_hang, r.nhom_hang, r.phan_loai, r.chu_so_huu || '', r.muc_do_sd || '',
        num0(r.ton_kho), num0(r.hang_ktv_bv), num0(r.hang_vet_thau), num0(r.hang_di_duong), num0(r.tong_ton),
        num0(r.sl_th_fy24), num0(r.sl_th_fy25), num0(r.sl_th_fy26_ytd),
        pctInt(r.ty_le_sd_pct), num0(r.tb_th), num0(r.tb_kh_3_thang), num0(r.safety_stock), moi(r),
        num0(r.so_thang_dat), num0(r.leadtime_thang), num0(r.goi_y_dat),
      ], [khoi, bosOf(r.phan_loai).join(', ')]));
    });
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = withBo([
      { wch: 5 }, { wch: 14 }, { wch: 14 }, { wch: 34 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 14 },
      { wch: 11 }, { wch: 11 }, { wch: 12 }, { wch: 12 }, { wch: 10 },
      { wch: 12 }, { wch: 12 }, { wch: 14 },
      { wch: 8 }, { wch: 13 }, { wch: 10 }, { wch: 11 }, { wch: 11 }, { wch: 11 }, { wch: 13 }, { wch: 9 },
    ], BO_COLS);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Bảng thông tin');
    const mien = state.mien || 'ALL';
    const fname = `bang-thong-tin_${mien}_${new Date().toISOString().slice(0, 10)}.xlsx`;
    XLSX.writeFile(wb, fname);
    toast(`Đã xuất ${rows.length} dòng ra Excel (.xlsx)`);
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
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
    const header = ['STT','Mã Bravo','Mã NCC','Tên hàng','Nhóm hàng','Phân loại','Chủ sở hữu ĐKLH','Mức độ SD',
      'Tồn kho (DA)','Hàng ký gửi','Vét thầu (GU)','Hàng đi đường','Tổng tồn',
      'SL TH FY24','SL TH FY25','SL TH FY26 YTD',
      '% SD','TB tháng TH','TB KH','Safety stock','MoI (tháng)','Số tháng đặt','Leadtime (tháng)','Gợi ý',
      'SL yêu cầu','SL PM duyệt','SL đặt hàng','DM','PO',
      'Ghi chú yêu cầu','Ghi chú PM duyệt','Ghi chú đặt hàng'];
    const aoa = [withBo(header, BO_HEADER)];
    orderRowsForExport(rows, thanhPhanOf).forEach(({ row: r, khoi }, i) => {
      aoa.push(withBo([
        i + 1, r.ma_bravo, r.code_ncc, r.ten_hang, r.nhom_hang, r.phan_loai, r.chu_so_huu || '', r.muc_do_sd || '',
        num0(r.ton_kho), num0(r.hang_ktv_bv), num0(r.hang_vet_thau), num0(r.hang_di_duong), num0(r.tong_ton),
        num0(r.sl_th_fy24), num0(r.sl_th_fy25), num0(r.sl_th_fy26_ytd),
        pctInt(r.ty_le_sd_pct), num0(r.tb_th), num0(r.tb_kh_3_thang), num0(r.safety_stock), moi(r),
        num0(r.so_thang_dat), num0(r.leadtime_thang), num0(r.goi_y_dat),
        num0(r.sl_yeu_cau), num0(r.sl_pm_duyet), num0(r.sl_dat_hang), r.de_nghi_mua_hang || '', r.po || '',
        r.ghi_chu_dat || '', r.ghi_chu_duyet || '', r.ghi_chu_dat_hang || '',
      ], [khoi, bosOf(r.phan_loai).join(', ')]));
    });
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = withBo([
      { wch: 5 }, { wch: 14 }, { wch: 14 }, { wch: 34 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 14 },
      { wch: 11 }, { wch: 11 }, { wch: 12 }, { wch: 12 }, { wch: 10 },
      { wch: 12 }, { wch: 12 }, { wch: 14 },
      { wch: 8 }, { wch: 13 }, { wch: 10 }, { wch: 11 }, { wch: 11 }, { wch: 11 }, { wch: 13 }, { wch: 9 },
      { wch: 11 }, { wch: 12 }, { wch: 12 }, { wch: 16 }, { wch: 16 },
      { wch: 24 }, { wch: 24 }, { wch: 24 },
    ], BO_COLS);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Đặt hàng');
    const se = data.session || sess;
    const fname = `dat-hang_${String(se.ten_dot || 'dot').replace(/\s+/g, '-')}_${se.mien || ''}_${new Date().toISOString().slice(0, 10)}.xlsx`;
    XLSX.writeFile(wb, fname);
    toast(`Đã xuất ${rows.length} dòng ra Excel (.xlsx)`);
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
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
