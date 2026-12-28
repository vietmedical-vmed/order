-- =====================================================================
--  29 — Lưu dòng và chuyển trạng thái đợt đặt hàng trong một giao dịch
--
--  Trước: order-api ghi từng dòng order_items rồi mới đổi trạng thái, không kiểm lỗi.
--  Một dòng ghi hỏng thì đợt vẫn chuyển "Đã duyệt" và màn hình vẫn báo thành công.
--  Sau:  một lệnh. Lỗi ở bất kỳ dòng nào thì không dòng nào được ghi, trạng thái giữ nguyên.
--  Đợt được khoá trong lúc ghi: hai người bấm cùng lúc thì chỉ một người chuyển được.
--
--  Chạy file này TRƯỚC khi deploy order-api bản gọi fn_luu_dot.
--  Rollback: 29_luu_dot_mot_giao_dich_ROLLBACK.sql
-- =====================================================================
begin;

-- p_tu   : trạng thái order-api đã đọc khi kiểm quyền; null = không kiểm (admin lưu ghi đè).
-- p_dong : [{ ma_bravo, xoa, tao, gia_tri: { sl_dat, ghi_chu_dat, ... } }]
--          mã đã có trong đợt: xoa = true thì xoá dòng, không thì chỉ sửa các cột có trong gia_tri;
--          mã chưa có: chỉ thêm khi tao = true.
-- p_dot  : các cột của order_sessions cần đổi ({} = chỉ lưu số liệu).
create or replace function app_order.fn_luu_dot(
  p_session_id uuid, p_tu text, p_dong jsonb, p_dot jsonb, p_nguoi text
) returns jsonb
language plpgsql
set search_path to ''
as $$
declare
  s     app_order.order_sessions%rowtype;
  d     jsonb;
  g     jsonb;
  v_ma  text;
  v_id  uuid;
  v_tao int := 0;
  v_sua int := 0;
  v_xoa int := 0;
begin
  select * into s from app_order.order_sessions where session_id = p_session_id for update;
  if not found then
    raise exception 'Không tìm thấy đợt';
  end if;
  if p_tu is not null and s.trang_thai is distinct from p_tu then
    raise exception 'Đợt vừa được người khác chuyển sang trạng thái % — tải lại rồi thử lại', s.trang_thai;
  end if;

  for d in select e from jsonb_array_elements(coalesce(p_dong, '[]'::jsonb)) e loop
    v_ma := d ->> 'ma_bravo';
    g := coalesce(d -> 'gia_tri', '{}'::jsonb);
    select item_id into v_id from app_order.order_items
     where session_id = p_session_id and ma_bravo = v_ma;
    if found then
      if coalesce((d ->> 'xoa')::boolean, false) then
        delete from app_order.order_items where item_id = v_id;
        v_xoa := v_xoa + 1;
      else
        update app_order.order_items i set
          sl_dat           = case when g ? 'sl_dat'           then nullif(g ->> 'sl_dat', '')::numeric      else i.sl_dat end,
          sl_duyet         = case when g ? 'sl_duyet'         then nullif(g ->> 'sl_duyet', '')::numeric    else i.sl_duyet end,
          sl_dat_hang      = case when g ? 'sl_dat_hang'      then nullif(g ->> 'sl_dat_hang', '')::numeric else i.sl_dat_hang end,
          ghi_chu_dat      = case when g ? 'ghi_chu_dat'      then g ->> 'ghi_chu_dat'      else i.ghi_chu_dat end,
          ghi_chu_duyet    = case when g ? 'ghi_chu_duyet'    then g ->> 'ghi_chu_duyet'    else i.ghi_chu_duyet end,
          ghi_chu_dat_hang = case when g ? 'ghi_chu_dat_hang' then g ->> 'ghi_chu_dat_hang' else i.ghi_chu_dat_hang end,
          updated_by       = p_nguoi
         where i.item_id = v_id;
        v_sua := v_sua + 1;
      end if;
    elsif coalesce((d ->> 'tao')::boolean, false) then
      insert into app_order.order_items
        (session_id, ma_bravo, sl_dat, sl_duyet, sl_dat_hang, ghi_chu_dat, ghi_chu_duyet, ghi_chu_dat_hang, updated_by)
      values (
        p_session_id, v_ma,
        nullif(g ->> 'sl_dat', '')::numeric, nullif(g ->> 'sl_duyet', '')::numeric, nullif(g ->> 'sl_dat_hang', '')::numeric,
        coalesce(g ->> 'ghi_chu_dat', ''), coalesce(g ->> 'ghi_chu_duyet', ''), coalesce(g ->> 'ghi_chu_dat_hang', ''),
        p_nguoi);
      v_tao := v_tao + 1;
    end if;
  end loop;

  if coalesce(p_dot, '{}'::jsonb) <> '{}'::jsonb then
    s := jsonb_populate_record(s, p_dot);
    update app_order.order_sessions x set
      trang_thai = s.trang_thai,
      ngay_yeu_cau = s.ngay_yeu_cau, ngay_pm_duyet = s.ngay_pm_duyet, ngay_manager_duyet = s.ngay_manager_duyet,
      ly_do_tu_choi = s.ly_do_tu_choi, nguoi_tu_choi = s.nguoi_tu_choi,
      tu_choi_o_buoc = s.tu_choi_o_buoc, tu_choi_luc = s.tu_choi_luc
     where x.session_id = p_session_id;
  end if;

  return jsonb_build_object('created', v_tao, 'updated', v_sua, 'deleted', v_xoa);
end $$;

-- Chỉ order-api (service_role) được gọi.
revoke all on function app_order.fn_luu_dot(uuid, text, jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function app_order.fn_luu_dot(uuid, text, jsonb, jsonb, text) to service_role;

commit;

notify pgrst, 'reload schema';
