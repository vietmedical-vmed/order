// Giới hạn đăng nhập sai. Mọi app dùng chung shared.users nên đếm chung ở app_sale.login_attempts,
// cùng bảng và cùng ngưỡng với sale_target-login: sai ở app này cũng tính cho app kia.
// File được chép nguyên vào ccdc-login, debt-login, bidding-login, order-login và login (kpi-review):
// sửa một bản thì chép lại đủ năm bản.
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

const MAX_CAP = 5; // username × IP
const MAX_USER = 20; // username, mọi IP: chặn dò rải IP, vì phần đầu x-forwarded-for client giả được
const MAX_IP = 50; // IP, mọi username (cả văn phòng có thể chung 1 IP NAT)
const CUA_SO_MS = 15 * 60 * 1000;

// Các màn đăng nhập hiện nguyên văn trường error khi không phải mã đã biết
export const LOI_KHOA = "Đăng nhập sai quá nhiều lần. Thử lại sau 15 phút.";

export function layIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "";
}

// deno-lint-ignore no-explicit-any
type Db = SupabaseClient<any, any, any>;

/**
 * Ghi lượt thử TRƯỚC rồi mới đếm (tính cả lượt này), để nhiều lượt gửi cùng lúc không cùng lọt qua.
 * khoa = true: đang bị khoá, không kiểm mật khẩu nữa. Mật khẩu đúng thì gọi xoa(); sai thì để nguyên dòng đã ghi.
 * username: tên trong shared.users nếu tìm thấy, không thì tên đã gõ.
 */
export async function ghiLanThu(db: Db, username: string, ip: string): Promise<{ khoa: boolean; xoa: () => Promise<void> }> {
  const bang = () => db.schema("app_sale").from("login_attempts");
  // Bảng đếm lỗi thì vẫn cho đăng nhập (như sale_target-login), nhưng ghi log để biết
  const baoLoi = (e: { message: string } | null) => { if (e) console.error("login_attempts:", e.message); };

  const { data, error } = await bang()
    .insert({ username: username.slice(0, 200), success: false, ip: ip || null }).select("id").single();
  baoLoi(error);
  const xoa = async () => {
    if (data) baoLoi((await bang().delete().eq("id", data.id)).error);
  };

  const tu = new Date(Date.now() - CUA_SO_MS).toISOString();
  const dem = async (theoUser: boolean, theoIp: boolean) => {
    let q = bang().select("id", { count: "exact", head: true }).eq("success", false).gte("attempted_at", tu);
    if (theoUser) q = q.eq("username", username.slice(0, 200));
    if (theoIp) q = ip ? q.eq("ip", ip) : q.is("ip", null);
    const { count, error } = await q;
    baoLoi(error);
    return count ?? 0;
  };
  const [cap, user, cungIp] = await Promise.all([dem(true, true), dem(true, false), ip ? dem(false, true) : 0]);
  const khoa = cap > MAX_CAP || user > MAX_USER || cungIp > MAX_IP;
  if (khoa) await xoa(); // lượt bị chặn không tính, để khoá hết hạn sau đúng 15 phút
  return { khoa, xoa };
}
