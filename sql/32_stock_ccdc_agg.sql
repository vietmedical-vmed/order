-- =====================================================================
--  stock_ccdc_agg — tồn kho CCDC và KG CCDC (stock.warehousetype) theo mã + chủ
--  sở hữu ĐKLH. Chỉ dùng cho đợt CCDC/Thiết bị (order_sessions.loai_hang = 'CCDC_TB'):
--    Tổng tồn = Kho DA + Ký gửi + Kho CCDC + KG CCDC.
--  Chỉ gọi cho loại CCDC/Thiết bị (đợt, Bảng thông tin, Kiểm chứng gợi ý); Tiêu hao không gọi.
--
--  Chốt cycledate giống stock_agg / stock_csh_agg (mới nhất <= ngày mở đợt, theo
--  từng miền). Lô chưa có csh_dklh gom vào csh = ''. Đợt không gắn CSH thì cộng mọi csh.
--  Chạy TRƯỚC khi deploy order-api bản có gọi hàm này.
-- =====================================================================
create or replace function public.stock_ccdc_agg(p_mien text, p_ngaymo timestamptz default null)
returns table (mien text, ma_bravo text, csh text, kho_ccdc numeric, kg_ccdc numeric)
language plpgsql stable
set search_path = ''
as $$
declare
  cd_mb app_order.stock.cycledate%type;
  cd_mn app_order.stock.cycledate%type;
begin
  if p_mien in ('ALL','MB') then
    select st.cycledate into cd_mb from app_order.stock st
    where st.mien = any(array['MB','Miền Bắc'])
      and (p_ngaymo is null or st.cycledate::date <= p_ngaymo::date)
    order by st.cycledate desc nulls last limit 1;
  end if;
  if p_mien in ('ALL','MN') then
    select st.cycledate into cd_mn from app_order.stock st
    where st.mien = any(array['MN','Miền Nam'])
      and (p_ngaymo is null or st.cycledate::date <= p_ngaymo::date)
    order by st.cycledate desc nulls last limit 1;
  end if;

  return query
  with lo as (
    select
      case when s.mien in ('MB','Miền Bắc') then 'MB' else 'MN' end as mien,
      s.ma_bravo,
      coalesce(nullif(trim(s.csh_dklh), ''), '') as csh,
      upper(trim(regexp_replace(coalesce(s.warehousetype, ''), '^.*\.', ''))) as kho,
      coalesce(s.quantity, 0) as sl
    from app_order.stock s
    where s.ma_bravo is not null
      and (
           (s.mien in ('MB','Miền Bắc') and s.cycledate = cd_mb)
        or (s.mien in ('MN','Miền Nam') and s.cycledate = cd_mn)
      )
  )
  select lo.mien, lo.ma_bravo, lo.csh,
    coalesce(sum(lo.sl) filter (where lo.kho = 'CCDC'), 0),
    coalesce(sum(lo.sl) filter (where lo.kho = 'KG CCDC'), 0)
  from lo
  where lo.kho in ('CCDC', 'KG CCDC')
  group by lo.mien, lo.ma_bravo, lo.csh;
end $$;

revoke execute on function public.stock_ccdc_agg(text, timestamptz) from public, anon, authenticated;
grant execute on function public.stock_ccdc_agg(text, timestamptz) to service_role;

notify pgrst, 'reload schema';
