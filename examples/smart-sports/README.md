# VinciBot Smart Sports: code các bài chính thức

Các chương trình mẫu cho thảm **3-in-1 Smart Sports Kit** của Matatalab. Thảm gồm 3 khu:

| Khu trên map | Bộ bài chính thức |
|---|---|
| Sân bóng rổ cam, có 3 chấm màu đỏ / xanh lá / vàng | Basketball 1–4 |
| Sân bóng đá xanh lá, có khung thành | Football 1–4 |
| Đường chạy dò line, có vạch xanh lá và đỏ | Track and Field 1–5 |

Toàn bộ code lấy từ mục **Tutorials** của trình soạn thảo [vinci.matatastudio.com](https://vinci.matatastudio.com/). Danh sách tutorial do API `https://prod-api.matatalab.com/v1/codingTips?size=10000&deviceType=1&lang=en` trả về. Mỗi bài có trường `source` trỏ tới file `.mc`, chính là project Scratch dạng zip.

## Thư mục

- `official/*.mc`: 13 file project gốc, tải nguyên vẹn từ static.matatalab.com. Danh sách nguồn nằm trong `official/sources.json`.
- `scripts/*.json`: cùng 13 chương trình, đã chuyển sang định dạng script của vincibot-mcp (đọc bằng `get_project`).
- `commented/Track-3-Color-Line-Following.vi.json`: bài Track and Field 3, mỗi block có một comment tiếng Việt giải thích (trường `comment`).

Các file `.mc` thuộc về Matatalab, được giữ nguyên để tiện thử nghiệm; nguồn gốc từng file nằm trong `official/sources.json`.

## 13 chương trình

| Bài | Extension cần | My Blocks | Bắt đầu bằng |
|---|---|---|---|
| Football 1: Clean up the Football Field | MOTOR | – | nút tam giác |
| Football 2: Penalty Kick | MOTOR, IR Remote | – | nút tam giác (2 script) |
| Football 3: Shootout! | MOTOR, IR Remote | – | khi robot khởi động, lái bằng remote IR |
| Football 4: Dribble Past the Defenders | – | Get the score | nút tam giác, biến `Score` |
| Basketball 1: Three-point Shooting | MOTOR, IR Remote | Shooting strength %s, Red/Green/Yellow basketball frame | IR remote nút play |
| Basketball 2: Continuous Shooting | MOTOR, IR Remote | như Basketball 1 | nút tam giác + IR remote |
| Basketball 3: AI automatic shooting | MOTOR, IR Remote, TinyML | Load the basketball, Cube, Cylinder, Triangular cone, Shooting strength %s | IR remote + nút tam giác |
| Basketball 4: Cheerleading Show | IoT | – | nút tam giác, khi robot khởi động, MQTT |
| Track and Field 1: 400 Meter Race | – | – | nút tam giác |
| Track and Field 2: Obstacle Race | – | avoid the obstacle | nút tam giác |
| Track and Field 3: Detecting Colors During Line Following | – | Line following, red/green/yellow color detected | nút tam giác |
| Track and Field 4: Relay Race | – | như Track 3 | nút tam giác, tin nhắn IR "1" |
| Track and Field 5: Obstacle Relay Race | – | như Track 3 + avoid the obstale | nút tam giác, tin nhắn IR "1" |

Phần cứng: MOTOR là motor LEGO 9686 dùng cho cơ cấu sút, ném và kẹp bóng. IR Remote là remote hồng ngoại chính hãng. Theo thông báo trên trình soạn thảo, MOTOR cần firmware VinciBot **V1.2.3** trở lên, AI Vision Module cần **V1.2.0** trở lên. Xem tutorial "VinciBot Firmware Upgrade Instruction".

**Hai bài chưa chạy ngay được:**
- **Basketball 3** dùng model TinyML (ToF) do bạn tự huấn luyện. Code chọn model `"1"` với nhãn tiếng Trung (正方形 / 圆形 / 三角形). Cần huấn luyện model rồi chọn lại model và nhãn trong các block TinyML.
- **Basketball 4** có sẵn Wi-Fi mẫu của Matatalab (`matatalab-2g`) và topic MQTT `Cheeerleading`. Cần đổi sang Wi-Fi và MQTT của bạn.

Ngoài ra có 5 tutorial lắp ráp (Engineering construction) **không có code**, chỉ hướng dẫn lắp cơ cấu mà code ở trên điều khiển:
- Football 1: Mechanical Claw
- Football 3: Kicking Mechanism
- Basketball 1: Shooting Mechanism
- Basketball 2: Automatic Ball-loading Machine
- Basketball 3: Turntable

## Dùng với vincibot-mcp

Bản 0.2.0 trở lên hỗ trợ đủ các bài này: extension tự nạp, My Blocks, menu động, comment và file `.mc`.

- **Mở nguyên bài:** `open_sb3` với `path` trỏ tới file trong `official/`, ví dụ `examples/smart-sports/official/Football-2---Penalty-Kick.mc`.
- **Viết lại hoặc chỉnh sửa:** lấy mảng `scripts` trong `scripts/<bài>.json` (hoặc `commented/…`), rồi gọi `set_project` với `{ "scripts": [...] }`. MCP tự thêm extension MOTOR, IR Remote… nếu trình soạn thảo chưa có.
- **Lưu lên tài khoản:** `save_to_account` với `title` không chứa ký tự đặc biệt, tối đa 30 ký tự, ví dụ `Track 3 Color Line Following`.
- **Nạp xuống robot:** `upload_program`. MCP sẽ hỏi bạn có kết nối robot không, rồi kết nối luôn.

Cả 13 bài đã được kiểm tra hai chiều qua MCP: mở file → `get_project` → `set_project` vào project trống → lưu. Kết quả có cùng block và cùng giá trị với file gốc (`npm run roundtrip -- examples/smart-sports/official/*.mc`). Riêng ô số được so theo giá trị, vì file cũ lưu `math_number` còn trình soạn thảo bây giờ dùng `math_0to100_number`.
