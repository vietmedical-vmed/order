// Edge Function: login
//  POST { username, password } -> { token, user }
//  - Mật khẩu chỉ kiểm và đặt qua shared.kiem_tra_mat_khau, shared.dat_mat_khau; hàm này không đọc hash
//  - Token = base64url(payload).base64url(hmacSHA256(payload, TOKEN_SECRET))
//  - Payload chứa username, ho_ten, role, mien, exp (8h)
//  Secrets cần set: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, TOKEN_SECRET

import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.110.8";
import { ghiLanThu, layIp, LOI_KHOA } from "./gioi_han.ts";

// Chỉ cho phép frontend thật (GitHub Pages) + localhost khi dev, thay vì "*".
const ALLOWED_ORIGINS = ["https://vietmedical-vmed.github.io"];
const LOCALHOST_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
function corsHeadersFor(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") || "";
  const allowOrigin = ALLOWED_ORIGINS.includes(origin) || LOCALHOST_RE.test(origin)
    ? origin
    : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

const TOKEN_TTL = 8 * 60 * 60; // giây
const enc = new TextEncoder();

function b64urlFromBytes(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlFromStr(str: string): string {
  // UTF-8 an toàn cho tiếng Việt
  return b64urlFromBytes(enc.encode(str));
}

const LOI_KIEM = "Không kiểm tra được mật khẩu, thử lại sau";

// null = không kiểm được (lỗi máy chủ), khác với false = sai mật khẩu
async function kiemMatKhau(supa: SupabaseClient, username: string, matKhau: unknown): Promise<boolean | null> {
  const { data, error } = await supa.schema("shared")
    .rpc("kiem_tra_mat_khau", { p_username: username, p_mat_khau: String(matKhau) });
  if (error) {
    console.error("kiem_tra_mat_khau:", error.message);
    return null;
  }
  return data === true;
}

// ---------- 5.2: rate-limit đăng nhập sai ----------
// Lượt sai đếm chung với các app khác trong gioi_han.ts; bảng app_order.login_attempts cũ không còn ghi thêm.
async function recordFailedLogin(supa: SupabaseClient, username: string, ip: string): Promise<void> {
  await supa.schema("app_order").from("audit_log").insert({ username, action: "LOGIN_FAILED", session_id: "", detail: "ip=" + (ip || "unknown") });
}

// Tìm user không phân biệt hoa/thường. ilike coi % _ * là ký tự đại diện: escape rồi so lại đúng tên,
// nếu không "gia%" trúng tài khoản thật mà bộ đếm lại tính cho tên khác.
// undefined = không đọc được (lỗi máy chủ), khác với null = không có tài khoản.
// deno-lint-ignore no-explicit-any
async function timUser(supa: SupabaseClient, uname: string): Promise<any> {
  const { data, error } = await supa.schema("shared").from("users")
    .select("username, role, scope, bu, mien, ho_va_ten, active")
    .ilike("username", uname.replace(/[\\%_*]/g, (c) => "\\" + c)).limit(20);
  if (error) {
    console.error("users:", error.message);
    return undefined;
  }
  const khop = (data ?? []).filter((r) => String(r.username).toLowerCase() === uname.toLowerCase());
  return khop.find((r) => r.username === uname) ?? (khop.length === 1 ? khop[0] : null);
}

async function hmacSign(payloadB64: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payloadB64));
  return b64urlFromBytes(new Uint8Array(sig));
}

// Đổi mật khẩu (không cần đăng nhập): xác thực mật khẩu hiện tại giống login rồi ghi hash mới.
async function handleChangePassword(supa: SupabaseClient, body: any, ip: string, cors: Record<string, string>): Promise<Response> {
  const { username, oldPassword, newPassword } = body;
  if (!username || !oldPassword || !newPassword) {
    return json({ error: "Thiếu tài khoản, mật khẩu hiện tại hoặc mật khẩu mới" }, 400, cors);
  }
  if ([...String(newPassword)].length < 8) {
    return json({ error: "Mật khẩu mới tối thiểu 8 ký tự" }, 400, cors);
  }
  if (String(oldPassword) === String(newPassword)) {
    return json({ error: "Mật khẩu mới phải khác mật khẩu hiện tại" }, 400, cors);
  }
  const uname = String(username).trim();

  const user = await timUser(supa, uname);
  if (user === undefined) return json({ error: LOI_KIEM }, 500, cors);
  const ten = user?.username ?? uname;
  const lanThu = await ghiLanThu(supa, ten, ip);
  if (lanThu.khoa) return json({ error: LOI_KHOA }, 429, cors);
  if (!user || user.active === false) {
    await recordFailedLogin(supa, ten, ip);
    await new Promise((r) => setTimeout(r, 400)); // chống dò
    return json({ error: "Tài khoản hoặc mật khẩu hiện tại không đúng" }, 401, cors);
  }
  const dung = await kiemMatKhau(supa, user.username, oldPassword);
  if (dung === null) {
    await lanThu.xoa(); // lỗi máy chủ, không tính là gõ sai
    return json({ error: LOI_KIEM }, 500, cors);
  }
  if (!dung) {
    await recordFailedLogin(supa, ten, ip);
    await new Promise((r) => setTimeout(r, 400));
    return json({ error: "Tài khoản hoặc mật khẩu hiện tại không đúng" }, 401, cors);
  }
  await lanThu.xoa();

  const { error } = await supa.schema("shared")
    .rpc("dat_mat_khau", { p_username: user.username, p_mat_khau: String(newPassword) });
  if (error) {
    console.error("dat_mat_khau:", error.message);
    return json({ error: "Không đổi được mật khẩu, thử lại sau" }, 500, cors);
  }

  await supa.schema("app_order").from("audit_log").insert({
    username: user.username, action: "CHANGE_PASSWORD", session_id: "", detail: "",
  });
  return json({ ok: true }, 200, cors);
}

Deno.serve(async (req) => {
  const cors = corsHeadersFor(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body = await req.json();

    const supa = createClient(
      Deno.env.get("SUPABASE_URL")!,
      (Deno.env.get("SERVICE_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"))!,
    );

    const ip = layIp(req);
    if (String(body.action || "") === "changePassword") {
      return await handleChangePassword(supa, body, ip, cors);
    }

    const { username, password } = body;
    if (!username || !password) {
      return json({ error: "Thiếu tài khoản hoặc mật khẩu" }, 400, cors);
    }
    const uname = String(username).trim();

    // users = bảng DÙNG CHUNG (identity + mật khẩu + role + mien)
    // ilike: cho phép username viết hoa/thường tuỳ ý
    const user = await timUser(supa, uname);
    if (user === undefined) return json({ error: LOI_KIEM }, 500, cors);
    const ten = user?.username ?? uname;
    const lanThu = await ghiLanThu(supa, ten, ip);
    if (lanThu.khoa) return json({ error: LOI_KHOA }, 429, cors);

    if (!user || user.active === false) {
      await recordFailedLogin(supa, ten, ip);
      await new Promise((r) => setTimeout(r, 400)); // chống dò
      return json({ error: "Tài khoản hoặc mật khẩu không đúng" }, 401, cors);
    }

    const dung = await kiemMatKhau(supa, user.username, password);
    if (dung === null) {
      await lanThu.xoa(); // lỗi máy chủ, không tính là gõ sai
      return json({ error: LOI_KIEM }, 500, cors);
    }
    if (!dung) {
      await recordFailedLogin(supa, ten, ip);
      await new Promise((r) => setTimeout(r, 400));
      return json({ error: "Tài khoản hoặc mật khẩu không đúng" }, 401, cors);
    }
    await lanThu.xoa();

    // Map role của bảng chung -> role app đặt hàng
    const ROLE_MAP: Record<string, string> = {
      area_manager: "AM", sale_manager: "AM", am: "AM", ps: "AM",
      product_manager: "PM", pm: "PM",
      manager: "MANAGER", admin: "ADMIN", purchasing: "PURCHASING",
      AM: "AM", PM: "PM", MANAGER: "MANAGER", ADMIN: "ADMIN", PURCHASING: "PURCHASING",
    };
    const role = ROLE_MAP[String(user.role || "").toLowerCase()] || ROLE_MAP[String(user.role || "")] || "";
    if (!role) {
      return json({ error: "Tài khoản (role: " + user.role + ") chưa được cấp quyền cho app Đặt hàng" }, 403, cors);
    }
    const ho_ten = user.ho_va_ten || user.ho_ten || user.username;

    const secret = Deno.env.get("TOKEN_SECRET")!;
    const payload = {
      username: user.username,
      ho_ten,
      role: String(user.role || "").toLowerCase(), // role gốc chữ thường (chuẩn chung; order-api tự map)
      mien: user.mien || "MB",
      bu: user.bu || "",
      scope: user.scope || "",
      exp: Math.floor(Date.now() / 1000) + TOKEN_TTL,
    };
    const payloadB64 = b64urlFromStr(JSON.stringify(payload));
    const sig = await hmacSign(payloadB64, secret);
    const token = payloadB64 + "." + sig;

    // audit LOGIN
    await supa.schema("app_order").from("audit_log").insert({
      username: user.username, action: "LOGIN", session_id: "", detail: "",
    });

    const initials = String(ho_ten || "").split(" ").filter(Boolean)
      .map((s: string) => s[0]).slice(-2).join("").toUpperCase();

    return json({
      token,
      user: { username: user.username, ho_ten, role, mien: user.mien || "MB", bu: user.bu || "", scope: user.scope || "", initials },
    }, 200, cors);
  } catch (e) {
    return json({ error: String(e?.message || e) }, 500, corsHeadersFor(req));
  }
});

function json(obj: unknown, status: number, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(obj), {
    status, headers: { ...cors, "Content-Type": "application/json" },
  });
}