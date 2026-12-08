-- =====================================================================
--  ROLLBACK 28 — bỏ cột dong_san_pham của shared.dm_bo_vat_tu.
--  order-api đọc cột này trong try/catch: thiếu cột thì màn đặt hàng tự về cách nhóm
--  theo bộ như trước, không cần deploy lại. Mất các giá trị dòng đã sửa tay.
-- =====================================================================
begin;

alter table shared.dm_bo_vat_tu drop column if exists dong_san_pham;

commit;
