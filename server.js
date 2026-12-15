// GwiGwi YouTube MCP — server MCP (Streamable HTTP) untuk membaca data channel YouTube
// lewat YouTube Data API v3 dan YouTube Analytics API. Hanya membaca, tidak mengubah apa pun.

import crypto from "node:crypto";
import express from "express";
import { google } from "googleapis";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

const {
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  GOOGLE_REFRESH_TOKEN,
  MCP_SECRET,
  PORT = "8787",
  HOST = "127.0.0.1",
} = process.env;

const missing = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN", "MCP_SECRET"].filter(
  (k) => !process.env[k]
);
if (missing.length) {
  console.error(`Variabel .env belum diisi: ${missing.join(", ")}`);
  process.exit(1);
}
if (MCP_SECRET.length < 24) {
  console.error("MCP_SECRET terlalu pendek. Pakai minimal 24 karakter acak (lihat README).");
  process.exit(1);
}

// ---------- Google API ----------
const oauth = new google.auth.OAuth2(GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET);
oauth.setCredentials({ refresh_token: GOOGLE_REFRESH_TOKEN });
const yt = google.youtube({ version: "v3", auth: oauth });
const yta = google.youtubeAnalytics({ version: "v2", auth: oauth });

// ---------- Utilitas ----------
const JENIS = { panjang: "videoOnDemand", shorts: "shorts", live: "liveStream" };
// Nilai creatorContentType dari Analytics API berbentuk camelCase
const LABEL_JENIS = {
  videoOnDemand: "video panjang",
  shorts: "shorts",
  liveStream: "live",
  posts: "postingan",
  story: "story",
  creatorContentTypeUnspecified: "tidak diketahui",
};
const YPP_SEKARANG = 4000;
const YPP_2027 = 8000;
const TANGGAL_YPP_2027 = "2027-02-01";

const fmtDate = (d) => d.toISOString().slice(0, 10);
const daysAgo = (n) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return fmtDate(d);
};
const round = (n, p = 1) => Math.round(n * 10 ** p) / 10 ** p;

function isoDurationToSec(iso = "") {
  const m = iso.match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return 0;
  const [, d = 0, h = 0, mi = 0, s = 0] = m.map((x) => Number(x || 0));
  return d * 86400 + h * 3600 + mi * 60 + s;
}
const secToText = (s) => {
  s = Math.round(s);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
};

// Menjalankan laporan Analytics dan mengubah baris menjadi objek
async function report({ startDate, endDate, metrics, dimensions, filters, sort, maxResults }) {
  const params = { ids: "channel==MINE", startDate, endDate, metrics };
  if (dimensions) params.dimensions = dimensions;
  if (filters) params.filters = filters;
  if (sort) params.sort = sort;
  if (maxResults) params.maxResults = maxResults;
  const { data } = await yta.reports.query(params);
  const cols = (data.columnHeaders || []).map((c) => c.name);
  return (data.rows || []).map((r) => Object.fromEntries(r.map((v, i) => [cols[i], v])));
}

async function getVideos(ids) {
  const out = {};
  for (let i = 0; i < ids.length; i += 50) {
    const { data } = await yt.videos.list({
      part: ["snippet", "contentDetails", "statistics", "status"],
      id: ids.slice(i, i + 50),
      maxResults: 50,
    });
    for (const v of data.items || []) out[v.id] = v;
  }
  return out;
}

async function getChannel() {
  const { data } = await yt.channels.list({ part: ["snippet", "statistics", "contentDetails"], mine: true });
  if (!data.items?.length) throw new Error("Akun Google ini tidak punya channel. Ulangi auth dan pilih channel GwiGwi.");
  return data.items[0];
}

function explainError(e) {
  const msg = e?.response?.data?.error?.message || e?.errors?.[0]?.message || e?.message || String(e);
  if (/invalid_grant/i.test(msg))
    return `${msg}\nRefresh token kedaluwarsa atau dicabut. Jalankan ulang "npm run auth" lalu ganti GOOGLE_REFRESH_TOKEN di .env. Pastikan OAuth consent screen berstatus "In production", bukan "Testing" (token versi Testing kedaluwarsa dalam 7 hari).`;
  if (/quota/i.test(msg)) return `${msg}\nKuota harian habis. Kuota direset tengah malam waktu Pasifik (sekitar pukul 16.00 WIT).`;
  return msg;
}

const ok = (obj) => ({ content: [{ type: "text", text: JSON.stringify(obj, null, 2) }] });
const fail = (e) => ({ content: [{ type: "text", text: `Error: ${explainError(e)}` }], isError: true });
const safe = (fn) => async (args) => {
  try {
    return ok(await fn(args));
  } catch (e) {
    return fail(e);
  }
};

const zTanggal = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe("Format YYYY-MM-DD");
const zJenis = z.enum(["semua", "panjang", "shorts", "live"]).default("semua");
const RO = { readOnlyHint: true, openWorldHint: true };

// ---------- Tools ----------
function buildServer() {
  const server = new McpServer({ name: "gwigwi-youtube", version: "1.2.0" });

  server.registerTool(
    "ringkasan_channel",
    {
      title: "Ringkasan channel",
      description:
        "Nama channel, subscriber, total view, jumlah video, serta view dan jam tayang 28 hari terakhir dipisah per jenis konten (video panjang, shorts, live).",
      inputSchema: {},
      annotations: RO,
    },
    safe(async () => {
      const ch = await getChannel();
      const rows = await report({
        startDate: daysAgo(28),
        endDate: daysAgo(1),
        metrics: "views,estimatedMinutesWatched,subscribersGained,subscribersLost",
        dimensions: "creatorContentType",
      });
      return {
        channel: ch.snippet.title,
        channel_id: ch.id,
        subscriber: Number(ch.statistics.subscriberCount),
        total_view: Number(ch.statistics.viewCount),
        jumlah_video: Number(ch.statistics.videoCount),
        periode_28_hari: { mulai: daysAgo(28), sampai: daysAgo(1) },
        per_jenis: rows.map((r) => ({
          jenis: LABEL_JENIS[r.creatorContentType] || r.creatorContentType,
          view: r.views,
          jam_tayang: round(r.estimatedMinutesWatched / 60),
          subscriber_bersih: r.subscribersGained - r.subscribersLost,
        })),
      };
    })
  );

  server.registerTool(
    "jam_tayang_ypp",
    {
      title: "Progres syarat monetisasi (YPP)",
      description:
        "Perkiraan jam tayang video panjang + live dalam 365 hari terakhir dan view Shorts 90 hari terakhir, dibandingkan dengan syarat YPP (4.000 jam sekarang, 8.000 jam untuk pendaftar mulai 1 Februari 2027). Angka dari Analytics API adalah perkiraan; angka resmi ada di YouTube Studio > Penghasilan.",
      inputSchema: {},
      annotations: RO,
    },
    safe(async () => {
      const end = daysAgo(1);
      const [y365, s90, d28] = await Promise.all([
        report({ startDate: daysAgo(365), endDate: end, metrics: "estimatedMinutesWatched,views", dimensions: "creatorContentType" }),
        report({ startDate: daysAgo(90), endDate: end, metrics: "views", dimensions: "creatorContentType" }),
        report({ startDate: daysAgo(28), endDate: end, metrics: "estimatedMinutesWatched", dimensions: "creatorContentType" }),
      ]);
      // Jam tayang video panjang + live dari iklan (tidak dihitung YPP)
      let iklanJam = null;
      try {
        let m = 0;
        for (const t of ["videoOnDemand", "liveStream"]) {
          const rs = await report({
            startDate: daysAgo(365),
            endDate: end,
            metrics: "estimatedMinutesWatched",
            dimensions: "insightTrafficSourceType",
            filters: `creatorContentType==${t}`,
          });
          m += rs.filter((r) => r.insightTrafficSourceType === "ADVERTISING").reduce((a, r) => a + r.estimatedMinutesWatched, 0);
        }
        iklanJam = m / 60;
      } catch {
        iklanJam = null;
      }
      const sumMin = (rows, types) =>
        rows.filter((r) => types.includes(r.creatorContentType)).reduce((a, r) => a + r.estimatedMinutesWatched, 0);
      const longTypes = ["videoOnDemand", "liveStream"];
      const jam = sumMin(y365, longTypes) / 60;
      const jam28 = sumMin(d28, longTypes) / 60;
      const shorts90 = s90.filter((r) => r.creatorContentType === "shorts").reduce((a, r) => a + r.views, 0);
      const hariMenuju2027 = Math.max(0, Math.ceil((new Date(TANGGAL_YPP_2027) - new Date()) / 86400000));
      const jamTanpaIklan = iklanJam === null ? null : jam - iklanJam;
      const dasar = jamTanpaIklan ?? jam;
      const kurang4k = Math.max(0, YPP_SEKARANG - dasar);
      return {
        catatan:
          "Perkiraan. YPP hanya menghitung jam tayang publik, tidak menghitung jam tayang Shorts di Shorts Feed, dan tidak menghitung jam tayang dari kampanye iklan. Cek angka resmi di YouTube Studio > Penghasilan.",
        jam_tayang_panjang_365_hari: round(jam),
        jam_tayang_panjang_dari_iklan: iklanJam === null ? "tidak tersedia" : round(iklanJam),
        jam_tayang_panjang_tanpa_iklan: jamTanpaIklan === null ? "tidak tersedia" : round(jamTanpaIklan),
        dasar_hitungan_syarat: jamTanpaIklan === null ? "termasuk iklan (data iklan tidak tersedia)" : "tanpa iklan",
        rincian_365_hari: y365.map((r) => ({
          jenis: LABEL_JENIS[r.creatorContentType] || r.creatorContentType,
          jam_tayang: round(r.estimatedMinutesWatched / 60),
          view: r.views,
        })),
        jam_tayang_panjang_28_hari: round(jam28),
        laju_per_hari_28_hari: round(jam28 / 28),
        syarat_sekarang_4000: {
          kurang_jam: round(kurang4k),
          hari_menuju_1_feb_2027: hariMenuju2027,
          perlu_jam_per_hari: hariMenuju2027 ? round(kurang4k / hariMenuju2027) : null,
        },
        syarat_2027_8000: { kurang_jam: round(Math.max(0, YPP_2027 - dasar)) },
        view_shorts_90_hari: shorts90,
        syarat_shorts: { sekarang: 10_000_000, mulai_2027: 20_000_000 },
      };
    })
  );

  server.registerTool(
    "video_teratas",
    {
      title: "Video teratas",
      description:
        "Daftar video dengan jam tayang/view/subscriber tertinggi pada rentang tanggal tertentu, lengkap dengan judul, durasi, rata-rata durasi tonton, dan persentase ditonton.",
      inputSchema: {
        mulai: zTanggal.optional().describe("Tanggal mulai YYYY-MM-DD. Default 28 hari lalu"),
        sampai: zTanggal.optional().describe("Tanggal akhir YYYY-MM-DD. Default kemarin"),
        jenis: zJenis.describe("semua | panjang | shorts | live"),
        urut: z.enum(["jam_tayang", "view", "subscriber"]).default("jam_tayang"),
        jumlah: z.number().int().min(1).max(50).default(10),
      },
      annotations: RO,
    },
    safe(async ({ mulai, sampai, jenis = "semua", urut = "jam_tayang", jumlah = 10 }) => {
      const sortMap = { jam_tayang: "-estimatedMinutesWatched", view: "-views", subscriber: "-subscribersGained" };
      const base = {
        startDate: mulai || daysAgo(28),
        endDate: sampai || daysAgo(1),
        metrics: "views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained",
        dimensions: "video",
        sort: sortMap[urut],
      };
      let rows;
      let postFilter = false;
      if (jenis === "semua") {
        rows = await report({ ...base, maxResults: jumlah });
      } else {
        try {
          rows = await report({ ...base, filters: `creatorContentType==${JENIS[jenis]}`, maxResults: jumlah });
        } catch {
          // Cadangan bila filter creatorContentType tidak didukung untuk laporan ini
          rows = await report({ ...base, maxResults: 200 });
          postFilter = true;
        }
      }
      const vids = await getVideos(rows.map((r) => r.video));
      let list = rows.map((r) => {
        const v = vids[r.video];
        const dur = isoDurationToSec(v?.contentDetails?.duration);
        return {
          video_id: r.video,
          judul: v?.snippet?.title ?? "(video dihapus/privat)",
          tayang: v?.snippet?.publishedAt?.slice(0, 10),
          durasi: secToText(dur),
          _dur: dur,
          view: r.views,
          jam_tayang: round(r.estimatedMinutesWatched / 60),
          rata_durasi_tonton: secToText(r.averageViewDuration),
          persen_ditonton: round(r.averageViewPercentage),
          subscriber_baru: r.subscribersGained,
          url: `https://youtu.be/${r.video}`,
        };
      });
      if (postFilter) {
        // Perkiraan: Shorts ≤ 180 detik
        list = list.filter((x) => (jenis === "shorts" ? x._dur && x._dur <= 180 : x._dur > 180)).slice(0, jumlah);
      }
      return {
        periode: { mulai: base.startDate, sampai: base.endDate },
        jenis,
        ...(postFilter ? { catatan: "Jenis ditebak dari durasi (≤3 menit = Shorts)." } : {}),
        video: list.map(({ _dur, ...x }) => x),
      };
    })
  );

  server.registerTool(
    "daftar_video",
    {
      title: "Daftar upload terbaru",
      description: "Upload terbaru channel: judul, tanggal, durasi, status (publik/unlisted/privat), view, like, komentar.",
      inputSchema: { jumlah: z.number().int().min(1).max(50).default(20) },
      annotations: RO,
    },
    safe(async ({ jumlah = 20 }) => {
      const ch = await getChannel();
      const { data } = await yt.playlistItems.list({
        part: ["contentDetails"],
        playlistId: ch.contentDetails.relatedPlaylists.uploads,
        maxResults: jumlah,
      });
      const ids = (data.items || []).map((i) => i.contentDetails.videoId);
      const vids = await getVideos(ids);
      return ids
        .filter((id) => vids[id])
        .map((id) => {
          const v = vids[id];
          return {
            video_id: id,
            judul: v.snippet.title,
            tayang: v.snippet.publishedAt.slice(0, 10),
            durasi: secToText(isoDurationToSec(v.contentDetails.duration)),
            status: v.status.privacyStatus,
            view: Number(v.statistics.viewCount || 0),
            like: Number(v.statistics.likeCount || 0),
            komentar: Number(v.statistics.commentCount || 0),
          };
        });
    })
  );

  server.registerTool(
    "detail_video",
    {
      title: "Detail satu video",
      description:
        "Judul, deskripsi, tag, durasi, statistik publik, dan angka Analytics sejak tayang (jam tayang, rata-rata durasi tonton, persen ditonton, subscriber, share) untuk satu video.",
      inputSchema: { video_id: z.string().min(5).describe("ID video, mis. dQw4w9WgXcQ") },
      annotations: RO,
    },
    safe(async ({ video_id }) => {
      const v = (await getVideos([video_id]))[video_id];
      if (!v) throw new Error("Video tidak ditemukan atau bukan milik channel ini.");
      const [a] = await report({
        startDate: v.snippet.publishedAt.slice(0, 10),
        endDate: daysAgo(1),
        metrics:
          "views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,likes,comments,shares,subscribersGained",
        filters: `video==${video_id}`,
      });
      return {
        judul: v.snippet.title,
        tayang: v.snippet.publishedAt,
        durasi: secToText(isoDurationToSec(v.contentDetails.duration)),
        status: v.status.privacyStatus,
        tag: v.snippet.tags || [],
        deskripsi: v.snippet.description,
        statistik_publik: v.statistics,
        analytics_sejak_tayang: a
          ? {
              view: a.views,
              jam_tayang: round(a.estimatedMinutesWatched / 60),
              rata_durasi_tonton: secToText(a.averageViewDuration),
              persen_ditonton: round(a.averageViewPercentage),
              like: a.likes,
              komentar: a.comments,
              share: a.shares,
              subscriber_baru: a.subscribersGained,
            }
          : "Belum ada data Analytics (biasanya muncul 1–2 hari setelah tayang).",
      };
    })
  );

  server.registerTool(
    "retensi_video",
    {
      title: "Kurva retensi penonton",
      description:
        "Kurva retensi satu video: persentase penonton yang masih menonton di tiap titik video (per 5%), plus perbandingan dengan video lain berdurasi serupa. Untuk menemukan bagian yang membuat penonton pergi.",
      inputSchema: { video_id: z.string().min(5) },
      annotations: RO,
    },
    safe(async ({ video_id }) => {
      const v = (await getVideos([video_id]))[video_id];
      if (!v) throw new Error("Video tidak ditemukan atau bukan milik channel ini.");
      const dur = isoDurationToSec(v.contentDetails.duration);
      const rows = await report({
        startDate: v.snippet.publishedAt.slice(0, 10),
        endDate: daysAgo(1),
        metrics: "audienceWatchRatio,relativeRetentionPerformance",
        dimensions: "elapsedVideoTimeRatio",
        filters: `video==${video_id}`,
      });
      if (!rows.length) return { judul: v.snippet.title, catatan: "Belum ada data retensi (view masih terlalu sedikit)." };
      const titik = rows
        .filter((r) => Math.round(r.elapsedVideoTimeRatio * 100) % 5 === 0)
        .map((r) => ({
          posisi: `${Math.round(r.elapsedVideoTimeRatio * 100)}%`,
          detik: secToText(r.elapsedVideoTimeRatio * dur),
          masih_menonton_persen: round(r.audienceWatchRatio * 100),
          dibanding_video_serupa: round(r.relativeRetentionPerformance, 2),
        }));
      // Penurunan terbesar antar titik
      const drops = [];
      for (let i = 1; i < rows.length; i++) {
        drops.push({
          di_detik: secToText(rows[i].elapsedVideoTimeRatio * dur),
          turun_persen_poin: round((rows[i - 1].audienceWatchRatio - rows[i].audienceWatchRatio) * 100),
        });
      }
      drops.sort((a, b) => b.turun_persen_poin - a.turun_persen_poin);
      return {
        judul: v.snippet.title,
        durasi: secToText(dur),
        keterangan:
          "masih_menonton_persen bisa >100 bila bagian itu diputar ulang. dibanding_video_serupa: 0,5 = rata-rata YouTube untuk durasi serupa, >0,5 lebih baik.",
        kurva: titik,
        penurunan_terbesar: drops.slice(0, 5),
      };
    })
  );

  server.registerTool(
    "statistik_harian",
    {
      title: "Statistik harian",
      description: "View, jam tayang, dan subscriber per hari. Bisa disaring per jenis konten.",
      inputSchema: {
        mulai: zTanggal.optional().describe("Default 28 hari lalu"),
        sampai: zTanggal.optional().describe("Default kemarin"),
        jenis: zJenis,
      },
      annotations: RO,
    },
    safe(async ({ mulai, sampai, jenis = "semua" }) => {
      const rows = await report({
        startDate: mulai || daysAgo(28),
        endDate: sampai || daysAgo(1),
        metrics: "views,estimatedMinutesWatched,subscribersGained,subscribersLost",
        dimensions: "day",
        sort: "day",
        ...(jenis !== "semua" ? { filters: `creatorContentType==${JENIS[jenis]}` } : {}),
      });
      return rows.map((r) => ({
        tanggal: r.day,
        view: r.views,
        jam_tayang: round(r.estimatedMinutesWatched / 60),
        subscriber_bersih: r.subscribersGained - r.subscribersLost,
      }));
    })
  );

  server.registerTool(
    "sumber_trafik",
    {
      title: "Sumber trafik",
      description:
        "Dari mana penonton datang (pencarian YouTube, video yang disarankan, Browse/beranda, Shorts feed, eksternal, playlist, dll.) untuk seluruh channel atau satu video.",
      inputSchema: {
        video_id: z.string().optional().describe("Kosongkan untuk seluruh channel"),
        jenis: zJenis.describe("Saring per jenis konten (diabaikan bila video_id diisi)"),
        mulai: zTanggal.optional(),
        sampai: zTanggal.optional(),
      },
      annotations: RO,
    },
    safe(async ({ video_id, jenis = "semua", mulai, sampai }) => {
      const filters = video_id ? `video==${video_id}` : jenis !== "semua" ? `creatorContentType==${JENIS[jenis]}` : undefined;
      const rows = await report({
        startDate: mulai || daysAgo(28),
        endDate: sampai || daysAgo(1),
        metrics: "views,estimatedMinutesWatched",
        dimensions: "insightTrafficSourceType",
        sort: "-views",
        ...(filters ? { filters } : {}),
      });
      return rows.map((r) => ({
        sumber: r.insightTrafficSourceType,
        view: r.views,
        jam_tayang: round(r.estimatedMinutesWatched / 60),
      }));
    })
  );

  server.registerTool(
    "kata_kunci_pencarian",
    {
      title: "Kata kunci pencarian YouTube",
      description:
        "Kata kunci yang diketik penonton di pencarian YouTube sebelum menonton video kamu (maksimal 25 teratas), untuk seluruh channel atau satu video.",
      inputSchema: {
        video_id: z.string().optional(),
        mulai: zTanggal.optional().describe("Default 90 hari lalu"),
        sampai: zTanggal.optional(),
      },
      annotations: RO,
    },
    safe(async ({ video_id, mulai, sampai }) => {
      const rows = await report({
        startDate: mulai || daysAgo(90),
        endDate: sampai || daysAgo(1),
        metrics: "views,estimatedMinutesWatched",
        dimensions: "insightTrafficSourceDetail",
        filters: `insightTrafficSourceType==YT_SEARCH${video_id ? `;video==${video_id}` : ""}`,
        sort: "-views",
        maxResults: 25,
      });
      return rows.map((r) => ({
        kata_kunci: r.insightTrafficSourceDetail,
        view: r.views,
        jam_tayang: round(r.estimatedMinutesWatched / 60),
      }));
    })
  );

  return server;
}

// ---------- HTTP ----------
const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));

const secretBuf = Buffer.from(MCP_SECRET);
function checkSecret(req, res, next) {
  const given = Buffer.from(String(req.params.secret || ""));
  if (given.length !== secretBuf.length || !crypto.timingSafeEqual(given, secretBuf)) {
    return res.status(404).send("Not found");
  }
  next();
}

app.get("/health", (_req, res) => res.json({ ok: true }));

app.post("/mcp/:secret", checkSecret, async (req, res) => {
  const server = buildServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    transport.close();
    server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    console.error(e);
    if (!res.headersSent)
      res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
  }
});

const notAllowed = (_req, res) =>
  res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
app.get("/mcp/:secret", checkSecret, notAllowed);
app.delete("/mcp/:secret", checkSecret, notAllowed);

app.listen(Number(PORT), HOST, (err) => {
  if (err) {
    console.error(`Gagal membuka port ${PORT}: ${err.message}`);
    process.exit(1);
  }
  console.log(`GwiGwi YouTube MCP jalan di http://${HOST}:${PORT}/mcp/<MCP_SECRET>`);
});
