-- Về bản 1 tham số: chạy file này, rồi chạy lại sql/26_backtest_goi_y.sql.
-- Rollback order-api trước, vì bản mới truyền thêm p_phan_loai / p_kho_ccdc.
drop function if exists public.backtest_goi_y(text[], text[], boolean);
