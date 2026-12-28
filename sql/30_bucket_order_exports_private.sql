-- S8: đóng bucket order-exports (file Excel từng đợt, trước đây ai có link trong mail cũng mở được mãi).
-- CHẠY SAU KHI order-api bản mới đã deploy: bản cũ tự đặt lại public mỗi lần gửi mail.
-- Bản mới cũng tự đóng bucket ở lần gửi mail đầu tiên; chạy file này để đóng ngay, không phải chờ.
-- Tác động: link "Tải Excel" trong các mail gửi TRƯỚC bản mới ngừng hoạt động; link "Mở app" vẫn dùng được.
-- Không xoá file nào.
update storage.buckets set public = false where id = 'order-exports';

-- Kiểm tra: phải ra public = false
select id, public from storage.buckets where id = 'order-exports';
