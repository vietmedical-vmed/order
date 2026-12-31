-- Deploy lại order-api bản không có loai_hang TRƯỚC khi chạy file này.
alter table app_order.order_sessions drop column if exists loai_hang;
notify pgrst, 'reload schema';
