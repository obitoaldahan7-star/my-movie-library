const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const PIXELDRAIN_KEY = process.env.PIXELDRAIN_API_KEY;
const TMDB_KEY = process.env.TMDB_API_KEY;
const SITE_PASSWORD = process.env.SITE_PASSWORD || "";

app.use(express.json({ limit: "32kb" }));

// Optional shared password: no Google login and no account creation.
app.use((req, res, next) => {
  if (!SITE_PASSWORD || req.path === "/health") return next();
  const supplied = req.headers.authorization || "";
  const expected = "Basic " + Buffer.from("library:" + SITE_PASSWORD).toString("base64");
  if (supplied !== expected) {
    res.set("WWW-Authenticate", 'Basic realm="My Movie Library"');
    return res.status(401).send("كلمة المرور مطلوبة لفتح المكتبة");
  }
  next();
});

app.get("/health", (_req, res) => res.json({ ok: true }));

function normalizeDigits(value) {
  return value.replace(/[٠-٩]/g, digit => "٠١٢٣٤٥٦٧٨٩".indexOf(digit));
}

function parseName(original) {
  const name = normalizeDigits(original).replace(/\.[^.]+$/, "").trim();
  const clean = name
    .replace(/^مسلسل\s*/i, "")
    .replace(/^فيلم\s*/i, "")
    .replace(/\s*[-–—]?\s*فاصل إعلاني.*$/i, "")
    .trim();

  const seasonMatch = clean.match(/(?:الموسم|موسم)\s*(الأول|الاول|الثاني|الثانى|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر|\d+)/i);
  const episodeMatch = clean.match(/(?:الحلقة|الحلقه|حلقة|حلقه)\s*(\d+)/i);
  const seasonWords = {
    "الأول": 1, "الاول": 1, "الثاني": 2, "الثانى": 2, "الثالث": 3,
    "الرابع": 4, "الخامس": 5, "السادس": 6, "السابع": 7,
    "الثامن": 8, "التاسع": 9, "العاشر": 10
  };

  let season = null;
  if (seasonMatch) {
    const digits = seasonMatch[1].match(/\d+/);
    season = digits ? Number(digits[0]) : (seasonWords[seasonMatch[1]] || 1);
  }

  const title = clean
    .replace(/(?:الموسم|موسم)\s*(الأول|الاول|الثاني|الثانى|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر|\d+)/i, "")
    .replace(/(?:الحلقة|الحلقه|حلقة|حلقه)\s*\d+/i, "")
    .replace(/[–—_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const isEpisode = Boolean(episodeMatch);
  let type = "unknown";
  if (isEpisode || /^مسلسل/i.test(original)) type = "tv";
  else if (/^فيلم/i.test(original)) type = "movie";
  else if (/\.(mp4|mkv|avi|mov|webm)$/i.test(original)) type = "movie";

  return {
    title: title || clean,
    type,
    season: season || (isEpisode ? 1 : null),
    episode: episodeMatch ? Number(episodeMatch[1]) : null
  };
}

async function tmdbSearch(item) {
  if (!TMDB_KEY || !item.title || item.type === "unknown") return null;
  const category = item.type === "tv" ? "tv" : "movie";
  const url = new URL("https://api.themoviedb.org/3/search/" + category);
  url.searchParams.set("api_key", TMDB_KEY);
  url.searchParams.set("query", item.title);
  url.searchParams.set("language", "ar");

  const response = await fetch(url);
  if (!response.ok) return null;
  const data = await response.json();
  const hit = data.results && data.results[0];
  if (!hit) return null;

  return {
    id: hit.id,
    title: hit.name || hit.title || item.title,
    overview: hit.overview || "",
    poster: hit.poster_path ? "https://image.tmdb.org/t/p/w500" + hit.poster_path : null,
    backdrop: hit.backdrop_path ? "https://image.tmdb.org/t/p/w780" + hit.backdrop_path : null,
    year: (hit.first_air_date || hit.release_date || "").slice(0, 4),
    rating: hit.vote_average || null
  };
}

app.get("/api/library", async (_req, res) => {
  if (!PIXELDRAIN_KEY) {
    return res.status(503).json({ error: "لم تتم إضافة مفتاح PixelDrain إلى إعدادات Render بعد." });
  }

  try {
    const response = await fetch("https://pixeldrain.com/api/user/files", {
      headers: {
        Authorization: "Basic " + Buffer.from(":" + PIXELDRAIN_KEY).toString("base64")
      }
    });
    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      return res.status(response.status).json({
        error: data.message || "تعذر قراءة ملفات PixelDrain",
        code: data.value
      });
    }

    const files = Array.isArray(data.files) ? data.files : [];
    const items = files.map(file => {
      const parsed = parseName(file.name || "");
      return {
        id: file.id,
        name: file.name,
        size: file.size || 0,
        ...parsed,
        streamUrl: "https://pixeldrain.com/api/file/" + encodeURIComponent(file.id)
      };
    });

    const unique = new Map();
    for (const item of items) {
      if (item.type !== "unknown" && item.title) {
        const key = item.type + "|" + item.title.toLowerCase();
        if (!unique.has(key)) unique.set(key, item);
      }
    }

    const entries = [...unique.entries()];
    const metadata = {};
    for (let i = 0; i < entries.length; i += 4) {
      const batch = await Promise.all(entries.slice(i, i + 4).map(async ([key, item]) => {
        try { return [key, await tmdbSearch(item)]; }
        catch { return [key, null]; }
      }));
      for (const [key, value] of batch) metadata[key] = value;
    }

    for (const item of items) {
      item.details = metadata[item.type + "|" + item.title.toLowerCase()] || null;
    }

    res.set("Cache-Control", "no-store");
    res.json({ count: items.length, files: items });
  } catch (_error) {
    res.status(502).json({ error: "تعذر الاتصال بخدمة PixelDrain حالياً." });
  }
});

app.use(express.static(path.join(__dirname, "public")));
app.get("*", (_req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

app.listen(PORT, () => console.log("Library server listening on " + PORT));
