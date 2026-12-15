// Jalankan sekali di PC (bukan di VPS): npm run auth
// Membuka login Google, lalu mencetak GOOGLE_REFRESH_TOKEN untuk diisi di .env server.

import http from "node:http";
import { exec } from "node:child_process";
import { google } from "googleapis";

const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET } = process.env;
if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
  console.error("Isi GOOGLE_CLIENT_ID dan GOOGLE_CLIENT_SECRET di file .env dulu.");
  process.exit(1);
}

const PORT = 53682;
const REDIRECT = `http://127.0.0.1:${PORT}/callback`;
const SCOPES = [
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
];

const oauth = new google.auth.OAuth2(GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, REDIRECT);
const url = oauth.generateAuthUrl({ access_type: "offline", prompt: "consent", scope: SCOPES });

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, REDIRECT);
  if (u.pathname !== "/callback") return res.end();
  const code = u.searchParams.get("code");
  if (!code) {
    res.end("Login dibatalkan atau gagal: " + (u.searchParams.get("error") || "tanpa kode"));
    server.close();
    return;
  }
  try {
    const { tokens } = await oauth.getToken(code);
    oauth.setCredentials(tokens);
    const yt = google.youtube({ version: "v3", auth: oauth });
    const { data } = await yt.channels.list({ part: ["snippet"], mine: true });
    const nama = data.items?.[0]?.snippet?.title || "(tidak ada channel di akun ini)";
    res.end(`Berhasil. Channel: ${nama}. Kembali ke terminal.`);
    console.log(`\nChannel yang terhubung: ${nama}`);
    if (!tokens.refresh_token) {
      console.log("Google tidak mengirim refresh token. Cabut akses aplikasi di https://myaccount.google.com/permissions lalu ulangi.");
    } else {
      console.log("\nSalin baris ini ke .env di server:\n");
      console.log(`GOOGLE_REFRESH_TOKEN=${tokens.refresh_token}\n`);
    }
  } catch (e) {
    res.end("Gagal menukar kode: " + e.message);
    console.error(e.message);
  }
  server.close();
});

server.listen(PORT, "127.0.0.1", () => {
  console.log("Buka link ini di browser dan login dengan akun pemilik channel GwiGwi.");
  console.log("Kalau muncul daftar akun/channel, pilih channel GwiGwi.\n");
  console.log(url + "\n");
  const opener = process.platform === "win32" ? `start "" "${url}"` : process.platform === "darwin" ? `open "${url}"` : `xdg-open "${url}"`;
  exec(opener, () => {});
});
