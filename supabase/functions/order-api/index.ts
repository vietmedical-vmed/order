// Edge Function: api
//  POST { action, token, args:[...] }  -> kết quả JSON (giống google.script.run cũ)
//  Xác thực token HMAC (giải mã payload bằng TextDecoder UTF-8 — tránh mojibake tiếng Việt).
//  Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, TOKEN_SECRET

import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.110.8";
import * as XLSX from "https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs";
import postgres from "npm:postgres@3.4.5";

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
const enc = new TextEncoder();
const dec = new TextDecoder("utf-8"); // <- fix UTF-8 (không dùng atob trực tiếp cho payload)

// Map role CHUẨN CHUNG (chữ thường) -> mã nội bộ app Đặt hàng.
// Chấp nhận cả role đã map cũ (am/pm/admin...) để tương thích token cũ.
const ROLE_MAP: Record<string, string> = {
  admin: "ADMIN", manager: "MANAGER",
  area_manager: "AM", sale_manager: "AM", am: "AM", ps: "AM",
  product_manager: "PM", pm: "PM",
  purchasing: "PURCHASING",
};
// Chỉ các role này được dùng app Đặt hàng (fail-closed cho token dùng chung).
const ORDER_ROLES = new Set(["ADMIN", "MANAGER", "AM", "PM", "PURCHASING"]);
// leadtime_thang_default = số tháng để hàng về (offset cửa sổ TB KH). Nếu chưa cấu hình
// -> fallback về so_thang_dat_default (giữ hành vi cũ khi leadtime ~ số tháng đặt).
// k1 = TB tháng TH (thực hiện), k2 = TB KH. Trước đây có 3 hệ số (CKNT/YTD/KH = .4/.4/.2);
// CKNT + YTD đã gộp thành TB TH nên mặc định mới = .8/.2 (giữ nguyên tổng trọng số).
const DEFAULT_CFG = { k1: 0.8, k2: 0.2, so_thang_dat_default: 3, leadtime_thang_default: 3, safety_stock_default: 1 };

// ---------- token ----------
function b64urlToBytes(s: string): Uint8Array {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function b64urlFromBytes(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function hmacSign(data: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return b64urlFromBytes(new Uint8Array(sig));
}
async function hmacVerify(data: string, sigB64url: string, secret: string): Promise<boolean> {
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"],
  );
  let sigBytes: Uint8Array;
  try { sigBytes = b64urlToBytes(sigB64url); } catch { return false; }
  // crypto.subtle.verify tự so sánh constant-time, tránh timing attack so với `expect !== sig`.
  return crypto.subtle.verify("HMAC", key, sigBytes, enc.encode(data));
}
async function verifyToken(token: string, secret: string): Promise<any> {
  if (!token || token.indexOf(".") < 0) throw new Error("AUTH_REQUIRED");
  const [payloadB64, sig] = token.split(".");
  if (!(await hmacVerify(payloadB64, sig, secret))) throw new Error("AUTH_REQUIRED");
  const payload = JSON.parse(dec.decode(b64urlToBytes(payloadB64))); // UTF-8 decode
  if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) throw new Error("AUTH_REQUIRED");
  return payload;
}

// Quyền lấy từ shared.users hiện tại, không lấy theo token lúc đăng nhập: khoá tài khoản hoặc đổi
// vai trò / miền / BU / scope có hiệu lực ngay ở lượt gọi kế tiếp.
function apQuyenHienTai(user: any, dbUser: any) {
  const mapped = ROLE_MAP[String(dbUser.role || "").toLowerCase()] || "";
  if (!ORDER_ROLES.has(mapped)) throw new Error("Tài khoản không có quyền dùng app Đặt hàng");
  user.role = mapped;
  // Miền rỗng nghĩa là mọi miền, nên thiếu thì về "MB" như lúc đăng nhập.
  user.mien = dbUser.mien || "MB";
  user.bu = dbUser.bu || "";
  user.scope = dbUser.scope || "";
  user.ho_ten = dbUser.ho_va_ten || user.username;
}

// ---------- role helpers ----------
const canActAs = (u: any, role: string) => u.role === "ADMIN" || u.role === role;
// AM có thể phụ trách nhiều miền: users.mien = "MB, MN" (BOTH/ALL/rỗng = mọi miền).
const ALL_MIEN = ["MB", "MN", "MT"];
function amMiens(u: any): string[] {
  const list = String(u.mien || "").split(/[,;]/).map((x) => x.trim().toUpperCase()).filter(Boolean);
  return !list.length || list.includes("BOTH") || list.includes("ALL") ? ALL_MIEN : list;
}
const amCovers = (u: any, mien: string) => amMiens(u).includes(String(mien || "").toUpperCase());
const initials = (name: string) =>
  String(name || "").split(" ").filter(Boolean).map((s) => s[0]).slice(-2).join("").toUpperCase();

// ---------- config ----------
// Cấu hình CŨ có 3 hệ số (k1·TB CKNT + k2·TB YTD + k3·TB KH). Sau khi gộp CKNT+YTD
// thành TB TH, dạng mới chỉ còn 2 (k1·TB TH + k2·TB KH). Các bản đã lưu (app_config +
// order_config_log của những đợt cũ) vẫn ở dạng 3 hệ số -> quy đổi khi đọc:
//   k1_mới = k1_cũ + k2_cũ (cùng nhân với chỉ số thực hiện), k2_mới = k3_cũ.
// Nhờ vậy tổng trọng số không đổi và xem lại đợt cũ vẫn ra công thức tương đương.
const OLD_DEFAULT_K = { k1: 0.4, k2: 0.4, k3: 0.2 };
const hasNum = (v: any) => v !== undefined && v !== null && v !== "" && !isNaN(Number(v));

// Quy đổi 1 object hệ số (mức mặc định hoặc mức nhóm) từ dạng 3 hệ số về dạng 2 hệ số.
// `base` = k1/k2 mặc định của chính bản cấu hình đó — cần khi override nhóm chỉ nhập 1
// trong 2 ô k1/k2 (ô còn lại thừa kế mặc định), để k1 gộp ra đúng trọng số hiệu lực.
// Ô nào không được set thì vẫn bỏ trống (tiếp tục thừa kế mặc định).
function migrateK(r: any, base: any) {
  const out: any = { ...r };
  delete out.k3;
  if (hasNum(r.k1) || hasNum(r.k2)) {
    out.k1 = (hasNum(r.k1) ? Number(r.k1) : Number(base.k1)) +
             (hasNum(r.k2) ? Number(r.k2) : Number(base.k2));
  } else {
    delete out.k1;
  }
  if (hasNum(r.k3)) out.k2 = Number(r.k3); else delete out.k2;
  return out;
}

// Chuẩn hoá 1 object cấu hình thô (từ app_config hoặc order_config_log) về dạng dùng được.
function normalizeCfg(raw: any) {
  const r0 = raw || {};
  // Bản CŨ nhận diện bằng k3 ở mức mặc định; khi đó mọi override nhóm cũng ở dạng cũ.
  const legacy = hasNum(r0.k3);
  const oldBase = {                                   // mặc định cũ của chính bản cấu hình này
    k1: hasNum(r0.k1) ? Number(r0.k1) : OLD_DEFAULT_K.k1,
    k2: hasNum(r0.k2) ? Number(r0.k2) : OLD_DEFAULT_K.k2,
  };
  const c = legacy ? migrateK(r0, oldBase) : r0;
  // Override theo nhóm sản phẩm: { "<nhom_san_pham>": { k1,k2,so_thang_dat,leadtime_thang,safety_stock } }
  const groups: Record<string, any> = {};
  const gin = (c.groups && typeof c.groups === "object") ? c.groups : {};
  for (const [g, rg] of Object.entries(gin)) {
    if (!g || !rg || typeof rg !== "object") continue;
    const e: any = {};
    const r = legacy ? migrateK(rg as any, oldBase) : (rg as any);
    for (const k of ["k1", "k2"]) {
      if (r[k] !== undefined && r[k] !== null && r[k] !== "") e[k] = Number(r[k]);
    }
    if (r.so_thang_dat !== undefined && r.so_thang_dat !== null && r.so_thang_dat !== "") {
      e.so_thang_dat = Number(r.so_thang_dat);
    }
    if (r.leadtime_thang !== undefined && r.leadtime_thang !== null && r.leadtime_thang !== "") {
      e.leadtime_thang = Number(r.leadtime_thang);   // offset cửa sổ TB KH theo nhóm (màn CH sau)
    }
    if (r.safety_stock !== undefined && r.safety_stock !== null && r.safety_stock !== "") {
      e.safety_stock = Number(r.safety_stock);       // số THÁNG tồn an toàn của nhóm
    }
    if (Object.keys(e).length) groups[g] = e;
  }
  const so_thang_dat_default = Number(c.so_thang_dat_default ?? DEFAULT_CFG.so_thang_dat_default);
  return {
    k1: Number(c.k1 ?? DEFAULT_CFG.k1),
    k2: Number(c.k2 ?? DEFAULT_CFG.k2),
    so_thang_dat_default,
    // Chưa cấu hình leadtime -> dùng số tháng đặt (offset = số tháng đặt) như hiện tại.
    leadtime_thang_default: Number(c.leadtime_thang_default ?? so_thang_dat_default),
    // Safety stock mặc định (số tháng) cho nhóm chưa cấu hình riêng.
    safety_stock_default: hasNum(c.safety_stock_default) ? Number(c.safety_stock_default) : DEFAULT_CFG.safety_stock_default,
    groups,
  };
}

// Dữ liệu của 1 truy vấn. Đọc hỏng thì báo lỗi, không coi là "không có dữ liệu".
function lay(r: { data: any; error: any }, ten: string): any {
  if (r.error) throw new Error(`Đọc ${ten}: ${r.error.message}`);
  return r.data;
}

// PM lưu cấu hình: giữ nguyên mọi giá trị hiện hành, chỉ lấy so_thang_dat / safety_stock
// của các nhóm thuộc scope PM từ dữ liệu gửi lên (ô trống = xoá override -> dùng mặc định).
async function mergePmConfig(supa: SupabaseClient, u: any, input: any) {
  const scope = parseScope((await getGrants(supa, u)).scope);
  if (!scope.size) throw new Error("Tài khoản PM chưa được gán nhóm sản phẩm (scope)");
  // Đọc hỏng mà coi là trống thì bản lưu sẽ mất cấu hình của mọi nhóm khác.
  const raw = lay(await supa.schema("app_order").from("app_config").select("value").eq("key", "goi_y").maybeSingle(), "cấu hình")?.value || {};
  const base = normalizeCfg(raw);
  const groups: Record<string, any> = {};
  for (const [g, e] of Object.entries(base.groups)) groups[g] = { ...(e as any) };
  const gin = (input && input.groups && typeof input.groups === "object") ? input.groups : {};
  for (const g of await listOrderGroups(supa)) {
    if (!scope.has(normGroup(g))) continue;
    const e = { ...(groups[g] || {}) };
    const inp = gin[g] || {};
    for (const k of ["so_thang_dat", "safety_stock"]) {
      if (hasNum(inp[k])) e[k] = Number(inp[k]); else delete e[k];
    }
    if (Object.keys(e).length) groups[g] = e; else delete groups[g];
  }
  return {
    k1: base.k1, k2: base.k2,
    so_thang_dat_default: base.so_thang_dat_default,
    safety_stock_default: base.safety_stock_default,
    // Chưa từng lưu leadtime mặc định -> giữ trống để vẫn fallback theo số tháng đặt.
    leadtime_thang_default: hasNum(raw.leadtime_thang_default) ? base.leadtime_thang_default : "",
    groups,
  };
}

async function getKConfig(supa: SupabaseClient) {
  const data = lay(await supa.schema("app_order").from("app_config").select("value").eq("key", "goi_y").maybeSingle(), "cấu hình");
  return normalizeCfg(data?.value);
}

// Cấu hình công thức CÓ HIỆU LỰC tại thời điểm `atTime` (ISO string):
// bản log mới nhất có created_at <= atTime. Nếu chưa có log nào trước thời điểm đó
// (vd đợt cũ tạo trước khi bật tính năng log) -> fallback về cấu hình hiện hành.
async function getConfigAt(supa: SupabaseClient, atTime?: string | null) {
  if (atTime) {
    const data = lay(await supa
      .schema("app_order").from("order_config_log")
      .select("value")
      .eq("cfg_key", "goi_y")
      .lte("created_at", atTime)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(), "lịch sử cấu hình");
    if (data && data.value) return normalizeCfg(data.value);
  }
  return await getKConfig(supa);
}

// Danh sách nhóm sản phẩm (nhom_san_pham) của các vật tư đang được đặt hàng.
async function listOrderGroups(supa: SupabaseClient, bu?: string) {
  const [{ data, error }, dict] = await Promise.all([
    supa.schema("shared").from("dm_nhom_san_pham").select("nhom_san_pham, bu, bu_code").order("nhom_san_pham"),
    loadBuDict(supa),
  ]);
  if (error) throw new Error(error.message);
  const set = new Set<string>();
  const filterBU = toBuCode(dict, bu);
  (data || []).forEach((r: any) => {
    if (!r.nhom_san_pham) return;
    if (filterBU && filterBU !== "all" && (r.bu_code || toBuCode(dict, r.bu)) !== filterBU) return;
    set.add(r.nhom_san_pham);
  });
  return Array.from(set).sort();
}

// ---------- Từ điển BU dùng chung (shared.dm_bu + dm_bu_alias) ----------
// Mọi bảng lưu bu_code (chcs, cttm, thnk...). Tên dài (CH&CS...) chỉ để hiển thị.
// Khoá so khớp giống shared.fn_norm_key: NFC + lower + bỏ khoảng trắng.
const buKey = (s: string) => String(s || "").normalize("NFC").toLowerCase().replace(/\s+/g, "");
type BuDict = { list: any[]; label: Map<string, string>; alias: Map<string, string> };
let buDictCache: { at: number; dict: BuDict } | null = null;

async function loadBuDict(supa: SupabaseClient): Promise<BuDict> {
  if (buDictCache && Date.now() - buDictCache.at < 60_000) return buDictCache.dict;
  const [bus, aliases] = await Promise.all([
    supa.schema("shared").from("dm_bu").select("bu_code, ten_bu, thu_tu, is_test, active").order("thu_tu"),
    supa.schema("shared").from("dm_bu_alias").select("alias_norm, bu_code"),
  ]);
  if (bus.error) throw new Error("Đọc dm_bu: " + bus.error.message);
  if (aliases.error) throw new Error("Đọc dm_bu_alias: " + aliases.error.message);
  const dict: BuDict = { list: bus.data || [], label: new Map(), alias: new Map() };
  dict.list.forEach((b: any) => dict.label.set(b.bu_code, b.ten_bu || b.bu_code));
  (aliases.data || []).forEach((a: any) => dict.alias.set(a.alias_norm, a.bu_code));
  buDictCache = { at: Date.now(), dict };
  return dict;
}

// Mọi cách viết BU -> bu_code. "" = không có; "all" = xem tất cả; không nhận ra -> giữ khoá chuẩn hoá.
function toBuCode(dict: BuDict, s: string | null | undefined): string {
  const k = buKey(s || "");
  if (!k) return "";
  if (k === "all" || k === "tatca" || k === "tấtcả") return "all";
  return dict.alias.get(k) || k;
}
const buLabel = (dict: BuDict, code: string) => dict.label.get(code) || code;

async function audit(supa: SupabaseClient, username: string, action: string, sid = "", detail = "") {
  try {
    await supa.schema("app_order").from("audit_log").insert({ username, action, session_id: sid || "", detail: detail || "" });
  } catch (_) { /* ignore */ }
}

// ---------- goi_y + row builder ----------
function buildGoiY(cfg: any, tb_th: number, tb_kh_3_thang: number, safety_stock: number, so_thang_dat: number, tong_ton: number) {
  // Gợi ý = (k1·TB tháng TH + k2·TB KH 3 tháng) × (Số tháng đặt + Safety stock) − Tổng tồn
  // 2 số TB đều là SL trung bình/THÁNG; Safety stock là số THÁNG tồn an toàn của nhóm sản phẩm
  // ⇒ (số tháng đặt + safety stock) = hệ số tồn kho tiêu chuẩn, × nhu cầu tháng, rồi trừ tồn hiện có.
  const raw = (cfg.k1 * tb_th + cfg.k2 * tb_kh_3_thang) * (so_thang_dat + safety_stock);
  return Math.max(0, Math.round(raw - tong_ton));
}

// Cấu hình hiệu lực cho 1 nhóm sản phẩm: override của nhóm (nếu có) đè lên mặc định.
function cfgForGroup(cfg: any, group: string) {
  const g = (cfg.groups && group && cfg.groups[group]) || {};
  return {
    k1: g.k1 ?? cfg.k1,
    k2: g.k2 ?? cfg.k2,
    so_thang_dat_default: g.so_thang_dat ?? cfg.so_thang_dat_default,
    leadtime_thang_default: g.leadtime_thang ?? cfg.leadtime_thang_default,
    safety_stock: num(g.safety_stock ?? cfg.safety_stock_default),   // số tháng
  };
}

function mergeStock(a: any, b: any) {
  const out: Record<string, any> = {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const x = a[k] || {}, y = b[k] || {};
    const ton_kho = num(x.ton_kho) + num(y.ton_kho);
    const hang_ktv_bv = num(x.hang_ktv_bv) + num(y.hang_ktv_bv);
    const hang_vet_thau = num(x.hang_vet_thau) + num(y.hang_vet_thau);
    const hang_di_duong = num(x.hang_di_duong) + num(y.hang_di_duong);
    out[k] = { ton_kho, hang_ktv_bv, hang_vet_thau, hang_di_duong,
      tong_ton: ton_kho + hang_ktv_bv };
  }
  return out;
}
function mergeUsage(a: any, b: any) {
  const out: Record<string, any> = {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const x = a[k] || {}, y = b[k] || {};
    const iy = num(x._iy) + num(y._iy);       // Σ SL vật tư trong cửa sổ TH (2 miền)
    const py = num(x._py) + num(y._py);       // Σ SL sản phẩm trong cửa sổ TH (2 miền)
    out[k] = {
      tb_th: num(x.tb_th) + num(y.tb_th),      // SL TB/tháng -> cộng 2 miền
      ty_le_sd_pct: py > 0 ? Math.round((iy / py) * 100) : 0,  // %SD -> tính lại từ raw
      _iy: iy, _py: py,
    };
  }
  return out;
}
function mergeFyUsage(a: any, b: any) {
  const out: Record<string, any> = {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const x = a[k] || {}, y = b[k] || {};
    out[k] = {
      sl_th_fy24: num(x.sl_th_fy24) + num(y.sl_th_fy24),
      sl_th_fy25: num(x.sl_th_fy25) + num(y.sl_th_fy25),
      sl_th_fy26_ytd: num(x.sl_th_fy26_ytd) + num(y.sl_th_fy26_ytd),
    };
  }
  return out;
}
const num = (v: any) => Number(v || 0);

// Chuẩn hoá KHOÁ ma_bravo dùng để ghép map giữa các nguồn (dm_vat_tu / sv / stock).
// Chỉ cắt khoảng trắng thừa đầu/cuối (\s đã gồm space/tab/NBSP/BOM/unicode-space) để
// khớp mã giữa các nguồn. Lý do: feed stock có mã sạch còn danh mục/usage đôi khi
// dính space thừa -> stockMap[dm_vat_tu.ma_bravo] bị trượt, tồn hiển thị 0.
const maKey = (s: unknown) =>
  String(s ?? "").replace(/^\s+|\s+$/g, "");

// PostgREST chặn số dòng trả về (mặc định 1000). Các RPC aggregate trả tới vài NGHÌN
// dòng -> gọi .rpc() trực tiếp sẽ bị CẮT còn 1000 (không ORDER BY -> thứ tự tuỳ ý),
// khiến một số mã biến mất khỏi map -> tồn/usage hiển thị 0. Đọc phân trang bằng
// .range() + .order() (khoá ổn định) để lấy ĐỦ mọi dòng.
async function rpcAll(
  supa: SupabaseClient, fn: string,
  params: Record<string, unknown>, orderCols: string[],
): Promise<any[]> {
  const PAGE = 1000;
  const all: any[] = [];
  // Tiến theo SỐ DÒNG THẬT nhận được (không giả định giới hạn = PAGE) và chỉ dừng khi
  // trả về rỗng -> đúng kể cả khi PostgREST cắt < PAGE. Cần .order() khoá ổn định để
  // các trang không trùng/sót dòng.
  for (let from = 0; ; ) {
    let q: any = supa.rpc(fn, params);
    for (const c of orderCols) q = q.order(c, { ascending: true });
    const { data, error } = await q.range(from, from + PAGE - 1);
    if (error) throw new Error(`RPC ${fn}: ${error.message}`);
    const batch = data || [];
    all.push(...batch);
    if (batch.length === 0) break;
    from += batch.length;
  }
  return all;
}

// Chuẩn hoá scope: "Cột sống Ulrich, Khớp UOC" -> Set{"cột sống ulrich","khớp uoc"}
function parseScope(scope: string): Set<string> {
  return new Set(
    String(scope || "").split(/[,;]/).map((s) => s.trim().toLowerCase()).filter(Boolean),
  );
}
const normGroup = (s: string) => String(s || "").trim().toLowerCase();

// BU CTTM không có PM riêng — Manager phê duyệt gộp 2 cấp (PM+Manager).
// Tra dm_nhom_san_pham: nếu TẤT CẢ nhóm SP của đợt thuộc BU chứa "cttm" thì skip PM.
async function isSkipPmSession(supa: SupabaseClient, session: any): Promise<boolean> {
  const grp = session.nhom_san_pham;
  if (!grp) return false;
  const groups = parseScope(grp);
  if (!groups.size) return false;
  const buMap = await buLookup(supa);
  if (!buMap.size) return false;
  for (const g of groups) {
    if (buMap.get(g)?.code !== "cttm") return false;
  }
  return true;
}

// ---------- Loại hàng của đợt (order_sessions.loai_hang, sql/31) ----------
// Chọn bắt buộc khi tạo đợt; đợt chỉ gồm vật tư có dm_vat_tu.phan_loai thuộc loại đó.
// Giữ đồng bộ mã + nhãn với LOAI_HANG ở js/utils.js.
type LoaiHang = "TIEU_HAO" | "CCDC_TB";
const LOAI_HANG: Record<LoaiHang, { label: string; phan_loai: string[] }> = {
  TIEU_HAO: { label: "Tiêu hao", phan_loai: ["DISPOSABLE", "IMPLANT"] },
  CCDC_TB: { label: "CCDC/Thiết bị", phan_loai: ["CCDC", "THIẾT BỊ", "KHÁC"] },
};
const LOAI_HANG_DEFAULT: LoaiHang = "TIEU_HAO";
const loaiHangLabel = (v: string) => LOAI_HANG[v as LoaiHang]?.label || "";

// dm_vat_tu.phan_loai -> loại hàng. Để trống -> Tiêu hao (mã chưa phân loại vẫn đặt được như trước).
// Giá trị khác (TRAINING, DỊCH VỤ KHÁC...) -> "" : không thuộc loại nào, chỉ hiện ở đợt cũ.
function loaiHangOf(phanLoai: any): string {
  const v = String(phanLoai || "").normalize("NFC").trim().toUpperCase();
  if (!v) return LOAI_HANG_DEFAULT;
  return (Object.keys(LOAI_HANG) as LoaiHang[]).find((k) => LOAI_HANG[k].phan_loai.includes(v)) || "";
}

// Loại hàng áp cho 1 đợt. Đợt cũ (loai_hang NULL) đều là đợt Tiêu hao; mã loại khác lỡ có dòng
// trong đợt cũ thì vẫn giữ để không giấu số đã đặt.
function inSessionLoai(session: any, p: any, hasItem: (ma: string) => boolean): boolean {
  if (p.loai_hang === (session.loai_hang || LOAI_HANG_DEFAULT)) return true;
  return !session.loai_hang && hasItem(maKey(p.ma_bravo));
}

// Loại hàng client gửi khi tạo đợt. Trống (trình duyệt còn cache bản cũ) -> mặc định Tiêu hao.
function parseLoaiHang(v: any): LoaiHang {
  const s = String(v || "").trim() || LOAI_HANG_DEFAULT;
  if (!Object.hasOwn(LOAI_HANG, s)) throw new Error("Loại hàng không hợp lệ: " + s);
  return s as LoaiHang;
}

// Tên đợt theo mẫu cố định (server tự đặt, bỏ qua tên client gửi lên):
//   T{tháng}/{năm} · {MÃ BU} · {MIỀN} · {nhóm SP | Tất cả nhóm} [· CCDC/Thiết bị | · CSH {chủ sở hữu}] · Đợt {n}
// Loại hàng chỉ ghi vào tên khi khác mặc định (đợt Tiêu hao giữ nguyên mẫu tên cũ). Tháng/năm theo giờ Việt Nam. >3 nhóm -> 2 nhóm đầu + "+N". n = số "Đợt n" lớn nhất
// trong các đợt đã có cùng phần đầu (của mọi miền được tạo cùng lúc) + 1, nên cặp MB/MN
// tạo cùng lúc dùng chung số n. Trả về { [miền]: tên }.
// Giữ đồng bộ với suggestSessionName() ở js/views/order.js (bản xem trước trên form).
async function buildSessionNames(supa: SupabaseClient, miens: string[], sessionBu: string, grp: string, csh: string, loaiHang: LoaiHang): Promise<Record<string, string>> {
  const vn = new Date(Date.now() + 7 * 3600 * 1000);
  const head = `T${vn.getUTCMonth() + 1}/${vn.getUTCFullYear()}`;
  const groups = grp ? grp.split(";").map((g) => g.trim()).filter(Boolean) : [];
  const grpLabel = !groups.length ? "Tất cả nhóm"
    : groups.length <= 3 ? groups.join(", ")
    : `${groups.slice(0, 2).join(", ")} +${groups.length - 2}`;
  const prefixOf = (mien: string) => {
    const parts = [head];
    if (sessionBu) parts.push(sessionBu.toUpperCase());
    parts.push(String(mien || "").toUpperCase());
    parts.push(grpLabel);
    if (loaiHang !== LOAI_HANG_DEFAULT) parts.push(loaiHangLabel(loaiHang));
    if (csh) parts.push(`CSH ${csh}`);
    return parts.join(" · ") + " · Đợt ";
  };
  let max = 0;
  for (const mien of miens) {
    const prefix = prefixOf(mien);
    const likeEsc = prefix.replace(/[\\%_]/g, (c) => "\\" + c);
    const { data, error } = await supa.schema("app_order").from("order_sessions")
      .select("ten_dot").ilike("ten_dot", likeEsc + "%");
    if (error) throw new Error("Đặt tên đợt: " + error.message);
    const pLow = prefix.toLowerCase();
    for (const r of data || []) {
      const name = String(r.ten_dot || "").trim().toLowerCase();
      if (!name.startsWith(pLow)) continue;
      const n = parseInt(name.slice(pLow.length), 10);
      if (n > max) max = n;
    }
  }
  const out: Record<string, string> = {};
  for (const mien of miens) out[mien] = `${prefixOf(mien)}${max + 1}`;
  return out;
}

// Tạo 1 dòng order_sessions. presetName = tên đã đặt sẵn (createSessionBoth đặt cho cả 2 miền);
// null -> tự đặt theo mẫu (buildSessionNames).
async function createSessionRow(supa: SupabaseClient, u: any, mien: string, nhomSanPham: any, bu: any, cshDklh: any, loaiHangRaw: any, presetName: string | null) {
  if (u.role === "ADMIN" || u.role === "PM") { /* ok */ }
  else if (u.role === "AM") { if (!amCovers(u, mien)) throw new Error("AM chỉ tạo được đợt cho miền " + amMiens(u).join(", ")); }
  else throw new Error("Không có quyền tạo đợt");
  // Đợt lưu bu_code chuẩn (vd "CH&CS" → "chcs"). "all" = không gắn BU.
  const dict = await loadBuDict(supa);
  let sessionBu = toBuCode(dict, bu || u.bu);
  if (sessionBu === "all") sessionBu = "";
  if (sessionBu && !dict.label.has(sessionBu)) throw new Error("BU không có trong danh mục: " + (bu || u.bu));

  const loaiHang = parseLoaiHang(loaiHangRaw);
  const isPmCreator = u.role === "PM";
  const row: any = { ten_dot: "", mien, trang_thai: isPmCreator ? "SUBMITTED" : "DRAFT", tao_boi: u.username, bu: sessionBu, loai_hang: loaiHang };
  if (isPmCreator) row.ngay_yeu_cau = new Date().toISOString();

  const grp = normalizeGroups(nhomSanPham);
  if (isPmCreator && grp) {
    const grants = await getGrants(supa, u);
    if (grants.scope) {
      const pmScope = parseScope(grants.scope);
      const requested = parseScope(grp);
      for (const g of requested) {
        if (!pmScope.has(g)) throw new Error("Nhóm sản phẩm \"" + g + "\" ngoài phạm vi phụ trách");
      }
    }
  }
  if (grp) row.nhom_san_pham = grp;
  // Đợt Tiêu hao ở miền/nhóm bật CSH: bắt buộc chọn chủ sở hữu ĐKLH (xuất xứ); ngoài phạm vi -> bỏ qua.
  if (await sessionNeedsCsh(supa, mien, grp, sessionBu, loaiHang)) {
    const csh = String(cshDklh || "").trim();
    if (!csh) throw new Error("Vui lòng chọn chủ sở hữu ĐKLH (xuất xứ) cho miền " + mien);
    const byGroup = await cshOwnersByGroup(supa, mien);
    const groups = grp ? [...parseScope(grp)] : (await listOrderGroups(supa, sessionBu)).map(normGroup);
    if (!groups.some((g) => (byGroup[g] || []).includes(csh))) {
      throw new Error("Chủ sở hữu ĐKLH không có lô " + loaiHangLabel(loaiHang) + " nào thuộc nhóm sản phẩm của đợt: " + csh);
    }
    row.csh_dklh = csh;
  }
  const name = presetName || (await buildSessionNames(supa, [mien], sessionBu, grp || "", row.csh_dklh || "", loaiHang))[mien];
  row.ten_dot = name;
  const { data, error } = await supa.schema("app_order").from("order_sessions").insert(row).select().single();
  if (error) throw new Error(error.message);
  await audit(supa, u.username, "CREATE_SESSION", data.session_id, name + " · " + mien + " · " + loaiHangLabel(loaiHang) + (grp ? " · " + grp : "") + (row.csh_dklh ? " · CSH " + row.csh_dklh : ""));
  return data;
}

// Chuẩn hoá lựa chọn nhóm sản phẩm (mảng hoặc chuỗi "A;B") -> "A;B;C" (bỏ trùng/rỗng, giữ tên gốc).
function normalizeGroups(v: any): string {
  const arr = Array.isArray(v) ? v : String(v || "").split(/[,;]/);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of arr) {
    const t = String(s || "").trim();
    if (!t) continue;
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out.join(";");
}

// Quyền xem/đặt/duyệt hàng theo vai trò:
//  - AM : theo BU  (users.bu  ⋈ dm_nhom_san_pham.bu)     -> toàn bộ nhóm SP của BU đó
//  - PM : theo nhóm SP (users.scope ⋈ dm_vat_tu.nhom_san_pham) -> cả 2 miền
//  - MANAGER / ADMIN: xem tất cả
// Đọc bu/scope trực tiếp từ users để không phụ thuộc token cũ & cập nhật tức thì.
async function getGrants(supa: SupabaseClient, u: any): Promise<{ bu: string; scope: string; nhom_san_pham: string }> {
  const [r, dict] = await Promise.all([
    supa.schema("shared").from("users").select("bu, scope, nhom_san_pham").eq("username", u.username).maybeSingle(),
    loadBuDict(supa),
  ]);
  const data = lay(r, "phân quyền");   // bỏ qua lỗi thì mất giới hạn nhóm sản phẩm
  // ADMIN/MANAGER/PURCHASING: không giới hạn BU/scope, nhưng VẪN giới hạn nhom_san_pham nếu có.
  const nsp = (data && data.nhom_san_pham) || "";
  if (u.role === "ADMIN" || u.role === "MANAGER" || u.role === "PURCHASING") return { bu: "", scope: "", nhom_san_pham: nsp };
  const rawBu = (data && data.bu) || u.bu || "";
  const bu = [...parseScope(rawBu)].map((b) => toBuCode(dict, b)).filter(Boolean).join(",");
  return { bu, scope: (data && data.scope) || u.scope || "", nhom_san_pham: nsp };
}

// Trả predicate lọc vật tư theo role + nhom_san_pham.
// AM: BU filter. PM: scope filter. Mọi role: nhom_san_pham filter nếu users.nhom_san_pham có giá trị.
function makeVisibleFilter(
  role: string, grants: { bu: string; scope: string; nhom_san_pham: string }, buMap?: Map<string, { code: string; label: string }>,
) {
  const filters: Array<(r: any) => boolean> = [];
  // AM: filter theo BU
  if (role === "AM") {
    const userBUs = parseScope(grants.bu);
    if (userBUs.size && !userBUs.has("all")) {
      filters.push((r: any) => {
        const nhom = normGroup(r.nhom_san_pham || "");
        const bu = buMap ? (buMap.get(nhom)?.code || "") : (r.bu_code || "");
        return userBUs.has(bu);
      });
    }
  }
  // PM: filter theo scope
  if (role === "PM" && grants.scope) {
    const set = parseScope(grants.scope);
    filters.push((r: any) => set.has(normGroup(r.nhom_san_pham || "")));
  }
  // Mọi role: filter theo users.nhom_san_pham nếu có
  if (grants.nhom_san_pham) {
    const nspSet = parseScope(grants.nhom_san_pham);
    if (nspSet.size) filters.push((r: any) => nspSet.has(normGroup(r.nhom_san_pham || "")));
  }
  if (!filters.length) return null;
  return (r: any) => filters.every(f => f(r));
}

// Chặn PM/Manager duyệt, từ chối đợt ngoài nhóm phụ trách. Cùng luật với danh sách đợt và người nhận
// mail: đợt có ít nhất 1 nhóm trong phạm vi, hoặc đợt "tất cả nhóm", thì được. ADMIN không ràng buộc.
async function assertSessionScope(supa: SupabaseClient, u: any, session: any): Promise<void> {
  if (u.role !== "PM" && u.role !== "MANAGER") return;
  const grants = await getGrants(supa, u);
  if (u.role === "PM" && !parseScope(grants.scope).size) throw new Error("Tài khoản PM chưa được gán nhóm sản phẩm (scope)");
  const visible = makeVisibleFilter(u.role, grants);
  const groups = [...parseScope(session.nhom_san_pham)];
  if (!visible || !groups.length || groups.some((g) => visible({ nhom_san_pham: g }))) return;
  throw new Error("Đợt thuộc nhóm sản phẩm " + session.nhom_san_pham + " — ngoài phạm vi phụ trách của bạn");
}

// Lý do đợt nằm ngoài phạm vi đọc của người dùng; "" = được đọc. Cùng luật miền, BU, nhóm với danh sách
// đợt (listSessions): AM theo miền và BU; PM theo scope; mọi vai trò theo users.nhom_san_pham nếu có.
// Không xét trạng thái đợt: danh sách ẩn bớt trạng thái theo vai trò, còn người vừa từ chối đợt vẫn xem lại được.
async function outOfScopeReason(supa: SupabaseClient, u: any, s: any, grants: any): Promise<string> {
  if (u.role === "AM") {
    if (!amCovers(u, s.mien)) return "Bạn không phụ trách miền " + s.mien;
    const bus = parseScope(grants.bu);
    if (bus.size && !bus.has("all") && !bus.has(toBuCode(await loadBuDict(supa), s.bu)))
      return "Đợt thuộc BU khác — ngoài phạm vi phụ trách của bạn";
  }
  const mine = parseScope([grants.nhom_san_pham, u.role === "PM" ? grants.scope : ""].filter(Boolean).join(";"));
  const groups = [...parseScope(s.nhom_san_pham)];
  if (mine.size && groups.length && !groups.some((g) => mine.has(g)))
    return "Đợt thuộc nhóm sản phẩm " + s.nhom_san_pham + " — ngoài phạm vi phụ trách của bạn";
  return "";
}

// Chặn đọc đợt ngoài phạm vi (xuất Excel, xem PO).
async function assertSessionReadable(supa: SupabaseClient, u: any, sessionId: string): Promise<void> {
  const { data: s, error } = await supa.schema("app_order").from("order_sessions")
    .select("mien, bu, nhom_san_pham").eq("session_id", sessionId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!s) throw new Error("Không tìm thấy đợt");
  const reason = await outOfScopeReason(supa, u, s, await getGrants(supa, u));
  if (reason) throw new Error(reason);
}

// Danh mục đặt hàng = các dòng dm_vat_tu được ADMIN tích chọn (dat_hang = true).
// Không còn bảng order_catalog — cấu hình trực tiếp trên dm_vat_tu.
// BU lookup: nhom_san_pham → { bu_code, nhãn } từ dm_nhom_san_pham + dm_bu (nguồn duy nhất).
async function buLookup(supa: SupabaseClient): Promise<Map<string, { code: string; label: string }>> {
  const [{ data }, dict] = await Promise.all([
    supa.schema("shared").from("dm_nhom_san_pham").select("nhom_san_pham, bu, bu_code"),
    loadBuDict(supa),
  ]);
  const map = new Map<string, { code: string; label: string }>();
  (data || []).forEach((r: any) => {
    const code = r.bu_code || toBuCode(dict, r.bu);
    map.set(normGroup(r.nhom_san_pham), { code, label: code ? buLabel(dict, code) : "" });
  });
  return map;
}

async function fetchProducts(supa: SupabaseClient) {
  const PAGE = 1000;
  const rows: any[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supa
      .schema("shared").from("dm_vat_tu")
      .select("ma_bravo, ma_ncc, ten_vat_tu, nhom_san_pham, phan_loai, phan_loai_1, san_pham, phan_loai_2, muc_do_sd, don_gia_thau_moi")
      .eq("dat_hang", true)
      .order("ma_bravo", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error("Đọc danh mục: " + error.message);
    const batch = data || [];
    rows.push(...batch);
    if (batch.length < PAGE) break;
  }
  const buMap = await buLookup(supa);
  const mapped = rows.map((v: any) => {
    const nhom = v.nhom_san_pham || "";
    const bu = buMap.get(normGroup(nhom));
    return {
      ma_bravo: v.ma_bravo,
      code_ncc: v.ma_ncc || "",
      ten_hang_hoa: v.ten_vat_tu || "",
      nhom_hang: nhom || v.phan_loai_1 || "",
      phan_loai: v.san_pham || v.phan_loai_2 || "",
      nhom_san_pham: nhom,
      // Từ cột dm_vat_tu.phan_loai (khác khoá phan_loai ở trên = tên sản phẩm).
      loai_hang: loaiHangOf(v.phan_loai),
      bu: bu?.label || "",
      bu_code: bu?.code || "",
      muc_do_sd: v.muc_do_sd || "",
      don_vi: v.don_vi || "",
      gia: num(v.don_gia_thau_moi),
      leadtime_ngay: num(v.leadtime_ngay),
      san_pham: v.san_pham || "",
      // Thành phần (phan_loai_2): dùng để chia khối "Dùng chung nhiều bộ" trên màn đặt hàng.
      thanh_phan: v.phan_loai_2 || "",
      so_thang_dat: v.so_thang_dat ?? null,
    };
  });
  // Gộp trùng cặp (code_ncc, ma_bravo): giữ bản đầu, bỏ duplicate
  const seen = new Set<string>();
  const deduped = mapped.filter(p => {
    const k = p.code_ncc + "|" + p.ma_bravo;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  // Sắp xếp theo Mã NCC (A→Z), cùng NCC thì theo ma_bravo
  deduped.sort((a, b) => (a.code_ncc || "").localeCompare(b.code_ncc || "", "vi") || (a.ma_bravo || "").localeCompare(b.ma_bravo || "", "vi"));
  return deduped;
}

// stock.mien / sv.area lưu 'Miền Bắc'/'Miền Nam', app dùng 'MB'/'MN'.
// Khớp cả 2 dạng để đổi convention lúc nào cũng chạy.
function mienVariants(mien: string): string[] {
  if (mien === "MB") return ["MB", "Miền Bắc"];
  if (mien === "MN") return ["MN", "Miền Nam"];
  return [mien];
}

// Chốt cycledate của tồn kho: cycledate mới nhất < ngày mở đợt (ngayMo).
// Không truyền ngayMo -> lấy cycledate mới nhất tuyệt đối của miền (view danh mục / không có đợt).
// Nhờ vậy bảng stock giữ nhiều log mà vẫn tra đúng tồn kho tại thời điểm mở đợt (không bị mất log).
async function resolveStockCycledate(
  supa: SupabaseClient, mien: string, ngayMo?: string | null,
): Promise<string> {
  let q = supa.schema("app_order").from("stock").select("cycledate").in("mien", mienVariants(mien))
    .order("cycledate", { ascending: false }).limit(1);
  if (ngayMo) q = q.lt("cycledate", ngayMo);
  const data = lay(await q.maybeSingle(), "ngày tồn kho");
  return data && data.cycledate ? String(data.cycledate) : "";
}

// Tồn kho (DA) + Vét thầu (GU): bảng stock — phân biệt bằng cột warehousetype, SL ở cột quantity.
// Hàng đi đường + Hàng ký gửi: bảng logistics_input (nhập tay từ Excel, tạm thời).
// ngayMo = ngày mở đợt: chốt tồn kho theo cycledate mới nhất có ngày <= ngày mở đợt (so theo DATE,
// nên snapshot chốt cùng ngày mở đợt vẫn được tính) để không lấy nhầm log mở sau.
// loaiHang = loại hàng của đợt / bộ lọc Phân loại: CCDC/Thiết bị cộng thêm kho CCDC + KG CCDC vào tổng tồn.
async function stockMapFor(supa: SupabaseClient, mien: string, ngayMo?: string | null, loaiHang?: string | null) {
  // Aggregate DA/GU + logistics ngay trong DB (stock_agg). Cycledate hiệu lực chốt
  // trong hàm SQL. Đọc phân trang để không bị PostgREST cắt 1000 dòng (xem rpcAll).
  const [data, ccdc] = await Promise.all([
    rpcAll(supa, "stock_agg", { p_mien: mien, p_ngaymo: ngayMo ?? null }, ["ma_bravo", "mien"]),
    ccdcStockRows(supa, mien, ngayMo, loaiHang),
  ]);

  // Cộng kho CCDC + KG CCDC (mọi miền có trong ccdc) vào map đã dựng.
  const addCcdc = (map: Record<string, any>) => {
    for (const r of ccdc) {
      const k = maKey(r.ma_bravo);
      const s = map[k] || (map[k] = { ton_kho: 0, hang_vet_thau: 0, hang_ktv_bv: 0, hang_di_duong: 0, tong_ton: 0 });
      s.kho_ccdc = num(s.kho_ccdc) + num(r.kho_ccdc);
      s.kg_ccdc = num(s.kg_ccdc) + num(r.kg_ccdc);
      s.tong_ton += num(r.kho_ccdc) + num(r.kg_ccdc);
    }
    return map;
  };

  const buildOne = (rows: any[]) => {
    const map: Record<string, any> = {};
    for (const r of rows) {
      const ton_kho = num(r.ton_kho), hang_vet_thau = num(r.hang_vet_thau);
      const hang_ktv_bv = num(r.hang_ktv_bv), hang_di_duong = num(r.hang_di_duong);
      map[maKey(r.ma_bravo)] = {
        ton_kho, hang_vet_thau, hang_ktv_bv, hang_di_duong,
        tong_ton: ton_kho + hang_ktv_bv,   // Tổng tồn = DA + ký gửi (không tính đi đường, vét thầu)
      };
    }
    return map;
  };

  if (mien === "ALL") {
    const mb: any[] = [], mn: any[] = [];
    for (const r of (data || [])) (r.mien === "MN" ? mn : mb).push(r);
    return addCcdc(mergeStock(buildOne(mb), buildOne(mn)));   // ghép 2 miền + tính lại tong_ton
  }
  return addCcdc(buildOne(data || []));
}

// Tồn kho CCDC + KG CCDC theo mã × CSH (sql/32). Chỉ loại CCDC/Thiết bị dùng; loại khác -> [].
async function ccdcStockRows(supa: SupabaseClient, mien: string, ngayMo?: string | null, loaiHang?: string | null): Promise<any[]> {
  if (loaiHang !== "CCDC_TB") return [];
  return await rpcAll(supa, "stock_ccdc_agg",
    { p_mien: mien, p_ngaymo: ngayMo ?? null }, ["ma_bravo", "mien", "csh"]);
}

// Filter "Chủ sở hữu ĐKLH" (stock.csh_dklh): bật cho Miền Nam, các nhóm sản phẩm dưới đây.
// Mở rộng = thêm miền / nhóm vào 2 hằng số này (dữ liệu csh_dklh phải có trong stock).
const CSH_MIENS = new Set(["MN"]);
const CSH_GROUPS = new Set(["khớp uoc", "nsk arthrex"]);
const usesCsh = (mien: string, nhom: string) => CSH_MIENS.has(mien) && CSH_GROUPS.has(normGroup(nhom));
// CSH chỉ áp cho hàng Tiêu hao: đợt CCDC/Thiết bị không chọn CSH, tồn tính mọi lô.
// Đợt cũ / Bảng thông tin (loaiHang rỗng) giữ như trước.
const loaiUsesCsh = (loaiHang?: string | null) => loaiHang !== "CCDC_TB";

// Tồn kho (DA) / vét thầu (GU) theo chủ sở hữu: { maKey: { csh: { ton_kho, hang_vet_thau } } }.
// csh = "" là lô chưa có thông tin chủ sở hữu.
async function cshStockMapFor(supa: SupabaseClient, mien: string, ngayMo?: string | null) {
  const data = await rpcAll(supa, "stock_csh_agg",
    { p_mien: mien, p_ngaymo: ngayMo ?? null }, ["ma_bravo", "csh"]);
  const map: CshMap = {};
  for (const r of data) {
    const k = maKey(r.ma_bravo);
    const m = map[k] || (map[k] = {});
    const c = String(r.csh || "");
    const x = m[c] || (m[c] = { ton_kho: 0, hang_vet_thau: 0 });
    x.ton_kho += num(r.ton_kho);
    x.hang_vet_thau += num(r.hang_vet_thau);
  }
  return map;
}

// Các lô của 1 mã theo CSH; mã không có lô nào -> thuộc "" (Không có thông tin).
type CshMap = Record<string, Record<string, { ton_kho: number; hang_vet_thau: number }>>;
function cshBucketsOf(cshMap: CshMap | null, ma: string) {
  const m = (cshMap && cshMap[maKey(ma)]) || {};
  return Object.keys(m).length ? m : { "": { ton_kho: 0, hang_vet_thau: 0 } };
}
// Tổng tồn theo CSH: DA của CSH + ký gửi (ký gửi không có CSH -> giữ nguyên).
function cshTongTonOf(stockMap: any, cshMap: CshMap | null, ma: string, c: string) {
  const s = stockMap[maKey(ma)] || {};
  const x = cshBucketsOf(cshMap, ma)[c] || { ton_kho: 0, hang_vet_thau: 0 };
  return x.ton_kho + num(s.hang_ktv_bv);
}

// Áp CSH của đợt (order_sessions.csh_dklh = tên CSH) lên các mã thuộc nhóm bật CSH: thay
// Tồn kho / Vét thầu / Tổng tồn bằng số của CSH. Giữ mọi mã của nhóm để đặt hàng được —
// mã không có lô của CSH này (lô CSH khác, lô chưa điền CSH, hoặc không có lô) -> tồn kho /
// vét thầu = 0. Trả stockMap mới.
function applySessionCsh(products: any[], stockMap: any, cshMap: CshMap, mien: string, c: string) {
  const out: any = { ...stockMap };
  for (const p of products) {
    if (!usesCsh(mien, p.nhom_san_pham)) continue;
    const k = maKey(p.ma_bravo);
    const x = (cshMap[k] || {})[c] || { ton_kho: 0, hang_vet_thau: 0 };
    out[k] = { ...(stockMap[k] || {}), ton_kho: x.ton_kho, hang_vet_thau: x.hang_vet_thau,
      tong_ton: cshTongTonOf(stockMap, cshMap, p.ma_bravo, c) };
  }
  return out;
}

// Đợt có cần chọn CSH không: đợt Tiêu hao, miền bật CSH và phạm vi nhóm (trống = mọi nhóm của BU) có nhóm bật CSH.
async function sessionNeedsCsh(supa: SupabaseClient, mien: string, grp: string, bu: string, loaiHang: LoaiHang) {
  if (!loaiUsesCsh(loaiHang) || !CSH_MIENS.has(mien)) return false;
  const groups = grp ? [...parseScope(grp)] : (await listOrderGroups(supa, bu)).map(normGroup);
  return groups.some((g) => CSH_GROUPS.has(g));
}

// CSH chọn được khi tạo đợt Tiêu hao, tách theo nhóm sản phẩm bật CSH: { nhóm (normGroup): [CSH có
// lô ở mã Tiêu hao thuộc nhóm đó] }. Đợt chỉ được chọn CSH của các nhóm trong đợt.
// (không có lựa chọn "Không có thông tin" — lô thiếu CSH phải được kho điền).
async function cshOwnersByGroup(supa: SupabaseClient, mien: string): Promise<Record<string, string[]>> {
  if (!CSH_MIENS.has(mien)) return {};
  const [prods, cshMap] = await Promise.all([fetchProducts(supa), cshStockMapFor(supa, mien)]);
  const sets: Record<string, Set<string>> = {};
  for (const p of prods) {
    if (!loaiUsesCsh(p.loai_hang) || !usesCsh(mien, p.nhom_san_pham)) continue;
    const g = normGroup(p.nhom_san_pham);
    const owners = sets[g] || (sets[g] = new Set<string>());
    Object.keys(cshBucketsOf(cshMap, p.ma_bravo)).forEach((c) => { if (c) owners.add(c); });
  }
  const out: Record<string, string[]> = {};
  for (const g of Object.keys(sets)) out[g] = [...sets[g]].sort((a, b) => a.localeCompare(b, "vi"));
  return out;
}

// Ngày cycledate mới nhất trong bảng stock (dùng cho chú thích "tồn kho cập nhật đến…").
async function latestCycledate(supa: SupabaseClient): Promise<string> {
  const data = lay(await supa
    .schema("app_order").from("stock").select("cycledate").order("cycledate", { ascending: false }).limit(1).maybeSingle(), "ngày tồn kho");
  return data && data.cycledate ? String(data.cycledate).slice(0, 10) : "";
}

// ---------- usage đọc từ bảng sv qua RPC usage_agg ----------
// sv: { month, item_code, quantity, area }  — area = miền ('MB' | 'MN')
// Tổng SL thực hiện + SỐ THÁNG có phát sinh (cửa sổ 12 tháng gần nhất, hết ở tháng liền trước)
// được tính trong SQL (xem usage_agg).
//
// usage_agg trả per (mien, item_code) các tổng THÔ + san_pham; phần chia trung bình /
// %SD / làm tròn nằm ở JS (một chỗ duy nhất).
//   TB tháng TH = Σ SL các tháng có phát sinh / SỐ tháng có phát sinh.
//   %SD (số nguyên) = Σ SL của mã bravo / Σ SL của cả sản phẩm — cùng cửa sổ TH.
//   Mã chưa từng phát sinh -> 0 (không chia cho 0).
async function usageMapFor(supa: SupabaseClient, mien: string) {
  const now = new Date();
  const Y = now.getFullYear(), M = now.getMonth() + 1;
  const data = await rpcAll(supa, "usage_agg",
    { p_mien: mien, p_y: Y, p_m: M }, ["item_code", "mien"]);

  const buildOne = (rows: any[]) => {
    const perProdTh: Record<string, number> = {};   // %SD: tổng SL cửa sổ TH theo sản phẩm
    for (const r of rows) {
      const sp = r.san_pham || ("__" + r.item_code);
      perProdTh[sp] = (perProdTh[sp] || 0) + num(r.th);
    }
    const map: Record<string, any> = {};
    for (const r of rows) {
      const sp = r.san_pham || ("__" + r.item_code);
      const py = perProdTh[sp] || 0;
      const th = num(r.th);
      const thMonths = num(r.th_months);
      map[maKey(r.item_code)] = {
        tb_th: thMonths > 0 ? Math.round(th / thMonths) : 0,
        ty_le_sd_pct: py > 0 ? Math.round((th / py) * 100) : 0,
        _iy: th, _py: py,
      };
    }
    return map;
  };

  if (mien === "ALL") {
    const mb: any[] = [], mn: any[] = [];
    for (const r of (data || [])) (r.mien === "MN" ? mn : mb).push(r);
    return mergeUsage(buildOne(mb), buildOne(mn));   // làm tròn từng miền rồi cộng (như cũ)
  }
  return buildOne(data || []);
}

// ---------- SL TH theo Fiscal Year (FY = T04..T03) ----------
async function usageFyMapFor(supa: SupabaseClient, mien: string) {
  const now = new Date();
  const Y = now.getFullYear(), M = now.getMonth() + 1;
  const data = await rpcAll(supa, "usage_fy_agg",
    { p_mien: mien, p_y: Y, p_m: M }, ["item_code", "mien"]);

  const buildOne = (rows: any[]) => {
    const map: Record<string, any> = {};
    for (const r of rows) {
      map[maKey(r.item_code)] = {
        sl_th_fy24: num(r.sl_fy24),
        sl_th_fy25: num(r.sl_fy25),
        sl_th_fy26_ytd: num(r.sl_fy26_ytd),
      };
    }
    return map;
  };

  if (mien === "ALL") {
    const mb: any[] = [], mn: any[] = [];
    for (const r of (data || [])) (r.mien === "MN" ? mn : mb).push(r);
    return mergeFyUsage(buildOne(mb), buildOne(mn));
  }
  return buildOne(data || []);
}

// ---------- cache: thời điểm refresh gần nhất + số dòng ----------
async function indicatorsInfoOf(supa: SupabaseClient) {
  const { data, error, count } = await supa.schema("app_order").from("usage_indicators")
    .select("updated_at", { count: "exact" })
    .order("updated_at", { ascending: false }).limit(1);
  if (error) throw new Error("Đọc cache: " + error.message);
  return { updated_at: data?.[0]?.updated_at || null, rows: count || 0 };
}

// ---------- cache: đọc bảng usage_indicators (pre-computed) ----------
async function loadCachedIndicators(supa: SupabaseClient, mien: string) {
  const PAGE = 1000;
  const all: any[] = [];
  for (let from = 0; ; from += PAGE) {
    let q: any = supa.schema("app_order").from("usage_indicators").select("*");
    if (mien !== "ALL") q = q.eq("mien", mien);
    q = q.order("ma_bravo", { ascending: true }).order("mien", { ascending: true });
    const { data, error } = await q.range(from, from + PAGE - 1);
    if (error) throw new Error("Đọc cache: " + error.message);
    const batch = data || [];
    all.push(...batch);
    if (batch.length < PAGE) break;
  }

  const buildOne = (rows: any[]) => {
    const map: Record<string, any> = {};
    for (const r of rows) {
      map[maKey(r.ma_bravo)] = {
        tb_th: num(r.tb_th), ty_le_sd_pct: num(r.ty_le_sd_pct),
        th_raw: num(r.th_raw), th_product_raw: num(r.th_product_raw),
        sl_th_fy24: num(r.sl_th_fy24), sl_th_fy25: num(r.sl_th_fy25),
        sl_th_fy26_ytd: num(r.sl_th_fy26_ytd),
        tb_kh_3_thang: num(r.tb_kh_3_thang),
      };
    }
    return map;
  };

  if (mien === "ALL") {
    const mb: any[] = [], mn: any[] = [];
    for (const r of all) (r.mien === "MN" ? mn : mb).push(r);
    const mbMap = buildOne(mb), mnMap = buildOne(mn);
    const out: Record<string, any> = {};
    const keys = new Set([...Object.keys(mbMap), ...Object.keys(mnMap)]);
    for (const k of keys) {
      const x = mbMap[k] || {}, y = mnMap[k] || {};
      const th_raw = num(x.th_raw) + num(y.th_raw);
      const th_product_raw = num(x.th_product_raw) + num(y.th_product_raw);
      out[k] = {
        tb_th: num(x.tb_th) + num(y.tb_th),
        ty_le_sd_pct: th_product_raw > 0 ? Math.round((th_raw / th_product_raw) * 100) : 0,
        th_raw, th_product_raw,
        sl_th_fy24: num(x.sl_th_fy24) + num(y.sl_th_fy24),
        sl_th_fy25: num(x.sl_th_fy25) + num(y.sl_th_fy25),
        sl_th_fy26_ytd: num(x.sl_th_fy26_ytd) + num(y.sl_th_fy26_ytd),
        tb_kh_3_thang: num(x.tb_kh_3_thang) + num(y.tb_kh_3_thang),
      };
    }
    return out;
  }
  return buildOne(all);
}

// ---------- Bộ vật tư (dm_bo_vat_tu_mapping) ----------
// Bộ giả của vật tư lẻ: mapping.bo_vat_tu bắt đầu bằng cụm này. TB KH tính trong DB (usage_indicators).
const LE_PREFIX = "vật tư riêng lẻ";

// Chuẩn hoá tên: hoa/thường, gộp khoảng trắng, ép "A - B"/"A -B" -> "a-b".
const normKey = (s: string) =>
  String(s || "").trim().toLowerCase().replace(/\s+/g, " ").replace(/\s*-\s*/g, "-");
const isVatTuLe = (bo: string) => normKey(bo).startsWith(LE_PREFIX);

// Bộ vật tư để HIỂN THỊ (màn đặt hàng nhóm sản phẩm theo bộ):
//   { normKey(san_pham): { bos: [tên bộ, theo thứ tự khai báo], ord: id mapping nhỏ nhất } }
// Bỏ bộ giả "Vật tư riêng lẻ…" (sản phẩm chỉ có bộ giả -> không có trong map = chưa gán bộ).
// Tên bộ giữ nguyên chữ gốc (đã trim); trùng sau normKey thì giữ bản xuất hiện đầu tiên.
type BoInfo = { bos: string[]; ord: number };
async function loadBoDisplayMap(supa: SupabaseClient): Promise<Record<string, BoInfo>> {
  const out: Record<string, BoInfo> = {};
  const seen: Record<string, Set<string>> = {};
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supa
      .schema("shared").from("dm_bo_vat_tu_mapping").select("id, san_pham, bo_vat_tu")
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error("Đọc dm_bo_vat_tu_mapping: " + error.message);
    const batch = data || [];
    for (const r of batch) {
      const sp = normKey(r.san_pham);
      const bo = String(r.bo_vat_tu || "").trim().replace(/\s+/g, " ");
      if (!sp || !bo || isVatTuLe(bo)) continue;
      const e = out[sp] || (out[sp] = { bos: [], ord: Number(r.id) || 0 });
      const s = seen[sp] || (seen[sp] = new Set<string>());
      const k = normKey(bo);
      if (s.has(k)) continue;
      s.add(k);
      e.bos.push(bo);
    }
    if (batch.length < PAGE) break;
  }
  return out;
}

// Dòng sản phẩm của bộ (dm_bo_vat_tu.dong_san_pham, migration 28): { normKey(bo_vat_tu): dòng }.
// Chỉ gồm bộ có dòng. Cột chưa tồn tại (chưa chạy migration) -> lỗi -> caller bắt, trả null.
async function loadBoDongMap(supa: SupabaseClient): Promise<Record<string, string>> {
  const { data, error } = await supa
    .schema("shared").from("dm_bo_vat_tu").select("bo_vat_tu, dong_san_pham")
    .not("dong_san_pham", "is", null);
  if (error) throw new Error("Đọc dm_bo_vat_tu.dong_san_pham: " + error.message);
  const out: Record<string, string> = {};
  for (const r of data || []) {
    const k = normKey(r.bo_vat_tu);
    const d = String(r.dong_san_pham || "").trim().replace(/\s+/g, " ");
    if (k && d && !out[k]) out[k] = d;
  }
  return out;
}

// backtest_goi_y (sql/26) quét sv + hoá đơn + sale_target: ấm ~2–3s, nhưng khi cache DB nguội
// có thể 6–8s, chạm statement_timeout 8s của PostgREST (role authenticator). Vì vậy gọi qua
// kết nối Postgres trực tiếp (SUPABASE_DB_URL — secret mặc định của Edge Functions) với
// timeout riêng 60s cho đúng câu lệnh này, không nới timeout chung của các app dùng chung DB.
// Không có SUPABASE_DB_URL -> quay về supa.rpc (vẫn bị giới hạn 8s).
async function backtestRpc(supa: SupabaseClient, asofs: string[], loaiHang: LoaiHang | null): Promise<any[]> {
  // Tiêu hao gồm cả mã để trống phan_loai (như loaiHangOf).
  const phanLoai = !loaiHang ? null : [...LOAI_HANG[loaiHang].phan_loai, ...(loaiHang === LOAI_HANG_DEFAULT ? [""] : [])];
  const khoCcdc = loaiHang === "CCDC_TB";
  const viaRest = async () => {
    const { data, error } = await supa.rpc("backtest_goi_y", { p_asofs: asofs, p_phan_loai: phanLoai, p_kho_ccdc: khoCcdc });
    if (error) throw new Error("Backtest: " + error.message);
    return data || [];
  };
  const dbUrl = Deno.env.get("SUPABASE_DB_URL");
  if (!dbUrl) return await viaRest();
  const sql = postgres(dbUrl, { prepare: false, max: 1, idle_timeout: 2, connect_timeout: 10 });
  try {
    const rows = await sql.begin(async (tx: any) => {
      await tx`set local statement_timeout = '60s'`;
      // asofs đã kiểm tra dạng YYYY-MM -> literal mảng an toàn, tránh suy kiểu tham số mảng.
      // phanLoai là hằng số LOAI_HANG, có dấu cách / chuỗi rỗng nên phải bọc nháy kép.
      const pl = phanLoai && "{" + phanLoai.map((x) => `"${x}"`).join(",") + "}";
      return await tx`select public.backtest_goi_y(${"{" + asofs.join(",") + "}"}::text[], ${pl}::text[], ${khoCcdc}::boolean) as r`;
    });
    return (rows[0] && rows[0].r) || [];
  } catch (e) {
    // Lỗi kết nối trực tiếp -> thử lại qua PostgREST (giới hạn 8s) thay vì báo lỗi ngay.
    console.error("[backtestRpc] direct connection failed:", (e as Error).message || e);
    return await viaRest();
  } finally {
    await sql.end({ timeout: 2 }).catch(() => {});
  }
}

// ============================ HANDLERS ============================
const H: Record<string, (supa: SupabaseClient, u: any, args: any[]) => Promise<any>> = {

  async getCurrentUser(_supa, u) {
    return { username: u.username, ho_ten: u.ho_ten, role: u.role, mien: u.mien, bu: u.bu || "", scope: u.scope || "", initials: initials(u.ho_ten) };
  },

  async logout(supa, u) { await audit(supa, u.username, "LOGOUT"); return { ok: true }; },

  async auditPing() {
    return [{ test: "ok", timestamp: new Date().toISOString(), msg: "Deploy hoạt động" }];
  },

  // Danh sách nhóm sản phẩm (nhom_san_pham) trong danh mục đặt hàng — cho combobox tạo đợt.
  async listProductGroups(supa, _u, [filter]) {
    return await listOrderGroups(supa, filter?.bu);
  },

  // CSH chọn được khi tạo đợt + các nhóm/miền đang bật (để modal biết khi nào bắt chọn).
  async listCshOptions(supa, _u, [mien]) {
    const ownersByGroup = await cshOwnersByGroup(supa, mien || "MN");
    return {
      miens: [...CSH_MIENS], groups: [...CSH_GROUPS],
      owners_by_group: ownersByGroup,
      // Danh sách gộp: giữ cho trình duyệt còn cache bản frontend cũ.
      owners: [...new Set(Object.values(ownersByGroup).flat())].sort((a, b) => a.localeCompare(b, "vi")),
    };
  },

  async listBU(supa) {
    const dict = await loadBuDict(supa);
    return dict.list
      .filter((b: any) => b.active && !b.is_test)
      .map((b: any) => ({ bu: b.bu_code, ten_bu: b.ten_bu, bu_code: b.bu_code }));
  },

  async refreshIndicators(supa, u) {
    if (u.role !== "ADMIN") throw new Error("Chỉ Admin được refresh cache chỉ số");
    const { error } = await supa.rpc("refresh_usage_indicators");
    if (error) throw new Error("Refresh chỉ số: " + error.message);
    await audit(supa, u.username, "REFRESH_INDICATORS");
    return await indicatorsInfoOf(supa);
  },

  // Tab "Kiểm chứng gợi ý": tính lại chỉ số Gợi ý tại mốc quá khứ `asof` (YYYY-MM) bằng
  // RPC backtest_goi_y (sql/26): chỉ số + KH + SL thực tế 18 tháng từ mốc. Mức sản phẩm × miền;
  // hệ số k1/k2 và cửa sổ leadtime / số tháng đặt áp ở client. Trả kèm cấu hình hiện hành
  // (cả override theo nhóm) để client tính đúng "công thức đang dùng".
  async backtestGoiY(supa, u, [args]) {
    if (u.role !== "ADMIN") throw new Error("Chỉ Admin được xem kiểm chứng gợi ý");
    const asofs: string[] = [...new Set<string>(((args && args.asofs) || []).map(String))];
    if (!asofs.length || asofs.length > 12) throw new Error("Truyền 1–12 mốc mỗi lần");
    if (asofs.some((a) => !/^\d{4}-\d{2}$/.test(a))) throw new Error("Mốc phải có dạng YYYY-MM");
    const [list, cfg, grants] = await Promise.all([
      backtestRpc(supa, asofs, args.loai_hang ? parseLoaiHang(args.loai_hang) : null),
      getKConfig(supa),
      getGrants(supa, u),
    ]);
    const vis = makeVisibleFilter(u.role, grants);
    for (const r of list) {
      if (vis) r.rows = (r.rows || []).filter((x: any) => vis({ nhom_san_pham: x.nhom, bu_code: x.bu }));
    }
    return { cfg, results: list };
  },

  // Lần refresh cache usage_indicators gần nhất + số dòng (hiển thị ở tab Cấu hình).
  async indicatorsInfo(supa, u) {
    if (u.role !== "ADMIN") throw new Error("Chỉ Admin được xem thông tin cache chỉ số");
    return await indicatorsInfoOf(supa);
  },

  // PM: chỉ thấy nhóm sản phẩm trong scope của mình (màn Cấu hình hệ thống, chế độ PM).
  async getConfig(supa, u) {
    const cfg = await getKConfig(supa);
    let groups_list = await listOrderGroups(supa);
    if (u && u.role === "PM") {
      const scope = parseScope((await getGrants(supa, u)).scope);
      groups_list = groups_list.filter((g) => scope.has(normGroup(g)));
    }
    return { ...cfg, groups_list };
  },

  async saveConfig(supa, u, [config]) {
    if (u.role !== "ADMIN" && u.role !== "PM") throw new Error("Chỉ Admin / PM được sửa cấu hình");
    // PM chỉ được sửa Số tháng đặt + Safety stock của nhóm trong scope: dựng cấu hình đầy đủ
    // từ bản hiện hành, chỉ thay 2 ô đó, rồi đi qua cùng bước kiểm tra như Admin.
    if (u.role === "PM") config = await mergePmConfig(supa, u, config);
    const c: any = {
      k1: Number(config.k1), k2: Number(config.k2),   // k1 = TB tháng TH, k2 = TB KH
      so_thang_dat_default: Number(config.so_thang_dat_default || 3),
      safety_stock_default: hasNum(config.safety_stock_default) ? Number(config.safety_stock_default) : DEFAULT_CFG.safety_stock_default,
      groups: {},
    };
    if (c.safety_stock_default < 0) throw new Error("Safety stock mặc định phải >= 0");
    if ([c.k1, c.k2].some((x) => isNaN(x))) throw new Error("k1/k2 phải là số");
    if ([c.k1, c.k2].some((x) => x < 0)) throw new Error("Hệ số k phải >= 0");
    if (isNaN(c.so_thang_dat_default) || c.so_thang_dat_default < 1) throw new Error("Số tháng đặt mặc định phải >= 1");
    // Leadtime mặc định (số tháng để hàng về) — offset cửa sổ TB KH. Tuỳ chọn; nếu không nhập
    // sẽ fallback về số tháng đặt khi tính (xem normalizeCfg). Màn cấu hình theo nhóm bổ sung sau.
    if (config.leadtime_thang_default !== undefined && config.leadtime_thang_default !== null && config.leadtime_thang_default !== "") {
      const lt = Number(config.leadtime_thang_default);
      if (isNaN(lt) || lt < 0) throw new Error("Leadtime mặc định phải >= 0");
      c.leadtime_thang_default = lt;
    }
    // Override theo nhóm sản phẩm — chỉ lưu các ô được nhập; validate số & dấu.
    const gin = (config.groups && typeof config.groups === "object") ? config.groups : {};
    for (const [g, raw] of Object.entries(gin) as [string, any][]) {
      if (!g || !raw || typeof raw !== "object") continue;
      const e: any = {};
      for (const k of ["k1", "k2"]) {
        if (raw[k] === undefined || raw[k] === null || raw[k] === "") continue;
        const n = Number(raw[k]);
        if (isNaN(n) || n < 0) throw new Error(`Hệ số ${k} của nhóm "${g}" không hợp lệ`);
        e[k] = n;
      }
      if (raw.so_thang_dat !== undefined && raw.so_thang_dat !== null && raw.so_thang_dat !== "") {
        const n = Number(raw.so_thang_dat);
        if (isNaN(n) || n < 1) throw new Error(`Số tháng đặt của nhóm "${g}" phải >= 1`);
        e.so_thang_dat = n;
      }
      if (raw.leadtime_thang !== undefined && raw.leadtime_thang !== null && raw.leadtime_thang !== "") {
        const n = Number(raw.leadtime_thang);
        if (isNaN(n) || n < 0) throw new Error(`Leadtime của nhóm "${g}" phải >= 0`);
        e.leadtime_thang = n;
      }
      // Safety stock (số tháng tồn an toàn) của nhóm — trống = dùng safety_stock_default.
      if (raw.safety_stock !== undefined && raw.safety_stock !== null && raw.safety_stock !== "") {
        const n = Number(raw.safety_stock);
        if (isNaN(n) || n < 0) throw new Error(`Safety stock của nhóm "${g}" phải >= 0`);
        e.safety_stock = n;
      }
      if (Object.keys(e).length) c.groups[g] = e;
    }
    const { error } = await supa.schema("app_order").from("app_config").upsert({ key: "goi_y", value: c });
    if (error) throw new Error("Lưu cấu hình: " + error.message);
    // Ghi log phiên bản cấu hình — áp dụng từ thời điểm này đến khi có bản mới thay thế.
    // Nhờ vậy khi xem lại 1 đợt đặt hàng cũ, Gợi ý dùng đúng công thức tại thời điểm đợt đó.
    // Best-effort: nếu bảng log chưa được tạo (chưa chạy 05_config_log.sql) thì vẫn lưu được cấu hình.
    try {
      await supa.schema("app_order").from("order_config_log").insert({ cfg_key: "goi_y", value: c, created_by: u.username });
    } catch (_) { /* ignore — log là phụ, không chặn lưu cấu hình */ }
    await audit(supa, u.username, "SAVE_CONFIG", "", JSON.stringify(c));
    try { await supa.rpc("refresh_usage_indicators"); } catch (_) { /* cache refresh là phụ */ }
    return c;
  },

  // Lịch sử các phiên bản cấu hình công thức (mới nhất trước).
  async listConfigLog(supa, u, [limit]) {
    if (u.role !== "ADMIN") throw new Error("Chỉ Admin được xem lịch sử cấu hình");
    const data = lay(await supa
      .schema("app_order").from("order_config_log")
      .select("id, value, created_at, created_by")
      .eq("cfg_key", "goi_y")
      .order("created_at", { ascending: false })
      .limit(Math.min(Number(limit) || 50, 200)), "lịch sử cấu hình");
    return (data || []).map((r: any) => ({
      id: String(r.id),
      created_at: r.created_at ? new Date(r.created_at).toISOString() : "",
      created_by: r.created_by || "",
      value: normalizeCfg(r.value),
    }));
  },

  // Quản lý email nhận thông báo (Admin) — nguồn shared.users.email.
  async listUserEmails(supa, u) {
    if (u.role !== "ADMIN") throw new Error("Chỉ Admin xem/sửa email thông báo");
    // Liệt kê cột, không dùng select("*"): bảng này có cột hash mật khẩu.
    const { data, error } = await supa.schema("shared").from("users")
      .select("username, ho_va_ten, role, mien, scope, email, active");
    if (error) throw new Error("Đọc users: " + error.message);
    return (data || []).filter((r: any) => r.active !== false).map((r: any) => ({
      username: r.username,
      ho_ten: r.ho_va_ten || r.username,
      role: ROLE_MAP[String(r.role || "").toLowerCase()] || String(r.role || ""),
      mien: r.mien || "",
      scope: r.scope || "",
      email: r.email || "",
    })).sort((a: any, b: any) => a.role.localeCompare(b.role) || a.username.localeCompare(b.username));
  },

  async saveUserEmails(supa, u, [list]) {
    if (u.role !== "ADMIN") throw new Error("Chỉ Admin sửa email thông báo");
    const rows = Array.isArray(list) ? list : [];
    let updated = 0;
    for (const r of rows) {
      if (!r || !r.username) continue;
      // Cho nhiều email ngăn bằng , hoặc ; -> validate từng cái, lưu chuẩn hoá "a@x, b@y".
      const parts = String(r.email || "").split(/[,;]/).map((s) => s.trim()).filter(Boolean);
      const re = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
      for (const p of parts) if (!re.test(p)) throw new Error("Email không hợp lệ: " + p);
      const email = parts.join(", ");
      const { error } = await supa.schema("shared").from("users")
        .update({ email: email || null }).eq("username", r.username);
      if (error) throw new Error("Lưu email " + r.username + ": " + error.message);
      updated++;
    }
    await audit(supa, u.username, "SAVE_USER_EMAILS", "", updated + " user");
    return { ok: true, updated };
  },

  async listCatalog(supa, u) {
    if (u.role !== "ADMIN" && u.role !== "MANAGER" && u.role !== "PM") throw new Error("Chỉ Admin/Manager/PM được xem cấu hình danh mục");
    const cols = "ma_bravo, ma_ncc, ten_vat_tu, nhom_san_pham, phan_loai, phan_loai_1, phan_loai_2, san_pham, don_gia_thau_moi, muc_do_sd, dat_hang";
    // PostgREST giới hạn mỗi request tối đa = Max rows (mặc định 1000) → phải phân trang
    // để lấy đủ toàn bộ dm_vat_tu (>2300 dòng). Order 2 cấp cho phân trang ổn định.
    const PAGE = 1000;
    const all: any[] = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supa
        .schema("shared").from("dm_vat_tu")
        .select(cols)
        .order("nhom_san_pham", { ascending: true })
        .order("ma_bravo", { ascending: true })
        .range(from, from + PAGE - 1);
      if (error) throw new Error(error.message);
      const batch = data || [];
      all.push(...batch);
      if (batch.length < PAGE) break;
    }
    const buMap = await buLookup(supa);
    const mapped = all.map((v: any) => {
      const bu = buMap.get(normGroup(v.nhom_san_pham || ""));
      return {
        ma_bravo: v.ma_bravo,
        code_ncc: v.ma_ncc || "",
        ten_hang: v.ten_vat_tu || "",
        san_pham: v.san_pham || "",
        phan_loai: String(v.phan_loai || "").normalize("NFC").trim(),
        loai_hang: loaiHangOf(v.phan_loai),
        phan_loai_1: v.phan_loai_1 || "",
        phan_loai_2: v.phan_loai_2 || "",
        nhom_san_pham: v.nhom_san_pham || "",
        bu: bu?.label || "",
        bu_code: bu?.code || "",
        gia: num(v.don_gia_thau_moi),
        muc_do_sd: v.muc_do_sd || "",
        dat_hang: v.dat_hang === true,
      };
    });
    // Gộp trùng cặp (code_ncc, ma_bravo)
    const seen = new Set<string>();
    let out = mapped.filter(p => {
      const k = p.code_ncc + "|" + p.ma_bravo;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    out.sort((a, b) => (a.code_ncc || "").localeCompare(b.code_ncc || "", "vi") || (a.ma_bravo || "").localeCompare(b.ma_bravo || "", "vi"));
    // PM chỉ thấy vật tư thuộc nhóm sản phẩm mình phụ trách (scope).
    if (u.role === "PM") {
      const grants = await getGrants(supa, u);
      const scope = grants.scope ? parseScope(grants.scope) : null;
      out = scope ? out.filter((r) => scope.has(normGroup(r.nhom_san_pham))) : [];
    }
    return out;
  },

  async saveCatalog(supa, u, [changes]) {
    if (u.role !== "ADMIN" && u.role !== "MANAGER" && u.role !== "PM") throw new Error("Chỉ Admin/Manager/PM được cấu hình danh mục");
    let list = Array.isArray(changes) ? changes : [];
    if (!list.length) return { ok: true, updated: 0 };

    // PM chỉ được thao tác với vật tư thuộc nhóm sản phẩm mình phụ trách.
    if (u.role === "PM") {
      const grants = await getGrants(supa, u);
      const scope = grants.scope ? parseScope(grants.scope) : null;
      if (!scope) throw new Error("Tài khoản PM chưa được gán nhóm sản phẩm (scope)");
      const mas = list.map((c: any) => c && c.ma_bravo).filter(Boolean);
      const grpOf: Record<string, string> = {};
      for (let i = 0; i < mas.length; i += 200) {
        const data = lay(await supa.schema("shared").from("dm_vat_tu")
          .select("ma_bravo, nhom_san_pham").in("ma_bravo", mas.slice(i, i + 200)), "nhóm sản phẩm");
        (data || []).forEach((v: any) => { grpOf[v.ma_bravo] = normGroup(v.nhom_san_pham); });
      }
      list = list.filter((c: any) => c && scope.has(grpOf[c.ma_bravo] || ""));
      if (!list.length) throw new Error("Không có vật tư nào thuộc nhóm của bạn để lưu");
    }

    // Gom các thay đổi có cùng patch để UPDATE hàng loạt (1 query cho mỗi nhóm patch),
    // thay vì update từng dòng — tránh timeout khi chọn hàng trăm vật tư.
    // muc_do_sd chỉ có ~4 giá trị + dat_hang true/false => tối đa vài nhóm.
    const groups = new Map<string, { patch: any; mas: string[] }>();
    for (const c of list) {
      if (!c || !c.ma_bravo) continue;
      const patch: any = {};
      if (typeof c.dat_hang === "boolean") patch.dat_hang = c.dat_hang;
      if (c.muc_do_sd !== undefined) patch.muc_do_sd = c.muc_do_sd || null;
      // Safety stock không còn cấu hình theo vật tư: chuyển sang cấu hình theo nhóm sản phẩm (app_config.goi_y).
      if (Object.keys(patch).length === 0) continue;
      const key = JSON.stringify(patch);
      const g = groups.get(key) || { patch, mas: [] };
      g.mas.push(c.ma_bravo);
      groups.set(key, g);
    }

    let updated = 0;
    const CHUNK = 200; // giới hạn độ dài danh sách .in() (tránh URL quá dài)
    for (const { patch, mas } of groups.values()) {
      for (let i = 0; i < mas.length; i += CHUNK) {
        const slice = mas.slice(i, i + CHUNK);
        const { error } = await supa.schema("shared").from("dm_vat_tu").update(patch).in("ma_bravo", slice);
        if (error) throw new Error("Lưu danh mục: " + error.message);
        updated += slice.length;
      }
    }
    await audit(supa, u.username, "CONFIG_CATALOG", "", updated + " vật tư");
    return { ok: true, updated };
  },

  async listSessions(supa, u, [filter]) {
    filter = filter || {};
    let q = supa.schema("app_order").from("order_sessions").select("*");
    if (u.role === "AM") q = q.in("mien", amMiens(u));
    if (filter.mien && filter.mien !== "ALL" && (u.role !== "AM" || amCovers(u, filter.mien))) q = q.eq("mien", filter.mien);
    // Manager thấy SUBMITTED (CTTM skip PM) + PM_APPROVED + APPROVED + COMPLETED.
    if (u.role === "MANAGER") q = q.in("trang_thai", ["SUBMITTED", "PM_APPROVED", "APPROVED", "COMPLETED"]);
    // Mua hàng: đợt đang duyệt (theo dõi) + đã duyệt (chờ nhập PO) + hoàn thành.
    if (u.role === "PURCHASING") q = q.in("trang_thai", ["SUBMITTED", "PM_APPROVED", "APPROVED", "COMPLETED", "CLOSED"]);
    if (filter.status && filter.status !== "ALL") q = q.eq("trang_thai", filter.status);
    let list = lay(await q, "danh sách đợt") || [];
    // BU filter theo bu_code (order_sessions.bu lưu mã; dữ liệu cũ tên dài vẫn quy về mã qua alias).
    const dict = await loadBuDict(supa);
    const buFilter = toBuCode(dict, (u.role === "AM" && u.bu) ? u.bu : filter.bu);
    if (buFilter && buFilter !== "all") {
      list = list.filter((s: any) => toBuCode(dict, s.bu) === buFilter);
    }
    // Lọc nhóm sản phẩm: áp cho MỌI role có users.nhom_san_pham hoặc PM có scope.
    const grants = await getGrants(supa, u);
    // Gộp scope (PM) + nhom_san_pham (mọi role) thành 1 set lọc.
    const nspRaw = [grants.nhom_san_pham, u.role === "PM" ? grants.scope : ""].filter(Boolean).join(";");
    if (nspRaw) {
      const nspSet = parseScope(nspRaw);
      list = list.filter((s: any) => {
        if (!s.nhom_san_pham) return true;
        const sessGroups = parseScope(s.nhom_san_pham);
        for (const g of sessGroups) { if (nspSet.has(g)) return true; }
        return false;
      });
    }

    // Thống kê SKU/SL theo đợt: group ngay trong DB (RPC session_stats) thay vì
    // kéo toàn bộ order_items về JS — tránh PostgREST cắt 1000 dòng khi tổng
    // items toàn hệ thống vượt 1000 (bug cũ khiến thống kê sai), và nhanh hơn
    // hẳn khi càng nhiều đợt (listSessions gọi rất thường xuyên).
    const statRows = await rpcAll(supa, "session_stats", {}, ["session_id"]);

    // Ngày đặt hàng = ngày điền PO đầu tiên của đợt (min tao_luc trong order_session_po).
    const poDate: Record<string, string> = {};
    const poIds = list.map((s: any) => String(s.session_id));
    for (let i = 0; i < poIds.length; i += 200) {
      const { data: poRows, error: poErr } = await supa.schema("app_order").from("order_session_po")
        .select("session_id, tao_luc").in("session_id", poIds.slice(i, i + 200));
      if (poErr) throw new Error(poErr.message);
      for (const r of poRows || []) {
        const k = String(r.session_id);
        if (r.tao_luc && (!poDate[k] || r.tao_luc < poDate[k])) poDate[k] = r.tao_luc;
      }
    }
    // Họ tên người tạo đợt (order_sessions.tao_boi lưu username).
    // Lỗi đọc -> giữ username, không chặn danh sách.
    const creatorName: Record<string, string> = {};
    const creators = [...new Set(list.map((s: any) => String(s.tao_boi || "")).filter(Boolean))];
    for (let i = 0; i < creators.length; i += 200) {
      const { data: urows, error: uErr } = await supa.schema("shared").from("users")
        .select("username, ho_va_ten").in("username", creators.slice(i, i + 200));
      if (uErr) { console.warn("[listSessions] users:", uErr.message); break; }
      for (const r of urows || []) {
        const name = r.ho_va_ten;
        if (name) creatorName[String(r.username)] = String(name);
      }
    }
    const stat: Record<string, any> = {};
    statRows.forEach((r) => {
      stat[String(r.session_id)] = {
        sku: num(r.sku), sl_dat: num(r.sl_dat), sl_duyet: num(r.sl_duyet),
        sl_dat_hang: num(r.sl_dat_hang), approved_sku: num(r.approved_sku), ordered_sku: num(r.ordered_sku),
      };
    });

    const out = list.map((s) => ({
      session_id: String(s.session_id),
      ten_dot: String(s.ten_dot || ""),
      mien: String(s.mien || ""),
      bu: String(s.bu || ""),
      bu_label: s.bu ? buLabel(dict, toBuCode(dict, s.bu)) : "",
      ngay_mo: s.ngay_mo ? new Date(s.ngay_mo).toISOString() : "",
      ngay_dong: s.ngay_dong ? new Date(s.ngay_dong).toISOString() : "",
      trang_thai: String(s.trang_thai || ""),
      tao_boi: String(s.tao_boi || ""),
      tao_boi_ten: creatorName[String(s.tao_boi || "")] || String(s.tao_boi || ""),
      nhom_san_pham: s.nhom_san_pham || "",
      csh_dklh: s.csh_dklh || "",
      loai_hang: s.loai_hang || "",
      ly_do_tu_choi: s.ly_do_tu_choi || "",
      nguoi_tu_choi: s.nguoi_tu_choi || "",
      tu_choi_o_buoc: s.tu_choi_o_buoc || "",
      ngay_yeu_cau: s.ngay_yeu_cau ? new Date(s.ngay_yeu_cau).toISOString() : "",
      ngay_pm_duyet: s.ngay_pm_duyet ? new Date(s.ngay_pm_duyet).toISOString() : "",
      ngay_manager_duyet: s.ngay_manager_duyet ? new Date(s.ngay_manager_duyet).toISOString() : "",
      ngay_dat_hang: poDate[String(s.session_id)] ? new Date(poDate[String(s.session_id)]).toISOString() : "",
      de_nghi_mua_hang: s.de_nghi_mua_hang || "",
      po: s.po || "",
      nguoi_mua_hang: s.nguoi_mua_hang || "",
      ngay_mua_hang: s.ngay_mua_hang ? new Date(s.ngay_mua_hang).toISOString() : "",
      stats: stat[s.session_id] || { sku: 0, sl_dat: 0, sl_duyet: 0, sl_dat_hang: 0, approved_sku: 0, ordered_sku: 0 },
    }));
    out.sort((a, b) => +new Date(b.ngay_mo) - +new Date(a.ngay_mo));
    return out;
  },

  async loadOrderScreen(supa, u, [sessionId, mien, loaiHangLoc]) {
    // Phase 1: fetch session-independent data in parallel
    // (san_pham cho %SD nay lay trong usage_agg -> khong con loadSanPhamMap)
    const [sessionRaw, products0, grants, boDisplay, boDong] = await Promise.all([
      sessionId
        ? supa.schema("app_order").from("order_sessions").select("*").eq("session_id", sessionId).maybeSingle().then(r => lay(r, "đợt") || null)
        : Promise.resolve(null),
      fetchProducts(supa),
      getGrants(supa, u),
      // Bộ vật tư chỉ để nhóm hiển thị — lỗi đọc thì màn vẫn chạy (frontend lùi về xem ABC).
      loadBoDisplayMap(supa).catch((e) => { console.warn("[loadBoDisplayMap]", e); return null; }),
      loadBoDongMap(supa).catch((e) => { console.warn("[loadBoDongMap]", e); return null; }),
    ]);

    let session: any = sessionRaw;
    // Đợt ngoài phạm vi: coi như không chọn đợt, màn lùi về bảng thông tin.
    if (session && await outOfScopeReason(supa, u, session, grants)) session = null;

    // Cấu hình công thức: nếu đang xem 1 đợt -> dùng cấu hình CÓ HIỆU LỰC tại thời điểm mở đợt
    // (theo log), để xem lại đợt cũ đúng công thức. Bảng thông tin (không đợt) -> cấu hình hiện hành.
    const cfg = session ? await getConfigAt(supa, session.ngay_mo) : await getKConfig(supa);

    const visFilter = makeVisibleFilter(u.role, grants);
    let products = visFilter ? products0.filter(visFilter) : products0;
    // Multi-BU: không fallback hiện toàn bộ khi BU không khớp — user chỉ thấy sản phẩm đúng BU.
    if (false) {
    }
    // Đợt gắn 1 hoặc NHIỀU nhóm sản phẩm -> chỉ hiển thị danh mục thuộc các nhóm đó
    // (áp sau lọc theo vai trò). parseScope tách "A;B" và chuẩn hoá chữ thường.
    if (session && session.nhom_san_pham) {
      const set = parseScope(session.nhom_san_pham);
      if (set.size) products = products.filter((p: any) => set.has(normGroup(p.nhom_san_pham)));
    }
    // Loại hàng: xem đợt -> theo đợt; bảng thông tin -> theo bộ lọc Phân loại trên thanh tab
    // (client cũ không gửi -> không lọc). Đợt cũ lọc sau khi đọc dòng đặt (xem inSessionLoai).
    const locLoai: string | null = session ? session.loai_hang : (loaiHangLoc ? parseLoaiHang(loaiHangLoc) : null);
    if (locLoai) products = products.filter((p: any) => p.loai_hang === locLoai);

    const effMien: string = session ? session.mien : (mien || "");
    const ngayMo: string | null = session ? session.ngay_mo : null;
    const loaiHang = locLoai;

    // Phase 2: stock + cached indicators + items — parallel
    const itemMap: Record<string, any> = {};
    let stockMap: any = {}, indicatorMap: any = {}, stockAsof = "";
    let cshMap: CshMap | null = null;
    // PM xem 1 đợt: kèm tồn kho + chỉ số của MIỀN CÒN LẠI để so 2 miền (màn duyệt tách cột Bắc/Nam).
    // Miền còn lại chỉ để tham khảo: tồn đầy đủ (không khoá theo CSH của đợt).
    const otherMien = (u.role === "PM" && session && (effMien === "MB" || effMien === "MN"))
      ? (effMien === "MB" ? "MN" : "MB") : null;
    let otherStock: any = null, otherInd: any = null;

    if (effMien === "MB" || effMien === "MN") {
      const needCsh = loaiUsesCsh(loaiHang) && CSH_MIENS.has(effMien) && products.some((p: any) => usesCsh(effMien, p.nhom_san_pham));
      const [sm, ind, sa, its, cm, os, oi] = await Promise.all([
        stockMapFor(supa, effMien, ngayMo, loaiHang),
        loadCachedIndicators(supa, effMien),
        resolveStockCycledate(supa, effMien, ngayMo),
        session ? docDongDot(supa, session.session_id) : Promise.resolve([]),
        needCsh ? cshStockMapFor(supa, effMien, ngayMo) : Promise.resolve(null),
        otherMien ? stockMapFor(supa, otherMien, ngayMo, loaiHang) : Promise.resolve(null),
        otherMien ? loadCachedIndicators(supa, otherMien) : Promise.resolve(null),
      ]);
      stockMap = sm; indicatorMap = ind; stockAsof = sa; cshMap = cm;
      otherStock = os; otherInd = oi;
      // Đợt gắn CSH: khoá màn hình vào CSH đó (tồn = tồn của CSH, mã chưa có lô của CSH -> 0).
      if (cm && session && session.csh_dklh) {
        stockMap = applySessionCsh(products, stockMap, cm, effMien, session.csh_dklh);
        cshMap = null;   // không trả r.csh -> ẩn filter CSH trên màn (đợt đã cố định CSH)
      }
      (its as any[]).forEach((r) => { itemMap[maKey(r.ma_bravo)] = r; });
    } else if (effMien === "ALL") {
      const [sm, ind, sa, its] = await Promise.all([
        stockMapFor(supa, "ALL", null, loaiHang),
        loadCachedIndicators(supa, "ALL"),
        latestCycledate(supa),
        session ? docDongDot(supa, session.session_id) : Promise.resolve([]),
      ]);
      stockMap = sm; indicatorMap = ind; stockAsof = sa;
      (its as any[]).forEach((r) => { itemMap[maKey(r.ma_bravo)] = r; });
    }

    if (session && !session.loai_hang) products = products.filter((p: any) => inSessionLoai(session, p, (k) => !!itemMap[k]));

    // 5. build rows

    // 5a. Gợi ý tính ở mức SẢN PHẨM (công thức hệ số k), sau đó phân bổ cho từng mã bravo theo %SD.
    //     Gom theo san_pham: Σ tb_th, Σ tong_ton; tb_kh là số của sản phẩm (chung).
    //     tongTonOf(p) = tổng tồn dùng để trừ (mặc định: tổng tồn của mã; filter chủ sở hữu: tồn của CSH đó).
    //     indMap = chỉ số tiêu thụ dùng để tính (mặc định miền đợt; màn PM tính thêm cho miền còn lại).
    const spGoiYFor = (list: any[], tongTonOf: (p: any) => number, indMap: any = indicatorMap) => {
      const spGy: Record<string, { th: number; ton: number; kh: number; sothang: number; grp: string }> = {};
      for (const p of list) {
        const spk = normKey(p.san_pham);
        if (!spk) continue;
        const ind = indMap[maKey(p.ma_bravo)] || {};
        const gcfg = cfgForGroup(cfg, p.nhom_san_pham);
        const a = spGy[spk] || (spGy[spk] = { th: 0, ton: 0, kh: 0, sothang: 0, grp: p.nhom_san_pham });
        a.th += num(ind.tb_th);
        a.ton += tongTonOf(p);
        a.kh = num(ind.tb_kh_3_thang);
        a.sothang = Math.max(a.sothang, Number(p.so_thang_dat || gcfg.so_thang_dat_default));
      }
      const out: Record<string, number> = {};
      for (const spk of Object.keys(spGy)) {
        const a = spGy[spk];
        const gc = cfgForGroup(cfg, a.grp);
        out[spk] = buildGoiY(gc, a.th, a.kh, gc.safety_stock, a.sothang, a.ton);
      }
      return out;
    };
    const spGoiY = spGoiYFor(products, (p) => num((stockMap[maKey(p.ma_bravo)] || {}).tong_ton));
    // Gợi ý của miền còn lại (màn PM): cùng công thức, tồn + chỉ số của miền đó.
    const spGoiYOther = otherStock && otherInd
      ? spGoiYFor(products, (p) => num((otherStock[maKey(p.ma_bravo)] || {}).tong_ton), otherInd)
      : null;

    // 5b. Filter "Chủ sở hữu ĐKLH": với mỗi CSH, Tồn kho (DA) / Vét thầu (GU) chỉ cộng lô của CSH đó;
    //     Hàng ký gửi / đi đường không có CSH -> giữ nguyên. Gợi ý tính lại ở mức sản phẩm với
    //     tổng tồn theo CSH (nhu cầu giữ nguyên). Mã không có lô nào -> thuộc "" (Không có thông tin).
    const cshProducts = cshMap ? products.filter((p: any) => usesCsh(effMien, p.nhom_san_pham)) : [];
    const cshBuckets = (p: any) => cshBucketsOf(cshMap, p.ma_bravo);
    const cshTongTon = (p: any, c: string) => cshTongTonOf(stockMap, cshMap, p.ma_bravo, c);
    const cshKeys = new Set<string>();
    cshProducts.forEach((p: any) => Object.keys(cshBuckets(p)).forEach((c) => cshKeys.add(c)));
    const spGoiYByCsh: Record<string, Record<string, number>> = {};
    for (const c of cshKeys) spGoiYByCsh[c] = spGoiYFor(cshProducts, (p) => cshTongTon(p, c));

    const rows = products.map((p) => {
      const s = stockMap[maKey(p.ma_bravo)] || {};
      const ind = indicatorMap[maKey(p.ma_bravo)] || {};
      const i = itemMap[maKey(p.ma_bravo)] || {};
      const tb_th = num(ind.tb_th);
      const tb_kh_3_thang = Math.round(num(ind.tb_kh_3_thang));
      const gcfgRow = cfgForGroup(cfg, p.nhom_san_pham);
      const so_thang_dat = Number(p.so_thang_dat || gcfgRow.so_thang_dat_default);
      const leadtime_thang = Number(gcfgRow.leadtime_thang_default);
      const tong_ton = num(s.tong_ton);
      const ty_le_sd_pct = num(ind.ty_le_sd_pct);
      const goi_y_dat = Math.max(0, Math.round((spGoiY[normKey(p.san_pham)] || 0) * ty_le_sd_pct / 100));
      let csh: Record<string, any> | null = null;
      if (cshMap && usesCsh(effMien, p.nhom_san_pham)) {
        csh = {};
        for (const [c, x] of Object.entries(cshBuckets(p))) {
          csh[c] = {
            ton_kho: x.ton_kho, hang_vet_thau: x.hang_vet_thau, tong_ton: cshTongTon(p, c),
            goi_y_dat: Math.max(0, Math.round((spGoiYByCsh[c][normKey(p.san_pham)] || 0) * ty_le_sd_pct / 100)),
          };
        }
      }
      let other: Record<string, number> | null = null;
      if (otherStock && otherInd) {
        const os = otherStock[maKey(p.ma_bravo)] || {};
        const oi = otherInd[maKey(p.ma_bravo)] || {};
        other = {
          ton_kho: num(os.ton_kho), hang_ktv_bv: num(os.hang_ktv_bv),
          kho_ccdc: num(os.kho_ccdc), kg_ccdc: num(os.kg_ccdc),
          hang_vet_thau: num(os.hang_vet_thau), hang_di_duong: num(os.hang_di_duong), tong_ton: num(os.tong_ton),
          ty_le_sd_pct: num(oi.ty_le_sd_pct), tb_th: num(oi.tb_th),
          tb_kh_3_thang: Math.round(num(oi.tb_kh_3_thang)),
          goi_y_dat: Math.max(0, Math.round(((spGoiYOther || {})[normKey(p.san_pham)] || 0) * num(oi.ty_le_sd_pct) / 100)),
        };
      }
      return {
        csh, other,
        ma_bravo: p.ma_bravo, code_ncc: p.code_ncc, ten_hang: p.ten_hang_hoa,
        nhom_hang: p.nhom_hang, phan_loai: p.phan_loai, nhom_san_pham: p.nhom_san_pham, bu: p.bu || "", bu_code: p.bu_code || "",
        thanh_phan: p.thanh_phan || "",
        muc_do_sd: p.muc_do_sd,
        safety_stock: gcfgRow.safety_stock,
        don_vi: p.don_vi || "", gia: num(p.gia), leadtime_ngay: num(p.leadtime_ngay),
        leadtime_thang,
        tb_kh_3_thang, so_thang_dat,
        ton_kho: num(s.ton_kho), hang_ktv_bv: num(s.hang_ktv_bv),
        kho_ccdc: num(s.kho_ccdc), kg_ccdc: num(s.kg_ccdc),
        hang_vet_thau: num(s.hang_vet_thau), hang_di_duong: num(s.hang_di_duong),
        tong_ton,
        sl_th_fy24: num(ind.sl_th_fy24), sl_th_fy25: num(ind.sl_th_fy25), sl_th_fy26_ytd: num(ind.sl_th_fy26_ytd),
        tb_th,
        ty_le_sd_pct,
        goi_y_dat,
        sl_dat: i.sl_dat == null ? null : num(i.sl_dat),
        sl_duyet: i.sl_duyet == null ? null : num(i.sl_duyet),
        sl_dat_hang: i.sl_dat_hang == null ? null : num(i.sl_dat_hang),
        ghi_chu_dat: i.ghi_chu_dat || "", ghi_chu_duyet: i.ghi_chu_duyet || "",
        ghi_chu_dat_hang: i.ghi_chu_dat_hang || "", item_id: i.item_id || "",
      };
    });

    let sessionOut: any = null;
    const sessDict = session?.bu ? await loadBuDict(supa) : null;
    if (session) {
      sessionOut = {
        session_id: session.session_id, ten_dot: session.ten_dot, mien: session.mien,
        bu: session.bu || "",
        bu_label: session.bu ? buLabel(sessDict!, toBuCode(sessDict!, session.bu)) : "",
        ngay_mo: session.ngay_mo ? new Date(session.ngay_mo).toISOString() : "",
        ngay_dong: session.ngay_dong ? new Date(session.ngay_dong).toISOString() : "",
        trang_thai: session.trang_thai, tao_boi: session.tao_boi,
        nhom_san_pham: session.nhom_san_pham || "",
        csh_dklh: session.csh_dklh || "",
        loai_hang: session.loai_hang || "",
        ly_do_tu_choi: session.ly_do_tu_choi || "",
        nguoi_tu_choi: session.nguoi_tu_choi || "",
        tu_choi_o_buoc: session.tu_choi_o_buoc || "",
        de_nghi_mua_hang: session.de_nghi_mua_hang || "",
        po: session.po || "",
      };
    }
    const skipPm = session ? await isSkipPmSession(supa, session) : false;
    const ec = session ? editContextForSession(u, session, skipPm) : { action: null, editFields: [] };

    // Rows đã được lọc theo quyền (AM: BU, PM: nhóm SP) nên đều thuộc phạm vi user.
    rows.forEach((r: any) => { r.editable = true; });

    // Bộ vật tư theo sản phẩm (key = normKey(phan_loai)), chỉ gồm sản phẩm đang hiển thị.
    // Dòng sản phẩm theo bộ (key = normKey(bo_vat_tu)), chỉ gồm bộ có trong bo_map.
    let bo_map: Record<string, BoInfo> | null = null;
    let bo_dong: Record<string, string> | null = null;
    if (boDisplay) {
      bo_map = {};
      bo_dong = {};
      for (const r of rows) {
        const k = normKey(r.phan_loai);
        if (!k || !boDisplay[k] || bo_map[k]) continue;
        bo_map[k] = boDisplay[k];
        for (const b of boDisplay[k].bos) {
          const bk = normKey(b);
          if (boDong && boDong[bk]) bo_dong[bk] = boDong[bk];
        }
      }
    }

    return {
      user: { username: u.username, ho_ten: u.ho_ten, role: u.role, mien: u.mien, scope: u.scope || "" },
      session: sessionOut, rows, bo_map, bo_dong, other_mien: otherMien, action: ec.action || null, editFields: ec.editFields || [], readOnly: !ec.action,
      isCatalogOnly: !session, isAllView: mien === "ALL" && !session,
      stock_asof: (stockAsof || await latestCycledate(supa)).slice(0, 10),
    };
  },

  async createSession(supa, u, [_clientName, mien, _ngayDong, nhomSanPham, bu, cshDklh, loaiHang]) {
    return await createSessionRow(supa, u, mien, nhomSanPham, bu, cshDklh, loaiHang, null);
  },

  async createSessionBoth(supa, u, [_clientName, _ngayDong, nhomSanPham, bu, cshDklh, loaiHang]) {
    if (u.role !== "ADMIN" && u.role !== "MANAGER" && u.role !== "PM") throw new Error("Chỉ Admin/Manager/PM được tạo đợt cho cả 2 miền");
    // 2 miền: tên chỉ khác phần miền, chung số "Đợt n". CSH vào tên khi ít nhất 1 miền bắt buộc CSH.
    const dict = await loadBuDict(supa);
    let sessionBu = toBuCode(dict, bu || u.bu);
    if (sessionBu === "all") sessionBu = "";
    const grp = normalizeGroups(nhomSanPham);
    const loai = parseLoaiHang(loaiHang);
    const needCsh = (await sessionNeedsCsh(supa, "MN", grp, sessionBu, loai)) || (await sessionNeedsCsh(supa, "MB", grp, sessionBu, loai));
    const names = await buildSessionNames(supa, ["MN", "MB"], sessionBu, grp, needCsh ? String(cshDklh || "").trim() : "", loai);
    // Tạo MN trước: MN có thể bị từ chối vì thiếu CSH -> không để lại đợt MB lẻ.
    const mn = await createSessionRow(supa, u, "MN", nhomSanPham, bu, cshDklh, loaiHang, names.MN);
    const mb = await createSessionRow(supa, u, "MB", nhomSanPham, bu, cshDklh, loaiHang, names.MB);
    return { mb, mn };
  },

  async amConfirm(supa, u, [sessionId, items]) {
    if (!canActAs(u, "AM")) throw new Error("Không có quyền xác nhận (AM)");
    const s = lay(await supa.schema("app_order").from("order_sessions").select("mien, trang_thai").eq("session_id", sessionId).maybeSingle(), "đợt");
    if (!s) throw new Error("Không tìm thấy đợt");
    if (u.role === "AM" && !amCovers(u, s.mien)) throw new Error("Bạn không phụ trách miền " + s.mien);
    // AM được sửa SL yêu cầu tới KHI PM DUYỆT: DRAFT -> xác nhận (đẩy lên SUBMITTED);
    // SUBMITTED (PM chưa duyệt) -> chỉ cập nhật SL yêu cầu, GIỮ NGUYÊN trạng thái.
    if (s.trang_thai === "DRAFT")
      return await saveAndAdvance(supa, u, sessionId, items, ["sl_dat", "ghi_chu_dat"], ["DRAFT"], "SUBMITTED", "AM_CONFIRM");
    if (s.trang_thai === "SUBMITTED")
      return await saveAndAdvance(supa, u, sessionId, items, ["sl_dat", "ghi_chu_dat"], ["SUBMITTED"], null, "AM_UPDATE");
    throw new Error("Đợt đang ở trạng thái " + s.trang_thai + " — AM không sửa được nữa (PM đã duyệt)");
  },
  async pmConfirm(supa, u, [sessionId, items]) {
    if (!canActAs(u, "PM")) throw new Error("Không có quyền xác nhận (PM)");
    const s = lay(await supa.schema("app_order").from("order_sessions").select("trang_thai, nhom_san_pham").eq("session_id", sessionId).maybeSingle(), "đợt");
    if (!s) throw new Error("Không tìm thấy đợt");
    await assertSessionScope(supa, u, s);
    // PM: chỉ nhận SKU thuộc nhóm sản phẩm trong scope (chặn server-side, đọc scope tươi từ DB)
    let filtered = items;
    if (u.role === "PM") {
      const grants = await getGrants(supa, u);
      if (grants.scope) {
        const scopeSet = parseScope(grants.scope);
        const mas = (items || []).map((it: any) => it.ma_bravo);
        const grpOf: Record<string, string> = {};
        // Chia lô: đưa mọi mã vào một .in() thì URL quá dài, và mỗi lượt đọc chỉ trả tối đa 1.000 dòng.
        for (let i = 0; i < mas.length; i += 200) {
          const { data: vt, error } = await supa.schema("shared").from("dm_vat_tu")
            .select("ma_bravo, nhom_san_pham").in("ma_bravo", mas.slice(i, i + 200));
          if (error) throw new Error("Đọc nhóm sản phẩm: " + error.message);
          (vt || []).forEach((v) => { grpOf[v.ma_bravo] = normGroup(v.nhom_san_pham); });
        }
        filtered = (items || []).filter((it: any) => scopeSet.has(grpOf[it.ma_bravo] || ""));
        if (filtered.length === 0) throw new Error("Không có SKU nào thuộc nhóm sản phẩm của bạn để duyệt");
      }
    }
    if (s.trang_thai === "SUBMITTED")
      return await saveAndAdvance(supa, u, sessionId, filtered, ["sl_duyet", "ghi_chu_duyet"], ["SUBMITTED"], "PM_APPROVED", "PM_CONFIRM");
    if (s.trang_thai === "PM_APPROVED")
      return await saveAndAdvance(supa, u, sessionId, filtered, ["sl_duyet", "ghi_chu_duyet"], ["PM_APPROVED"], null, "PM_UPDATE");
    // Đợt đã duyệt (APPROVED, chưa hoàn thành): PM vẫn sửa được SL PM duyệt.
    // Sửa SỐ LƯỢNG -> đợt quay về PM_APPROVED, Manager phải phê duyệt lại; SL đặt hàng của các
    // dòng bị sửa được xoá để Manager thấy lại giá trị điền sẵn = SL PM duyệt mới.
    // Chỉ sửa ghi chú -> giữ nguyên APPROVED.
    if (s.trang_thai === "APPROVED") {
      const cur = await docDongDot(supa, sessionId, "ma_bravo, sl_duyet");
      const oldQty: Record<string, number> = {};
      cur.forEach((r: any) => { oldQty[r.ma_bravo] = num(r.sl_duyet); });
      let qtyChanged = false;
      const work = (filtered || []).map((it: any) => {
        if (it.sl_duyet === undefined || num(it.sl_duyet) === (oldQty[it.ma_bravo] || 0)) return it;
        qtyChanged = true;
        return { ...it, sl_dat_hang: null };
      });
      if (!qtyChanged)
        return await saveAndAdvance(supa, u, sessionId, work, ["sl_duyet", "ghi_chu_duyet"], ["APPROVED"], null, "PM_EDIT_APPROVED");
      return await saveAndAdvance(supa, u, sessionId, work, ["sl_duyet", "ghi_chu_duyet", "sl_dat_hang"], ["APPROVED"], "PM_APPROVED", "PM_EDIT_APPROVED");
    }
    throw new Error("Đợt đang ở trạng thái " + s.trang_thai + " — PM không sửa được nữa");
  },
  async managerApprove(supa, u, [sessionId, items]) {
    if (!canActAs(u, "MANAGER")) throw new Error("Không có quyền phê duyệt (Manager)");
    const s = lay(await supa.schema("app_order").from("order_sessions").select("trang_thai, nhom_san_pham").eq("session_id", sessionId).maybeSingle(), "đợt");
    if (!s) throw new Error("Không tìm thấy đợt");
    await assertSessionScope(supa, u, s);
    // Đợt đã duyệt: Manager sửa SL đặt hàng KHÔNG cần duyệt lại (giữ APPROVED), nhưng nếu SỐ
    // LƯỢNG đổi thì gửi mail lại (Sale Support / Mua hàng / AM / PM) kèm danh sách mã thay đổi.
    if (s.trang_thai === "APPROVED") {
      const before = await docDongDot(supa, sessionId, "ma_bravo, sl_dat_hang");
      const oldQty: Record<string, number> = {};
      before.forEach((r: any) => { oldQty[r.ma_bravo] = num(r.sl_dat_hang); });
      const res = await saveAndAdvance(supa, u, sessionId, items, ["sl_dat_hang", "ghi_chu_dat_hang"], "APPROVED", null, "MANAGER_EDIT_APPROVED");
      try { await notifyQtyUpdate(supa, u, sessionId, oldQty); }
      catch (e) { console.error("notifyQtyUpdate:", e); }
      return res;
    }
    return await saveAndAdvance(supa, u, sessionId, items, ["sl_dat_hang", "ghi_chu_dat_hang"], "PM_APPROVED", "APPROVED", "MANAGER_APPROVE");
  },

  // CTTM: Manager phê duyệt gộp 2 cấp (PM+Manager) từ SUBMITTED → APPROVED.
  // Bước 1: lưu sl_duyet từ client (Manager đã chỉnh trên màn hình).
  // Bước 2: copy sl_duyet → sl_dat_hang rồi đẩy APPROVED.
  async managerApproveCttm(supa, u, [sessionId, items]) {
    if (!canActAs(u, "MANAGER")) throw new Error("Không có quyền phê duyệt (Manager)");
    const session = lay(await supa.schema("app_order").from("order_sessions").select("*").eq("session_id", sessionId).maybeSingle(), "đợt");
    if (!session) throw new Error("Không tìm thấy đợt");
    await assertSessionScope(supa, u, session);
    if (session.trang_thai !== "SUBMITTED") throw new Error("Đợt đang ở trạng thái " + session.trang_thai + " — chỉ phê duyệt gộp khi SUBMITTED");
    if (!await isSkipPmSession(supa, session)) throw new Error("Đợt này không thuộc BU CTTM — không thể phê duyệt gộp");
    // Bước 1: lưu sl_duyet (PM duyệt) — SUBMITTED giữ nguyên
    await saveAndAdvance(supa, u, sessionId, items, ["sl_duyet", "ghi_chu_duyet"], ["SUBMITTED"], null, "PM_CONFIRM_CTTM");
    // Bước 2: copy sl_duyet → sl_dat_hang, đẩy SUBMITTED → APPROVED
    const step2 = (await docDongDot(supa, sessionId)).map((r: any) => ({
      ma_bravo: r.ma_bravo, sl_dat_hang: num(r.sl_duyet), ghi_chu_dat_hang: r.ghi_chu_dat_hang || "",
    }));
    return await saveAndAdvance(supa, u, sessionId, step2, ["sl_dat_hang", "ghi_chu_dat_hang"], ["SUBMITTED"], "APPROVED", "MANAGER_APPROVE");
  },

  // Admin ghi đè: sửa BẤT KỲ cột số lượng nào (sl_dat / sl_duyet / sl_dat_hang) + ghi chú,
  // ở BẤT KỲ trạng thái nào (kể cả APPROVED), KHÔNG ràng buộc scope, KHÔNG đổi trạng thái.
  // Chỉ ghi các dòng client gửi lên (đã lọc "có chỉnh" phía client) để không đụng dòng khác.
  async adminSaveItems(supa, u, [sessionId, items]) {
    if (u.role !== "ADMIN") throw new Error("Chỉ Admin dùng được lưu ghi đè");
    const session = lay(await supa.schema("app_order").from("order_sessions").select("*").eq("session_id", sessionId).maybeSingle(), "đợt");
    if (!session) throw new Error("Không tìm thấy đợt");
    const QTY = ["sl_dat", "sl_duyet", "sl_dat_hang"];
    const NOTES = ["ghi_chu_dat", "ghi_chu_duyet", "ghi_chu_dat_hang"];
    const dong: any[] = [];
    for (const it of (items || [])) {
      if (!it || !it.ma_bravo) continue;
      const patch: any = {};
      for (const f of QTY) if (it[f] !== undefined) patch[f] = num(it[f]);
      for (const f of NOTES) if (it[f] !== undefined) patch[f] = it[f] || "";
      if (Object.keys(patch).length) dong.push({ ma_bravo: it.ma_bravo, gia_tri: patch, tao: true });
    }
    const { created, updated } = await luuDot(supa, u, sessionId, null, dong, {});
    await audit(supa, u.username, "ADMIN_SAVE", sessionId, `+${created} ~${updated} (status ${session.trang_thai})`);
    return { ok: true, created, updated, deleted: 0, newStatus: session.trang_thai };
  },

  // Phê duyệt NHANH từ màn Quản lý (không sửa số lượng): tự sao chép cột bước trước rồi đẩy trạng thái.
  //  SUBMITTED   (PM):      sl_duyet    ← sl_dat   → PM_APPROVED
  //  PM_APPROVED (MANAGER): sl_dat_hang ← sl_duyet → APPROVED
  async approveSession(supa, u, [sessionId]) {
    const s = lay(await supa.schema("app_order").from("order_sessions").select("*").eq("session_id", sessionId).maybeSingle(), "đợt");
    if (!s) throw new Error("Không tìm thấy đợt");
    await assertSessionScope(supa, u, s);
    const its = await docDongDot(supa, sessionId);
    if (s.trang_thai === "SUBMITTED") {
      // CTTM: Manager phê duyệt gộp 2 cấp
      if (canActAs(u, "MANAGER") && await isSkipPmSession(supa, s)) {
        const items1 = its.map((r) => ({ ma_bravo: r.ma_bravo, sl_duyet: num(r.sl_dat), ghi_chu_duyet: r.ghi_chu_duyet || "" }));
        await saveAndAdvance(supa, u, sessionId, items1, ["sl_duyet", "ghi_chu_duyet"], ["SUBMITTED"], null, "PM_CONFIRM_CTTM");
        const items2 = its.map((r) => ({ ma_bravo: r.ma_bravo, sl_dat_hang: num(r.sl_dat), ghi_chu_dat_hang: r.ghi_chu_dat_hang || "" }));
        return await saveAndAdvance(supa, u, sessionId, items2, ["sl_dat_hang", "ghi_chu_dat_hang"], ["SUBMITTED"], "APPROVED", "MANAGER_APPROVE");
      }
      if (!canActAs(u, "PM")) throw new Error("Không có quyền phê duyệt (PM)");
      const items = its.map((r) => ({ ma_bravo: r.ma_bravo, sl_duyet: num(r.sl_dat), ghi_chu_duyet: r.ghi_chu_duyet || "" }));
      return await saveAndAdvance(supa, u, sessionId, items, ["sl_duyet", "ghi_chu_duyet"], "SUBMITTED", "PM_APPROVED", "PM_APPROVE");
    }
    if (s.trang_thai === "PM_APPROVED") {
      if (!canActAs(u, "MANAGER")) throw new Error("Không có quyền phê duyệt (Manager)");
      const items = its.map((r) => ({ ma_bravo: r.ma_bravo, sl_dat_hang: num(r.sl_duyet), ghi_chu_dat_hang: r.ghi_chu_dat_hang || "" }));
      return await saveAndAdvance(supa, u, sessionId, items, ["sl_dat_hang", "ghi_chu_dat_hang"], "PM_APPROVED", "APPROVED", "MANAGER_APPROVE");
    }
    throw new Error("Đợt đang ở trạng thái " + s.trang_thai + " — không thể phê duyệt");
  },

  // Từ chối: trả đợt về DRAFT cho AM sửa lại; bắt buộc có lý do.
  // Chỉ Manager (bước PM_APPROVED) được từ chối. Đã bỏ luồng PM từ chối AM (SUBMITTED).
  async rejectSession(supa, u, [sessionId, reason]) {
    const s = lay(await supa.schema("app_order").from("order_sessions").select("*").eq("session_id", sessionId).maybeSingle(), "đợt");
    if (!s) throw new Error("Không tìm thấy đợt");
    await assertSessionScope(supa, u, s);
    let buoc = "";
    if (s.trang_thai === "PM_APPROVED") { if (!canActAs(u, "MANAGER")) throw new Error("Không có quyền từ chối (Manager)"); buoc = "Manager"; }
    else if (s.trang_thai === "SUBMITTED" && canActAs(u, "PM")) { buoc = "PM"; }
    else if (s.trang_thai === "SUBMITTED" && canActAs(u, "MANAGER") && await isSkipPmSession(supa, s)) { buoc = "Manager (CTTM)"; }
    else throw new Error("Đợt đang ở trạng thái " + s.trang_thai + " — không thể từ chối");
    const lyDo = String(reason || "").trim();
    if (!lyDo) throw new Error("Vui lòng nhập lý do từ chối");
    await doiTrangThai(supa, s, {
      trang_thai: "DRAFT", ly_do_tu_choi: lyDo, nguoi_tu_choi: u.username,
      tu_choi_o_buoc: buoc, tu_choi_luc: new Date().toISOString(),
      ngay_pm_duyet: null, ngay_manager_duyet: null,
    });
    await audit(supa, u.username, "REJECT", sessionId, buoc + ": " + lyDo);
    try { await notifyEvent(supa, s, "REJECT", { actor: u.username, reason: lyDo }); } catch (e) { console.error("notifyEvent:", e); }
    return { ok: true, newStatus: "DRAFT" };
  },

  // AM hủy đợt khi CHƯA được PM duyệt (còn DRAFT hoặc SUBMITTED) -> trạng thái CANCELED (kết thúc).
  async cancelSession(supa, u, [sessionId]) {
    if (!canActAs(u, "AM")) throw new Error("Không có quyền hủy đợt (AM)");
    const s = lay(await supa.schema("app_order").from("order_sessions").select("*").eq("session_id", sessionId).maybeSingle(), "đợt");
    if (!s) throw new Error("Không tìm thấy đợt");
    if (u.role === "AM" && !amCovers(u, s.mien)) throw new Error("Bạn không phụ trách miền " + s.mien);
    if (s.trang_thai !== "DRAFT" && s.trang_thai !== "SUBMITTED")
      throw new Error("Chỉ hủy được khi đợt chưa được PM duyệt");
    await doiTrangThai(supa, s, { trang_thai: "CANCELED", ngay_dong: new Date().toISOString() });
    await audit(supa, u.username, "CANCEL_SESSION", sessionId, "Hủy khi đang " + s.trang_thai);
    try { await notifyEvent(supa, s, "CANCEL", { actor: u.username }); } catch (e) { console.error("notifyEvent:", e); }
    return { ok: true, newStatus: "CANCELED" };
  },

  // ---- Danh sách PO của đợt (app_order.order_session_po) ----
  // Mua hàng thêm/xóa PO khi đợt APPROVED (hoặc COMPLETED), rồi "Hoàn thành đợt" (cần >= 1 PO).
  async listSessionPOs(supa, u, [sessionId]) {
    await assertSessionReadable(supa, u, sessionId);
    return await docPOs(supa, sessionId);
  },

  async addSessionPO(supa, u, [sessionId, input]) {
    const s = await loadPurchasableSession(supa, u, sessionId);
    input = input || {};
    const po = String(input.po || "").trim();
    const dm = String(input.de_nghi_mua_hang || "").trim();
    const note = String(input.ghi_chu || "").trim();
    if (!po) throw new Error("Nhập số PO");
    const { error } = await supa.schema("app_order").from("order_session_po").insert({
      session_id: sessionId, po, de_nghi_mua_hang: dm || null, ghi_chu: note || null, tao_boi: u.username,
    });
    if (error) {
      if (error.code === "23505") throw new Error("PO " + po + " đã có trong đợt này");
      throw new Error(error.message);
    }
    await syncPoSummary(supa, sessionId);
    await audit(supa, u.username, "PO_ADD", sessionId, "PO: " + po + (dm ? " · DM: " + dm : ""));
    return { ok: true, trang_thai: s.trang_thai, pos: await docPOs(supa, sessionId) };
  },

  // Sửa số PO / DM / ghi chú của 1 PO đã có. Mua hàng, Manager, Admin.
  async updateSessionPO(supa, u, [sessionId, poId, input]) {
    await loadPurchasableSession(supa, u, sessionId, true);
    input = input || {};
    const po = String(input.po || "").trim();
    const dm = String(input.de_nghi_mua_hang || "").trim();
    const note = String(input.ghi_chu || "").trim();
    if (!po) throw new Error("Nhập số PO");
    const { data: old, error: e1 } = await supa.schema("app_order").from("order_session_po")
      .select("po, de_nghi_mua_hang, ghi_chu").eq("po_id", poId).eq("session_id", sessionId).maybeSingle();
    if (e1) throw new Error(e1.message);
    if (!old) throw new Error("Không tìm thấy PO");
    const { error } = await supa.schema("app_order").from("order_session_po")
      .update({ po, de_nghi_mua_hang: dm || null, ghi_chu: note || null })
      .eq("po_id", poId).eq("session_id", sessionId);
    if (error) {
      if (error.code === "23505") throw new Error("PO " + po + " đã có trong đợt này");
      throw new Error(error.message);
    }
    await syncPoSummary(supa, sessionId);
    const diff: string[] = [];
    if ((old.po || "") !== po) diff.push("PO: " + (old.po || "-") + " → " + po);
    if ((old.de_nghi_mua_hang || "") !== dm) diff.push("DM: " + (old.de_nghi_mua_hang || "-") + " → " + (dm || "-"));
    if ((old.ghi_chu || "") !== note) diff.push("Ghi chú: " + (old.ghi_chu || "-") + " → " + (note || "-"));
    if (diff.length) await audit(supa, u.username, "PO_UPDATE", sessionId, diff.join(" · "));
    return { ok: true, pos: await docPOs(supa, sessionId) };
  },

  async deleteSessionPO(supa, u, [sessionId, poId]) {
    const s = await loadPurchasableSession(supa, u, sessionId);
    const { data: rows, error: e1 } = await supa.schema("app_order").from("order_session_po")
      .select("po_id, po").eq("session_id", sessionId);
    if (e1) throw new Error(e1.message);
    const target = (rows || []).find((r) => String(r.po_id) === String(poId));
    if (!target) throw new Error("Không tìm thấy PO");
    // Đợt đã Hoàn thành phải còn ít nhất 1 PO.
    if (s.trang_thai === "COMPLETED" && (rows || []).length <= 1)
      throw new Error("Đợt đã hoàn thành phải còn ít nhất 1 PO");
    const { error } = await supa.schema("app_order").from("order_session_po")
      .delete().eq("po_id", poId).eq("session_id", sessionId);
    if (error) throw new Error(error.message);
    await syncPoSummary(supa, sessionId);
    await audit(supa, u.username, "PO_DELETE", sessionId, "PO: " + target.po);
    return { ok: true, trang_thai: s.trang_thai, pos: await docPOs(supa, sessionId) };
  },

  // Mua hàng chốt: APPROVED → COMPLETED. Cần >= 1 PO.
  async completeSession(supa, u, [sessionId]) {
    const s = await loadPurchasableSession(supa, u, sessionId);
    if (s.trang_thai !== "APPROVED") throw new Error("Đợt không ở trạng thái chờ PO");
    const { po, dm, count } = await syncPoSummary(supa, sessionId);
    if (!count) throw new Error("Thêm ít nhất 1 PO trước khi hoàn thành đợt");
    const patch = { trang_thai: "COMPLETED", nguoi_mua_hang: u.username, ngay_mua_hang: new Date().toISOString() };
    // Điều kiện theo trạng thái vừa đọc: 2 người bấm cùng lúc thì chỉ 1 người chuyển trạng thái.
    const { data: upd, error } = await supa.schema("app_order").from("order_sessions").update(patch)
      .eq("session_id", sessionId).eq("trang_thai", "APPROVED").select("session_id");
    if (error) throw new Error(error.message);
    if (!upd || !upd.length) throw new Error("Đợt vừa được người khác cập nhật — tải lại rồi thử lại");
    await audit(supa, u.username, "PURCHASE", sessionId, count + " PO: " + po + (dm ? " · DM: " + dm : ""));
    try {
      await notifyEvent(supa, { ...s, ...patch, po, de_nghi_mua_hang: dm }, "PURCHASE", { actor: u.username, dm, po });
    } catch (e) { console.error("notifyEvent:", e); }
    return { ok: true, newStatus: "COMPLETED", po, de_nghi_mua_hang: dm };
  },

  async exportOrderData(supa, u, [sessionId]) {
    await assertSessionReadable(supa, u, sessionId);
    // Đợt nhiều nhóm: chỉ xuất các mã người này thấy trên màn hình.
    const res = await buildExportData(supa, sessionId, makeVisibleFilter(u.role, await getGrants(supa, u)));
    await audit(supa, u.username, "EXPORT", sessionId, res.rows.length + " SKU");
    return res;
  },

  async loadAuditLog(supa, u, [filter]) {
    filter = filter || {};
    let q = supa.schema("app_order").from("audit_log").select("*").order("timestamp", { ascending: false })
      .limit(Math.min(Number(filter.limit) || 200, 200));
    // Màn Nhật ký chỉ dành cho Admin; vai trò khác chỉ đọc được nhật ký của chính mình.
    if (u.role !== "ADMIN") q = q.eq("username", u.username);
    if (filter.action && filter.action !== "ALL") q = q.eq("action", filter.action);
    if (filter.username) q = q.ilike("username", "%" + filter.username + "%");
    return (lay(await q, "nhật ký") || []).map((l: any) => ({
      log_id: String(l.log_id || ""),
      timestamp: l.timestamp ? new Date(l.timestamp).toISOString() : "",
      username: String(l.username || ""), action: String(l.action || ""),
      session_id: String(l.session_id || ""), detail: String(l.detail || ""),
    }));
  },

  // Báo cáo đặt hàng theo năm tài chính (T4 → T3, giờ VN). Trả SL đặt hàng (sl_dat_hang của đợt
  // APPROVED/COMPLETED/CLOSED) theo SKU × 12 tháng, kèm đơn giá để tính giá trị, chi tiết theo đợt
  // (panel vật tư + chia miền), và tổng theo tháng của năm trước (so cùng kỳ).
  async loadOrderReport(supa, u, [filter]) {
    filter = filter || {};
    const products = await fetchProducts(supa);

    // Lọc theo nhóm sản phẩm (multi-select)
    let filtered = products;
    if (filter.groups && filter.groups.length) {
      const set = new Set(filter.groups.map((g: string) => g.trim().toLowerCase()));
      filtered = filtered.filter((p: any) => set.has((p.nhom_san_pham || "").toLowerCase()));
    }

    // Lọc theo loại hàng của vật tư (bộ lọc Phân loại); client cũ không gửi -> không lọc.
    if (filter.loai_hang) {
      const loai = parseLoaiHang(filter.loai_hang);
      filtered = filtered.filter((p: any) => p.loai_hang === loai);
    }

    // Lọc theo quyền (AM theo BU, PM theo scope)
    const grants = await getGrants(supa, u);
    const visFilter = makeVisibleFilter(u.role, grants);
    if (visFilter) filtered = filtered.filter(visFilter);

    // ngay_mo -> { fy: năm bắt đầu năm tài chính, mi: chỉ số tháng 0..11 (T4 = 0) } theo giờ VN.
    const fyOf = (iso: string) => {
      const d = new Date(+new Date(iso) + 7 * 3600e3);
      if (isNaN(+d)) return null;
      const m = d.getUTCMonth() + 1, y = d.getUTCFullYear();
      return { fy: m >= 4 ? y : y - 1, mi: (m + 8) % 12 };
    };
    const nowFy = fyOf(new Date().toISOString())!.fy;
    const fy = Number(filter.fy) || nowFy;
    const empty = { fy, fys: [fy], sessions: [], rows: [], prev: { q: Array(12).fill(0), v: Array(12).fill(0) } };

    const maBravos = filtered.map((p: any) => p.ma_bravo);
    if (!maBravos.length) return empty;

    // Đợt đã duyệt, lọc miền + BU (bảng đợt nhỏ: đọc hết rồi chia năm ở đây).
    let sq = supa.schema("app_order").from("order_sessions")
      .select("session_id, ten_dot, mien, bu, ngay_mo, trang_thai")
      .in("trang_thai", ["APPROVED", "COMPLETED", "CLOSED"]);
    if (filter.mien && filter.mien !== "ALL") sq = sq.eq("mien", filter.mien);
    const reportBu = toBuCode(await loadBuDict(supa), filter.bu);
    if (reportBu && reportBu !== "all") sq = sq.eq("bu", reportBu);
    const { data: sessions, error: sErr } = await sq;
    if (sErr) throw new Error(sErr.message);

    const fySet = new Set<number>([nowFy]);
    const cur: Record<string, any> = {};   // session_id -> đợt năm đang xem
    const prevMi: Record<string, number> = {}; // session_id -> tháng (năm trước)
    for (const s of sessions || []) {
      const f = s.ngay_mo ? fyOf(s.ngay_mo) : null;
      if (!f) continue;
      fySet.add(f.fy);
      if (f.fy === fy) cur[s.session_id] = { id: s.session_id, ten_dot: s.ten_dot || "", mien: s.mien || "", bu: s.bu || "", ngay_mo: s.ngay_mo, trang_thai: s.trang_thai, mi: f.mi };
      else if (f.fy === fy - 1) prevMi[s.session_id] = f.mi;
    }
    const fys = [...fySet].sort((a, b) => b - a);
    const ids = [...Object.keys(cur), ...Object.keys(prevMi)];
    if (!ids.length) return { ...empty, fys };

    // order_items có SL > 0 của các đợt trên, phân trang
    const PAGE = 1000;
    const allItems: any[] = [];
    for (let i = 0; i < ids.length; i += 20) {
      const batch = ids.slice(i, i + 20);
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await supa.schema("app_order").from("order_items")
          .select("session_id, ma_bravo, sl_dat_hang")
          .in("session_id", batch)
          .gt("sl_dat_hang", 0)
          .range(from, from + PAGE - 1);
        if (error) throw new Error(error.message);
        const rows = data || [];
        allItems.push(...rows);
        if (rows.length < PAGE) break;
      }
    }

    const pMap: Record<string, any> = {};
    for (const p of filtered) pMap[p.ma_bravo] = p;

    const agg: Record<string, any> = {};
    const prev = { q: Array(12).fill(0), v: Array(12).fill(0) };
    const usedSess = new Set<string>();
    for (const it of allItems) {
      const p = pMap[it.ma_bravo];
      if (!p) continue;
      const sl = Number(it.sl_dat_hang || 0);
      if (!sl) continue;
      const s = cur[it.session_id];
      if (!s) {
        const mi = prevMi[it.session_id];
        if (mi == null) continue;
        prev.q[mi] += sl;
        prev.v[mi] += sl * (p.gia || 0);
        continue;
      }
      usedSess.add(s.id);
      let r = agg[it.ma_bravo];
      if (!r) {
        r = agg[it.ma_bravo] = {
          ma_bravo: it.ma_bravo, code_ncc: p.code_ncc, ten_hang: p.ten_hang_hoa,
          nhom_san_pham: p.nhom_san_pham || "", bu: p.bu || "", gia: p.gia || 0,
          q: Array(12).fill(0), by: [] as [string, number][],
        };
      }
      r.q[s.mi] += sl;
      r.by.push([s.id, sl]);
    }

    // Giữ thêm khoá cũ (tong, 1..12) để bản frontend cũ đang mở vẫn đọc được.
    const MONTHS = [4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 2, 3];
    const rows = Object.values(agg).map((r: any) => {
      MONTHS.forEach((m, i) => { r[m] = r.q[i]; });
      r.tong = r.q.reduce((a: number, b: number) => a + b, 0);
      return r;
    });
    rows.sort((a: any, b: any) =>
      (a.code_ncc || "").localeCompare(b.code_ncc || "", "vi") ||
      (a.ma_bravo || "").localeCompare(b.ma_bravo || "", "vi"));
    const outSessions = Object.values(cur).filter((s: any) => usedSess.has(s.id))
      .sort((a: any, b: any) => +new Date(a.ngay_mo) - +new Date(b.ngay_mo));

    return { fy, fys, sessions: outSessions, rows, prev };
  },

  async resolveAuditMeta(supa, u) {
    if (u.role !== "ADMIN") throw new Error("Chỉ Admin được xem nhật ký");
    const users = lay(await supa.schema("shared").from("users").select("username, ho_va_ten"), "người dùng");
    const sessions = lay(await supa.schema("app_order").from("order_sessions").select("session_id, ten_dot, mien"), "danh sách đợt");
    const userMap: Record<string, string> = {}, sessMap: Record<string, any> = {};
    (users || []).forEach((u: any) => { userMap[String(u.username).toLowerCase()] = String(u.ho_va_ten || ""); });
    (sessions || []).forEach((s: any) => { sessMap[String(s.session_id)] = { ten_dot: s.ten_dot, mien: s.mien }; });
    return { userMap, sessMap };
  },
};

// ---------- workflow helpers ----------
// Đợt được thao tác PO: đợt APPROVED (chờ PO) hoặc COMPLETED.
// Thêm/xóa PO + hoàn thành: PURCHASING/ADMIN. Sửa PO/DM: thêm MANAGER (allowManager).
async function loadPurchasableSession(supa: SupabaseClient, u: any, sessionId: string, allowManager = false) {
  const roles = allowManager ? ["PURCHASING", "ADMIN", "MANAGER"] : ["PURCHASING", "ADMIN"];
  if (!roles.includes(u.role))
    throw new Error(allowManager ? "Chỉ Mua hàng/Manager/Admin được sửa PO" : "Chỉ Mua hàng/Admin được nhập PO");
  const s = lay(await supa.schema("app_order").from("order_sessions").select("*").eq("session_id", sessionId).maybeSingle(), "đợt");
  if (!s) throw new Error("Không tìm thấy đợt");
  if (s.trang_thai !== "APPROVED" && s.trang_thai !== "COMPLETED")
    throw new Error("Chỉ nhập PO khi đợt đã được duyệt (APPROVED)");
  return s;
}

// Danh sách PO của 1 đợt. Người gọi tự kiểm quyền trước.
async function docPOs(supa: SupabaseClient, sessionId: string): Promise<any[]> {
  const { data, error } = await supa.schema("app_order").from("order_session_po")
    .select("po_id, po, de_nghi_mua_hang, ghi_chu, tao_boi, tao_luc")
    .eq("session_id", sessionId).order("tao_luc", { ascending: true });
  if (error) throw new Error(error.message);
  return (data || []).map((r) => ({
    po_id: String(r.po_id), po: r.po || "", de_nghi_mua_hang: r.de_nghi_mua_hang || "",
    ghi_chu: r.ghi_chu || "", tao_boi: r.tao_boi || "",
    tao_luc: r.tao_luc ? new Date(r.tao_luc).toISOString() : "",
  }));
}

// Ghi cột tóm tắt order_sessions.po / de_nghi_mua_hang ("PO1; PO2") từ order_session_po,
// để danh sách đợt, email, Excel đọc như cũ.
async function syncPoSummary(supa: SupabaseClient, sessionId: string) {
  const { data, error } = await supa.schema("app_order").from("order_session_po")
    .select("po, de_nghi_mua_hang").eq("session_id", sessionId).order("tao_luc", { ascending: true });
  if (error) throw new Error(error.message);
  const rows = data || [];
  const uniq = (xs: string[]) => [...new Set(xs.map((x) => String(x || "").trim()).filter(Boolean))];
  const po = uniq(rows.map((r) => r.po)).join("; ");
  const dm = uniq(rows.map((r) => r.de_nghi_mua_hang)).join("; ");
  const { error: e2 } = await supa.schema("app_order").from("order_sessions")
    .update({ po, de_nghi_mua_hang: dm }).eq("session_id", sessionId);
  if (e2) throw new Error(e2.message);
  return { po, dm, count: rows.length };
}

function actionForSession(u: any, session: any, skipPm = false) {
  const st = session.trang_thai;
  if (st === "APPROVED" || st === "COMPLETED") return null;
  if (st === "DRAFT" && canActAs(u, "AM")) {
    if (u.role === "AM" && !amCovers(u, session.mien)) return null;
    return { code: "AM_CONFIRM", label: u.role === "ADMIN" ? "Xác nhận (thay AM)" : "Xác nhận",
      editField: "sl_dat", editNoteField: "ghi_chu_dat", endpoint: "amConfirm" };
  }
  // CTTM skip PM: Manager phê duyệt gộp từ SUBMITTED → APPROVED
  if (st === "SUBMITTED" && skipPm && canActAs(u, "MANAGER")) {
    return { code: "MANAGER_APPROVE_CTTM", label: u.role === "ADMIN" ? "Phê duyệt (thay Manager)" : "Phê duyệt",
      editField: "sl_duyet", editNoteField: "ghi_chu_duyet", endpoint: "managerApproveCttm" };
  }
  if (st === "SUBMITTED" && canActAs(u, "PM")) {
    return { code: "PM_CONFIRM", label: u.role === "ADMIN" ? "Xác nhận (thay PM)" : "Xác nhận",
      editField: "sl_duyet", editNoteField: "ghi_chu_duyet", endpoint: "pmConfirm" };
  }
  if (st === "PM_APPROVED" && canActAs(u, "MANAGER")) {
    return { code: "MANAGER_APPROVE", label: u.role === "ADMIN" ? "Phê duyệt (thay Manager)" : "Phê duyệt",
      editField: "sl_dat_hang", editNoteField: "ghi_chu_dat_hang", endpoint: "managerApprove" };
  }
  return null;
}

// Ngữ cảnh SỬA của 1 đợt cho 1 user: action (nút xác nhận/lưu) + editFields (các cột số
// lượng được sửa trực tiếp trên bảng). Tách khỏi actionForSession vì admin/AM có luật riêng.
function editContextForSession(u: any, session: any, skipPm = false) {
  const st = session.trang_thai;

  // ADMIN: sửa MỌI cột (SL yêu cầu / PM duyệt / đặt hàng) ở MỌI trạng thái, không ràng buộc
  // scope/thời gian. Lưu bằng adminSaveItems — ghi đè trực tiếp, KHÔNG đẩy trạng thái.
  if (u.role === "ADMIN") {
    const noteByStatus: Record<string, string> = {
      DRAFT: "ghi_chu_dat", SUBMITTED: "ghi_chu_duyet",
      PM_APPROVED: "ghi_chu_dat_hang", APPROVED: "ghi_chu_dat_hang", COMPLETED: "ghi_chu_dat_hang",
    };
    return {
      // changesOnly: chỉ ghi ô đã sửa (không điền sẵn hàng loạt); prefill off (không có cột "chính").
      action: {
        code: "ADMIN_SAVE", label: "Lưu (Admin)", changesOnly: true, prefill: false,
        hint: "Admin · sửa bất kỳ ô số lượng nào rồi bấm Lưu",
        editField: null, editNoteField: noteByStatus[st] || "ghi_chu_dat_hang", endpoint: "adminSaveItems",
      },
      editFields: [
        { field: "sl_dat", noteField: "ghi_chu_dat" },
        { field: "sl_duyet", noteField: "ghi_chu_duyet" },
        { field: "sl_dat_hang", noteField: "ghi_chu_dat_hang" },
      ],
    };
  }

  // AM: sửa SL yêu cầu tới KHI PM DUYỆT — tức khi đợt còn DRAFT hoặc SUBMITTED.
  if (u.role === "AM" && (st === "DRAFT" || st === "SUBMITTED")) {
    if (!amCovers(u, session.mien)) return { action: null, editFields: [] };
    const advancing = st === "DRAFT";
    // DRAFT: điền sẵn gợi ý + xác nhận cả đợt (đẩy SUBMITTED). SUBMITTED: chỉ sửa ô đã chỉnh
    // (không điền sẵn để không vô tình thêm hàng loạt dòng gợi ý), giữ nguyên trạng thái.
    const action = advancing
      ? { code: "AM_CONFIRM", label: "Xác nhận",
          editField: "sl_dat", editNoteField: "ghi_chu_dat", endpoint: "amConfirm" }
      : { code: "AM_CONFIRM", label: "Cập nhật SL yêu cầu", changesOnly: true, prefill: false,
          hint: "Sửa SL yêu cầu rồi bấm Cập nhật (đợt vẫn chờ PM duyệt)",
          editField: "sl_dat", editNoteField: "ghi_chu_dat", endpoint: "amConfirm" };
    return { action, editFields: [{ field: "sl_dat", noteField: "ghi_chu_dat" }] };
  }

  // PM: sửa SL PM duyệt tới KHI MANAGER DUYỆT/TỪ CHỐI — tức khi đợt còn SUBMITTED hoặc PM_APPROVED.
  if (u.role === "PM" && (st === "SUBMITTED" || st === "PM_APPROVED")) {
    const advancing = st === "SUBMITTED";
    const action = advancing
      ? { code: "PM_CONFIRM", label: "Xác nhận",
          editField: "sl_duyet", editNoteField: "ghi_chu_duyet", endpoint: "pmConfirm" }
      : { code: "PM_CONFIRM", label: "Cập nhật SL PM duyệt", changesOnly: true, prefill: false,
          hint: "Sửa SL PM duyệt rồi bấm Cập nhật (đợt vẫn chờ Manager duyệt)",
          editField: "sl_duyet", editNoteField: "ghi_chu_duyet", endpoint: "pmConfirm" };
    return { action, editFields: [{ field: "sl_duyet", noteField: "ghi_chu_duyet" }] };
  }

  // PM: sửa SL PM duyệt ở đợt đã duyệt (APPROVED) — sửa số thì đợt quay về PM_APPROVED (xem pmConfirm).
  // Đợt COMPLETED (Mua hàng đã nhập PO) thì khóa — chỉ Admin sửa được.
  if (u.role === "PM" && st === "APPROVED") {
    return {
      action: { code: "PM_EDIT_APPROVED", label: "Cập nhật & gửi Manager duyệt lại", changesOnly: true, prefill: false,
        hint: "Sửa SL PM duyệt rồi bấm Cập nhật — đợt sẽ quay về chờ Manager phê duyệt lại",
        confirm: "Đợt đã được Manager duyệt. Sửa SL PM duyệt sẽ chuyển đợt về trạng thái chờ Manager phê duyệt lại, SL đặt hàng của các dòng bị sửa sẽ được đặt lại theo SL PM duyệt mới. Tiếp tục?",
        editField: "sl_duyet", editNoteField: "ghi_chu_duyet", endpoint: "pmConfirm" },
      editFields: [{ field: "sl_duyet", noteField: "ghi_chu_duyet" }],
    };
  }

  // CTTM skip PM: Manager sửa SL duyệt ở SUBMITTED rồi phê duyệt gộp.
  if (u.role === "MANAGER" && st === "SUBMITTED" && skipPm) {
    return {
      action: { code: "MANAGER_APPROVE_CTTM", label: "Phê duyệt",
        editField: "sl_duyet", editNoteField: "ghi_chu_duyet", endpoint: "managerApproveCttm" },
      editFields: [{ field: "sl_duyet", noteField: "ghi_chu_duyet" }],
    };
  }

  // Manager: sửa SL đặt hàng ở đợt đã duyệt (APPROVED) — chỉ cập nhật, không đổi trạng thái.
  // Đợt COMPLETED (Mua hàng đã nhập PO) thì khóa — chỉ Admin sửa được.
  if (u.role === "MANAGER" && st === "APPROVED") {
    return {
      action: { code: "MANAGER_EDIT_APPROVED", label: "Cập nhật SL đặt hàng", changesOnly: true, prefill: false,
        hint: "Sửa SL đặt hàng rồi bấm Cập nhật (đợt giữ trạng thái Đã duyệt, gửi mail số liệu mới cho Sale Support / Mua hàng)",
        editField: "sl_dat_hang", editNoteField: "ghi_chu_dat_hang", endpoint: "managerApprove" },
      editFields: [{ field: "sl_dat_hang", noteField: "ghi_chu_dat_hang" }],
    };
  }

  // Các vai trò/luồng còn lại: giữ mô hình 1 cột theo bước hiện tại.
  const a = actionForSession(u, session, skipPm);
  return { action: a, editFields: a ? [{ field: a.editField, noteField: a.editNoteField }] : [] };
}

async function findCurrentSession(supa: SupabaseClient, u: any, mienHint: string) {
  let q = supa.schema("app_order").from("order_sessions").select("*");
  if (u.role === "AM") q = q.in("mien", amMiens(u));
  else if (u.role === "MANAGER") q = q.in("trang_thai", ["SUBMITTED", "PM_APPROVED", "APPROVED", "COMPLETED"]);
  else if (u.role === "PURCHASING") q = q.in("trang_thai", ["SUBMITTED", "PM_APPROVED", "APPROVED", "COMPLETED"]);
  if (mienHint && mienHint !== "ALL" && (u.role !== "AM" || amCovers(u, mienHint))) q = q.eq("mien", mienHint);
  let cands: any[] = lay(await q, "danh sách đợt") || [];
  // Lọc nhóm SP: PM theo scope, mọi role theo users.nhom_san_pham nếu có.
  const grants = await getGrants(supa, u);
  const nspRaw = [grants.nhom_san_pham, u.role === "PM" ? grants.scope : ""].filter(Boolean).join(";");
  if (nspRaw) {
    const nspSet = parseScope(nspRaw);
    cands = cands.filter((s: any) => {
      if (!s.nhom_san_pham) return true;
      const sessGroups = parseScope(s.nhom_san_pham);
      for (const g of sessGroups) { if (nspSet.has(g)) return true; }
      return false;
    });
  }
  if (!cands.length) return null;
  const priority: Record<string, string[]> = {
    AM: ["DRAFT", "SUBMITTED", "PM_APPROVED", "APPROVED", "COMPLETED"],
    PM: ["SUBMITTED", "PM_APPROVED", "DRAFT", "APPROVED", "COMPLETED"],
    MANAGER: ["SUBMITTED", "PM_APPROVED", "APPROVED", "COMPLETED"],
    PURCHASING: ["APPROVED", "COMPLETED", "CLOSED", "PM_APPROVED", "SUBMITTED"],
    ADMIN: ["DRAFT", "SUBMITTED", "PM_APPROVED", "APPROVED", "COMPLETED"],
  };
  const order = priority[u.role] || priority.ADMIN;
  for (const st of order) {
    const m = cands.filter((s) => s.trang_thai === st)
      .sort((a, b) => +new Date(b.ngay_mo) - +new Date(a.ngay_mo))[0];
    if (m) return m;
  }
  return cands.sort((a, b) => +new Date(b.ngay_mo) - +new Date(a.ngay_mo))[0];
}

// ---------- email thông báo bước duyệt (best-effort, SMTP nội bộ) ----------
// Dựng dữ liệu xuất Excel cho 1 đợt (session + rows). Dùng cho H.exportOrderData và link Excel.
// visible: lọc mã theo quyền người xuất. Mã đã bỏ khỏi danh mục thì không rõ nhóm, vẫn giữ.
async function buildExportData(supa: SupabaseClient, sessionId: string, visible: ((r: any) => boolean) | null = null) {
  const session = lay(await supa.schema("app_order").from("order_sessions").select("*").eq("session_id", sessionId).maybeSingle(), "đợt");
  if (!session) throw new Error("Không tìm thấy đợt");

  const mienExp = session.mien;
  const ngayMoExp = session.ngay_mo || null;
  const cfg = await getConfigAt(supa, ngayMoExp);
  const [items, prods, stockMap0, indicatorMap] = await Promise.all([
    docDongDot(supa, sessionId),
    fetchProducts(supa),
    stockMapFor(supa, mienExp, ngayMoExp, session.loai_hang),
    loadCachedIndicators(supa, mienExp),
  ]);
  const pMap: Record<string, any> = {}; prods.forEach((p) => pMap[maKey(p.ma_bravo)] = p);

  // Đợt gắn CSH: tồn / vét thầu / tổng tồn / gợi ý theo lô của CSH đó (giống màn hình).
  const sessCsh = loaiUsesCsh(session.loai_hang) ? String(session.csh_dklh || "") : "";
  let stockMap = stockMap0;
  if (sessCsh && CSH_MIENS.has(mienExp)) {
    const cm = await cshStockMapFor(supa, mienExp, ngayMoExp);
    stockMap = applySessionCsh(prods, stockMap0, cm, mienExp, sessCsh);
  }

  const itemKeys = new Set((items || []).map((it) => maKey(it.ma_bravo)));
  const spGyE: Record<string, any> = {};
  for (const p of prods) {
    if (!inSessionLoai(session, p, (k) => itemKeys.has(k))) continue;   // gợi ý khớp màn hình
    const spk = normKey(p.san_pham);
    if (!spk) continue;
    const ind = indicatorMap[maKey(p.ma_bravo)] || {};
    const s = stockMap[maKey(p.ma_bravo)] || {};
    const gcfg = cfgForGroup(cfg, p.nhom_san_pham);
    const a = spGyE[spk] || (spGyE[spk] = { th: 0, ton: 0, kh: 0, sothang: 0, grp: p.nhom_san_pham });
    a.th += num(ind.tb_th);
    a.ton += num(s.tong_ton);
    a.kh = num(ind.tb_kh_3_thang);
    a.sothang = Math.max(a.sothang, Number(p.so_thang_dat || gcfg.so_thang_dat_default));
  }
  const spGoiYE: Record<string, number> = {};
  for (const spk of Object.keys(spGyE)) {
    const a = spGyE[spk];
    const gc = cfgForGroup(cfg, a.grp);
    spGoiYE[spk] = buildGoiY(gc, a.th, a.kh, gc.safety_stock, a.sothang, a.ton);
  }

  const dmVal = session.de_nghi_mua_hang || "", poVal = session.po || "";
  const rows = (items || []).filter((it) => {
    const p = pMap[maKey(it.ma_bravo)];
    return !visible || !p || visible(p);
  }).map((it) => {
    const p = pMap[maKey(it.ma_bravo)] || {};
    const s = stockMap[maKey(it.ma_bravo)] || {};
    const ind = indicatorMap[maKey(it.ma_bravo)] || {};
    const gia = num(p.gia), slDatHang = num(it.sl_dat_hang);
    const ty_le_sd_pct = num(ind.ty_le_sd_pct);
    const gcfgRow = cfgForGroup(cfg, p.nhom_san_pham);
    const so_thang_dat = Number(p.so_thang_dat || gcfgRow.so_thang_dat_default);
    const leadtime_thang = Number(gcfgRow.leadtime_thang_default);
    const goi_y_dat = Math.max(0, Math.round((spGoiYE[normKey(p.san_pham)] || 0) * ty_le_sd_pct / 100));
    return {
      ma_bravo: it.ma_bravo, code_ncc: p.code_ncc || "", ten_hang: p.ten_hang_hoa || "",
      nhom_hang: p.nhom_hang || "", phan_loai: p.phan_loai || "", thanh_phan: p.thanh_phan || "",
      muc_do_sd: p.muc_do_sd || "",
      chu_so_huu: sessCsh && usesCsh(mienExp, p.nhom_san_pham) ? sessCsh : "",
      ton_kho: num(s.ton_kho), hang_ktv_bv: num(s.hang_ktv_bv), hang_vet_thau: num(s.hang_vet_thau),
      hang_di_duong: num(s.hang_di_duong), tong_ton: num(s.tong_ton),
      kho_ccdc: num(s.kho_ccdc), kg_ccdc: num(s.kg_ccdc),
      sl_th_fy24: num(ind.sl_th_fy24), sl_th_fy25: num(ind.sl_th_fy25), sl_th_fy26_ytd: num(ind.sl_th_fy26_ytd),
      ty_le_sd_pct, tb_th: num(ind.tb_th),
      tb_kh_3_thang: Math.round(num(ind.tb_kh_3_thang)),
      safety_stock: gcfgRow.safety_stock, so_thang_dat, leadtime_ngay: num(p.leadtime_ngay), leadtime_thang,
      goi_y_dat,
      sl_yeu_cau: num(it.sl_dat), sl_pm_duyet: num(it.sl_duyet), sl_dat_hang: slDatHang,
      de_nghi_mua_hang: dmVal, po: poVal,
      ghi_chu_dat: it.ghi_chu_dat || "", ghi_chu_duyet: it.ghi_chu_duyet || "",
      ghi_chu_dat_hang: it.ghi_chu_dat_hang || "",
    };
  });
  return { session, rows };
}

// Dựng Excel đợt -> upload bucket riêng tư -> link ngắn có chữ ký, hết hạn sau EXPORT_LINK_DAYS ngày.
// Lỗi -> ném; caller bọc try/catch.
// Link trỏ về chính order-api (?f=<đợt>.<bước>.<hạn>.<chữ ký>), không gửi thẳng signed URL của
// Storage: URL đó dài, bị email ngắt dòng rồi hỏng (InvalidJWT).
const EXPORT_BUCKET = "order-exports";
const EXPORT_LINK_DAYS = 30;
const exportPath = (sessionId: string, event: string) => `${sessionId}/${event}.xlsx`;   // 1 file/đợt/bước (upsert)
const exportSignData = (sessionId: string, event: string, exp: string) => `order-excel|${sessionId}|${event}|${exp}`;

async function makeExportLink(sessionId: string, event: string): Promise<string> {
  const exp = Math.floor(Date.now() / 1000 + EXPORT_LINK_DAYS * 86400).toString(36);
  const sig = await hmacSign(exportSignData(sessionId, event, exp), Deno.env.get("TOKEN_SECRET")!);
  return `${Deno.env.get("SUPABASE_URL")}/functions/v1/order-api?f=${sessionId}.${event}.${exp}.${sig}`;
}

// Tên file khi tải = "<tên đợt>_<status>.xlsx" (status suy từ sự kiện). Bỏ dấu + ký tự cấm.
function exportFileName(session: any, event: string): string {
  const statusByEvent: Record<string, string> = {
    SUBMIT: "SUBMITTED", PM_APPROVE: "PM_APPROVED", MANAGER_APPROVE: "APPROVED", MANAGER_UPDATE: "APPROVED",
    REJECT: "DRAFT", CANCEL: "CANCELED", PURCHASE: "COMPLETED",
  };
  const st = statusByEvent[event] || session.trang_thai || "";
  const safe = (s: string) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d").replace(/Đ/g, "D").replace(/[^A-Za-z0-9._ -]/g, "-").trim();
  return `${safe(session.ten_dot) || "dat-hang"}_${st}.xlsx`;
}

// GET ?f=... từ link trong mail: chữ ký đúng và còn hạn thì chuyển sang signed URL 60 giây.
async function openExportLink(f: string): Promise<Response> {
  const trang = (status: number, msg: string) => new Response(msg, {
    status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
  const [sessionId, event, exp, sig, thua] = f.split(".");
  if (!sig || thua !== undefined ||
    !(await hmacVerify(exportSignData(sessionId, event, exp), sig, Deno.env.get("TOKEN_SECRET")!))) {
    return trang(403, "Link tải Excel không hợp lệ. Hãy mở app Đặt hàng để xuất Excel.");
  }
  if (parseInt(exp, 36) * 1000 < Date.now()) {
    return trang(410, "Link tải Excel đã hết hạn. Hãy mở app Đặt hàng để xuất Excel.");
  }
  const supa = createClient(
    Deno.env.get("SUPABASE_URL")!,
    (Deno.env.get("SERVICE_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"))!,
  );
  const { data: session, error: loiDot } = await supa.schema("app_order").from("order_sessions")
    .select("ten_dot, trang_thai").eq("session_id", sessionId).maybeSingle();
  if (loiDot) {
    console.error("openExportLink:", loiDot);
    return trang(503, "Chưa mở được file Excel, thử lại sau ít phút.");
  }
  if (!session) return trang(404, "Đợt đặt hàng này không còn.");
  const { data, error } = await supa.storage.from(EXPORT_BUCKET)
    .createSignedUrl(exportPath(sessionId, event), 60, { download: exportFileName(session, event) });
  if (error || !data?.signedUrl) {
    console.error("openExportLink:", error);
    return trang(404, "Không mở được file Excel. Hãy mở app Đặt hàng để xuất Excel.");
  }
  return new Response(null, {
    status: 302, headers: { Location: data.signedUrl, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}

async function generateExportLink(supa: SupabaseClient, session: any, event: string): Promise<string> {
  const { rows } = await buildExportData(supa, session.session_id);
  if (!rows.length) return "";
  const ccdc = session.loai_hang === "CCDC_TB";   // thêm 2 cột kho CCDC
  const header = ["Mã Bravo", "Mã NCC", "Tên hàng", "Nhóm hàng", "Phân loại", "Chủ sở hữu ĐKLH",
    "Kho DA", ...(ccdc ? ["Kho CCDC", "KG CCDC"] : []), "Tổng tồn", "SL yêu cầu", "SL PM duyệt", "SL đặt hàng", "DM", "PO",
    "Ghi chú yêu cầu", "Ghi chú PM duyệt", "Ghi chú đặt hàng"];
  const aoa = [header, ...rows.map((r: any) => [
    r.ma_bravo, r.code_ncc, r.ten_hang, r.nhom_hang, r.phan_loai, r.chu_so_huu,
    r.ton_kho, ...(ccdc ? [r.kho_ccdc, r.kg_ccdc] : []), r.tong_ton, r.sl_yeu_cau, r.sl_pm_duyet, r.sl_dat_hang,
    r.de_nghi_mua_hang, r.po,
    r.ghi_chu_dat, r.ghi_chu_duyet, r.ghi_chu_dat_hang,
  ])];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "DatHang");
  const bytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
  await supa.storage.createBucket(EXPORT_BUCKET, { public: false });   // đã có -> trả error, bỏ qua
  // Bucket phải riêng tư rồi mới tải file lên.
  const { error: bkErr } = await supa.storage.updateBucket(EXPORT_BUCKET, { public: false });
  if (bkErr) throw new Error(bkErr.message);
  const { error: upErr } = await supa.storage.from(EXPORT_BUCKET).upload(exportPath(session.session_id, event), bytes, {
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", upsert: true,
  });
  if (upErr) throw new Error(upErr.message);
  return await makeExportLink(session.session_id, event);
}

// Bước sự kiện -> các ROLE cần nhận thông báo (cấp liên quan).
const EVENT_ROLES: Record<string, string[]> = {
  SUBMIT:          ["AM", "PM", "MANAGER"],                 // AM gửi duyệt
  PM_APPROVE:      ["MANAGER", "AM", "PM"],                 // PM duyệt
  MANAGER_APPROVE: ["PURCHASING", "AM", "PM", "MANAGER", "ADMIN"],   // Manager duyệt (đợt được duyệt)
  MANAGER_UPDATE:  ["PURCHASING", "AM", "PM", "MANAGER", "ADMIN"],   // Manager sửa SL đặt hàng ở đợt đã duyệt
  REJECT:          ["AM", "PM"],                            // Từ chối -> AM, PM
  CANCEL:          ["PM", "MANAGER", "AM"],                 // AM hủy
  PURCHASE:        ["AM", "PM", "MANAGER"],                 // Mua hàng nhập PO -> đợt hoàn thành
  CLOSE:           ["AM", "PM"],                 // chốt đợt
};
const EVENT_TITLE: Record<string, string> = {
  SUBMIT:          "AM gửi duyệt — chờ PM duyệt",
  PM_APPROVE:      "PM đã duyệt — chờ Manager duyệt",
  MANAGER_APPROVE: "Manager đã duyệt — chờ Mua hàng nhập PO",
  MANAGER_UPDATE:  "Manager cập nhật SL đặt hàng — dùng số liệu mới",
  REJECT:          "Đợt bị từ chối — trả về AM chỉnh sửa",
  CANCEL:          "Đợt đã bị hủy",
  PURCHASE:        "Mua hàng đã nhập PO — đợt hoàn thành",
  CLOSE:           "Đợt đã chốt",
};

// Enqueue thông báo vào hộp gửi chung shared.notifications (sender xử lý + retry).
// Người nhận: resolve từ shared.users theo role app (ROLE_MAP), lọc theo nghiệp vụ:
//   AM  -> đúng người tạo đợt; PM -> scope giao nhóm đợt (đợt "tất cả nhóm" -> mọi PM);
//   MANAGER/PURCHASING -> nhận hết. Email lấy từ shared.users.email.
async function notifyEvent(
  supa: SupabaseClient, session: any, event: string,
  meta: { actor?: string; reason?: string; dm?: string; po?: string; changes?: string[] } = {},
) {
  const roles = EVENT_ROLES[event];
  if (!roles || !session) return;

  const sessGroups = parseScope(session.nhom_san_pham || "");
  const allGroups = sessGroups.size === 0;

  // Lọc active!==false ở đây (cột active có thể NULL -> .eq(active,true) trả rỗng -> mất hết người nhận).
  const { data, error } = await supa.schema("shared").from("users").select("username, role, scope, email, active");
  if (error) console.error("notifyEvent, users:", error.message);
  const users = ((data || []) as any[]).filter((u2) => u2.active !== false);

  const pass = (u2: any): boolean => {
    const appRole = ROLE_MAP[String(u2.role || "").toLowerCase()] || "";
    if (!roles.includes(appRole)) return false;
    if (appRole === "AM") return !!u2.username && u2.username === session.tao_boi;   // chỉ người TẠO đợt
    if (appRole === "PM" || appRole === "PURCHASING") {
      // PM / Mua hàng: chỉ nhận khi nhóm phụ trách (scope) giao nhóm của đợt.
      if (allGroups) return true;                                     // đợt tất cả nhóm -> nhận hết
      const sc = parseScope(u2.scope || "");
      for (const g of sc) if (sessGroups.has(g)) return true;
      return false;
    }
    return true;                                                      // MANAGER
  };
  // 1 user có thể có NHIỀU email (ngăn bằng , hoặc ;) -> tách hết thành danh sách nhận.
  const to = [...new Set(users.filter(pass)
    .flatMap((u2) => String(u2.email || "").split(/[,;]/).map((s) => s.trim()).filter(Boolean)))];
  if (!to.length) return;

  const mien = session.mien === "MB" ? "Miền Bắc" : session.mien === "MN" ? "Miền Nam" : session.mien;
  const groups = String(session.nhom_san_pham || "").split(/[,;]/).map((s: string) => s.trim()).filter(Boolean).join(", ");
  const appUrl = Deno.env.get("APP_URL") || "";
  // Deep-link mở thẳng đợt (app.js applyDeepLink đọc ?session&mien).
  const appLink = appUrl
    ? appUrl + (appUrl.includes("?") ? "&" : "?") + "session=" + session.session_id + "&mien=" + session.mien
    : "";
  // Excel: best-effort, lỗi KHÔNG chặn gửi mail (recipients đã chốt ở trên).
  let excelLink = "";
  try { excelLink = await generateExportLink(supa, session, event); }
  catch (e) { console.error("generateExportLink:", e); }

  const subject = `[Đặt hàng] ${EVENT_TITLE[event]}: ${session.ten_dot} (${mien})`;
  const body = [
    EVENT_TITLE[event] + ".",
    "",
    "Đợt: " + (session.ten_dot || "-"),
    "Miền: " + mien,
    session.loai_hang ? "Loại hàng: " + loaiHangLabel(session.loai_hang) : "",
    groups ? "Nhóm sản phẩm: " + groups : "",
    "Người tạo đợt: " + (session.tao_boi || "-"),
    meta.actor ? "Người thao tác: " + meta.actor : "",
    meta.reason ? "Lý do từ chối: " + meta.reason : "",
    (meta.dm || meta.po) ? "DM/PO: " + (meta.dm || "-") + " / " + (meta.po || "-") : "",
    appLink ? "Mở app: " + appLink : "",
    excelLink ? `Tải Excel (link dùng trong ${EXPORT_LINK_DAYS} ngày): ` + excelLink : "",
  ].filter((x) => x !== "").join("\n")
    + (meta.changes && meta.changes.length
      ? "\n\n" + meta.changes.join("\n") : "")
    // Đợt đã duyệt: nhắc Sale Support bước tiếp theo (cách 1 dòng, in đậm — notify-sender đổi **...** thành <b>).
    + (event === "MANAGER_APPROVE" ? "\n\n**Sale Support tạo Đề nghị mua hàng (DM) để tiếp tục đặt hàng**" : "")
    + (event === "MANAGER_UPDATE" ? "\n\n**Sale Support / Mua hàng cập nhật DM, PO theo số liệu mới**" : "");

  await supa.schema("shared").from("notifications").insert({
    app: "order", event, to_emails: to, subject, body, channel: "email",
  });
}

// Manager sửa SL đặt hàng ở đợt đã duyệt: so DB sau khi lưu với số cũ, có mã đổi thì gửi mail
// MANAGER_UPDATE (cùng người nhận như MANAGER_APPROVE) kèm danh sách "mã: cũ -> mới".
// Mail chỉ dùng ASCII cho ký hiệu (->, ...) vì webmail caotoc24 hiển thị kém ký tự đặc biệt.
async function notifyQtyUpdate(supa: SupabaseClient, u: any, sessionId: string, oldQty: Record<string, number>) {
  const [session, after] = await Promise.all([
    supa.schema("app_order").from("order_sessions").select("*").eq("session_id", sessionId).maybeSingle().then((r) => lay(r, "đợt")),
    docDongDot(supa, sessionId, "ma_bravo, sl_dat_hang"),
  ]);
  if (!session) return;
  const changed = after
    .map((r: any) => ({ ma: r.ma_bravo, from: oldQty[r.ma_bravo] || 0, to: num(r.sl_dat_hang) }))
    .filter((c) => c.from !== c.to);
  if (!changed.length) return;
  const names: Record<string, string> = {};
  const mas = changed.map((c) => c.ma);
  for (let i = 0; i < mas.length; i += 500) {
    const { data } = await supa.schema("shared").from("dm_vat_tu")
      .select("ma_bravo, ten_vat_tu").in("ma_bravo", mas.slice(i, i + 500));
    (data || []).forEach((v: any) => { names[v.ma_bravo] = v.ten_vat_tu || ""; });
  }
  const MAX_LINES = 50;
  const fmtN = (n: number) => n.toLocaleString("vi-VN");
  const lines = changed.slice(0, MAX_LINES)
    .map((c) => `- ${c.ma}${names[c.ma] ? " " + names[c.ma] : ""}: ${fmtN(c.from)} -> ${fmtN(c.to)}`);
  if (changed.length > MAX_LINES) lines.push(`... và ${changed.length - MAX_LINES} mã khác (xem file Excel)`);
  lines.unshift(`SL đặt hàng thay đổi (${changed.length} mã):`);
  await notifyEvent(supa, session, "MANAGER_UPDATE", { actor: u.username, changes: lines });
}

// Chuyển trạng thái đích -> mã sự kiện (chỉ các bước có người cần nhận).
const STATUS_EVENT: Record<string, string> = {
  SUBMITTED: "SUBMIT", PM_APPROVED: "PM_APPROVE", APPROVED: "MANAGER_APPROVE",
};

// Mọi dòng của 1 đợt. Đọc theo trang (PostgREST cắt ở 1.000 dòng) và báo lỗi khi đọc hỏng: coi lỗi
// đọc là "đợt không có dòng nào" thì đợt sẽ được duyệt với số liệu thiếu.
async function docDongDot(supa: SupabaseClient, sessionId: string, cols = "*"): Promise<any[]> {
  const out: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supa.schema("app_order").from("order_items").select(cols)
      .eq("session_id", sessionId).order("ma_bravo").range(from, from + 999);
    if (error) throw new Error("Đọc dòng của đợt: " + error.message);
    out.push(...(data || []));
    if (!data || data.length < 1000) return out;
  }
}

// Ghi các dòng và đổi trạng thái đợt trong 1 giao dịch (sql/29): lỗi ở đâu thì không gì được ghi.
async function luuDot(
  supa: SupabaseClient, u: any, sessionId: string, tu: string | null, dong: any[], dot: any,
): Promise<{ created: number; updated: number; deleted: number }> {
  const { data, error } = await supa.schema("app_order").rpc("fn_luu_dot", {
    p_session_id: sessionId, p_tu: tu, p_dong: dong, p_dot: dot, p_nguoi: u.username,
  });
  if (error) throw new Error(error.message);
  return data as any;
}

// Đổi trạng thái đợt, chỉ khi đợt vẫn ở trạng thái vừa đọc (người khác có thể đã duyệt trong lúc đó).
// Ghi hỏng -> ném, để không ghi nhật ký và gửi mail cho một việc chưa xảy ra.
async function doiTrangThai(supa: SupabaseClient, s: any, patch: any) {
  const { data, error } = await supa.schema("app_order").from("order_sessions").update(patch)
    .eq("session_id", s.session_id).eq("trang_thai", s.trang_thai).select("session_id");
  if (error) throw new Error("Cập nhật đợt: " + error.message);
  if (!data?.length) throw new Error("Đợt vừa được người khác xử lý. Hãy tải lại trang.");
}

async function saveAndAdvance(
  supa: SupabaseClient, u: any, sessionId: string, items: any[],
  fields: string[], fromStatus: string | string[], toStatus: string | null, actionName: string,
) {
  const session = lay(await supa.schema("app_order").from("order_sessions").select("*").eq("session_id", sessionId).maybeSingle(), "đợt");
  if (!session) throw new Error("Không tìm thấy đợt");
  const from = session.trang_thai;
  const allowed = Array.isArray(fromStatus) ? fromStatus : [fromStatus];
  if (!allowed.includes(from))
    throw new Error("Đợt đang ở trạng thái " + from + ", không thể thực hiện " + actionName);

  const slField = fields[0], noteField = fields[1];
  const isBaseEdit = slField === "sl_dat";   // chỉ cột gốc (SL yêu cầu) mới thêm/xoá dòng order_items

  // Chặn phía ghi: chỉ ghi những SKU thuộc phạm vi của user (AM: BU via dm_nhom_san_pham, PM: nhóm SP).
  let workItems = items || [];
  const grants = await getGrants(supa, u);
  const bMap = u.role === "AM" ? await buLookup(supa) : undefined;
  const visFilter = makeVisibleFilter(u.role, grants, bMap);
  if (visFilter) {
    const mas = [...new Set(workItems.map((it: any) => it.ma_bravo))];
    const info: Record<string, any> = {};
    for (let i = 0; i < mas.length; i += 500) {
      const { data, error } = await supa.schema("shared").from("dm_vat_tu")
        .select("ma_bravo, nhom_san_pham").in("ma_bravo", mas.slice(i, i + 500));
      if (error) throw new Error("Đọc danh mục vật tư: " + error.message);
      (data || []).forEach((r: any) => { info[r.ma_bravo] = r; });
    }
    workItems = workItems.filter((it: any) => info[it.ma_bravo] && visFilter(info[it.ma_bravo]));
  }

  const dong = workItems.map((it: any) => {
    const sl = num(it[slField]);
    const note = it[noteField] || "";
    const gia_tri: any = {};
    fields.forEach((f) => { if (it[f] !== undefined) gia_tri[f] = it[f]; });
    return {
      ma_bravo: it.ma_bravo, gia_tri,
      // Xoá dòng khi AM để trống hẳn (SL=0, không ghi chú) — chỉ khi đợt còn DRAFT.
      xoa: isBaseEdit && from === "DRAFT" && sl === 0 && !note,
      tao: sl > 0 || !!note,
    };
  });

  const sessPatch: any = {};
  // toStatus null (hoặc trùng from) -> chỉ lưu số liệu, GIỮ NGUYÊN trạng thái (vd AM cập nhật khi SUBMITTED).
  if (toStatus && toStatus !== from) {
    sessPatch.trang_thai = toStatus;
    // Ghi mốc thời gian cho từng bước duyệt (để hiển thị ở màn Quản lý).
    const nowIso = new Date().toISOString();
    if (toStatus === "SUBMITTED") sessPatch.ngay_yeu_cau = nowIso;        // AM xác nhận
    else if (toStatus === "PM_APPROVED") sessPatch.ngay_pm_duyet = nowIso; // PM duyệt
    else if (toStatus === "APPROVED") sessPatch.ngay_manager_duyet = nowIso; // Manager duyệt
    // Rời DRAFT (AM xác nhận / xác nhận lại sau khi bị từ chối) -> xoá lý do từ chối cũ.
    if (from === "DRAFT") {
      sessPatch.ly_do_tu_choi = null; sessPatch.nguoi_tu_choi = null;
      sessPatch.tu_choi_o_buoc = null; sessPatch.tu_choi_luc = null;
    }
  }
  const { created, updated, deleted } = await luuDot(supa, u, sessionId, from, dong, sessPatch);
  const finalStatus = toStatus || from;
  // Thông báo email cho các cấp liên quan khi THỰC SỰ chuyển trạng thái (best-effort).
  if (toStatus && toStatus !== from && STATUS_EVENT[toStatus]) {
    try { await notifyEvent(supa, session, STATUS_EVENT[toStatus], { actor: u.username }); }
    catch (e) { console.error("notifyEvent:", e); }
  }
  await audit(supa, u.username, actionName, sessionId, `+${created} ~${updated} -${deleted} → ${finalStatus}`);
  return { ok: true, created, updated, deleted, newStatus: finalStatus };
}

// ============================ ENTRY ============================
Deno.serve(async (req) => {
  const cors = corsHeadersFor(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const f = req.method === "GET" ? new URL(req.url).searchParams.get("f") : null;
    if (f) return await openExportLink(f);
    const { action, token, args } = await req.json();
    if (!action || !H[action]) throw new Error("Hành động không hợp lệ: " + action);
    const secret = Deno.env.get("TOKEN_SECRET")!;
    const user = await verifyToken(token, secret);
    const supa = createClient(
      Deno.env.get("SUPABASE_URL")!,
      (Deno.env.get("SERVICE_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"))!,
    );
    // Token còn hạn chưa đủ: tài khoản bị khoá (shared.users.active = false) phải mất quyền ngay.
    const { data: dbUser, error: userErr } = await supa.schema("shared").from("users")
      .select("active, role, bu, mien, scope, ho_va_ten").eq("username", user.username).maybeSingle();
    if (userErr) throw new Error("Lỗi kiểm tra tài khoản");
    if (!dbUser || dbUser.active === false) throw new Error("AUTH_REQUIRED");
    apQuyenHienTai(user, dbUser);
    const result = await H[action](supa, user, Array.isArray(args) ? args : []);
    return json({ ok: true, data: result }, 200, cors);
  } catch (e) {
    const msg = String(e?.message || e);
    const status = msg === "AUTH_REQUIRED" ? 401 : 400;
    return json({ error: msg }, status, cors);
  }
});

function json(obj: unknown, status: number, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(obj), {
    status, headers: { ...cors, "Content-Type": "application/json" },
  });
}