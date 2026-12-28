-- Rollback 29. Deploy lại order-api bản trước (không gọi fn_luu_dot) TRƯỚC khi chạy file này.
begin;
drop function if exists app_order.fn_luu_dot(uuid, text, jsonb, jsonb, text);
commit;
notify pgrst, 'reload schema';
