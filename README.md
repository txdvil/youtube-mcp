# GwiGwi YouTube MCP

Server MCP untuk membaca data channel YouTube GwiGwi dari Claude: jam tayang YPP, video teratas, retensi, sumber trafik, dan kata kunci pencarian. Hanya membaca, tidak bisa mengubah atau mengupload apa pun. API-nya gratis (hanya ada kuota harian).

## Tools

| Tool | Isi |
|---|---|
| `ringkasan_channel` | Subscriber, total view, view & jam tayang 28 hari per jenis (panjang/shorts/live) |
| `jam_tayang_ypp` | Perkiraan jam tayang video panjang 365 hari, kekurangan menuju 4.000 & 8.000 jam, jam per hari yang perlu dikejar sebelum 1 Feb 2027, view Shorts 90 hari |
| `video_teratas` | Video dengan jam tayang/view/subscriber tertinggi, bisa disaring panjang/shorts/live |
| `daftar_video` | Upload terbaru + durasi, status, view, like, komentar |
| `detail_video` | Judul, deskripsi, tag, statistik, angka Analytics sejak tayang |
| `retensi_video` | Kurva retensi per 5% + 5 titik penonton paling banyak pergi |
| `statistik_harian` | View, jam tayang, subscriber per hari |
| `sumber_trafik` | Pencarian, suggested, browse, Shorts feed, eksternal, dll. |
| `kata_kunci_pencarian` | 25 kata kunci pencarian YouTube teratas |

## 1. Google Cloud (sekali saja)

1. Buka https://console.cloud.google.com dan buat project baru, misalnya `GwiGwi YouTube MCP`. Tidak perlu akun penagihan.
2. **APIs & Services > Library**: aktifkan **YouTube Data API v3** dan **YouTube Analytics API**.
3. **Google Auth Platform** (dulu "OAuth consent screen"):
   - User type: **External**. Isi nama aplikasi dan email kamu.
   - Di **Audience**, klik **Publish app** sampai statusnya **In production**.
     Jangan dibiarkan "Testing": refresh token aplikasi Testing kedaluwarsa setelah 7 hari dan connector akan berhenti bekerja.
   - Aplikasi tidak perlu diverifikasi Google karena hanya kamu yang memakai.
4. **Clients / Credentials > Create OAuth client ID** > tipe **Desktop app**. Salin **Client ID** dan **Client secret**.

## 2. Ambil refresh token (di PC Windows)

Butuh Node.js 20.6 atau lebih baru.

```bash
cd youtube-mcp
npm install
copy .env.example .env      # Windows (di Linux/Mac: cp)
```

Isi `GOOGLE_CLIENT_ID` dan `GOOGLE_CLIENT_SECRET` di `.env`, lalu:

```bash
npm run auth
```

Browser akan terbuka. Login dengan akun pemilik channel. Kalau channel GwiGwi memakai Brand Account, **pilih channel GwiGwi** di daftar akun. Muncul peringatan "Google hasn't verified this app"? Klik **Advanced > Go to … (unsafe)**. Itu aplikasi milikmu sendiri.

Terminal akan menampilkan nama channel (pastikan GwiGwi) dan baris `GOOGLE_REFRESH_TOKEN=...`. Simpan baris itu.

### Alternatif: auth langsung di VPS (tanpa Node di PC)

Isi `GOOGLE_CLIENT_ID` dan `GOOGLE_CLIENT_SECRET` di `.env` VPS, lalu di folder aplikasi:

```bash
npm run auth:url
```

Buka link yang muncul di browser PC, login, dan pilih channel GwiGwi. Browser lalu membuka `http://127.0.0.1:53682/callback?...` dan menampilkan "tidak bisa terhubung". Itu normal. Salin URL lengkap dari address bar dalam beberapa menit, lalu jalankan:

```bash
npm run auth:exchange -- "<URL lengkap>"
```

Token langsung ditulis ke `.env` tanpa ditampilkan.

## 3. Pasang di VPS (aaPanel)

Contoh memakai gwidev2025 dan subdomain `yt-mcp.gwigwi.com`.

1. Buat DNS A record `yt-mcp` yang mengarah ke IP VPS.
2. Upload folder ini ke VPS, misalnya `/www/wwwroot/youtube-mcp` (tanpa `node_modules`).
3. Buat `.env` di VPS dari `.env.example`, isi keempat nilainya. Buat `MCP_SECRET` dengan:
   ```bash
   node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
   ```
4. aaPanel > **Website > Node project > Add**:
   - Path: `/www/wwwroot/youtube-mcp`
   - Run command: `npm start`
   - Port: `8787`
   - Node version: 20 atau lebih baru
   - Domain: `yt-mcp.gwigwi.com`
   aaPanel akan menjalankan `npm install` dan membuat reverse proxy Nginx.
5. Pasang SSL Let's Encrypt untuk domain itu di menu SSL.
6. Tes: `https://yt-mcp.gwigwi.com/health` harus menampilkan `{"ok":true}`.

Tanpa aaPanel, cukup jalankan `npm install && npm start` dengan pm2 lalu reverse proxy `https://yt-mcp.gwigwi.com` ke `http://127.0.0.1:8787`.

## 4. Tambahkan ke Claude

claude.ai > **Settings > Connectors > Add custom connector**:

- Name: `YouTube GwiGwi`
- URL: `https://yt-mcp.gwigwi.com/mcp/<MCP_SECRET>`
- Kolom OAuth dikosongkan.

Lalu coba di chat: "cek progres jam tayang YPP GwiGwi".

## Keamanan

- URL connector berisi `MCP_SECRET`. Siapa pun yang tahu URL itu bisa membaca data Analytics channel (tidak bisa mengubah apa pun). Jangan dibagikan. Kalau bocor, ganti `MCP_SECRET` lalu restart.
- `.env` jangan masuk Git (sudah ada di `.gitignore`).
- Akses bisa dicabut kapan saja di https://myaccount.google.com/permissions.

## Masalah umum

- **`invalid_grant`**: refresh token kedaluwarsa atau dicabut. Pastikan app berstatus *In production*, jalankan ulang `npm run auth`, ganti token di `.env`, lalu restart.
- **Akun tidak punya channel**: saat auth kamu memilih akun Google pribadi, bukan Brand Account GwiGwi. Ulangi auth dan pilih channel yang benar.
- **Angka beda dengan YouTube Studio**: Analytics API memberi perkiraan dan datanya terlambat 1–2 hari. Untuk syarat YPP, angka resmi tetap yang ada di YouTube Studio > Penghasilan.
