-- =====================================================================
--  Đợt đặt hàng theo LOẠI HÀNG (bắt buộc chọn khi tạo đợt).
--  order_sessions.loai_hang:
--    'TIEU_HAO' = Tiêu hao       (dm_vat_tu.phan_loai: DISPOSABLE, IMPLANT, hoặc để trống)
--    'CCDC_TB'  = CCDC/Thiết bị  (dm_vat_tu.phan_loai: CCDC, THIẾT BỊ, KHÁC)
--    NULL       = đợt tạo trước khi có tính năng này: không lọc theo loại hàng.
--  Quy đổi phan_loai -> loại hàng nằm ở LOAI_HANG (supabase/functions/order-api/index.ts).
--  Chạy TRƯỚC khi deploy order-api bản có loai_hang.
-- =====================================================================
set lock_timeout = '5s';

alter table app_order.order_sessions
  add column if not exists loai_hang text
  constraint ck_order_sessions_loai_hang check (loai_hang in ('TIEU_HAO', 'CCDC_TB'));

comment on column app_order.order_sessions.loai_hang is
  'Loại hàng của đợt: TIEU_HAO | CCDC_TB. NULL = đợt cũ, không lọc theo loại hàng.';

reset lock_timeout;

notify pgrst, 'reload schema';
