-- ============================================================
--  20_sv_drop_unused_columns_ROLLBACK.sql
-- ============================================================
--  Thêm lại các cột đã bỏ và nạp giá trị từ backup.sv_20261028 (khớp theo
--  khoá upsert sv_key + item_code + builtin_order). Giá trị 'NaN' đã dọn ở
--  các cột text còn lại cũng được khôi phục như trước.
--  Dòng thêm vào sau migration không có trong backup → các cột này để NULL.
--  Muốn pipeline ghi lại các cột: thêm lại các cột vào SUPABASE_COLUMN_MAP
--  và SUPABASE_COLUMN_TYPES trong merge_sv.py.
--
--  LƯU Ý (2026-10-28): backup.sv_20261028 đã được drop theo yêu cầu → file này
--  không còn chạy được; chỉ giữ để tham khảo.
-- ============================================================

begin;

alter table app_order.sv
  add column if not exists year          text,
  add column if not exists sale_id       numeric,
  add column if not exists ps_name       text,
  add column if not exists contract_no   text,
  add column if not exists ten_benh_nhan text,
  add column if not exists id_2          numeric,
  add column if not exists created_by_id numeric,
  add column if not exists branch_code   text;

update app_order.sv s set
  year          = b.year,
  sale_id       = b.sale_id,
  ps_name       = b.ps_name,
  contract_no   = b.contract_no,
  ten_benh_nhan = b.ten_benh_nhan,
  id_2          = b.id_2,
  created_by_id = b.created_by_id,
  branch_code   = b.branch_code,
  sv_no         = b.sv_no,
  supplier_code = b.supplier_code,
  item_name     = b.item_name,
  ps            = b.ps,
  area          = b.area,
  ktv_name      = b.ktv_name,
  customer_id   = b.customer_id,
  customer_name = b.customer_name,
  ten_bac_si    = b.ten_bac_si,
  noi_dung_sv   = b.noi_dung_sv,
  quantity      = b.quantity
from backup.sv_20261028 b
where b.sv_key = s.sv_key
  and b.item_code = s.item_code
  and b.builtin_order = s.builtin_order;

commit;

-- Ghi chú: id_1 đã bị drop trước migration này nên không có trong backup.
-- Thứ tự cột sau rollback khác ban đầu (cột thêm lại nằm cuối bảng).
