// ============ BỘ VẬT TƯ: PHÂN KHỐI & THỨ TỰ ============
// Nguồn duy nhất cho cách nhóm sản phẩm theo bộ — màn đặt hàng và file Excel dùng chung,
// nên thứ tự dòng trong Excel luôn khớp thứ tự trên màn.
import { viCmp } from './utils.js';
import { state } from './state.js';

// Chuẩn hoá tên giống normKey của order-api: thường, gộp khoảng trắng, "A - B" -> "a-b".
export const normKey = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/\s*-\s*/g, '-');

// Bộ vật tư của 1 sản phẩm (phan_loai): { bos: [tên bộ], ord } hoặc null (chưa gán bộ / vật tư lẻ).
export const boInfoOf = pl => (state.boMap && state.boMap[normKey(pl)]) || null;
export const bosOf = pl => { const i = boInfoOf(pl); return i ? i.bos : []; };

// Nhóm theo bộ chỉ khi server có trả bo_map (edge function cũ chưa có -> lùi về A→Z).
export const useBoView = () => state.viewMode === 'bo' && !!state.boMap;

// Dòng sản phẩm của 1 bộ (dm_bo_vat_tu.dong_san_pham) — '' nếu bộ không thuộc dòng nào.
export const dongOfBo = b => (state.boDong && state.boDong[normKey(b)]) || '';

export const NO_COMP = 'Chưa phân loại thành phần';
export const SHARED_DONG_LABEL = 'Dùng chung nhiều dòng';
export const SHARED_IN_DONG_LABEL = 'Dùng chung trong dòng';
export const SHARED_LABEL = 'Dùng chung nhiều bộ';
export const OTHER_LABEL = 'Vật tư riêng lẻ / chưa gán bộ';

// Chia các sản phẩm của 1 nhóm SP thành khối, mỗi sản phẩm đúng 1 khối:
//  · thuộc 1 bộ        -> khối bộ, sản phẩm theo thứ tự khai báo trong mapping
//  · thuộc >= 2 bộ     -> khối "Dùng chung nhiều bộ", chia tiếp theo thành phần (phan_loai_2)
//  · chưa gán bộ / lẻ  -> khối "Vật tư riêng lẻ / chưa gán bộ" ở cuối
// entries: [[phan_loai, items[]]]; thanhPhanOf(item) -> thành phần của 1 dòng.
// Trả { single: [[tên bộ, entries]], shared: [[thành phần, entries]], other: entries } đã sắp.
export function splitByBo(entries, thanhPhanOf = r => r.thanh_phan) {
  const single = new Map();
  const shared = new Map();
  const other = [];
  for (const [pl, items] of entries) {
    const bos = bosOf(pl);
    if (bos.length === 1) {
      if (!single.has(bos[0])) single.set(bos[0], []);
      single.get(bos[0]).push([pl, items]);
    } else if (bos.length >= 2) {
      const comp = (items.map(thanhPhanOf).find(Boolean)) || NO_COMP;
      if (!shared.has(comp)) shared.set(comp, []);
      shared.get(comp).push([pl, items]);
    } else {
      other.push([pl, items]);
    }
  }
  const byName = (a, b) => viCmp(a[0], b[0]);
  const byOrd = (a, b) => ((boInfoOf(a[0]) || {}).ord || 0) - ((boInfoOf(b[0]) || {}).ord || 0) || viCmp(a[0], b[0]);
  return {
    single: [...single.entries()].sort(byName).map(([bo, list]) => [bo, list.sort(byOrd)]),
    // Thành phần A→Z, "chưa phân loại" xuống cuối
    shared: [...shared.entries()]
      .sort((a, b) => (a[0] === NO_COMP) - (b[0] === NO_COMP) || viCmp(a[0], b[0]))
      .map(([comp, list]) => [comp, list.sort(byName)]),
    other: other.sort(byName),
  };
}

// Cấp Dòng (trên cấp Bộ): nhóm SP có ít nhất 1 bộ gán dòng thì chia theo dòng trước.
//  · mọi bộ của sản phẩm cùng 1 dòng -> vào dòng đó (bên trong chia tiếp bằng splitByBo)
//  · bộ thuộc >= 2 dòng, hoặc lẫn bộ không có dòng, hoặc chưa gán bộ -> phần còn lại ở cấp
//    nhóm (splitByBo: bộ không có dòng / "Dùng chung nhiều dòng" / riêng lẻ)
// Trả null khi nhóm không có bộ nào gán dòng (giữ cách nhóm theo bộ như cũ).
export function splitByDong(entries, thanhPhanOf = r => r.thanh_phan) {
  const list = [...entries];
  if (!state.boDong || !list.some(([pl]) => bosOf(pl).some(dongOfBo))) return null;
  const byDong = new Map();
  const rest = [];
  for (const e of list) {
    const bos = bosOf(e[0]);
    const ds = new Set(bos.map(dongOfBo));
    const d = ds.size === 1 ? [...ds][0] : '';
    if (bos.length && d) {
      if (!byDong.has(d)) byDong.set(d, []);
      byDong.get(d).push(e);
    } else {
      rest.push(e);
    }
  }
  return {
    dongs: [...byDong.entries()].sort((a, b) => viCmp(a[0], b[0])).map(([d, l]) => [d, splitByBo(l, thanhPhanOf)]),
    rest: splitByBo(rest, thanhPhanOf),
  };
}

// Trong 1 dòng chỉ có hàng dùng chung (vd mọi bộ G7 dùng chung hàng): bỏ khối "Dùng chung
// trong dòng", hiện thẳng các thành phần dưới dòng cho đỡ 1 cấp bấm.
export const skipSharedWrap = sp => !sp.single.length && !sp.other.length;

// Gom dòng theo nhóm SP (A→Z) -> sản phẩm, giữ thứ tự gốc của SKU trong mỗi sản phẩm.
function groupRows(rows) {
  const byGrp = new Map();
  for (const r of rows) {
    const g = r.nhom_hang || 'Khác';
    const pl = r.phan_loai || '(không phân loại)';
    if (!byGrp.has(g)) byGrp.set(g, new Map());
    const m = byGrp.get(g);
    if (!m.has(pl)) m.set(pl, []);
    m.get(pl).push(r);
  }
  return [...byGrp.entries()].sort((a, b) => viCmp(a[0], b[0]));
}

// Sắp dòng (Excel) đúng thứ tự màn hình đang xem; mỗi dòng kèm `khoi` (tên khối hiển thị).
//  · Theo bộ: nhóm SP A→Z -> [Dòng A→Z ->] khối bộ -> Dùng chung (theo thành phần) -> Riêng lẻ
//  · A→Z    : nhóm SP A→Z -> sản phẩm A→Z
export function orderRowsForExport(rows, thanhPhanOf = r => r.thanh_phan) {
  const out = [];
  const push = (entries, khoi) => entries.forEach(([, items]) => items.forEach(r => out.push({ row: r, khoi })));
  for (const [, plMap] of groupRows(rows)) {
    const entries = [...plMap.entries()];
    if (!useBoView()) {
      push(entries.sort((a, b) => viCmp(a[0], b[0])), '');
      continue;
    }
    // prefix: "Dòng X › " khi nằm trong 1 dòng; sharedLabel: tên khối dùng chung ('' = bỏ khối).
    const pushSplit = ({ single, shared, other }, prefix, sharedLabel) => {
      single.forEach(([bo, list]) => push(list, prefix + 'Bộ: ' + bo));
      shared.forEach(([comp, list]) => push(list, prefix + (sharedLabel ? sharedLabel + ' – ' : '') + comp));
      push(other, prefix + OTHER_LABEL);
    };
    const byDong = splitByDong(entries, thanhPhanOf);
    if (!byDong) { pushSplit(splitByBo(entries, thanhPhanOf), '', SHARED_LABEL); continue; }
    byDong.dongs.forEach(([d, sp]) => pushSplit(sp, 'Dòng: ' + d + ' › ', skipSharedWrap(sp) ? '' : SHARED_IN_DONG_LABEL));
    pushSplit(byDong.rest, '', SHARED_DONG_LABEL);
  }
  return out;
}
