
function normalizeDigits(value) {
  return String(value).replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d));
}

function parseName(original) {
  const name = normalizeDigits(original).replace(/\.[^.]+$/, "").trim();

  const clean = name
    .replace(/^مسلسل\s*/i, "")
    .replace(/^فيلم\s*/i, "")
    .replace(/\s*[-–—]?\s*فاصل إعلاني.*$/i, "")
    .trim();

  const seasonWords = {
    "الأول": 1, "الاول": 1,
    "الثاني": 2, "الثانى": 2,
    "الثالث": 3, "الرابع": 4,
    "الخامس": 5, "السادس": 6,
    "السابع": 7, "الثامن": 8,
    "التاسع": 9, "العاشر": 10
  };

  const seasonMatch = clean.match(
    /(?:الموسم|موسم)\s*(الأول|الاول|الثاني|الثانى|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر|\d+)/i
  );

  const episodeMatch = clean.match(
    /(?:الحلقة|الحلقه|حلقة|حلقه)\s*(\d+)/i
  );

  let season = null;

  if (seasonMatch) {
    const value = seasonMatch[1];
    season = Number(value) || seasonWords[value] || 1;
  }

  const title = clean
    .replace(/(?:الموسم|موسم)\s*(الأول|الاول|الثاني|الثانى|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر|\d+)/i, "")
    .replace(/(?:الحلقة|الحلقه|حلقة|حلقه)\s*\d+/i, "")
    .replace(/[–—_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const isEpisode = Boolean(episodeMatch);
  let type = "unknown";

  if (isEpisode || /^مسلسل/i.test(original)) {
    type = "tv";
  } else if (
    /^فيلم/i.test(original) ||
    /\.(mp4|mkv|avi|mov|webm)$/i.test(original)
  ) {
    type = "movie";
  }

  return {
    title: title || clean,
    type,
    season: season || (isEpisode ? 1 : null),
    episode: episodeMatch ? Number(episodeMatch[1]) : null
  };
}

async function tmdbSearch(item, key) {
  if (!key || !item.title || item.type === "unknown") {
    return null;
  }

  const category = item.type === "tv" ? "tv" : "movie";

  const url = new URL(
    "https://api.themoviedb.org/3/search/" + category
  );

  url.searchParams.set("api_key", key);
  url.searchParams.set("query", item.title);
  url.searchParams.set("language", "ar");

  const response = await fetch(url);

  if (!response.ok) return null;

  const data = await response.json();
  const hit = data.results?.[0];

  if (!hit) return null;

  return {
    id: hit.id,
    title: hit.name || hit.title || item.title,
    overview: hit.overview || "",
    poster: hit.poster_path
      ? "https://image.tmdb.org/t/p/w500" + hit.poster_path
      : null,
    backdrop: hit.backdrop_path
      ? "https://image.tmdb.org/t/p/w780" + hit.backdrop_path
      : null,
    year: (hit.first_air_date || hit.release_date || "").slice(0, 4),
    rating: hit.vote_average || null
  };
}

async function getLibrary(env) {
  const pixelKey = env.PIXELDRAIN_API_KEY;
  const tmdbKey = env.TMDB_API_KEY;

  if (!pixelKey) {
    return Response.json(
      { error: "مفتاح PixelDrain غير موجود في إعدادات Cloudflare." },
      { status: 503 }
    );
  }

  const response = await fetch(
    "https://pixeldrain.com/api/user/files",
    {
      headers: {
        Authorization:
          "Basic " + btoa(":" + pixelKey)
      }
    }
  );

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    return Response.json(
      {
        error: data.message || "تعذر قراءة ملفات PixelDrain",
        code: data.value
      },
      { status: response.status }
    );
  }

  const files = Array.isArray(data.files) ? data.files : [];

  const items = files.map(file => ({
    id: file.id,
    name: file.name || "",
    size: file.size || 0,
    ...parseName(file.name || ""),
    streamUrl:
      "https://pixeldrain.com/u/" + encodeURIComponent(file.id)
  }));

  const unique = new Map();

  for (const item of items) {
    if (item.type !== "unknown" && item.title) {
      const key =
        item.type + "|" + item.title.toLowerCase();

      if (!unique.has(key)) {
        unique.set(key, item);
      }
    }
  }

  const entries = [...unique.entries()];
  const metadata = {};

  for (let i = 0; i < entries.length; i += 4) {
    const batch = await Promise.all(
      entries.slice(i, i + 4).map(async ([key, item]) => {
        try {
          return [key, await tmdbSearch(item, tmdbKey)];
        } catch {
          return [key, null];
        }
      })
    );

    for (const [key, value] of batch) {
      metadata[key] = value;
    }
  }

  for (const item of items) {
    const key =
      item.type + "|" + item.title.toLowerCase();

    item.details = metadata[key] || null;
  }

  return Response.json(
    { count: items.length, files: items },
    {
      headers: {
        "Cache-Control": "no-store"
      }
    }
  );
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/library") {
      try {
        return await getLibrary(env);
      } catch (error) {
        return Response.json(
          { error: "تعذر الاتصال بخدمة المكتبة حالياً." },
          { status: 502 }
        );
      }
    }

    if (url.pathname === "/health") {
      return Response.json({ ok: true });
    }

    return env.ASSETS.fetch(request);
  }
};
