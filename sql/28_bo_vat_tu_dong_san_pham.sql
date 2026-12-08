-- =====================================================================
--  28 — Dòng sản phẩm cho bộ vật tư (shared.dm_bo_vat_tu.dong_san_pham)
--
--  Màn đặt hàng (chế độ "Theo bộ") nhóm sản phẩm: Nhóm SP -> Dòng -> Bộ / Dùng chung.
--  Nhiều bộ cùng 1 dòng (vd 8 bộ G7 của Khớp Zimmer) dùng chung gần hết hàng, nên nếu
--  chỉ nhóm theo bộ thì hàng của 1 dòng bị tách ra nhiều khối. Cột này gom các bộ đó lại.
--
--  - NULL / rỗng = bộ không thuộc dòng nào -> hiển thị như trước (khối bộ ở cấp nhóm).
--  - Nhóm SP không có bộ nào gán dòng -> màn hình giữ nguyên như trước.
--  - Sửa / bổ sung dòng: update trực tiếp cột này, app đọc lại mỗi lần tải màn.
--
--  Phần seed bên dưới là GỢI Ý theo tên bộ cho Khớp Zimmer, Khớp UOC, Cột sống Ulrich;
--  chỉ điền ô đang trống (chạy lại không ghi đè giá trị đã sửa tay). Duyệt trước khi chạy.
--  Rollback: 28_bo_vat_tu_dong_san_pham_ROLLBACK.sql
-- =====================================================================
begin;

alter table shared.dm_bo_vat_tu add column if not exists dong_san_pham text;

comment on column shared.dm_bo_vat_tu.dong_san_pham is
  'Dòng sản phẩm (vd Háng G7, Gối Persona) — màn đặt hàng gom các bộ cùng dòng thành 1 khối. NULL = không thuộc dòng nào.';

-- ---------- Khớp Zimmer ----------
update shared.dm_bo_vat_tu set dong_san_pham = case
    when bo_vat_tu ilike '%G7%'       then 'Háng G7'
    when bo_vat_tu ilike 'Bipolar%'   then 'Háng bán phần Bipolar'
    when bo_vat_tu ilike 'Nexgen%'    then 'Gối Nexgen'
    when bo_vat_tu ilike 'Persona%'   then 'Gối Persona'
    when bo_vat_tu ~* '^(COC|COP|MOP)' then 'Háng Trilogy'
  end
 where nhom_san_pham = 'Khớp Zimmer'
   and nullif(btrim(dong_san_pham), '') is null
   and bo_vat_tu ~* '(G7|^Bipolar|^Nexgen|^Persona|^COC|^COP|^MOP)';

-- ---------- Khớp UOC ----------
update shared.dm_bo_vat_tu set dong_san_pham = case
    when bo_vat_tu ilike 'Bipolar%'    then 'Háng bán phần Bipolar'
    when bo_vat_tu ~* '^(COC|COP|MOP)' then 'Háng toàn phần'
    when bo_vat_tu ilike 'Gối%'        then 'Gối'
  end
 where nhom_san_pham = 'Khớp UOC'
   and nullif(btrim(dong_san_pham), '') is null
   and bo_vat_tu ~* '(^Bipolar|^COC|^COP|^MOP|^Gối)';

-- ---------- Cột sống Ulrich ----------
update shared.dm_bo_vat_tu set dong_san_pham = case
    when bo_vat_tu ilike 'Bộ nẹp cổ trước % Artus' then 'Cổ trước Artus'
    when bo_vat_tu ilike 'Bộ nẹp cổ trước % uNion' then 'Cổ trước uNion'
    when bo_vat_tu ilike '%Neon3%'                  then 'Neon3'
    when bo_vat_tu in ('Bộ vít đa trục qua da', 'Bộ vít đa trục thường',
                       'Bộ vít đơn trục thường', 'Bộ vít trượt') then 'Vít lưng ngực'
  end
 where nhom_san_pham = 'Cột sống Ulrich'
   and nullif(btrim(dong_san_pham), '') is null
   and (bo_vat_tu ilike 'Bộ nẹp cổ trước %' or bo_vat_tu ilike '%Neon3%'
        or bo_vat_tu in ('Bộ vít đa trục qua da', 'Bộ vít đa trục thường',
                         'Bộ vít đơn trục thường', 'Bộ vít trượt'));

commit;

-- Kiểm tra sau khi chạy:
-- select nhom_san_pham, dong_san_pham, string_agg(bo_vat_tu, ' | ' order by bo_vat_tu) bo
--   from shared.dm_bo_vat_tu where dong_san_pham is not null
--  group by 1, 2 order by 1, 2;
