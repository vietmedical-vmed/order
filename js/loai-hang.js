// Bộ lọc chung "Phân loại" (thẻ trượt ở hàng tab): Tiêu hao | CCDC/Thiết bị.
// Lưu ở state.loaiHang, dùng cho mọi tab có dữ liệu theo vật tư / đợt; mở app là Tiêu hao.
// Tab không có trong bảng xử lý (Cấu hình, Nhật ký) thì ẩn thẻ.
import { $, $$ } from './utils.js';
import { state } from './state.js';

let _handlers = {};
let _beforeChange = null;

export function syncLoaiSeg() {
  const seg = $('#loaiSeg');
  if (!seg) return;
  seg.classList.toggle('hidden', !_handlers[state.view]);
  $$('.view-btn', seg).forEach(b => {
    const on = b.dataset.loai === state.loaiHang;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

// handlers: { tab: hàm nạp / lọc lại }. beforeChange: async () => false để huỷ việc đổi.
export function bindLoaiSeg(handlers, beforeChange) {
  _handlers = handlers;
  _beforeChange = beforeChange;
  $$('#loaiSeg .view-btn').forEach(b => {
    b.onclick = async () => {
      if (!_handlers[state.view] || b.dataset.loai === state.loaiHang) return;
      if (_beforeChange && !(await _beforeChange())) return;
      state.loaiHang = b.dataset.loai;
      syncLoaiSeg();
      _handlers[state.view]();
    };
  });
}
