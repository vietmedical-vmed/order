# PRD — Ứng dụng "Đặt hàng"

- Phiên bản tài liệu: 2.1
- Ngày cập nhật: 2026-12-10 (đồng bộ với code tới commit `d5ae8d9`)
- Chủ sở hữu sản phẩm: Vietmedical — Bộ phận Cung ứng / Kinh doanh
- Repo: `order/` (Supabase + GitHub Pages, dùng chung danh mục `shared.*` với các web app khác)

---

## 0. Lịch sử thay đổi

### 0.0 Cập nhật 2026-12-31

| Mảng | Thay đổi chính |
|---|---|
| Tạo đợt | Bắt buộc chọn **Loại hàng**: Tiêu hao (mặc định) hoặc CCDC/Thiết bị. Đợt chỉ gồm vật tư thuộc loại đã chọn (B21, sql/31). |
| Kiểm chứng gợi ý | Chỉ kiểm chứng từ mốc **2026-08**, tháng bắt đầu dùng app. Định nghĩa, logic và tiêu chuẩn đánh giá viết chi tiết ở mục 8.1. |
| Cấu hình gợi ý | Lưu cấu hình khi chưa đủ điều kiện ở mục 8.1.6 thì app cảnh báo và hỏi lại. Vẫn lưu được. |

### 0.1 Bản 2.1 (2026-11-20 → 2026-12-10)

| Mảng | Thay đổi chính |
|---|---|
| Luồng duyệt | PM sửa được SL PM duyệt ở đợt `APPROVED`. Nếu SL đổi, đợt quay về `PM_APPROVED` và Manager phải duyệt lại. Manager sửa SL đặt hàng ở đợt `APPROVED` thì hệ thống gửi email số mới (`MANAGER_UPDATE`). |
| Tên đợt | Thêm mã miền sau BU: `T{tháng}/{năm} · BU · MIỀN · …`. |
| Màn Chi tiết đặt hàng | Chế độ xem "Theo bộ / A→Z": nhóm theo Dòng sản phẩm → Bộ vật tư → "Dùng chung" (chia theo thành phần). Filter "Bộ vật tư". Thanh lọc 2 hàng: BU, Miền dạng dropdown, "Xem toàn bộ / Chỉ mã có số lượng". |
| Màn PM duyệt | PM xem đợt thấy cả 2 miền: tồn kho, chỉ số, Gợi ý tách cột Miền Bắc / Miền Nam. Nhóm cột "Thông tin thêm" (FY, DM, PO, Gợi ý) ẩn mặc định. |
| Xuất Excel | Thứ tự dòng khớp màn hình (theo bộ); thêm cột "Khối" và "Bộ vật tư"; PM xuất cột tách 2 miền. |
| Danh mục | Cột mới `shared.dm_bo_vat_tu.dong_san_pham` (sql/28), nạp từ cột "Dòng sản phẩm" của file danh mục. |
| Email | Email "Đã duyệt" có dòng nhắc in đậm "Sale Support tạo Đề nghị mua hàng (DM)". `notify-sender` gửi kèm bản HTML khi nội dung có `**…**`. |
| Bảo mật | Frontend dùng publishable key (`sb_publishable_…`) thay anon JWT. Edge Function ưu tiên secret `SERVICE_KEY` (`sb_secret_…`), chưa có thì dùng `SUPABASE_SERVICE_ROLE_KEY`. |

### 0.2 Bản 2.0 (so với 1.0 ngày 2026-09-16)

| Mảng | Thay đổi chính |
|---|---|
| Đa BU | BU chuẩn hoá theo từ điển dùng chung `shared.dm_bu` (khoá = `bu_code`: `chcs`, `cttm`, `thnk`…). FK/CHECK khoá BU, nhóm SP, miền (sql/15–17). |
| Luồng duyệt | BU CTTM bỏ bước PM: Manager phê duyệt gộp 2 cấp từ `SUBMITTED`. PM tạo đợt thì đợt vào thẳng `SUBMITTED`. PM được từ chối đợt `SUBMITTED`. Manager được sửa SL đặt hàng ở đợt `APPROVED`. |
| Mua hàng | Thêm trạng thái cuối `COMPLETED`. Một đợt có nhiều PO (`order_session_po`). Manager được sửa PO/DM. Cột "Ngày đặt hàng" = ngày điền PO đầu tiên. |
| Tên đợt | Server tự đặt tên theo mẫu cố định; người dùng không nhập tên. |
| Chủ sở hữu ĐKLH | Đợt Miền Nam nhóm Khớp UOC / NSK Arthrex phải chọn chủ sở hữu ĐKLH (xuất xứ); tồn kho và gợi ý tính theo lô của chủ sở hữu đó. |
| AM | Một AM phụ trách được nhiều miền (`users.mien = "MB, MN"`). |
| Thông báo | Email tự động ở mỗi bước (outbox `shared.notifications` + Edge Function `notify-sender`, SMTP hoặc Zimbra SOAP). Email kèm deep-link mở đợt và link tải Excel. Admin quản lý email người nhận trong app. |
| Chỉ số | TB tháng TH: mã "Hay sử dụng" dùng cửa sổ 6 tháng, còn lại 12 tháng. Mã ngoài CH&CS lấy SL thực hiện từ hoá đơn (`app_sale.hoa_don_bovattu`). Hàng đi đường / ký gửi lưu lịch sử theo snapshot. |
| Màn hình mới | Báo cáo đặt hàng (theo tháng), Kiểm chứng gợi ý (backtest, Admin), Cấu hình hệ thống chia 3 tab con. |
| Quản lý đợt | Nhóm theo tháng, nhóm cột "Tiến trình" thu gọn được, cột Tạo bởi / Chủ sở hữu / TT đặt hàng, header dính + thanh cuộn ngang phía trên, xuất Excel danh sách đợt. |
| Bảo mật | Kiểm tra `shared.users.active` ở mọi request. Mật khẩu chỉ kiểm và đặt qua hàm trong database, app không đọc hash. |
| Đã bỏ | Trạng thái `CLOSED` và nút "Chốt đợt"; ô "Ngày đóng đợt" khi tạo đợt; tính năng "SKU tồn thấp"; tự điền gợi ý vào SL yêu cầu. |

---

## 1. Tổng quan (Overview)

Ứng dụng "Đặt hàng" là web app SPA phục vụ quy trình **đề xuất — duyệt — đặt hàng vật tư y tế** cho khối Cung ứng của Vietmedical. Hệ thống thay thế Google Sheets + Apps Script cũ. Toàn bộ nghiệp vụ chạy trên **Supabase (Postgres + Edge Functions)**, dùng **danh mục chung** (`shared.dm_*`, `shared.users`) với các app nội bộ khác. Frontend là HTML tĩnh + ES modules, host trên GitHub Pages, không cần bundler.

Sản phẩm hiện tại hỗ trợ:
- Nhiều **BU** (CH&CS, CTTM & CTUT, THNS & CSVT…). Mỗi đợt gắn 1 BU, 1 miền (MB/MN), một hoặc nhiều nhóm sản phẩm, và (khi bắt buộc) 1 chủ sở hữu ĐKLH.
- Luồng duyệt: **AM đề xuất → PM duyệt → Manager phê duyệt → Mua hàng nhập PO → Hoàn thành**. BU CTTM: Manager duyệt gộp thay PM.
- Gợi ý số lượng đặt: `(k1·TB tháng TH + k2·TB tháng KH) × (số tháng đặt + Safety stock) − Tổng tồn`, tính ở mức sản phẩm rồi phân bổ về SKU theo `%SD`. Safety stock là số tháng, cấu hình theo nhóm sản phẩm.
- Cấu hình danh mục (bật/tắt đặt hàng, mức độ sử dụng) và cấu hình công thức (mặc định + override theo nhóm sản phẩm gồm cả Safety stock, có lịch sử phiên bản).
- Email thông báo tự động theo từng bước, kèm link mở đợt và link tải Excel.
- Báo cáo đặt hàng theo tháng; công cụ kiểm chứng (backtest) công thức gợi ý.
- Nhật ký (audit log) mọi thao tác.

Mục tiêu: chuẩn hoá dữ liệu đặt hàng vào Postgres, bỏ phụ thuộc bảng tính, mở rộng cho nhiều BU, và làm nguồn dữ liệu cho báo cáo tồn kho / dự báo mua hàng.

---

## 2. Bối cảnh & Vấn đề (Background & Problem)

### 2.1 Bối cảnh
Trước đây quy trình đặt hàng chạy trên Google Sheets + Apps Script:
- Mỗi đợt là 1 tab riêng. Dữ liệu chép tay giữa Area Manager, Product Manager, Manager và Mua hàng.
- Công thức gợi ý cứng trong bảng tính, không có lịch sử phiên bản.
- Danh mục vật tư (Mã Bravo, giá, nhóm, phân loại) trùng lặp giữa nhiều bảng tính, dễ lệch.
- Tồn kho từ ERP Bravo xuất Excel định kỳ và ghép thủ công.

### 2.2 Vấn đề chính
1. **Xung đột dữ liệu**: mã, tên, giá, phân loại giữa các bảng tính không đồng bộ.
2. **Không có phân quyền thực sự**: ai vào sheet cũng sửa được ngoài phạm vi.
3. **Không có lịch sử duyệt**: khó truy vết ai duyệt số nào, khi nào, vì sao từ chối.
4. **Công thức không phiên bản hoá**: đổi hệ số thì không tra lại được gợi ý của đợt cũ.
5. **Không mở rộng đa BU**: bảng tính gốc chỉ phục vụ CH&CS.
6. **Tồn kho không đồng bộ**: gộp DA/GU/KG thủ công, dễ tính sai "Tổng tồn".
7. **Thông báo thủ công**: các bên phải nhắn tin báo nhau khi đợt chuyển bước.

### 2.3 Mục tiêu triển khai
- Chuyển nghiệp vụ đặt hàng sang backend có kiểm soát (Postgres + Edge Functions).
- Một danh mục vật tư dùng chung (`shared.dm_vat_tu`) và một từ điển BU / miền dùng chung.
- Số hoá luồng duyệt, có audit log và email tự động; phiên bản hoá cấu hình gợi ý.
- Phục vụ nhiều BU / nhiều miền / nhiều nhóm sản phẩm.

---

## 3. Mục tiêu & Phi mục tiêu (Goals / Non-goals)

### 3.1 Mục tiêu (Goals)

**G1. Luồng đặt hàng số hoá đầu — cuối.** Từ AM tạo đề xuất tới Mua hàng nhập PO và hoàn thành đợt, tất cả trong app.

**G2. Danh mục dùng chung.** Tên / giá / NCC / phân loại SKU chỉ ở `shared.dm_vat_tu`. BU và miền chỉ ở từ điển `shared.dm_bu` / `shared.dm_mien`. App giữ thêm thuộc tính đặt hàng (`dat_hang`, `muc_do_sd`) trên chính `dm_vat_tu`. Cột `dm_vat_tu.safety_stock` không còn dùng trong app order (app khác vẫn đọc nên giữ cột).

**G3. Phân quyền theo phạm vi.** AM theo miền + BU. PM theo `scope` (nhóm sản phẩm phụ trách). Mọi role có thể bị giới hạn thêm theo `users.nhom_san_pham`. Server chặn cả đọc và ghi ngoài phạm vi.

**G4. Gợi ý minh bạch và phiên bản hoá.** Công thức mặc định + override theo nhóm sản phẩm, có `order_config_log`. Tooltip công thức trên từng cột chỉ số. Có công cụ backtest để đánh giá công thức.

**G5. Đa BU / đa miền / chủ sở hữu ĐKLH.** Đợt có `bu`, `mien`, `nhom_san_pham`, `csh_dklh`.

**G6. Thông báo tự động.** Mỗi lần đợt chuyển bước, người liên quan nhận email.

**G7. Audit log đầy đủ.** Mọi thay đổi trạng thái, số lượng, PO, cấu hình, đăng nhập đều ghi vào `app_order.audit_log`.

**G8. Hiệu năng.** Gộp tồn kho / usage / indicator bằng RPC Postgres. RPC nặng dùng kết nối Postgres trực tiếp để tránh giới hạn 8 giây của PostgREST.

**G9. Bảo mật.** RLS bật toàn bộ, deny anon. Edge Function dùng `service_role`. Token HMAC-SHA256 TTL 8 giờ. Mật khẩu lazy migrate lên PBKDF2 (210k vòng). Rate limit đăng nhập. Khoá tài khoản có hiệu lực ngay.

### 3.2 Phi mục tiêu (Non-goals)

- **Không quản lý PO đầy đủ**: chỉ lưu số PO / số đề nghị mua hàng do Mua hàng nhập; không tạo chứng từ PO.
- **Không lập hoá đơn / thanh toán.**
- **Không thay thế Bravo ERP**: tồn kho, giá, mã hàng vẫn từ Bravo (nạp qua script).
- **Không phải hệ thống dự báo ML**: gợi ý là công thức tuyến tính có hệ số.
- **Không có mobile app riêng**: chỉ web responsive.
- **Không sửa đồng thời nhiều người**: "ai lưu sau thắng" (trừ bước hoàn thành đợt có khoá theo trạng thái).

---

## 4. Đối tượng người dùng & Phân quyền (Personas & Roles)

### 4.1 Personas

| Persona | Vai trò | Nhu cầu chính |
|---|---|---|
| **AM (Area Manager)** | Đề xuất SL đặt cho miền mình phụ trách (1 hoặc nhiều miền) | Tạo đợt, nhập `sl_dat`, sửa tới khi PM duyệt, hủy khi cần |
| **PM (Product Manager)** | Duyệt SL theo nhóm sản phẩm | Chỉ thấy/sửa SKU trong `scope`, nhập `sl_duyet`, so tồn / chỉ số 2 miền, từ chối đợt về AM, tự tạo đợt, sửa SL ở đợt đã duyệt (gửi Manager duyệt lại) |
| **MANAGER** | Phê duyệt cuối | Nhập `sl_dat_hang`, phê duyệt hoặc từ chối; BU CTTM duyệt gộp thay PM; sửa SL đặt hàng ở đợt đã duyệt; sửa PO |
| **PURCHASING** | Mua hàng | Theo dõi đợt từ `SUBMITTED`; nhập PO + đề nghị mua hàng (DM); hoàn thành đợt |
| **ADMIN** | Quản trị hệ thống | Cấu hình công thức, email, chỉ số; ghi đè số liệu; backtest; xem nhật ký |

### 4.2 Bảng phân quyền theo hành động

Role gốc trong `shared.users.role` được map sang mã nội bộ (`ROLE_MAP` trong `supabase/functions/order-api/index.ts`):
`admin→ADMIN`, `manager→MANAGER`, `area_manager / sale_manager / ps→AM`, `product_manager→PM`, `purchasing→PURCHASING`. Role khác bị chặn.

| Hành động | AM | PM | MANAGER | ADMIN | PURCHASING |
|---|:-:|:-:|:-:|:-:|:-:|
| Tạo đợt 1 miền | ✅ miền mình | ✅ nhóm trong scope, vào thẳng `SUBMITTED` | ❌ | ✅ | ❌ |
| Tạo đợt cả 2 miền | ❌ | ✅ | ❌ (xem R9) | ✅ | ❌ |
| Nhập `sl_dat` | ✅ `DRAFT` / `SUBMITTED` | ❌ | ❌ | ✅ ghi đè | ❌ |
| PM duyệt (`sl_duyet`) | ❌ | ✅ `SUBMITTED`; sửa tiếp ở `PM_APPROVED` và `APPROVED` | ✅ chỉ BU CTTM ở `SUBMITTED` | ✅ | ❌ |
| Manager phê duyệt (`sl_dat_hang`) | ❌ | ❌ | ✅ `PM_APPROVED`; sửa tiếp ở `APPROVED` | ✅ | ❌ |
| Từ chối (trả `DRAFT`) | ❌ | ✅ khi `SUBMITTED` | ✅ khi `PM_APPROVED` (CTTM: cả `SUBMITTED`) | ✅ | ❌ |
| Hủy đợt | ✅ `DRAFT` / `SUBMITTED` miền mình | ❌ | ❌ | ✅ | ❌ |
| Thêm / xóa PO, Hoàn thành đợt | ❌ | ❌ | ❌ | ✅ | ✅ |
| Sửa PO / DM / ghi chú PO | ❌ | ❌ | ✅ | ✅ | ✅ |
| Xuất Excel đợt (mọi trạng thái) | ✅ | ✅ | ✅ | ✅ | ✅ |
| Xem "Quản lý đặt hàng" | ✅ chỉ xem | ✅ | ✅ | ✅ | ✅ chỉ xem + PO |
| Danh mục đặt hàng (`saveCatalog`) | ❌ | ✅ SKU trong scope | ✅ | ✅ | ❌ |
| Báo cáo đặt hàng | ✅ | ✅ | ✅ | ✅ | ✅ |
| Cấu hình hệ thống (công thức, email, chỉ số) | ❌ | ✅ chỉ tab Công thức: sửa Số tháng đặt + Safety stock nhóm trong scope | ❌ | ✅ | ❌ |
| Kiểm chứng gợi ý | ❌ | ❌ | ❌ | ✅ | ❌ |
| Tab Nhật ký | ❌ | ❌ | ❌ | ✅ | ❌ |

### 4.3 Phạm vi dữ liệu

- **AM**: thấy đợt có `mien` thuộc danh sách miền của mình. `users.mien` nhận nhiều giá trị (`"MB, MN"`); rỗng / `BOTH` / `ALL` = mọi miền. Đợt lọc thêm theo `users.bu`.
- **PM**: `scope` là danh sách nhóm sản phẩm, phân tách bằng `,` hoặc `;`, so khớp không phân biệt hoa/thường. Đợt "tất cả nhóm" vẫn hiện.
- **Mọi role**: nếu `users.nhom_san_pham` có giá trị thì danh sách đợt và nhóm sản phẩm bị giới hạn theo đó.
- **MANAGER**: thấy đợt từ `SUBMITTED` trở đi (để duyệt gộp CTTM).
- **PURCHASING**: thấy đợt từ `SUBMITTED` trở đi (theo dõi), thao tác ở `APPROVED` / `COMPLETED`.
- **ADMIN**: toàn quyền; `adminSaveItems` ghi đè bất kỳ cột số lượng nào ở bất kỳ trạng thái nào, không đổi trạng thái.
- Server đọc `bu`, `scope`, `nhom_san_pham` trực tiếp từ `shared.users` ở mỗi request, nên thay đổi quyền có hiệu lực ngay, không chờ token hết hạn.

---

## 5. Luồng nghiệp vụ chính (User Flows)

### 5.1 Trạng thái đợt (`order_sessions.trang_thai`)

```
     AM tạo                        PM tạo
DRAFT ──────────► SUBMITTED ◄───────────────
  ▲  AM xác nhận    │      │
  │                 │      │ BU CTTM: Manager phê duyệt gộp
  │  PM từ chối ◄───┤      │
  │                 │ PM duyệt
  │                 ▼      │
  │            PM_APPROVED │
  │ Manager từ chối ◄─┤    │
  │                   │ Manager phê duyệt
  │                   ▼    ▼
  │                 APPROVED  (Manager vẫn sửa được SL đặt hàng)
  │                   │   └── PM đổi SL PM duyệt ──► PM_APPROVED (Manager duyệt lại)
  │                   │ Mua hàng nhập ≥ 1 PO, bấm "Hoàn thành đợt"
  │                   ▼
  │                 COMPLETED (Hoàn thành)
  │
  └── CANCELED (AM hủy khi còn DRAFT / SUBMITTED)
```

- Trạng thái cuối: `COMPLETED` và `CANCELED`.
- Từ chối luôn trả về `DRAFT`, xoá `ngay_pm_duyet` / `ngay_manager_duyet`, ghi `ly_do_tu_choi`, `nguoi_tu_choi`, `tu_choi_o_buoc` (`PM` / `Manager` / `Manager (CTTM)`), `tu_choi_luc`.
- Khi AM xác nhận lại từ `DRAFT`, các cột từ chối cũ bị xoá.
- `CLOSED` đã bỏ; code chỉ còn đọc giá trị này cho dữ liệu cũ.

### 5.2 Luồng chính

**F1. Tạo đợt**
1. Người dùng bấm "Tạo đợt mới", chọn miền (1 miền hoặc cả 2 miền), BU (mặc định `users.bu`), một hoặc nhiều nhóm sản phẩm (hoặc "Tất cả nhóm"). Danh sách nhóm lọc theo BU đã chọn. Bắt buộc chọn **Loại hàng**: Tiêu hao (mặc định) hoặc CCDC/Thiết bị — xem B21.
2. Đợt Tiêu hao có miền + nhóm thuộc phạm vi chủ sở hữu ĐKLH (hiện tại: Miền Nam, nhóm Khớp UOC hoặc NSK Arthrex), bắt buộc chọn chủ sở hữu. Danh sách chủ sở hữu = các CSH đang có lô Tiêu hao thuộc nhóm sản phẩm đã chọn (không chọn nhóm = mọi nhóm của BU); đổi nhóm thì danh sách đổi theo, server từ chối CSH ngoài danh sách; không có lựa chọn "Không có thông tin". Đợt CCDC/Thiết bị không chọn chủ sở hữu.
3. Server tự đặt tên đợt (form chỉ hiện bản xem trước):
   `T{tháng}/{năm} · {MÃ BU} · {MIỀN} · {nhóm SP | Tất cả nhóm} [· CCDC/Thiết bị | · CSH {chủ sở hữu}] · Đợt {n}`
   - Đợt Tiêu hao không ghi loại hàng vào tên.
   - Tháng/năm theo giờ Việt Nam. Hơn 3 nhóm: 2 nhóm đầu + `+N`. Miền ghi mã `MB` / `MN`.
   - `n` = số đợt lớn nhất cùng phần đầu + 1. Cặp đợt MB/MN tạo cùng lúc chỉ khác phần miền, dùng chung số `n`.
4. AM / Admin tạo: đợt ở `DRAFT`. PM tạo: đợt vào thẳng `SUBMITTED` (`ngay_yeu_cau` = lúc tạo), nhóm phải nằm trong scope của PM.
5. Tạo cả 2 miền: tạo đợt MN trước (có thể bị từ chối vì thiếu CSH), rồi MB.

**F2. AM nhập SL yêu cầu**
1. AM mở màn "Chi tiết đặt hàng". Danh mục = `dm_vat_tu` có `dat_hang = true`, lọc theo phạm vi AM + nhóm + loại hàng của đợt.
2. AM tự nhập `sl_dat` và `ghi_chu_dat` (gợi ý chỉ hiển thị, không tự điền vào ô).
3. "Xác nhận" (`amConfirm`): `DRAFT → SUBMITTED`, ghi `ngay_yeu_cau`, gửi email `SUBMIT`.
4. Khi `SUBMITTED` mà PM chưa duyệt: AM vẫn sửa được ("Cập nhật SL yêu cầu", audit `AM_UPDATE`), trạng thái giữ nguyên.

**F3. PM duyệt**
1. PM mở đợt `SUBMITTED`, chỉ thấy SKU trong scope.
2. Nhập `sl_duyet`, `ghi_chu_duyet`. "Xác nhận" (`pmConfirm`): `SUBMITTED → PM_APPROVED`, ghi `ngay_pm_duyet`, gửi email `PM_APPROVE`.
3. Khi `PM_APPROVED` và Manager chưa duyệt: PM vẫn sửa được (`PM_UPDATE`).
3a. Khi `APPROVED` (chưa có PO): PM vẫn sửa được ("Cập nhật & gửi Manager duyệt lại", audit `PM_EDIT_APPROVED`, có hộp xác nhận).
   - Nếu có SL thay đổi: đợt về `PM_APPROVED`, ghi lại `ngay_pm_duyet`, xoá `sl_dat_hang` của các dòng đã đổi (màn Manager điền sẵn từ SL PM mới), gửi email `PM_APPROVE` cho Manager.
   - Nếu chỉ sửa ghi chú: đợt giữ `APPROVED`.
   - Đợt `COMPLETED` khoá với PM.
3b. **Màn PM xem 2 miền**: đợt thuộc 1 miền, nhưng PM cần biết tồn và chỉ số miền kia để quyết định mua mới hay điều chuyển. Khi PM mở đợt MB/MN, server trả thêm dữ liệu miền kia (`other`, `other_mien`), cùng ngày chốt tồn với đợt, không khoá theo CSH. Màn hình tách các cột Kho DA, Ký gửi, Kho GU, Đi đường, Tổng tồn, %SD, TB tháng TH, TB tháng KH, MoI, Gợi ý thành 2 cột con "Miền Bắc" / "Miền Nam"; cột của miền đợt được tô nổi.
4. "Phê duyệt nhanh" ở màn Quản lý (`approveSession`): chép `sl_duyet ← sl_dat` và chuyển bước.
5. "Từ chối" (bắt buộc lý do): đợt về `DRAFT` cho AM sửa, gửi email `REJECT`.
6. Cho phép xác nhận khi SL = 0 nếu có ghi chú.

**F4. Manager phê duyệt**
1. Đợt `PM_APPROVED`: Manager nhập `sl_dat_hang` (mặc định chép từ `sl_duyet`). "Phê duyệt" (`managerApprove`): `→ APPROVED`, ghi `ngay_manager_duyet`, gửi email `MANAGER_APPROVE`. Hoặc "Từ chối" (bắt buộc lý do).
2. **BU CTTM** (mọi nhóm SP của đợt thuộc BU `cttm`): không có PM. Manager mở đợt `SUBMITTED`, sửa `sl_duyet`, bấm "Phê duyệt" (`managerApproveCttm`): lưu `sl_duyet`, chép sang `sl_dat_hang`, đẩy thẳng `APPROVED`.
3. Đợt `APPROVED`: Manager vẫn sửa `sl_dat_hang` ("Cập nhật SL đặt hàng", audit `MANAGER_EDIT_APPROVED`), trạng thái giữ nguyên. Nếu có SL thay đổi, hệ thống gửi email `MANAGER_UPDATE` liệt kê từng mã "mã tên: cũ -> mới" (tối đa 50 mã, còn lại xem file Excel) và nhắc cập nhật DM / PO. Chỉ sửa ghi chú thì không gửi. Đợt `COMPLETED` khoá với Manager (chỉ Admin ghi đè).

**F5. Mua hàng nhập PO → Hoàn thành đợt**
1. Mua hàng mở đợt `APPROVED`, xuất Excel nếu cần, tạo DM + PO bên Bravo.
2. Mở "Nhập PO". Mỗi dòng PO (`addSessionPO`) gồm `po` (bắt buộc, không trùng trong đợt), `de_nghi_mua_hang`, `ghi_chu`. Xóa bằng `deleteSessionPO`.
3. "Hoàn thành đợt" (`completeSession`) cần ≥ 1 PO. Có thể nhập PO ngay trong form rồi hoàn thành, không phải bấm "+ Thêm PO" trước. `APPROVED → COMPLETED`, lưu `nguoi_mua_hang`, `ngay_mua_hang`, gửi email `PURCHASE`. Cập nhật có điều kiện theo trạng thái: hai người bấm cùng lúc thì chỉ một người thành công.
4. Đợt `COMPLETED` vẫn thêm/xóa PO được nhưng phải còn ≥ 1 PO; không đổi trạng thái, không gửi email.
5. Sửa PO đã có (`updateSessionPO`): Mua hàng, Manager, Admin; đợt `APPROVED` hoặc `COMPLETED`. Audit `PO_UPDATE` ghi giá trị cũ → mới.
6. `order_sessions.po` / `de_nghi_mua_hang` là cột tóm tắt ("PO1; PO2"), server ghi lại sau mỗi lần thêm/sửa/xóa PO.
7. **Ngày đặt hàng** = ngày điền PO đầu tiên (`min(order_session_po.tao_luc)`).

**F6. Danh mục đặt hàng (Admin / Manager / PM)**
1. Phạm vi lọc: Admin / Manager dùng cây BU > Nhóm SP ở cột trái; PM dùng hàng chip các nhóm mình phụ trách kèm dòng tóm tắt. Mỗi mục hiện số SKU đang đặt / tổng và chấm cam khi có thay đổi chưa lưu.
2. Thanh lọc: tìm theo mã Bravo / code NCC / tên hàng / sản phẩm (tô sáng chữ khớp); trạng thái Tất cả / Đang đặt / Chưa đặt / Chưa lưu; Mở / Gập tất cả; Đặt hết / Bỏ hết vật tư đang lọc.
3. SKU nhóm theo Sản phẩm (dòng cha gập/mở, ABC tiếng Việt). Dòng cha có checkbox đặt cả sản phẩm, thanh tiến độ, số chưa lưu và "Gán mức độ…" cho cả sản phẩm. Chỉ vẽ dòng con của nhóm đang mở; đang tìm kiếm hoặc lọc còn ≤ 80 dòng thì tự mở hết.
4. Sửa `dat_hang` bằng công tắc, `muc_do_sd` bằng 3 nút Hay / Ít / Hiếm ("Hay sử dụng" / "Ít sử dụng" / "Hiếm khi sử dụng"; bấm lại nút đang chọn để bỏ). PM chỉ thấy và sửa SKU trong scope. Safety stock cấu hình theo nhóm sản phẩm ở tab Cấu hình.
5. Thanh lưu dính đáy (số thay đổi, Hoàn tác, Lưu). Rời tab khi còn thay đổi chưa lưu phải xác nhận. Lưu (`saveCatalog`): gom patch giống nhau, UPDATE theo lô 200 SKU.

**F7. Cấu hình hệ thống (Admin; PM giới hạn)** — 3 tab con, mỗi tab có thanh lưu dính đáy. PM chỉ thấy tab Công thức gợi ý, chỉ thấy nhóm trong scope, chỉ sửa Số tháng đặt và Safety stock của nhóm; mặc định chỉ xem. Server (`saveConfig`) giữ nguyên mọi giá trị khác khi PM lưu.
1. **Công thức gợi ý**: `k1`, `k2`, `so_thang_dat_default`, `leadtime_thang_default`, `safety_stock_default` (mặc định 1 tháng) + override theo nhóm sản phẩm (`k1`, `k2`, leadtime, số tháng đặt, Safety stock theo tháng; trống = dùng mặc định). Lưu (`saveConfig`) cập nhật `app_config.goi_y` và thêm 1 dòng `order_config_log`. Trước khi lưu, app đối chiếu điều kiện đổi cấu hình và cảnh báo nếu chưa đủ (B23).
2. **Email thông báo**: danh sách user, sửa email nhận (`shared.users.email`, nhiều email ngăn bằng `,` hoặc `;`).
3. **Dữ liệu & chỉ số**: thông tin lần tính cache gần nhất và nút "Tính lại chỉ số" (`refreshIndicators` → RPC `refresh_usage_indicators`).

**F8. Đăng nhập / đổi mật khẩu**
1. `order-login`: rate limit theo (username, IP), cửa sổ 15 phút → tra `shared.users` → kiểm mật khẩu bằng hàm database `shared.kiem_tra_mat_khau`. App không đọc hash.
2. Mật khẩu đổi ở app khác có hiệu lực ngay, vì mọi app kiểm bằng cùng một hàm.
3. Token `payload.sig` HMAC-SHA256 TTL 8 giờ. Payload: `username, ho_ten, role, mien, bu, scope, exp`.
4. Mọi request API kiểm tra `shared.users.active`; tài khoản bị khoá mất quyền ngay.
5. Đổi mật khẩu trong app: gọi `shared.dat_mat_khau`, tối thiểu 8 ký tự.

### 5.3 Luồng phụ

- **Xuất Excel đợt** (`exportOrderData`): mọi role, mọi trạng thái. Tên file `<tên đợt>_<trạng thái>.xlsx`. Có 3 cột ghi chú (AM / PM / Manager); không có ĐVT / Đơn giá / Thành tiền.
  - Thứ tự dòng theo chế độ xem đang chọn ("Theo bộ" hoặc A→Z), khớp màn hình (`js/bo-order.js` dùng chung).
  - Khi có dữ liệu bộ: thêm cột "Khối" (khối chứa dòng trên màn, có tiền tố "Dòng: … ›") và "Bộ vật tư" (mọi bộ chứa sản phẩm).
  - PM xuất từ đợt: cột tồn / chỉ số / Gợi ý tách "- Miền Bắc" / "- Miền Nam", tên file thêm `_2-mien`.
- **Xuất Excel danh sách đợt** (màn Quản lý): 1 dòng / đợt theo bộ lọc hiện tại, tiêu đề cột khớp bảng, có Số PO, PO, DM, người/ngày hoàn thành, ngày đặt hàng.
- **Deep-link**: `?session=<id>&mien=<MB|MN>` mở thẳng đợt (dùng trong email).
- **Nhật ký** (`loadAuditLog`): lọc theo user / action / đợt, tối đa 200 dòng.
- **Admin ghi đè** (`adminSaveItems`): sửa `sl_dat / sl_duyet / sl_dat_hang` ở mọi trạng thái, chỉ ghi ô đã sửa.

---

## 6. Yêu cầu chức năng (Functional Requirements)

### 6.1 Danh sách action Edge Function `order-api`

Gọi qua `POST /functions/v1/order-api`, body `{ action, token, args:[...] }`. Handler nằm trong object `H` của `supabase/functions/order-api/index.ts`.

| Action | Mô tả | Quyền |
|---|---|---|
| `getCurrentUser` / `logout` / `auditPing` | Thông tin user, ghi LOGOUT, healthcheck | Mọi role |
| `listProductGroups` | Nhóm SP cho form tạo đợt (lọc theo BU) | Mọi role |
| `listCshOptions` | Miền/nhóm bật CSH + danh sách chủ sở hữu theo từng nhóm | Mọi role |
| `listBU` | BU từ `shared.dm_bu` (bỏ BU không active / test) | Mọi role |
| `getConfig` / `saveConfig` / `listConfigLog` | Cấu hình gợi ý + lịch sử | get: mọi role; save/log: ADMIN |
| `listUserEmails` / `saveUserEmails` | Email nhận thông báo | ADMIN |
| `refreshIndicators` / `indicatorsInfo` | Tính lại / xem cache `usage_indicators` | ADMIN |
| `backtestGoiY` | Kiểm chứng gợi ý tại 1–12 mốc `YYYY-MM` | ADMIN |
| `listCatalog` / `saveCatalog` | Danh mục đặt hàng | ADMIN / MANAGER / PM (scope) |
| `listSessions` | Danh sách đợt + stats + ngày đặt hàng + họ tên người tạo | Mọi role (theo phạm vi) |
| `loadOrderScreen` | Nạp màn Chi tiết đặt hàng: rows (kèm `thanh_phan`), session, editContext, `bo_map` (sản phẩm → bộ), `bo_dong` (bộ → dòng); PM mở đợt nhận thêm `other` / `other_mien` (tồn, chỉ số, Gợi ý miền kia) | Mọi role |
| `createSession` / `createSessionBoth` | Tạo đợt 1 miền / cả 2 miền | Xem 4.2 |
| `amConfirm` | Lưu `sl_dat`; `DRAFT→SUBMITTED` hoặc giữ `SUBMITTED` | AM / ADMIN |
| `pmConfirm` | Lưu `sl_duyet`; `SUBMITTED→PM_APPROVED`, giữ `PM_APPROVED`, hoặc `APPROVED→PM_APPROVED` khi SL đổi | PM / ADMIN |
| `managerApprove` | Lưu `sl_dat_hang`; `PM_APPROVED→APPROVED` hoặc giữ `APPROVED` (gửi `MANAGER_UPDATE` khi SL đổi) | MANAGER / ADMIN |
| `managerApproveCttm` | Duyệt gộp CTTM `SUBMITTED→APPROVED` | MANAGER / ADMIN |
| `approveSession` | Phê duyệt nhanh (chép cột bước trước) | PM / MANAGER / ADMIN |
| `rejectSession` | Từ chối, về `DRAFT`, bắt buộc lý do | PM / MANAGER / ADMIN |
| `cancelSession` | Hủy đợt | AM / ADMIN |
| `listSessionPOs` | Danh sách PO của đợt | Mọi role |
| `addSessionPO` / `deleteSessionPO` | Thêm / xóa PO | PURCHASING / ADMIN |
| `updateSessionPO` | Sửa PO / DM / ghi chú | PURCHASING / MANAGER / ADMIN |
| `completeSession` | Hoàn thành đợt (cần ≥ 1 PO) | PURCHASING / ADMIN |
| `adminSaveItems` | Ghi đè số lượng | ADMIN |
| `exportOrderData` | Dữ liệu xuất Excel đợt | Mọi role |
| `loadOrderReport` | Báo cáo SL đặt hàng theo tháng | Mọi role (theo phạm vi) |
| `loadAuditLog` / `resolveAuditMeta` | Nhật ký + map username/đợt sang tên | Mọi role (AM chỉ của mình) |
| `debugTbKh` | Soi TB KH của 1 SKU | Nội bộ |

Edge Function khác:
- `order-login`: đăng nhập, đổi mật khẩu.
- `notify-sender`: gửi email từ outbox (xem 6.4).

### 6.2 Yêu cầu theo màn hình

Thanh điều hướng: Chi tiết đặt hàng · Quản lý đặt hàng · Danh mục đặt hàng · Báo cáo đặt hàng · Kiểm chứng gợi ý · Cấu hình hệ thống · Nhật ký. Tab ẩn theo quyền (xem 4.2). Bộ lọc nằm trên header, phía trên các tab.

**Bộ lọc chung Phân loại** (`js/loai-hang.js`): thẻ trượt Tiêu hao | CCDC/Thiết bị ở cuối hàng tab. Mở app là Tiêu hao, giữ nguyên khi chuyển tab; ẩn ở Cấu hình và Nhật ký.
- Chi tiết đặt hàng: chưa mở đợt thì bảng thông tin chỉ gồm vật tư thuộc loại đang chọn. Mở đợt thì thẻ theo loại hàng của đợt; đổi thẻ khi đang mở đợt là thoát đợt (hỏi lại nếu có số chưa lưu).
- Quản lý đặt hàng: lọc đợt theo loại hàng, cả file Excel danh sách. Đợt cũ (`loai_hang` NULL) tính là Tiêu hao.
- Danh mục đặt hàng: lọc cây phạm vi, bộ đếm và bảng. Đổi thẻ không mất thay đổi chưa lưu; Lưu / Hoàn tác áp cho cả 2 loại. Mã không thuộc loại nào (B21) không hiện.
- Báo cáo đặt hàng: lọc theo loại hàng của vật tư (không theo loại của đợt).
- Kiểm chứng gợi ý: tính lại chỉ với vật tư thuộc loại đang chọn (RPC `backtest_goi_y`, sql/33).

**M1. Đăng nhập** — logo VietMedical, username/password, ghi nhớ đăng nhập. Header có avatar tròn chữ viết tắt + badge role, nút Reload và Đăng xuất. Cảnh báo token sắp hết hạn. Đổi mật khẩu trong app.

**M2. Chi tiết đặt hàng**
- Banner đợt: tên, miền, BU, nhóm, pill CSH (nếu có), nút Tạo đặt hàng và Xuất Excel cùng hàng.
- Thanh lọc hàng 1: BU ("Tất cả BU"; lấy từ dữ liệu đang tải) → Miền (dropdown; AM chỉ thấy miền mình, không có "Tất cả") → nhóm sản phẩm (chọn nhiều) → sản phẩm → Bộ vật tư (chọn nhiều) → Chủ sở hữu ĐKLH (chỉ hiện khi dữ liệu có CSH). Các lựa chọn lọc tầng theo BU và nhóm.
- Thanh lọc hàng 2: tag "Tồn kho đến <ngày>" → "Theo bộ / A→Z" → "Xem toàn bộ / Chỉ mã có số lượng" (chỉ khi đang mở đợt); ô tìm kiếm bên phải (tìm cả theo tên bộ).
- **Chế độ "Theo bộ"** (mặc định, nhớ trong `localStorage`; ẩn nếu server không trả `bo_map`). Trong mỗi nhóm SP:
  - Dòng sản phẩm (`dm_bo_vat_tu.dong_san_pham`, tiêu đề màu tím) → Bộ → sản phẩm. Sản phẩm thuộc 1 bộ nằm trong khối "Bộ: <tên>", theo thứ tự khai báo trong mapping.
  - Sản phẩm thuộc ≥ 2 bộ: khối "Dùng chung nhiều bộ" (hoặc "Dùng chung trong dòng" / "Dùng chung nhiều dòng"), chia tiếp theo thành phần (`phan_loai_2`: Ổ cối, Chỏm, Lót…). Tag "N bộ" hiện danh sách bộ khi rê chuột.
  - Sản phẩm chưa gán bộ: khối "Vật tư riêng lẻ / chưa gán bộ" ở cuối.
  - Mỗi sản phẩm chỉ xuất hiện 1 lần, nên tổng và ô nhập không bị lặp.
  - Mọi khối mặc định gập; tự mở khi đang tìm kiếm hoặc lọc. Khối con giữ trạng thái gập khi khối cha đóng rồi mở lại.
  - Nhóm SP chưa có bộ nào gán dòng thì không có cấp Dòng.
- Stat cards 1 dòng, cập nhật theo bộ lọc. Ngày tồn kho hiển thị dạng tag.
- Thẻ nhóm SP (mặc định gập): SKU, Tổng tồn, Hệ số tồn kho TC (= Số tháng đặt + Safety stock của nhóm), SL yêu cầu, SL PM duyệt, SL đặt hàng.
- Cột tồn: Kho DA, Ký gửi, Kho GU, Đi đường, Tổng tồn (màn hình và Excel).
- Bảng SKU × chỉ số, không có cột số thứ tự; 3 cột trái (Mã Bravo, Mã NCC, Tên hàng) đông cứng, header dính. Gộp trùng cặp (Mã NCC, Mã Bravo), sắp xếp theo Mã NCC A→Z. Số hiển thị làm tròn nguyên.
- Không hiện cột Safety stock, Số tháng đặt, Leadtime, Hệ số tồn kho TC (hệ số nằm trên thẻ nhóm).
- Excel xuất từ màn hình: không có STT, Safety stock, Số tháng đặt, Leadtime; có cột "Hệ số tồn kho TC (tháng)" ngay sau Tổng tồn.
- MoI = Tổng tồn ÷ TB tháng TH, làm tròn xuống. Ô MoI so với hệ số tồn kho tiêu chuẩn: MoI lớn hơn = thừa hàng, tô cam; MoI nhỏ hơn = thiếu hàng, tô đỏ.
- Tooltip công thức cho Tổng tồn, %SD, TB tháng TH, TB tháng KH, Gợi ý.
- Ô nhập theo bước (AM: `sl_dat`; PM: `sl_duyet`; Manager: `sl_dat_hang`; CTTM Manager: `sl_duyet`; Admin: cả 3).
- Cột số căn giữa dưới tiêu đề; cột Mã / Tên không bị co; header nổi luôn khớp độ rộng cột.
- Màn PM khi mở đợt: header 2 tầng với cột con Miền Bắc / Miền Nam (xem F3 bước 3b). Nhóm cột "Thông tin thêm" (SL TH FY24 / FY25 / FY26, DM, PO, Gợi ý MB, Gợi ý MN) đặt ngay trước SL yêu cầu, ẩn mặc định, bấm nút trên header để mở; lựa chọn nhớ trong `localStorage`.

**M3. Quản lý đặt hàng (danh sách đợt)**
- Lọc theo miền / BU / nhóm SP / trạng thái.
- Đợt nhóm theo tháng mở đợt (tháng hiện tại mở sẵn, các tháng khác gập).
- Cột: Thời gian (ngày mở) · Đợt · Tạo bởi (họ tên) · BU · Nhóm SP · Miền · Chủ sở hữu · Trạng thái (pill 1 dòng) · TT đặt hàng (DM + PO) · Tác vụ.
- Nhóm cột "Tiến trình" bấm để mở/thu: Ngày yêu cầu · PM duyệt · Manager duyệt · Đặt hàng · SKU·SL yêu cầu · SKU·SL duyệt · SKU·SL đặt hàng.
- Header dính, thanh cuộn ngang phía trên bảng.
- Tác vụ theo trạng thái + role: Xem, Phê duyệt nhanh, Từ chối (form lý do), Hủy, Nhập PO.
- Xuất Excel danh sách đợt đang lọc.

**M4. Danh mục đặt hàng** — xem F6. Header bảng dính khi cuộn.

**M5. Báo cáo đặt hàng** — theo năm tài chính (tháng 4 → tháng 3, giờ VN theo `ngay_mo` của đợt), giá trị = Σ `sl_dat_hang` của đợt `APPROVED` / `COMPLETED` / `CLOSED`. Lọc năm tài chính, BU, nhiều nhóm SP, miền, tìm kiếm; nút chuyển Số lượng / Giá trị (giá trị = SL × `don_gia_thau_moi`, bảng hiện triệu đồng).
- 4 thẻ KPI: tổng giá trị, tổng SL (kèm % so cùng kỳ năm trước, cùng số tháng đã qua; ẩn khi đang tìm kiếm), số vật tư / nhóm SP / đợt, tháng đặt nhiều nhất.
- Biểu đồ cột theo tháng chia Miền Bắc (xanh) / Miền Nam (hổ phách), cùng màu pill miền ở màn Quản lý; thẻ top 6 nhóm SP (bấm để nhảy tới nhóm trong bảng) kèm tỷ trọng từng BU.
- Màu theo BU: nhóm SP cùng BU cùng màu (CH&CS xanh ngọc, CTTM & CTUT tím, THNS & CSVT hồng) ở thanh top nhóm, viền trái + nhãn BU trên dòng nhóm của bảng và panel vật tư. Bảng xếp nhóm cùng BU liền nhau (BU lớn trước).
- Bảng nhóm SP × 12 tháng (gộp theo quý): dòng nhóm có tổng phụ, thu/mở từng nhóm hoặc tất cả, vật tư sắp theo tổng giảm dần, ô tô đậm theo độ lớn trong dòng, tháng chưa tới làm mờ, header và dòng Tổng cộng dính.
- Bấm vật tư: panel bên phải liệt kê các đợt đã đặt (tên đợt, miền, trạng thái, ngày mở, SL), tổng SL, giá trị, đơn giá, chia miền.
- Xuất Excel 2 sheet (Số lượng, Giá trị) có dòng tổng nhóm và tổng cộng.

**M6. Kiểm chứng gợi ý (Admin)** — đặt lại công thức Gợi ý vào từng tháng T đã qua, rồi so với SL thực tế sau đó. Định nghĩa, công thức và tiêu chuẩn đánh giá: mục 8.1.
- Chọn dải mốc T, sớm nhất `2026-08`, tối đa 24 mốc mỗi lần chạy. Chọn mốc sớm hơn thì màn tự đưa về `2026-08` và báo cho người dùng.
- Dải mặc định: từ `2026-08` đến mốc muộn nhất mà nhóm có cửa sổ ngắn nhất đã đủ thực tế.
- Lọc loại hàng, miền, BU, nhóm SP. Chọn hệ số theo cấu hình hiện hành hoặc tự nhập k1 / k2 / leadtime / số tháng đặt. Ba tuỳ chọn thử cách tính TB TH và TB KH (8.1.5).
- Kết quả: 4 thẻ chỉ số, bảng theo mốc, bảng theo nhóm SP (kèm cặp k1/k2 tốt nhất), bảng chi tiết sản phẩm tại 1 mốc. Xuất Excel 3 sheet.
- Đổi mốc phải bấm "Chạy". Đổi bộ lọc hoặc hệ số thì màn tính lại ngay, không gọi server.

**M7. Cấu hình hệ thống (Admin; PM giới hạn)** — xem F7.

**M8. Nhật ký (Admin)** — lọc theo user / action / đợt. Cột thời gian, người dùng, thao tác, đợt không xuống dòng; cột chi tiết chiếm phần còn lại.

### 6.3 Yêu cầu chức năng chung

- Toast xếp chồng tối đa 3 thông báo.
- Modal xác nhận có focus trap.
- Debounce ô tìm kiếm 250–300 ms.
- SheetJS chỉ tải khi xuất Excel.
- Token lưu `localStorage`; tự đăng xuất khi API trả 401.
- Cảnh báo trước khi rời màn khi còn thay đổi chưa lưu.
- Chặn cuộn chuột làm đổi giá trị ô số.
- Tên app cố định "Đặt hàng", không đổi theo BU.

### 6.4 Thông báo email

**Kiến trúc**: order-api chỉ INSERT vào `shared.notifications` (outbox dùng chung cho nhiều app). Edge Function `notify-sender` chạy theo lịch (pg_cron + pg_net, header `x-cron-secret`), lấy tối đa 20 thư `pending` mỗi lượt, gửi, đánh dấu `sent` / `failed`, thử lại tối đa 5 lần.
- Kênh gửi: SMTP nội bộ (cổng 465; Supabase Edge chặn 25 và 587). Nếu đặt `ZIMBRA_URL` thì gửi qua Zimbra SOAP (HTTPS 443).
- Nội dung chuyển về ASCII không dấu để webmail nội bộ đọc được.
- Lỗi gửi mail không chặn thao tác nghiệp vụ.

**Người nhận theo sự kiện** (`EVENT_ROLES`):

| Sự kiện | Khi nào | Người nhận |
|---|---|---|
| `SUBMIT` | Đợt vào `SUBMITTED` | AM, PM, MANAGER |
| `PM_APPROVE` | Đợt vào `PM_APPROVED` | MANAGER, AM, PM |
| `MANAGER_APPROVE` | Đợt vào `APPROVED` | PURCHASING, AM, PM, MANAGER, ADMIN |
| `MANAGER_UPDATE` | Manager đổi SL đặt hàng ở đợt `APPROVED` | PURCHASING, AM, PM, MANAGER, ADMIN |
| `REJECT` | Từ chối | AM, PM |
| `CANCEL` | Hủy đợt | PM, MANAGER, AM |
| `PURCHASE` | Hoàn thành đợt | AM, PM, MANAGER |

Lọc thêm: AM chỉ nhận đợt do mình tạo; PM và PURCHASING chỉ nhận khi scope giao với nhóm của đợt (đợt "tất cả nhóm" thì nhận hết); MANAGER / ADMIN nhận hết. User `active = false` bị bỏ (cột `active` NULL vẫn được nhận). Một user có thể có nhiều email.

**Nội dung**: tiêu đề `[Đặt hàng] <sự kiện>: <tên đợt> (<miền>)`; thân gồm đợt, miền, nhóm SP, người tạo, người thao tác, lý do từ chối, DM/PO, link mở app (deep-link, cần secret `APP_URL`) và link tải Excel (hết hạn sau 30 ngày; bucket `order-exports` riêng tư, link trỏ về `order-api?f=…` có chữ ký).
- Email `MANAGER_APPROVE` có thêm dòng in đậm "Sale Support tạo Đề nghị mua hàng (DM) để tiếp tục đặt hàng".
- Email `MANAGER_UPDATE` liệt kê mã có SL đổi ("cũ -> mới") và nhắc cập nhật DM / PO.
- Nội dung có dấu `**…**` thì `notify-sender` gửi `multipart/alternative`: bản text (bỏ dấu `**`) + bản HTML (in đậm, link bấm được). Nội dung không có dấu này vẫn gửi text thuần.

---

## 7. Mô hình dữ liệu (Data Model)

```
shared.dm_bu / dm_mien  (từ điển BU, miền — khoá FK)
shared.users            username, role, mien, bu, scope, nhom_san_pham, email, active, password_*
shared.dm_nhom_san_pham (bu → nhóm SP)
shared.dm_san_pham
shared.dm_vat_tu        SKU master + dat_hang, muc_do_sd, safety_stock
shared.dm_bo_vat_tu / dm_bo_vat_tu_mapping
shared.dm_ps / dm_dia_ban / dm_khach_hang
shared.notifications    outbox email dùng chung

app_order.order_sessions ──► order_items        (session_id)
                         ──► order_session_po   (session_id)
app_order.audit_log
app_order.stock            tồn theo lô, cycledate, csh_dklh
app_order.logistics_input  hàng đi đường / ký gửi theo snapshot_date
app_order.sv               SL thực hiện CH&CS theo tháng/miền
app_order.usage_stat
app_order.usage_indicators cache chỉ số (refresh qua RPC)
app_order.app_config       goi_y jsonb
app_order.order_config_log lịch sử cấu hình
app_order.order_catalog    legacy, không còn đọc

app_sale.hoa_don_bovattu   SL thực hiện BU khác CH&CS
public.sale_target         kế hoạch theo miền/tháng (nguồn TB KH)
```

### 7.1 Bảng dùng chung (`shared`)

- `dm_bu (bu_code PK, ten_bu, active, is_test, …)` — khoá BU là mã ngắn (`chcs`, `cttm`, `thnk`); tên dài chỉ là nhãn. Alias tên dài cũ vẫn quy đổi được về mã.
- `dm_mien` — khoá `MB / MT / MN`, nhãn "Miền Bắc / Miền Trung / Miền Nam".
- `users` — app đọc `username, ho_va_ten, role, mien, bu, scope, nhom_san_pham, email, active`.
- `dm_vat_tu` — khoá `ma_bravo`; thuộc tính `ten_vat_tu, ma_ncc, bu, bu_code, nhom_san_pham, san_pham, phan_loai_1, phan_loai_2, don_gia_thau_moi, …`; cột đặt hàng `dat_hang, muc_do_sd, safety_stock`. Danh mục app = `dm_vat_tu WHERE dat_hang = true`. BU của SKU suy ra từ nhóm SP qua `dm_nhom_san_pham`.
- `dm_bo_vat_tu (bu, nhom_san_pham, bo_vat_tu, dong_san_pham)` + `dm_bo_vat_tu_mapping` — bộ vật tư và sản phẩm trong bộ (thứ tự khai báo). `dong_san_pham` (sql/28) gom các bộ cùng dòng (vd Háng G7, Gối Persona); NULL = không thuộc dòng nào. Dùng cho TB KH theo bộ và chế độ xem "Theo bộ".
- `notifications (app, event, to_emails, subject, body, channel, status, retries, …)`.
- FK / CHECK (sql/16–17) khoá BU, nhóm SP, miền ở các bảng dùng chung; `'all'` và `''` đi qua cột sinh `*_ref`.

### 7.2 Bảng riêng app (`app_order`)

`order_sessions`:
- PK `session_id uuid`.
- `ten_dot, mien, bu (bu_code), nhom_san_pham ("A;B"), csh_dklh, loai_hang (TIEU_HAO|CCDC_TB, NULL = đợt cũ), trang_thai (DRAFT|SUBMITTED|PM_APPROVED|APPROVED|COMPLETED|CANCELED), tao_boi, ngay_mo, ngay_dong (chỉ ghi khi hủy), ngay_yeu_cau, ngay_pm_duyet, ngay_manager_duyet, ly_do_tu_choi, nguoi_tu_choi, tu_choi_o_buoc, tu_choi_luc, po, de_nghi_mua_hang (tóm tắt), nguoi_mua_hang, ngay_mua_hang`.

`order_items`:
- PK `item_id`, unique `(session_id, ma_bravo)`.
- `sl_dat, sl_duyet, sl_dat_hang, ghi_chu_dat, ghi_chu_duyet, ghi_chu_dat_hang, updated_at, updated_by`.

`order_session_po` (sql/27):
- PK `po_id`, FK `session_id`, unique `(session_id, po)`.
- `po, de_nghi_mua_hang, ghi_chu, tao_boi, tao_luc`.

`stock`: lô tồn kho theo `ma_bravo, mien, cycledate, warehousetype (DA|GU|KG), so_lo, quantity, csh_dklh, …`.

`logistics_input` (sql/23): 1 dòng / `(snapshot_date, mien, ma_bravo)` với `dd` (đi đường), `kg` (ký gửi). Mỗi lần nạp = 1 snapshot, ghi qua RPC `logistics_replace_snapshot` trong 1 transaction.

`usage_indicators`: `tb_th, tb_kh_3_thang, sl_th_fy24, sl_th_fy25, sl_th_fy26_ytd, ty_le_sd_pct`.

`app_config.goi_y`: `{k1, k2, so_thang_dat_default, leadtime_thang_default, safety_stock_default, groups}`.

`order_config_log`: `(id, cfg_key, value, created_at, created_by)`.

`audit_log`: `(log_id, timestamp, username, action, session_id, detail)`.

### 7.3 RPC

| RPC | Mục đích |
|---|---|
| `usage_agg`, `usage_fy_agg` | SL thực hiện theo cửa sổ / theo năm tài chính |
| `stock_agg(p_mien, p_ngaymo)` | Gộp DA / GU / KG + đi đường / ký gửi; chọn cycledate và snapshot hiệu lực |
| `stock_csh_agg(p_mien, p_ngaymo)` | Tồn DA / GU tách theo chủ sở hữu ĐKLH |
| `session_stats()` | SKU / SL theo đợt |
| `refresh_usage_indicators()` | Tính lại cache chỉ số |
| `logistics_replace_snapshot(p_date, p_rows, p_dry_run)` | Ghi 1 snapshot logistics (chỉ service_role) |
| `backtest_goi_y(p_asofs, p_phan_loai, p_kho_ccdc)` | Dữ liệu kiểm chứng gợi ý, lọc theo loại hàng (sql/33) |

---

## 8. Quy tắc nghiệp vụ (Business Rules)

**B1. Chuyển trạng thái** chỉ theo sơ đồ 5.1. `saveAndAdvance` kiểm tra trạng thái nguồn và trả lỗi có nghĩa.

**B2. Sửa theo bước**: AM sửa `sl_dat` ở `DRAFT` / `SUBMITTED`; PM sửa `sl_duyet` ở `SUBMITTED` / `PM_APPROVED` / `APPROVED`; Manager sửa `sl_dat_hang` ở `PM_APPROVED` / `APPROVED`. Sửa mà không chuyển bước thì chỉ ghi ô đã chỉnh. Đợt `COMPLETED` chỉ Admin sửa.

**B2a. PM sửa đợt đã duyệt**: SL PM duyệt đổi ở đợt `APPROVED` thì đợt về `PM_APPROVED` (Manager duyệt lại), `sl_dat_hang` của dòng đổi bị xoá. Chỉ đổi ghi chú thì giữ `APPROVED`.

**B3. Xoá dòng `order_items`** chỉ khi đợt `DRAFT`, cột `sl_dat`, SL = 0 và không có ghi chú.

**B4. Từ chối bắt buộc lý do**; về `DRAFT`, xoá mốc duyệt.

**B5. Hủy đợt** chỉ AM (miền mình) hoặc ADMIN, khi `DRAFT` / `SUBMITTED`.

**B6. PO**: nhiều PO / đợt, không trùng số PO trong đợt. Thêm/xóa khi `APPROVED` / `COMPLETED`. Hoàn thành cần ≥ 1 PO. Đợt `COMPLETED` không xóa được PO cuối.

**B7. BU CTTM bỏ bước PM**: đợt mà mọi nhóm SP thuộc BU `cttm` thì Manager duyệt gộp từ `SUBMITTED`.

**B8. PM tạo đợt** → `SUBMITTED` ngay; nhóm phải nằm trong scope.

**B9. Tên đợt** do server đặt theo mẫu ở F1; tên client gửi lên bị bỏ qua.

**B10. Chủ sở hữu ĐKLH** (hằng số `CSH_MIENS = {MN}`, `CSH_GROUPS = {khớp uoc, nsk arthrex}`):
- Chỉ áp cho đợt Tiêu hao. Đợt CCDC/Thiết bị không chọn CSH, tồn tính mọi lô (kể cả lô chưa điền CSH).
- Đợt có miền + nhóm thuộc phạm vi phải chọn CSH hợp lệ: CSH có lô ở ít nhất một nhóm của đợt.
- Với các nhóm này, Kho DA, Kho GU, Tổng tồn và Gợi ý tính theo lô của CSH đó. Mã không có lô của CSH thì tồn = 0 nhưng vẫn hiện để đặt hàng.
- Ký gửi và đi đường không có CSH, giữ nguyên.

**B21. Loại hàng của đợt** (`order_sessions.loai_hang`, hằng số `LOAI_HANG` ở `order-api`), theo cột `dm_vat_tu.phan_loai`:
- `TIEU_HAO` (Tiêu hao, mặc định): `DISPOSABLE`, `IMPLANT`. Mã để trống `phan_loai` cũng tính là Tiêu hao.
- `CCDC_TB` (CCDC/Thiết bị): `CCDC`, `THIẾT BỊ`, `KHÁC`.
- Giá trị khác (`TRAINING`, `DỊCH VỤ KHÁC`) không thuộc loại nào, không hiện ở đợt mới.
- Vẫn cần `dat_hang = true`: mã CCDC / thiết bị chưa bật đặt hàng thì không hiện trong đợt.
- Đợt tạo trước 2026-12-31 có `loai_hang` NULL: tính là đợt Tiêu hao; mã loại khác đã có dòng trong đợt vẫn hiện.
- Đợt CCDC/Thiết bị: `Tổng tồn = Kho DA + Ký gửi + Kho CCDC + KG CCDC` (RPC `stock_ccdc_agg`, sql/32); MoI và Gợi ý tính theo tổng này. Màn hình và Excel có thêm 2 cột Kho CCDC, KG CCDC. Bảng thông tin và Kiểm chứng gợi ý khi chọn CCDC/Thiết bị tính giống vậy. Tiêu hao và đợt cũ giữ `DA + ký gửi`.

**B11. Phạm vi**: AM theo miền + BU; PM theo scope; mọi role theo `users.nhom_san_pham` nếu có. Server chặn cả đọc và ghi; frontend hiển thị chỉ đọc khi không có action. PM và Manager chỉ xác nhận, phê duyệt, từ chối được đợt có ít nhất 1 nhóm trong phạm vi của mình, hoặc đợt "tất cả nhóm"; PM chưa có scope thì không duyệt được đợt nào.

**B12. Công thức gợi ý** (mức sản phẩm):
```
tb_th         = SL TH / số tháng có phát sinh trong cửa sổ
                cửa sổ: "Hay sử dụng" 6 tháng, còn lại 12 tháng, kết thúc ở tháng liền trước
                nguồn:  mã CH&CS → app_order.sv; mã BU khác → app_sale.hoa_don_bovattu
tb_kh_3_thang = TB kế hoạch (sale_target) trong cửa sổ lệch leadtime; SKU thuộc bộ cộng theo bộ
tong_ton      = Σ (DA + KG) các SKU của sản phẩm
safety_stock  = số tháng tồn an toàn của nhóm sản phẩm (groups.<nhóm>.safety_stock, trống = safety_stock_default = 1)
he_so_ton_tc  = so_thang_dat + safety_stock          (hệ số tồn kho tiêu chuẩn, so với MoI)
goi_y_sp      = max(0, (k1·tb_th + k2·tb_kh_3_thang) × he_so_ton_tc − tong_ton)
goi_y_dat     = round(goi_y_sp × ty_le_sd_pct / 100)
```
`%SD` luôn tính trên cửa sổ 12 tháng. SL TH FY24 / FY25 / FY26 YTD luôn từ `sv`. Mặc định `k1 = 0,8`, `k2 = 0,2`, số tháng đặt = 3, leadtime = 3.

**B13. Quy đổi cấu hình cũ** 3 hệ số: `k1_mới = k1_cũ + k2_cũ`, `k2_mới = k3_cũ`.

**B14. Cấu hình theo thời điểm**: đợt dùng bản `order_config_log` mới nhất có `created_at ≤ ngay_mo`.

**B15. Tồn kho theo thời điểm**: `stock` chọn cycledate mới nhất ≤ ngày mở đợt (theo miền); `logistics_input` chọn snapshot mới nhất ≤ ngày mở đợt (đợt mở trước snapshot đầu tiên dùng snapshot sớm nhất).

**B16. Chuẩn hoá**: BU lưu `bu_code`; miền lưu `MB / MT / MN` (helper vẫn chấp nhận "Miền Bắc / Miền Nam" ở dữ liệu nguồn cũ).

**B17. Audit actions**: `CREATE_SESSION, AM_CONFIRM, AM_UPDATE, PM_CONFIRM, PM_UPDATE, PM_APPROVE, PM_CONFIRM_CTTM, PM_EDIT_APPROVED, MANAGER_APPROVE, MANAGER_EDIT_APPROVED, REJECT, CANCEL_SESSION, PO_ADD, PO_UPDATE, PO_DELETE, PURCHASE, ADMIN_SAVE, APPROVE, CONFIG_CATALOG, SAVE_CONFIG, SAVE_USER_EMAILS, REFRESH_INDICATORS, EXPORT, LOGIN, LOGIN_FAILED, LOGOUT, CHANGE_PASSWORD`.

**B18. RLS**: bật toàn bộ, deny anon; chỉ Edge Function (service_role) đọc/ghi.

**B19. Token**: TTL 8 giờ, HMAC-SHA256 (`TOKEN_SECRET`), verify constant-time. Role được map lại và kiểm tra `ORDER_ROLES` ở mỗi request.

**B20. Rate limit đăng nhập**: theo `(username, IP)`, cửa sổ 15 phút, vượt ngưỡng trả HTTP 429.

**B22. Mốc bắt đầu kiểm chứng gợi ý** là `2026-08` (hằng số `MIN_ASOF` ở `js/views/backtest.js`), vì app bắt đầu được dùng từ tháng đó. Không kiểm chứng mốc trước tháng này. Chi tiết ở 8.1.

**B23. Cảnh báo khi đổi cấu hình gợi ý**: nhóm bị đổi mà chưa đủ điều kiện ở 8.1.6 thì app liệt kê nhóm, lý do và hỏi lại trước khi lưu. Người dùng vẫn lưu được (nút "Vẫn lưu"). Kiểm tra ở frontend; server không chặn.

### 8.1 Kiểm chứng gợi ý

#### 8.1.1 Mục đích và phạm vi

Trả lời câu hỏi: nếu đặt hàng đúng theo Gợi ý ở tháng T thì lượng dự báo có sát nhu cầu thật không, và tồn có đủ dùng không. Kết quả là căn cứ để chỉnh k1, k2, số tháng đặt và safety stock ở màn Cấu hình.

- Kiểm chứng **công thức**, không chấm số lượng AM / PM / Manager đã nhập hay đã duyệt.
- Tính ở mức **sản phẩm × miền**, là mức app tính Gợi ý trước khi chia về từng mã theo %SD. Không kiểm chứng bước chia %SD.
- Chỉ gồm vật tư `dat_hang = true`, có `san_pham` và thuộc loại hàng đang chọn (B21).
- Chỉ đọc dữ liệu. Không đổi đợt, không đổi cấu hình.

#### 8.1.2 Định nghĩa

| Khái niệm | Định nghĩa |
|---|---|
| **Mốc T** | Tháng giả định đặt hàng, coi như đang đứng ở đầu tháng T. Sớm nhất `2026-08`. |
| **Leadtime (lt)** | Số tháng từ lúc đặt đến lúc hàng về, làm tròn về số nguyên (1,5 thành 2), tối đa 12. |
| **Số tháng đặt (N)** | Số tháng nhu cầu mà lần đặt phải đủ dùng, làm tròn về số nguyên, tối thiểu 1. |
| **Cửa sổ thực tế** | Các tháng hàng về và được dùng: `T+lt … T+lt+N−1`. Ví dụ T = 2026-08, lt = 3, N = 3 thì cửa sổ là 2026-11 đến 2027-01. |
| **Dự báo** | Nhu cầu theo công thức cho cả cửa sổ, chưa cộng safety stock. |
| **Thực tế** | Tổng SL thực hiện ròng (đã trừ hàng trả) trong cửa sổ. |
| **Tồn tại T** | Tổng tồn theo snapshot sớm nhất trong tháng T của từng miền. |
| **Tồn cuối** | Tồn mô phỏng ở cuối cửa sổ nếu đã đặt đúng Gợi ý. Nhỏ hơn 0 là hết hàng. |
| **Tháng đủ dữ liệu** | Đến tháng nhỏ nhất trong ba tháng: tháng cuối của `sv`, tháng cuối của `hoa_don_bovattu`, tháng liền trước tháng hiện tại. |
| **Lượt đánh giá** | 1 sản phẩm tại 1 mốc. Chọn "Cả 2 miền" thì cộng hai miền thành 1 lượt; chọn một miền thì chỉ tính miền đó. |

#### 8.1.3 Mốc bắt đầu 2026-08

- App có đợt đặt hàng đầu tiên và snapshot tồn đầu tiên trong tháng 8/2026. Trước đó không có tồn để mô phỏng và không có lần đặt nào theo Gợi ý.
- Giới hạn này áp cho **mốc T**. TB TH tại mốc vẫn dùng SL thực hiện 6 hoặc 12 tháng trước T, tức là có đọc dữ liệu trước 8/2026.
- Mỗi nhóm được chấm khi cửa sổ thực tế của nhóm đã đủ dữ liệu. Với cấu hình ngày 2026-12-31, mốc đầu tiên `2026-08` được chấm như sau:

| Leadtime / N | Nhóm | Cửa sổ thực tế của mốc 2026-08 | Chấm được khi đã nạp đủ dữ liệu tháng |
|---|---|---|---|
| 2 / 2 | BXMCS, BSC - IC, BSC - IO, NSK Arthrex, NSTQ - Applied, TH DHM / DSA / DMĐ - Medtronic, Cột sống Ulrich | 2026-10 → 2026-11 | 2026-11 (đã đủ) |
| 3 / 2 | CSVT - S&N | 2026-11 → 2026-12 | 2026-12 |
| 3 / 3 | Khớp UOC, CTTM Khác và nhóm dùng mặc định | 2026-11 → 2027-01 | 2027-01 |
| 4 / 4 | Khớp Zimmer | 2026-12 → 2027-03 | 2027-03 |

#### 8.1.4 Logic tính

**Bước 1, server** (RPC `backtest_goi_y`, sql/33): tại mỗi mốc T, tính lại các số sau.

| Số | Cách tính |
|---|---|
| TB TH | Từng mã: Σ SL các tháng có phát sinh dương ÷ số tháng đó, làm tròn, rồi cộng theo sản phẩm. Cửa sổ kết thúc ở `T−1`: 6 tháng với mã "Hay sử dụng", 12 tháng với mã khác. Nguồn như B12. |
| KH từng tháng | `sale_target` các tháng `T … T+17`, ưu tiên `sl_ke_hoach_update`, không có thì lấy `sl_ke_hoach_dau_nam`. Sản phẩm thuộc bộ thì cộng theo bộ. |
| Tồn tại T | `DA + ký gửi`. Loại CCDC/Thiết bị cộng thêm `Kho CCDC + KG CCDC`. |
| Thực tế từng tháng | Σ SL ròng các tháng `T … T+17`. Tháng chưa đủ dữ liệu để trống, không tính là 0. |

**Bước 2, trình duyệt**: áp hệ số của từng nhóm.
```
nhu_cau_thang = k1·TB_TH + k2·TB_KH
du_bao        = nhu_cau_thang × N
thuc_te       = Σ SL các tháng T+lt … T+lt+N−1
goi_y         = max(0, round(du_bao + nhu_cau_thang × safety_stock − ton_T))
ton_cuoi      = ton_T + goi_y − Σ SL các tháng T … T+lt+N−1
```
- `goi_y` cùng công thức với B12.
- TB KH mặc định lấy cửa sổ theo leadtime và số tháng đặt **chung**, giống cache `usage_indicators` mà app đang dùng.
- Cửa sổ thực tế chưa đủ dữ liệu thì dòng đó không vào chỉ số nào. Màn hình ghi rõ mốc nào bị bỏ hoặc chỉ chấm được một số nhóm.

#### 8.1.5 Tuỳ chọn thử nghiệm

| Tuỳ chọn | Tác dụng |
|---|---|
| Hệ số "Tự nhập cho mọi nhóm" | Dùng chung k1, k2, leadtime, N tự nhập. TB KH theo leadtime và N này. Safety stock vẫn theo cấu hình nhóm. |
| TB TH chia đủ số tháng cửa sổ | Chia cho mọi tháng trong cửa sổ có nguồn dữ liệu, kể cả tháng không phát sinh. Hợp để thử với mã dùng thưa. |
| TB KH chỉ dùng KH đầu năm | Bỏ kế hoạch cập nhật, tránh dùng kế hoạch đã sửa sau mốc T. |
| TB KH theo cửa sổ của nhóm | Lấy leadtime và N của nhóm thay cho mức chung. |

Các tuỳ chọn chỉ có tác dụng trên màn này. Muốn áp dụng thật phải đổi cấu hình hoặc sửa công thức.

#### 8.1.6 Chỉ số và tiêu chuẩn đánh giá

Lượt có Thực tế = 0 và Dự báo làm tròn = 0 bị loại khỏi WAPE, Bias và ±20%.

| Chỉ số | Công thức | Tốt (xanh) | Cần theo dõi (vàng) | Kém (đỏ) |
|---|---|---|---|---|
| **WAPE** | `Σ\|Dự báo − Thực tế\| ÷ Σ Thực tế` | ≤ 30% | trên 30% đến 50% | > 50% |
| **Bias** | `(Σ Dự báo − Σ Thực tế) ÷ Σ Thực tế` | trong ±10% | ngoài ±10% đến ±25% | ngoài ±25% |
| **Hết hàng (mô phỏng)** | Số lượt có Tồn cuối < 0 ÷ số lượt có Tồn cuối | ≤ 10% | không có mức này | > 10% |
| **SP lệch trong ±20%** | Số lượt lệch không quá 20% Thực tế ÷ số lượt có Thực tế > 0 | chưa đặt ngưỡng | | |
| **Tồn cuối > 1 kỳ đặt** | Số lượt có Tồn cuối > Thực tế của cửa sổ (Thực tế > 0) ÷ số lượt có Tồn cuối | chưa đặt ngưỡng | | |

Cách đọc:
- **WAPE** đo độ lớn sai số, tính theo sản lượng nên sản phẩm bán nhiều có trọng số lớn hơn.
- **Bias** đo chiều lệch. Dương là dự báo thừa, có nguy cơ tồn đọng. Âm là dự báo thiếu, có nguy cơ hết hàng.
- WAPE cao mà Bias gần 0: sai số hai chiều bù nhau, cần xem từng sản phẩm. WAPE cao và Bias lớn: công thức lệch hẳn một phía, xem lại hệ số.
- **Hết hàng** và **Tồn cuối > 1 kỳ đặt** phải đọc cùng nhau. Tăng safety stock làm giảm số thứ nhất nhưng làm tăng số thứ hai. Safety stock không làm đổi WAPE và Bias.
- Thẻ WAPE ghi thêm WAPE khi chỉ dùng TB TH (k1 = 1, k2 = 0) và khi chỉ dùng TB KH (k1 = 0, k2 = 1). Công thức kết hợp nên thấp hơn cả hai.

**k1 / k2 tốt nhất**: thử 121 cặp (k1 và k2 từ 0 đến 1, bước 0,1), giữ nguyên cửa sổ, lấy cặp có WAPE thấp nhất trên các mốc đã đủ thực tế. Đây là cặp khớp nhất với quá khứ, không bảo đảm tốt nhất cho tương lai.

**Điều kiện đổi cấu hình** (chốt ngày 2026-12-31), phải đủ cả ba:
1. Nhóm có ít nhất 3 mốc đã đủ thực tế.
2. Cặp hệ số mới giảm WAPE ít nhất 5 điểm % so với cặp đang dùng.
3. Bias và tỷ lệ hết hàng không chuyển sang mức kém hơn.

Cách app kiểm tra khi bấm "Lưu cấu hình" (hàm `checkConfigChange` ở `js/views/backtest.js`):
- Xét từng nhóm có giá trị áp dụng thay đổi, kể cả nhóm thừa kế khi đổi mặc định. Đổi leadtime hoặc số tháng đặt mặc định thì xét mọi nhóm, vì cửa sổ TB KH đổi theo.
- Tính trên loại Tiêu hao, gộp 2 miền, từ mốc `2026-08`. Chỉ so trên các mốc mà nhóm đủ thực tế ở cả cấu hình cũ và mới.
- Điều kiện 2 chỉ xét khi đổi k1 hoặc k2. Đổi leadtime, số tháng đặt hoặc safety stock thì xét điều kiện 1 và 3.
- Đủ điều kiện thì lưu ngay, không hỏi. Chưa đủ, hoặc không lấy được kết quả kiểm chứng, thì hỏi lại.
- PM không có quyền xem kiểm chứng nên app không đối chiếu được. PM luôn được nhắc nhờ Admin kiểm tra trước khi lưu.

**Số nền** đo ngày 2026-12-31: mốc `2026-08`, loại Tiêu hao, cả 2 miền gộp, cấu hình hiện hành, chỉ gồm các nhóm có cửa sổ 2 / 2.

| WAPE | Bias | SP trong ±20% | Hết hàng (mô phỏng) |
|---|---|---|---|
| 58% (kém) | +23% (cần theo dõi) | 16% | 16% (kém) |

WAPE, Bias và ±20% tính trên 175 lượt; hết hàng tính trên 224 lượt. Mới có 1 mốc nên chưa đủ căn cứ để đổi hệ số.

#### 8.1.7 Giới hạn cần biết khi đọc kết quả

- Mọi mốc dùng **cấu hình hiện hành**, không dùng cấu hình có hiệu lực lúc đó (khác B14). Danh mục, mức độ sử dụng và bộ vật tư cũng lấy bản hiện tại.
- Kế hoạch có thể đã bị sửa sau mốc T. Dùng tuỳ chọn "KH đầu năm" để kiểm tra ảnh hưởng.
- Tháng chưa có `sale_target` tính là 0. Kế hoạch hiện có đến 2027-03, nên với cửa sổ chung 3 / 3, TB KH từ mốc 2026-11 trở đi bị thấp cho đến khi nạp kế hoạch năm sau.
- Snapshot tồn có thể không rơi vào đầu tháng, ví dụ mốc 2026-09 dùng tồn ngày 2026-09-17. Mô phỏng vẫn trừ SL của cả tháng T, nên tỷ lệ hết hàng ở các mốc này có thể bị cao hơn thật.
- Tồn cuối không tính hàng đi đường và các lần đặt khác trong thời gian chờ. Chỉ số chỉ xét cuối cửa sổ, không phát hiện hết hàng giữa chừng.
- Không tách tồn theo chủ sở hữu ĐKLH (B10), nên có thể khác Gợi ý của đợt Miền Nam nhóm Khớp UOC / NSK Arthrex.
- Chọn "Cả 2 miền" thì sai số hai miền có thể bù nhau. Nên xem thêm từng miền trước khi kết luận.
- Thực tế là lượng đã xuất dùng. Thời gian hết hàng thật làm Thực tế thấp hơn nhu cầu.

---

## 9. Yêu cầu phi chức năng (Non-functional)

### 9.1 Hiệu năng
- Gộp dữ liệu ở tầng DB (RPC).
- RPC nặng gọi qua kết nối Postgres trực tiếp (`npm:postgres`) thay vì PostgREST, tránh `statement_timeout` 8 giây (áp dụng cho backtest).
- Đọc danh mục phân trang 1000 dòng; `saveCatalog` UPDATE theo lô 200.
- `session_stats` thay cho kéo toàn bộ `order_items`.
- SheetJS tải lười.
- Cache `usage_indicators` tính lại theo yêu cầu.

### 9.2 Bảo mật
- PBKDF2-HMAC-SHA256 210k vòng; lazy migrate từ SHA-256.
- So sánh constant-time.
- CORS chỉ cho `https://vietmedical-vmed.github.io` và `localhost` / `127.0.0.1`.
- Frontend không giữ service key.
- Kiểm tra `active` ở mỗi request.
- Câu lệnh DELETE luôn có `WHERE` (DB bật `pg-safeupdate`).

### 9.3 Bảo trì
- Tài liệu: `README.md` (kiến trúc + triển khai), `PROJECT_STRUCTURE.md` (thư mục), `OPTIMIZATION_PLAN.md`, `PRD.md` (tài liệu này).
- Migration SQL đánh số tăng dần (`01` → `28`), file rủi ro có `_ROLLBACK.sql` đi kèm.
- Frontend tách module theo màn: `js/views/order.js, manage.js, catalog.js, report.js, backtest.js, config.js, audit.js`.

### 9.4 Truy vết
- Audit log không xoá tự động.
- `order_config_log` giữ mọi phiên bản cấu hình.
- `logistics_input` giữ lịch sử theo snapshot.

### 9.5 Trải nghiệm
- Tối ưu cho màn hình ≥ 1280px; mobile vẫn dùng được.
- Toàn bộ UI và thông báo lỗi bằng tiếng Việt.
- Header bảng dính, cột trái đông cứng ở các bảng lớn.

### 9.6 Sao lưu & khôi phục
- Supabase auto backup.
- Migration rủi ro có rollback; bảng bị sửa lớn được backup trước (vd `logistics_input_bak_20261102`).

---

## 10. Kiến trúc & Triển khai (Architecture & Deployment)

### 10.1 Sơ đồ

```
Trình duyệt (GitHub Pages: index.html + js/ + dist/app.css)
        │ HTTPS
        ▼
Supabase Edge Functions
  order-login    đăng nhập, đổi mật khẩu
  order-api      gateway nghiệp vụ
  notify-sender  gửi email từ outbox (pg_cron)
        │ service_role / kết nối Postgres trực tiếp
        ▼
Supabase Postgres
  shared     dm_*, users, notifications
  app_order  đợt, items, PO, audit, stock, logistics, chỉ số, cấu hình
  app_sale   hoá đơn (nguồn TB TH BU khác)
  public     sale_target, RPC
        ▲
Script nạp dữ liệu (Python): tồn kho, sv, logistics snapshot, danh mục
```

### 10.2 Thành phần

| Lớp | Công nghệ | Vị trí |
|---|---|---|
| Frontend | HTML tĩnh + ES modules | `index.html`, `js/**` |
| CSS | Tailwind CLI build tĩnh | `src/tailwind.css` → `dist/app.css` |
| API | Supabase Edge Functions (Deno + TS) | `supabase/functions/order-api`, `order-login`, `notify-sender` |
| CSDL | Postgres | `sql/*.sql` |
| Script | Python | `scripts/*.py` + thư mục import ngoài repo |
| CI/CD | GitHub Actions | `.github/workflows/deploy-edge.yml` |

### 10.3 Secrets

- Cả 3 function: `SERVICE_KEY` (secret key mới `sb_secret_…`, ưu tiên); chưa đặt thì dùng `SUPABASE_SERVICE_ROLE_KEY` (legacy, sẽ tắt).
- `order-api` / `order-login`: `SUPABASE_URL`, `TOKEN_SECRET`, `APP_URL` (deep-link email), `SUPABASE_DB_URL` (kết nối Postgres trực tiếp cho RPC nặng; Supabase tự cấp).
- `notify-sender`: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `CRON_SECRET`, `ZIMBRA_URL` (tuỳ chọn).
- `config.toml`: `verify_jwt = false` (dùng token HMAC nội bộ).
- Frontend chỉ giữ `SUPABASE_URL` + publishable key (`sb_publishable_…`, đặt ở `anonKey` trong `js/config.js`).

### 10.4 Deploy

- **Edge Functions**: push thay đổi trong `supabase/functions/**` lên `master` → workflow `deploy-edge.yml` deploy `order-api`, `order-login`, `notify-sender` (`--yes`; `notify-sender` thêm `--no-verify-jwt`).
- **Frontend**: push `master`, GitHub Pages serve tĩnh. Đổi class Tailwind thì chạy `npm run build:css` và commit `dist/app.css`.
- **Migration DB**: chạy tuần tự `sql/*.sql` trong Supabase SQL Editor. Sau migration chỉ số, bấm "Tính lại chỉ số".
- **Nạp dữ liệu định kỳ**: tồn kho (`refresh_stock.py`), SL thực hiện (`sv`), hàng đi đường / ký gửi (`build_logistics_input.py` → RPC `logistics_replace_snapshot`).

### 10.5 Dev local
- Chạy frontend bằng static server trên `localhost` (CORS đã cho phép).
- Backend gọi thẳng Supabase cloud.

---

## 11. Chỉ số thành công (KPIs)

**Vận hành**
- Số đợt / tuần theo BU và miền.
- Thời gian `DRAFT → APPROVED` (mục tiêu ≤ 48h) và `APPROVED → COMPLETED`.
- Tỷ lệ đợt bị từ chối (mục tiêu < 10%).
- Tỷ lệ email gửi thành công (`shared.notifications.status = 'sent'`) ≥ 99%.

**Chất lượng dữ liệu & gợi ý**
- SKU có `%SD` ≥ 95%; nhóm sản phẩm có cấu hình Safety stock ≥ 90%.
- WAPE của công thức gợi ý trên tab Kiểm chứng giảm theo thời gian, tính từ mốc 2026-08 (ngưỡng và số nền ở 8.1.6).
- Số lần Admin ghi đè (`ADMIN_SAVE`) giảm về 0.

**Trải nghiệm**
- Nạp màn Chi tiết đặt hàng < 3 giây.
- Đăng nhập thất bại do quên mật khẩu / rate limit < 5%.

**Bảo mật**
- 100% tài khoản lên `password_hash_v2`.
- 0 sự cố lộ token; 0 truy cập Postgres trực tiếp từ frontend.

---

## 12. Rủi ro, giả định & Hướng phát triển

### 12.1 Rủi ro

| Mã | Rủi ro | Giảm nhẹ |
|---|---|---|
| R1 | App khác sửa lệch danh mục dùng chung | FK / CHECK trên từ điển BU, miền, nhóm SP |
| R2 | Token cũ sau khi đổi quyền / khoá tài khoản | Kiểm tra `active` + đọc grants tươi mỗi request |
| R3 | Tồn kho sai do cycledate / snapshot lệch | Chọn bản hiệu lực theo ngày mở đợt; RPC nạp snapshot có dry-run |
| R4 | PM sửa SKU ngoài scope | Chặn đọc + ghi ở server |
| R5 | Hai người sửa cùng đợt | "Ai lưu sau thắng"; `completeSession` cập nhật có điều kiện |
| R6 | Trang lớn chậm / timeout PostgREST | RPC, phân trang, kết nối Postgres trực tiếp |
| R7 | Mail nội bộ chặn cổng / lỗi encoding | Cổng 465 hoặc Zimbra SOAP; nội dung ASCII; retry 5 lần |
| R8 | Lô tồn thiếu CSH | Không cho chọn "Không có thông tin" khi tạo đợt; kho phải điền CSH |
| R9 | `createSessionBoth` cho phép MANAGER ở bước kiểm tra đầu nhưng `createSessionRow` chặn MANAGER | Hiện Manager không tạo được đợt; cần thống nhất quyền |
| R10 | Migration sai làm mất cột (sự cố `sv.builtin_order` 2026-10-28) | Backup trước migration; script khôi phục sql/21 |

### 12.2 Giả định
- Người dùng đăng nhập bằng username/password dùng chung giữa các app.
- Tồn kho, SL thực hiện, logistics được nạp định kỳ từ Bravo / file Mua hàng.
- `dm_vat_tu` và từ điển BU / miền được quản lý tập trung.
- Trình duyệt hiện đại (Chrome / Edge / Safari mới).

### 12.3 Hướng phát triển
- **Nhiều PM trên một đợt**: chờ mọi PM (theo nhóm) duyệt xong mới chuyển `PM_APPROVED`.
- **Mở rộng CSH ĐKLH** sang miền / nhóm khác (thêm vào `CSH_MIENS`, `CSH_GROUPS`, dữ liệu `stock.csh_dklh` phải đủ).
- **Đồng bộ Bravo tự động** thay cho script nạp tay.
- **Dashboard KPI** cho khối Cung ứng.
- **Import Excel đề xuất** để AM nhập `sl_dat` hàng loạt.
- **Optimistic locking** theo `updated_at`.
- **Bỏ hash v1** khi 100% tài khoản đã lên v2.
- **Tối ưu công thức** dựa trên kết quả tab Kiểm chứng gợi ý.

---

## 13. Phụ lục

### 13.1 Thuật ngữ

| Thuật ngữ | Giải thích |
|---|---|
| **BU** | Business Unit — ngành hàng (CH&CS, CTTM & CTUT, THNS & CSVT…). Mã: `chcs`, `cttm`, `thnk` |
| **Miền** | MB (Miền Bắc) / MT (Miền Trung) / MN (Miền Nam) |
| **AM** | Area Manager — đề xuất số lượng |
| **PM** | Product Manager — duyệt số lượng theo nhóm sản phẩm |
| **Manager** | Cấp phê duyệt cuối |
| **Purchasing** | Mua hàng — nhập PO, hoàn thành đợt |
| **Mã Bravo** | Mã SKU trên ERP Bravo |
| **Nhóm sản phẩm** | Cấp phân loại dùng cho scope PM và đợt |
| **Sản phẩm** | Cấp phân loại dưới nhóm, dùng để tính gợi ý |
| **DA / GU / KG** | Kho: DA = tồn thường, GU = vét thầu, KG = ký gửi |
| **Tổng tồn** | `DA + ký gửi` (không tính đi đường, vét thầu). Đợt CCDC/Thiết bị cộng thêm kho CCDC + KG CCDC (B21) |
| **TB tháng TH** | Trung bình tháng thực hiện (6 tháng với mã "Hay sử dụng", 12 tháng với mã khác) |
| **TB tháng KH** | Trung bình kế hoạch trong cửa sổ lệch leadtime (từ `sale_target`) |
| **%SD** | Tỷ lệ SL của SKU trong sản phẩm (12 tháng) |
| **Safety stock** | Số tháng tồn an toàn, cấu hình theo nhóm sản phẩm |
| **Số tháng đặt / Leadtime** | Số tháng nhu cầu cần đặt / số tháng hàng về |
| **Chủ sở hữu ĐKLH (CSH)** | Chủ sở hữu đăng ký lưu hành (xuất xứ) của lô hàng |
| **DM** | Đề nghị mua hàng trên Bravo |
| **PO** | Purchase Order trên Bravo |
| **Snapshot logistics** | Bộ số đi đường / ký gửi chốt tại 1 ngày |
| **WAPE** | Sai số tuyệt đối có trọng số, chỉ số đánh giá dự báo ở tab Kiểm chứng (8.1.6) |
| **Bias** | Độ lệch hệ thống của dự báo: dương là dự báo thừa, âm là dự báo thiếu (8.1.6) |
| **Mốc T** | Tháng giả định đặt hàng khi kiểm chứng gợi ý, sớm nhất 2026-08 (8.1.2) |

### 13.2 Ánh xạ UI ↔ Cột DB

**Đợt đặt hàng** (`app_order.order_sessions`)

| UI | Cột |
|---|---|
| Đợt | `ten_dot` |
| Thời gian | `ngay_mo` |
| Tạo bởi | `tao_boi` (hiển thị họ tên từ `shared.users`) |
| BU | `bu` |
| Loại hàng | `loai_hang` |
| Nhóm SP | `nhom_san_pham` |
| Miền | `mien` |
| Chủ sở hữu | `csh_dklh` |
| Trạng thái | `trang_thai` |
| TT đặt hàng | `de_nghi_mua_hang` + `po` |
| Ngày yêu cầu / PM duyệt / Manager duyệt | `ngay_yeu_cau` / `ngay_pm_duyet` / `ngay_manager_duyet` |
| Đặt hàng (ngày) | `min(order_session_po.tao_luc)` |
| Người / ngày hoàn thành | `nguoi_mua_hang` / `ngay_mua_hang` |
| Lý do / người / bước từ chối | `ly_do_tu_choi` / `nguoi_tu_choi` / `tu_choi_o_buoc` |

**PO** (`app_order.order_session_po`): Số PO `po` · DM `de_nghi_mua_hang` · Ghi chú `ghi_chu` · Người nhập `tao_boi` · Lúc nhập `tao_luc`.

**Dòng đặt hàng** (`app_order.order_items`)

| UI | Cột |
|---|---|
| SL yêu cầu / Ghi chú AM | `sl_dat` / `ghi_chu_dat` |
| SL PM duyệt / Ghi chú PM | `sl_duyet` / `ghi_chu_duyet` |
| SL đặt hàng / Ghi chú đặt hàng | `sl_dat_hang` / `ghi_chu_dat_hang` |
| Người / lúc cập nhật | `updated_by` / `updated_at` |

**Danh mục** (`shared.dm_vat_tu`): Mã Bravo `ma_bravo` · Mã NCC `ma_ncc` · Tên hàng `ten_vat_tu` · Nhóm SP `nhom_san_pham` · Sản phẩm `san_pham` · Giá thầu `don_gia_thau_moi` · BU `bu_code` · Mức độ SD `muc_do_sd` · Safety stock `safety_stock` · Cho đặt hàng `dat_hang`.

**Tồn kho & chỉ số**

| UI | Nguồn |
|---|---|
| Kho DA / Kho GU | `stock_agg` (theo CSH: `stock_csh_agg`) |
| Ký gửi (hàng KTV/BV) / Đi đường | `stock_agg` từ `logistics_input` |
| Kho CCDC / KG CCDC (đợt CCDC/Thiết bị) | `stock_ccdc_agg` |
| Tổng tồn | `stock_agg.tong_ton` (đợt CCDC/Thiết bị: cộng `stock_ccdc_agg`) |
| TB tháng TH, TB tháng KH, SL TH FY, %SD | `app_order.usage_indicators` |

**Cấu hình gợi ý** (`app_order.app_config.value`): `k1`, `k2`, `so_thang_dat_default`, `leadtime_thang_default`, `safety_stock_default`, `groups.<nhóm>.{k1, k2, so_thang_dat, leadtime_thang, safety_stock}`.

**Nhật ký** (`app_order.audit_log`): `timestamp`, `username`, `action`, `session_id`, `detail`.

---

*Mọi thay đổi nghiệp vụ cần cập nhật PRD này để đồng bộ với code (`sql/*.sql`, `supabase/functions/**`, `js/**`).*
