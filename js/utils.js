// ============ TIỆN ÍCH DÙNG CHUNG ============
export const $ = (sel, root) => (root || document).querySelector(sel);
export const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

export const fmt = n => (n == null || n === '') ? '—' : Math.round(Number(n)).toLocaleString('vi-VN');
export const dash0 = n => (n == null || n === '' || Number(n) === 0) ? '—' : Math.round(Number(n)).toLocaleString('vi-VN');

export const fmtDate = d => {
  if (!d) return '—';
  const dt = new Date(d);
  return isNaN(dt) ? '—' : dt.toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' });
};

export const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Tách chuỗi nhóm sản phẩm của đợt ("A;B" hoặc "A,B") -> ['A','B'] (bỏ khoảng trắng/rỗng).
export const splitGroups = s => String(s || '').split(/[,;]/).map(x => x.trim()).filter(Boolean);

// Loại hàng của đợt (order_sessions.loai_hang). Giữ đồng bộ với LOAI_HANG ở order-api/index.ts.
export const LOAI_HANG = { TIEU_HAO: 'Tiêu hao', CCDC_TB: 'CCDC/Thiết bị' };
export const LOAI_HANG_DEFAULT = 'TIEU_HAO';
export const loaiHangLabel = v => LOAI_HANG[v] || '';
// Đợt CCDC/Thiết bị: tổng tồn cộng thêm kho CCDC + KG CCDC, có 2 cột riêng trên màn và Excel.
// Loại hàng để lọc 1 đợt: đợt cũ chưa có loại hàng đều là đợt Tiêu hao.
export const loaiHangOfSession = s => (s && s.loai_hang) || LOAI_HANG_DEFAULT;
export const isCcdcSession = s => !!s && s.loai_hang === 'CCDC_TB';

export function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

// Ép số cho ô Excel (tránh chuỗi); rỗng khi không phải số.
export function num0(v) { const n = Number(v); return isFinite(n) ? n : (v == null ? '' : v); }

export function fmtVND(n) {
  if (!n) return '—';
  if (Math.abs(n) >= 1e9) return (n / 1e9).toLocaleString('vi-VN', { maximumFractionDigits: 2 }) + ' tỷ';
  if (Math.abs(n) >= 1e6) return (n / 1e6).toLocaleString('vi-VN', { maximumFractionDigits: 1 }) + ' tr';
  return n.toLocaleString('vi-VN') + ' đ';
}

// So sánh chuỗi tiếng Việt (dùng để sắp nhóm hàng / phân loại theo ABC).
export const viCmp = (a, b) => String(a).localeCompare(String(b), 'vi', { numeric: true, sensitivity: 'base' });
