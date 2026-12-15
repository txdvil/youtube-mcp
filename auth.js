// Ambil GOOGLE_REFRESH_TOKEN untuk server MCP.
//
// Mode 1 — di PC yang punya browser:
//   npm run auth
//   (membuka login Google, lalu mencetak refresh token)
//
// Mode 2 — langsung di VPS (tanpa browser di server):
//   npm run auth:url                      -> cetak link login
//   (buka link di browser PC, login, pilih channel GwiGwi. Browser akan diarahkan ke
//    http://127.0.0.1:53682/callback?... dan menampilkan "tidak bisa terhubung" — itu normal.
//    Salin URL lengkap dari address bar.)
//   npm run auth:exchange -- "<URL lengkap>"
//   (menukar kode, mengecek nama channel, lalu menulis GOOGLE_REFRESH_TOKEN ke .env
//    tanpa menampilkan token)

import fs from "node:fs";
import http from "node:http";
import { exec } from "node:child_process";
import { fileURLToPath } from "node:url";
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
const ENV_PATH = fileURLToPath(new URL(".env", import.meta.url));

const oauth = new google.auth.OAuth2(GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, REDIRECT);
const authUrl = oauth.generateAuthUrl({ access_type: "offline", prompt: "consent", scope: SCOPES });

async function exchange(code) {
  const { tokens } = await oauth.getToken(code);
  oauth.setCredentials(tokens);
  const yt = google.youtube({ version: "v3", auth: oauth });
  const { data } = await yt.channels.list({ part: ["snippet"], mine: true });
  const channel = data.items?.[0]?.snippet?.title || null;
  return { tokens, channel };
}

function writeEnvToken(token) {
  let txt = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, "utf8") : "";
  const line = `GOOGLE_REFRESH_TOKEN=${token}`;
  if (/^GOOGLE_REFRESH_TOKEN=.*$/m.test(txt)) txt = txt.replace(/^GOOGLE_REFRESH_TOKEN=.*$/m, line);
  else txt = txt.replace(/\n?$/, "\n") + line + "\n";
  fs.writeFileSync(ENV_PATH, txt); // file yang sudah ada mempertahankan pemilik & izinnya
}

const [mode, arg] = process.argv.slice(2);

if (mode === "url") {
  console.log("Buka link ini di browser PC, login dengan akun pemilik channel, dan pilih channel GwiGwi:\n");
  console.log(authUrl + "\n");
  console.log('Setelah login, browser membuka http://127.0.0.1:53682/callback?... dan menampilkan "tidak bisa terhubung".');
  console.log("Itu normal. Salin URL lengkap dari address bar, lalu jalankan:");
  console.log('  npm run auth:exchange -- "<URL lengkap>"');
} else if (mode === "exchange") {
  if (!arg) {
    console.error('Pakai: npm run auth:exchange -- "<URL callback lengkap atau kode>"');
    process.exit(1);
  }
  let code = arg.trim();
  if (/^https?:\/\//.test(code)) {
    const u = new URL(code);
    if (u.searchParams.get("error")) {
      console.error("Login dibatalkan/gagal: " + u.searchParams.get("error"));
      process.exit(1);
    }
    code = u.searchParams.get("code");
  }
  if (!code) {
    console.error("Kode tidak ditemukan di URL itu.");
    process.exit(1);
  }
  try {
    const { tokens, channel } = await exchange(code);
    if (!channel) {
      console.error("Akun ini tidak punya channel YouTube. Ulangi dan pilih channel GwiGwi (Brand Account).");
      process.exit(1);
    }
    if (!tokens.refresh_token) {
      console.error(
        "Google tidak mengirim refresh token. Cabut akses aplikasi di https://myaccount.google.com/permissions lalu ulangi dari auth:url."
      );
      process.exit(1);
    }
    writeEnvToken(tokens.refresh_token);
    console.log(`Berhasil. Channel: ${channel}`);
    console.log(`GOOGLE_REFRESH_TOKEN sudah ditulis ke ${ENV_PATH} (tidak ditampilkan).`);
  } catch (e) {
    const msg = e?.response?.data?.error_description || e?.response?.data?.error || e.message;
    console.error("Gagal menukar kode: " + msg);
    if (/invalid_grant/i.test(String(msg)))
      console.error("Kode sudah dipakai atau kedaluwarsa (berlaku beberapa menit). Ulangi dari auth:url.");
    process.exit(1);
  }
} else {
  // Mode 1: loopback lokal di PC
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
      const { tokens, channel } = await exchange(code);
      res.end(`Berhasil. Channel: ${channel || "(tidak ada channel di akun ini)"}. Kembali ke terminal.`);
      console.log(`\nChannel yang terhubung: ${channel || "(tidak ada)"}`);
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
    console.log(authUrl + "\n");
    const opener =
      process.platform === "win32" ? `start "" "${authUrl}"` : process.platform === "darwin" ? `open "${authUrl}"` : `xdg-open "${authUrl}"`;
    exec(opener, () => {});
  });
}
