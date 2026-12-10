/**
 * Vercel Serverless Function — Feed automático de vídeos do canal @TocaTexto no YouTube
 * [web_v29_00_carrossel_youtube]
 *
 * Consulta o feed Atom oficial do YouTube (sem chave de API / sem cota)
 * e retorna JSON cacheado na borda da Vercel por 30 minutos.
 */

const DEFAULT_CHANNEL_ID = "UCBGABK5EuARyC27JdfTGkuQ";
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function parseYouTubeAtomFeed(xmlText) {
  const videos = [];
  const seen = new Set();
  const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  let match;

  while ((match = entryRe.exec(xmlText)) !== null) {
    const block = match[1];
    const idMatch = /<yt:videoId>\s*([^<\s]+)\s*<\/yt:videoId>/i.exec(block);
    const titleMatch = /<title>([\s\S]*?)<\/title>/i.exec(block);
    const pubMatch = /<published>\s*([^<\s]+)\s*<\/published>/i.exec(block);

    const id = idMatch ? idMatch[1].trim() : "";
    if (!VIDEO_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);

    videos.push({
      id,
      title: titleMatch ? decodeXmlEntities(titleMatch[1].trim()) : "Vídeo TocaTexto",
      published: pubMatch ? pubMatch[1].trim() : "",
    });
  }
  return videos;
}

module.exports = async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "public, s-maxage=1800, stale-while-revalidate=3600");

  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  const rawChannel = (req.query && req.query.channel_id) ? String(req.query.channel_id).trim() : DEFAULT_CHANNEL_ID;
  const channelId = /^UC[A-Za-z0-9_-]{20,30}$/.test(rawChannel) ? rawChannel : DEFAULT_CHANNEL_ID;
  const feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);

  try {
    const upstream = await fetch(feedUrl, {
      signal: controller.signal,
      headers: {
        "User-Agent": "TocaTexto-Web/1.0 (+https://tocatexto-web.vercel.app/)",
        Accept: "application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
      },
    });
    clearTimeout(timer);

    if (!upstream.ok) {
      res.status(200).json({ ok: false, channelId, videos: [], status: upstream.status });
      return;
    }

    const xml = await upstream.text();
    const videos = parseYouTubeAtomFeed(xml);
    res.status(200).json({ ok: videos.length > 0, channelId, videos });
  } catch (_err) {
    clearTimeout(timer);
    res.status(200).json({ ok: false, channelId, videos: [] });
  }
};
