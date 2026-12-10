-- ============================================================
--  21_sv_restore_builtin_order.sql  —  app_order.sv: khôi phục builtin_order
-- ============================================================
--  Sự cố 2026-10-28: sau 20_sv_drop_unused_columns.sql, cột builtin_order bị
--  drop ngoài kế hoạch (kéo theo unique index sv_upsert_key_idx). Backup
--  backup.sv_20261028 cũng đã bị drop → không lấy lại được từ DB.
--
--  builtin_order là 1 phần BẮT BUỘC của khoá upsert (sv_key, item_code,
--  builtin_order): 1 SV có thể có nhiều dòng cùng item_code (~860 nhóm).
--
--  Cách khôi phục (3 bước, chạy theo thứ tự):
--    BƯỚC 1 (file này, phần 1): backup + thêm lại cột.
--    BƯỚC 2: chạy pipeline merge_sv.py → nạp lại toàn bộ
--            dòng từ file Bravo gốc, có builtin_order. Pipeline tự tạo lại
--            sv_upsert_key_idx. Dòng cũ (builtin_order NULL) không bị đụng vì
--            NULL không trùng khoá → tạm thời bảng có cả dòng cũ lẫn mới.
--    BƯỚC 3 (file này, phần 3): xoá dòng cũ còn builtin_order NULL.
--  Giữa bước 2 và 3, usage bị đếm đôi → chạy bước 3 ngay sau pipeline.
-- ============================================================


-- ── BƯỚC 1 ──────────────────────────────────────────────────
begin;

create table backup.sv_20261028_pre_restore as table app_order.sv;

alter table app_order.sv add column if not exists builtin_order numeric;

comment on column app_order.sv.builtin_order is
  'Số thứ tự dòng trong SV (Bravo BuiltinOrder). Thuộc khoá upsert '
  'sv_upsert_key_idx (sv_key, item_code, builtin_order) — KHÔNG được drop.';

commit;


-- ── BƯỚC 2: chạy pipeline (ngoài SQL Editor) ────────────────
--   python "D:\1. GIANG\Data\Script\import supabase\merge_sv.py"


-- ── BƯỚC 3 ──────────────────────────────────────────────────
-- Kiểm tra trước khi xoá: số dòng mới (có builtin_order) phải ≈ 100.177
-- select count(*) filter (where builtin_order is not null) new_rows,
--        count(*) filter (where builtin_order is null)     old_rows
-- from app_order.sv;

begin;

delete from app_order.sv where builtin_order is null;

commit;

-- Chạy RIÊNG sau khi commit (không chạy được trong transaction):
-- vacuum (full, analyze) app_order.sv;

-- Kiểm tra sau khi chạy
-- select indexdef from pg_indexes where schemaname='app_order' and tablename='sv';
--   → phải có sv_upsert_key_idx (sv_key, item_code, builtin_order)
-- Dòng có trong backup nhưng không có trong nguồn Bravo (~55 dòng):
-- select b.* from backup.sv_20261028_pre_restore b
-- where not exists (select 1 from app_order.sv s
--                   where s.sv_key = b.sv_key and s.item_code = b.item_code);
