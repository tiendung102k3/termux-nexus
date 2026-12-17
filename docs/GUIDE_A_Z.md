# HƯỚNG DẪN CÀI ĐẶT NEXUS ULTIMATE 3.0 TỪ A ĐẾN Z

Hướng dẫn này dành cho Android 13, RAM 8 GB, không Root. Giao diện chọn **Online**: npm cài WebSocket backend; Monaco và xterm.js tải từ jsDelivr khi mở dashboard. Vì vậy cần Internet khi cài đặt và khi tải editor/terminal assets lần đầu trong mỗi phiên trình duyệt.

## A. Chuẩn bị

1. Cài Termux từ F-Droid hoặc GitHub Releases chính thức. Không trộn Termux và add-on có chữ ký từ các nguồn khác nhau.
2. Nếu dùng tính năng pin, cài thêm ứng dụng Termux:API từ cùng nguồn.
3. Tải `termux-nexus-ultimate-3.0.0.zip` và giải nén thành thư mục `termux-nexus` trong Download.
4. Đảm bảo còn tối thiểu khoảng 1 GB trống để cài package và dependency; dung lượng thực tế tùy package đã có.

## B. Cấp quyền bộ nhớ

Mở Termux và chạy:

```bash
termux-setup-storage
```

Chọn Allow. Kiểm tra:

```bash
ls ~/storage/shared
ls ~/storage/downloads
```

Android Scoped Storage giới hạn quyền truy cập. Termux không thể đọc tùy tiện dữ liệu riêng tư của ứng dụng khác.

## C. Cập nhật Termux

```bash
pkg update -y
pkg upgrade -y
```

Nếu lỗi mirror:

```bash
termux-change-repo
pkg update -y
```

## D. Cài môi trường nền

```bash
pkg install -y nodejs-lts python git tar zip unzip coreutils procps ffmpeg termux-api
```

Kiểm tra phiên bản:

```bash
node --version
npm --version
python --version
git --version
ffmpeg -version
```

Node.js phải từ 20 trở lên. Nếu lệnh `termux-battery-status` không chạy, mở/cài Termux:API cùng nguồn và cấp quyền cần thiết; phần pin là tùy chọn.

## E. Đi đến thư mục dự án

```bash
cd ~/storage/downloads/termux-nexus
ls -la
```

Phải thấy `install.sh`, `package.json`, `src`, `public`, `pty`, `scripts`, `tests`.

Nếu tên thư mục khác, chạy `ls ~/storage/downloads` rồi `cd` đúng thư mục.

## F. Cài NEXUS

```bash
bash install.sh
```

Trình cài đặt sẽ cập nhật package, cài runtime, sao chép mã nguồn sang `~/.local/share/nexus-ultimate`, tải dependency `ws` từ npm, chạy kiểm tra cú pháp/kiểm thử, sau đó tạo lệnh `nexus` trong `~/bin`.

**Internet bắt buộc ở bước npm install.** Nếu npm lỗi mạng:

```bash
cd ~/.local/share/nexus-ultimate
npm install --omit=dev --no-audit --no-fund --ignore-scripts
```

Sau khi mạng ổn định, chạy lại `bash install.sh` từ thư mục source để hoàn tất cài đặt.

## G. Nạp PATH và khởi động

Mở phiên Termux mới hoặc:

```bash
source ~/.bashrc
nexus
```

Dashboard mặc định:

```text
http://127.0.0.1:8080
```

Termux sẽ in Access Token. Sao chép token này và nhập vào trang đăng nhập. Không gửi token cho người khác.

## H. PTY Terminal

1. Mở menu PTY Terminal.
2. Chọn Connect session.
3. Chờ trạng thái Connected.
4. Thử các lệnh cơ bản:

```bash
pwd
whoami
uname -a
ls -la
```

Terminal là shell thật của Termux, không phải terminal giả lập. Mọi lệnh có quyền của ứng dụng Termux. Server giới hạn tối đa 3 WebSocket client; vẫn nên chỉ dùng trên thiết bị của bạn.

## I. Monaco Code Studio

1. Đảm bảo trình duyệt có Internet.
2. Mở Code Studio.
3. Nhập đường dẫn, ví dụ:

```text
~/projects/demo/src/index.js
```

4. Chọn Open file, chỉnh sửa và Save changes.

Monaco 0.52.2 tải từ jsDelivr qua AMD loader (upstream đã đánh dấu AMD deprecated, nên phiên bản này được pin để tránh tự động đổi loader). Nếu CDN bị chặn, editor không thể tải; các module backend khác vẫn hoạt động.

## J. Tạo project

Mở Projects, nhập tên như `demo-app`, chọn Create project. Workspace được tạo trong:

```text
~/projects/demo-app
```

Có các thư mục `src`, `docs`, `tests`, `scripts` và README.

Để clone GitHub/Git server HTTPS, nhập URL HTTPS và tên workspace rồi chọn Clone repository. Không hỗ trợ URL SSH trong luồng clone mặc định.

## K. Chạy project

Chọn profile phù hợp:

- Node: cần `package.json` có script `dev` hoặc `start`.
- Python: cần `main.py` hoặc `app.py`.
- PHP: cần `index.php` hoặc `public/index.php`; server chỉ bind `127.0.0.1`.
- Go: cần `go.mod`.

Chọn Run. Tiến trình chạy dưới UID Termux. Đây là profile quản lý tiến trình, không phải Docker/container isolation. Stop để dừng tiến trình.

## L. Git Studio

Nhập đường dẫn repo nằm trong `~/projects`, sau đó dùng Status, History, Branches, Diff. Có thể Stage/Unstage file, Commit, tạo/chuyển branch, Fetch, Pull (fast-forward only) và Push.

Nếu chưa cấu hình danh tính commit, chạy `git config --global user.name "Tên của bạn"` và `git config --global user.email "email@example.com"`. Git remote HTTPS có thể cần credential helper hoặc token được cấu hình an toàn trong Termux. Không nhập token vào URL remote vì có thể lưu trong history/log.

## M. File Manager

Duyệt HOME hoặc shared storage, mở thư mục và chọn file để mở trong Code Studio. Quyền truy cập bị giới hạn bởi Android và bộ kiểm tra đường dẫn của ứng dụng.

## N. Media Studio

Mở `~/storage/dcim`, `~/storage/pictures`, `~/storage/movies`, `~/storage/music` hoặc `~/storage/downloads`. Chạm file để xem ảnh, video, audio hoặc PDF. Video phụ thuộc codec trình duyệt; thử MP4/H.264 trước nếu định dạng khác không phát.

## O. Archive Manager

Nhập đường dẫn file/thư mục, nhãn và ZIP hoặc TAR.GZ. Archive được lưu trong:

```text
~/.config/termux-nexus/archives
```

Inspect để xem danh sách entry. Extract để giải nén vào thư mục đích thành thư mục `restored-*`. Helper từ chối đường dẫn traversal, symlink và special files.

## P. Backup & Restore

Create backup sẽ đóng gói cấu hình Nexus, `~/.termux` và `~/projects` nếu tồn tại. Backup được lưu trong:

```text
~/nexus-backups
```

Restore không ghi đè dữ liệu hiện tại. Nó giải nén vào `~/nexus-restore/<timestamp>` để bạn xem xét và tự chép phần cần phục hồi.

## Q. Plugin Center

Bật plugin và cấp capability tương ứng trước khi chạy. Plugin hiện là bộ action tích hợp được allowlist. Quyền là lớp kiểm tra ứng dụng, không phải sandbox hệ điều hành. Không chạy mã plugin không rõ nguồn gốc.

## R. System Monitor, packages và services

System Monitor đọc `/proc`, `df`, Termux API. Android có thể ẩn một số metric. Package Manager dùng `pkg`; Service Manager chỉ điều khiển service đã đăng ký trong `~/.termux/service`.

## S. Bảo mật

- Mặc định chỉ bind `127.0.0.1`.
- Không chỉnh host thành `0.0.0.0`.
- Không chia sẻ Access Token.
- PTY thực thi lệnh thật, do đó không mở dashboard cho người lạ.
- Plugin capability không phải sandbox.
- Dùng backup trước thao tác thay đổi lớn.

## T. Cập nhật

Dừng server bằng Ctrl+C, giải nén source phiên bản mới, sau đó chạy:

```bash
cd ~/storage/downloads/termux-nexus
bash install.sh
```

Installer giữ một bản ứng dụng trước đó tại `~/.local/share/nexus-ultimate.previous`. Token và dữ liệu nằm ngoài thư mục app nên không bị xóa.

## U. Gỡ cài đặt

Dừng server, sau đó:

```bash
rm -rf ~/.local/share/nexus-ultimate
rm -rf ~/.local/share/nexus-ultimate.new
rm -f ~/bin/nexus
```

Không xóa `~/.config/termux-nexus`, `~/projects` hoặc `~/nexus-backups` nếu muốn giữ token/dữ liệu cũ. Nếu muốn xóa hoàn toàn, hãy tự backup trước và chỉ xóa đúng thư mục dữ liệu bạn muốn loại bỏ.

## V. Xử lý lỗi

**`node: command not found`**

```bash
pkg install nodejs-lts
```

**`python: command not found`**

```bash
pkg install python
```

**`Cannot find package ws`**

```bash
cd ~/.local/share/nexus-ultimate
npm install --omit=dev
```

**Monaco/xterm không tải**: kiểm tra Internet, DNS, VPN/ad blocker hoặc CDN. Giao diện editor và terminal phụ thuộc CDN do bạn chọn Online.

**PTY báo Python bridge lỗi**: cài Python, kiểm tra `$SHELL`, chạy `python pty/bridge.py` trong thư mục app để xem lỗi. Mặc định shell là `$SHELL`, fallback Bash Termux rồi `/bin/sh`.

**Port 8080 đang sử dụng**: dừng tiến trình Nexus cũ. Có thể chọn port khác tạm thời bằng `PORT=8788 nexus`; khi đó mở `http://127.0.0.1:8788`.

**Không thấy ảnh/video**: chạy lại `termux-setup-storage`, cấp quyền Android, dùng đường dẫn `~/storage/...`.

**Video không tương thích**: thử MP4/H.264; codec HEVC/MKV phụ thuộc trình duyệt và Android.

**Android dừng tiến trình nền**: tắt tối ưu pin cho Termux nếu cần phiên dài. Thiết lập tùy hãng máy; không đảm bảo Android không dừng ứng dụng.

## W. Kiểm tra sau cài đặt

Mở phiên Termux khác và chạy:

```bash
curl http://127.0.0.1:8080/api/health
```

Kết quả phải có `"ok":true` và `"version":"3.0.0"`.

## X. Tự kiểm thử

```bash
cd ~/.local/share/nexus-ultimate
npm run check
npm test
```

## Y. Thư mục quan trọng

```text
~/.local/share/nexus-ultimate   source app
~/.config/termux-nexus          token, settings, archives, backups
~/projects                     project workspaces
~/nexus-restore                 restore review area
~/bin/nexus                     launcher
```

## Z. Kết luận

NEXUS ULTIMATE 3.0 là dashboard phát triển và quản trị cục bộ cho Termux. Nó không thay thế Docker, không có root, không vượt Android sandbox, và PTY cần được giữ riêng tư. Khi chạy đúng, nó cung cấp shell tương tác, editor online, Git GUI, quản lý tiến trình dự án, archive, backup và plugin actions trong một giao diện.
