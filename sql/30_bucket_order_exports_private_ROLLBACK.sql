-- Mở lại bucket: link "Tải Excel" trong mail cũ hoạt động lại (và lại công khai).
-- Chỉ có tác dụng lâu dài khi order-api đã quay về bản cũ: bản mới tự đóng bucket ở lần gửi mail kế tiếp.
update storage.buckets set public = true where id = 'order-exports';
