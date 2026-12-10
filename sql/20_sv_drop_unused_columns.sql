-- ============================================================
--  20_sv_drop_unused_columns.sql  —  app_order.sv: bỏ cột không dùng + dọn 'NaN'
-- ============================================================
--  Audit 2026-10-28: app chỉ đọc month, item_code, quantity, area (qua
--  usage_agg / usage_fy_agg / refresh_usage_indicators). Khoá upsert:
--  sv_key, item_code, builtin_order. Không có view, FK hay trigger trên sv.
--
--  Bỏ: year, sale_id, ps_name, contract_no, ten_benh_nhan, id_1, id_2,
--      created_by_id, branch_code.
--  Pipeline merge_sv.py (tên cũ merge_bao_cao_su_dung_vat_tu.py) đã thôi ghi các cột này. File
--  Excel/CSV đầu ra vẫn giữ chúng.
--
--  Dọn dữ liệu: pipeline cũ (pandas 3) lưu ô trống thành chuỗi 'NaN' trong cột
--  text → đổi 'NaN' và '' thành NULL. Các cột khoá không bị đụng tới.
--
--  Rollback: 20_sv_drop_unused_columns_ROLLBACK.sql (khôi phục từ backup).
-- ============================================================

begin;

-- 1) Backup toàn bộ bảng trước khi đổi (schema backup không expose qua API)
create table backup.sv_20261028 as table app_order.sv;

-- 2) Bỏ cột không dùng (id_1 có thể đã bị drop trước đó → IF EXISTS)
alter table app_order.sv
  drop column if exists year,
  drop column if exists sale_id,
  drop column if exists ps_name,
  drop column if exists contract_no,
  drop column if exists ten_benh_nhan,
  drop column if exists id_1,
  drop column if exists id_2,
  drop column if exists created_by_id,
  drop column if exists branch_code;

-- 3) 'NaN' / '' → NULL ở các cột text còn lại (không gồm khoá sv_key, item_code)
update app_order.sv set
  sv_no         = nullif(nullif(sv_no, 'NaN'), ''),
  supplier_code = nullif(nullif(supplier_code, 'NaN'), ''),
  item_name     = nullif(nullif(item_name, 'NaN'), ''),
  ps            = nullif(nullif(ps, 'NaN'), ''),
  area          = nullif(nullif(area, 'NaN'), ''),
  ktv_name      = nullif(nullif(ktv_name, 'NaN'), ''),
  customer_id   = nullif(nullif(customer_id, 'NaN'), ''),
  customer_name = nullif(nullif(customer_name, 'NaN'), ''),
  ten_bac_si    = nullif(nullif(ten_bac_si, 'NaN'), ''),
  noi_dung_sv   = nullif(nullif(noi_dung_sv, 'NaN'), '')
where sv_no in ('NaN', '') or supplier_code in ('NaN', '') or item_name in ('NaN', '')
   or ps in ('NaN', '') or area in ('NaN', '') or ktv_name in ('NaN', '')
   or customer_id in ('NaN', '') or customer_name in ('NaN', '')
   or ten_bac_si in ('NaN', '') or noi_dung_sv in ('NaN', '');

-- quantity là NUMERIC: 'NaN' → NULL (hiện 0 dòng, giữ cho chắc)
update app_order.sv set quantity = null where quantity = 'NaN';

commit;

-- Bảng mất nhiều cột + update nhiều dòng → thu hồi chỗ và cập nhật thống kê.
-- VACUUM không chạy được trong transaction: chạy RIÊNG câu này sau khi commit.
-- vacuum (analyze) app_order.sv;

-- Kiểm tra sau khi chạy
-- select count(*) from app_order.sv;                       -- = count(*) của backup.sv_20261028
-- select count(*) from app_order.sv where ktv_name = 'NaN'; -- = 0
-- select * from public.usage_agg(...);                      -- order app vẫn chạy
