#!/usr/bin/env python3
"""
set_password.py — Đặt / đổi mật khẩu 1 user trên bảng users DÙNG CHUNG.

Mật khẩu chỉ đặt qua hàm database shared.dat_mat_khau (tối thiểu 8 ký tự).
Script không tự băm và không đọc, không ghi cột hash nào.

  set -a; source .env; set +a
  python set_password.py --user ctch_north --password matkhau123
  # tạo mới kèm thông tin:
  python set_password.py --user admin --password ... --create \
      --ho-va-ten "Quản trị" --role admin --mien BOTH

LƯU Ý: đây là bảng DÙNG CHUNG nhiều app — mật khẩu mới có hiệu lực ở mọi app.
"""
import os, argparse
from supabase import create_client

MIN_PASSWORD = 8  # bằng mức trong shared.dat_mat_khau

def dat_mat_khau(supa, username, password):
    supa.schema("shared").rpc("dat_mat_khau", {"p_username": username, "p_mat_khau": password}).execute()

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--user", required=True)
    ap.add_argument("--password", required=True)
    ap.add_argument("--create", action="store_true")
    ap.add_argument("--ho-va-ten", default="")
    ap.add_argument("--role", default="area_manager",
                    choices=["admin", "manager", "product_manager", "area_manager", "ps"])
    ap.add_argument("--mien", default="MB", choices=["MB", "MN", "BOTH"])
    ap.add_argument("--scope", default="")
    args = ap.parse_args()
    if len(args.password) < MIN_PASSWORD:
        raise SystemExit(f"Mật khẩu tối thiểu {MIN_PASSWORD} ký tự")

    supa = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_ROLE_KEY"])
    uname = args.user.strip().lower()

    existing = supa.schema("shared").table("users").select("username").eq("username", uname).execute().data
    if existing:
        dat_mat_khau(supa, uname, args.password)
        print(f"✓ Đã đổi mật khẩu cho {uname}")
    elif args.create:
        supa.schema("shared").table("users").insert({
            "username": uname, "ho_va_ten": args.ho_va_ten or uname,
            "role": args.role, "mien": args.mien, "scope": args.scope, "active": True,
        }).execute()
        try:
            dat_mat_khau(supa, uname, args.password)
        except Exception:
            # Bỏ dòng vừa thêm để tạo lại được; đã có mật khẩu thì không xoá
            supa.schema("shared").table("users").delete().eq("username", uname).is_("mat_khau_bam", "null").execute()
            raise
        print(f"✓ Đã tạo user {uname} (role={args.role}, mien={args.mien})")
    else:
        raise SystemExit(f"Không tìm thấy user {uname}. Thêm --create để tạo mới.")

if __name__ == "__main__":
    main()
