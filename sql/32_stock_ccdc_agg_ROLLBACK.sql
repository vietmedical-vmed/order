-- Deploy lại order-api bản không gọi stock_ccdc_agg TRƯỚC khi chạy file này.
drop function if exists public.stock_ccdc_agg(text, timestamptz);
notify pgrst, 'reload schema';
