"use strict";

const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);
const { logApiFailure, logApiFallback } = require("./api_log");

const MAX_MEDIA_BYTES = 45 * 1024 * 1024;
const MAX_METADATA_BYTES = 3 * 1024 * 1024;
const USER_AGENT = "washinera/0.1";

class DownloaderError extends Error {}

function extractUrl(text = "") {
  const match = String(text).match(/https?:\/\/[^\s<>"']+/i);
  return match ? match[0].replace(/[),.!?]+$/, "") : "";
}

function isPrivateIp(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    return true;
  }
  if (host === "::1" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) {
    return true;
  }
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    a >= 224
  );
}

function validatePublicUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new DownloaderError("URL tidak valid.");
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new DownloaderError("URL harus memakai http atau https.");
  }
  if (url.username || url.password || isPrivateIp(url.hostname)) {
    throw new DownloaderError("URL lokal atau privat tidak diizinkan.");
  }
  if (url.port && !["80", "443"].includes(url.port)) {
    throw new DownloaderError("Port URL tidak diizinkan.");
  }
  return url;
}

async function fetchSafe(value, options = {}, fetchImpl = fetch) {
  let url = validatePublicUrl(value);
  for (let redirect = 0; redirect <= 5; redirect += 1) {
    const response = await fetchImpl(url, {
      ...options,
      redirect: "manual",
      signal: options.signal || AbortSignal.timeout(options.timeoutMs || 30_000),
      headers: {
        "user-agent": USER_AGENT,
        accept: "*/*",
        ...(options.headers || {}),
      },
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    if (!location) return response;
    url = validatePublicUrl(new URL(location, url).href);
  }
  throw new DownloaderError("Terlalu banyak pengalihan URL.");
}

async function readLimited(response, maxBytes) {
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > maxBytes) {
    throw new DownloaderError(`Media terlalu besar. Batas ${Math.floor(maxBytes / 1024 / 1024)} MB.`);
  }
  if (!response.body?.getReader) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) {
      throw new DownloaderError(`Media terlalu besar. Batas ${Math.floor(maxBytes / 1024 / 1024)} MB.`);
    }
    return buffer;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      throw new DownloaderError(`Media terlalu besar. Batas ${Math.floor(maxBytes / 1024 / 1024)} MB.`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

async function fetchJson(url, options = {}, fetchImpl = fetch) {
  const api = options.api || {};
  try {
    const response = await fetchSafe(url, options, fetchImpl);
    const buffer = await readLimited(response, MAX_METADATA_BYTES);
    if (!response.ok) {
      const error = new DownloaderError(`Layanan downloader menolak permintaan (${response.status}).`);
      error.status = response.status;
      throw error;
    }
    try {
      return JSON.parse(buffer.toString("utf8"));
    } catch {
      throw new DownloaderError("Layanan downloader mengembalikan data tidak valid.");
    }
  } catch (error) {
    logApiFailure({ provider: api.provider || hostLabel(url), platform: api.platform || "-", url, error });
    throw error;
  }
}

function hostLabel(url) {
  try { return new URL(String(url)).hostname; } catch { return "-"; }
}

async function fetchText(url, options = {}, fetchImpl = fetch) {
  const api = options.api || {};
  try {
    const response = await fetchSafe(url, options, fetchImpl);
    const buffer = await readLimited(response, MAX_METADATA_BYTES);
    if (!response.ok) {
      const error = new DownloaderError(`Halaman media tidak dapat dibuka (${response.status}).`);
      error.status = response.status;
      throw error;
    }
    return buffer.toString("utf8");
  } catch (error) {
    logApiFailure({ provider: api.provider || hostLabel(url), platform: api.platform || "-", url, error });
    throw error;
  }
}

async function downloadMediaBuffer(item, fetchImpl = fetch, timeoutMs = 60_000, platform = "-") {
  try {
    const response = await fetchSafe(
      item.url,
      { timeoutMs, headers: item.headers || {} },
      fetchImpl,
    );
    if (!response.ok) {
      const error = new DownloaderError(`Media gagal diunduh (${response.status}).`);
      error.status = response.status;
      throw error;
    }
    const buffer = await readLimited(response, MAX_MEDIA_BYTES);
    return {
      buffer,
      mimetype: response.headers.get("content-type")?.split(";")[0] || item.mimetype,
    };
  } catch (error) {
    logApiFailure({ provider: item.provider || "media-cdn", platform, url: item.url, error });
    throw error;
  }
}

function hostMatches(hostname, domains) {
  const host = hostname.toLowerCase();
  return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

function absoluteUrl(value, base) {
  if (!value) return "";
  try {
    return validatePublicUrl(new URL(value, base).href).href;
  } catch {
    return "";
  }
}

function mediaItem(type, url, filename = "") {
  return { type, url, filename };
}


// API wrapper publik pola bot WA Indonesia (nirwabot): zellrayy + nexray,
// tanpa API key. FreeAPI jadi cadangan. Jalur langsung lama hanya fallback.
const WRAPPER_APIS = {
  zellrayy: "https://zellrayy.com",
  nexray: "https://api.nexray.eu.cc",
  freeapi: "https://freeapi.pro",
  omega: "https://api.omegatech.app",
  faa: "https://api-faa.my.id",
};

async function wrapperJson(base, endpoint, params, fetchImpl, timeoutMs = 45_000, api = {}) {
  const url = new URL(endpoint, base);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const provider = Object.entries(WRAPPER_APIS).find(([, value]) => value === base)?.[0] || hostLabel(base);
  return fetchJson(url.href, { timeoutMs, api: { provider, platform: api.platform || "-" } }, fetchImpl);
}

// API membalas 200 tapi tanpa media: tetap kegagalan API, dicatat juga.
function emptyApiError(provider, platform, message) {
  const error = new DownloaderError(message);
  logApiFailure({ provider, platform, error });
  return error;
}

function wrapperItems(list) {
  return list.filter((item) => item && item.url && absoluteUrl(item.url, "https://example.com"));
}

async function resolveWrapper(url, mode, fetchImpl) {
  const host = url.hostname.toLowerCase();
  const href = url.href;
  if (hostMatches(host, ["tiktok.com"])) {
    const payload = await wrapperJson(WRAPPER_APIS.zellrayy, "/download/tiktok", { url: href }, fetchImpl, 45_000, { platform: "TikTok" });
    const result = payload.result || {};
    let items = [];
    if (mode === "audio" && result.music) items = [mediaItem("audio", result.music, "tiktok.mp3")];
    else if (Array.isArray(result.images) && result.images.length) {
      items = result.images.slice(0, 10).map((image, i) => mediaItem("image", image, `tiktok-${i + 1}.jpg`));
    } else if (result.hdplay || result.play) items = [mediaItem("video", result.hdplay || result.play, "tiktok.mp4")];
    items = wrapperItems(items);
    if (!items.length) throw emptyApiError("zellrayy", "TikTok", "Media TikTok tidak tersedia untuk diunduh.");
    return { platform: "TikTok", title: result.title || "Video TikTok", author: result.author?.unique_id || result.author?.nickname || "", items };
  }
  if (hostMatches(host, ["instagram.com"])) {
    const payload = await wrapperJson(WRAPPER_APIS.zellrayy, "/download/instagram", { url: href }, fetchImpl, 45_000, { platform: "Instagram" });
    const result = payload.result || {};
    const items = wrapperItems((result.media || []).slice(0, 10).map((item, i) =>
      mediaItem(item.type === "video" ? "video" : "image", item.url, `instagram-${i + 1}.${item.type === "video" ? "mp4" : "jpg"}`)));
    if (!items.length) throw emptyApiError("zellrayy", "Instagram", "Media Instagram tidak ditemukan atau postingannya privat.");
    return { platform: "Instagram", title: result.title || "Postingan Instagram", author: result.author?.handle || "", items };
  }
  if (hostMatches(host, ["facebook.com", "fb.watch"])) {
    const payload = await wrapperJson(WRAPPER_APIS.zellrayy, "/download/facebook", { url: href }, fetchImpl, 45_000, { platform: "Facebook" });
    const result = payload.result || {};
    const mediaUrl = mode === "audio" ? result.audio : (result.sd || result.hd);
    const items = wrapperItems([mediaItem(mode === "audio" ? "audio" : "video", mediaUrl, mode === "audio" ? "facebook.mp3" : "facebook.mp4")]);
    if (!items.length) throw emptyApiError("zellrayy", "Facebook", "Media Facebook tidak ditemukan dari tautan tersebut.");
    return { platform: "Facebook", title: result.title || "Postingan Facebook", author: result.author || "", items };
  }
  if (hostMatches(host, ["pinterest.com", "pin.it"])) {
    const payload = await wrapperJson(WRAPPER_APIS.nexray, "/downloader/pinterest", { url: href }, fetchImpl, 45_000, { platform: "Pinterest" });
    const result = payload.result || {};
    const items = wrapperItems([mediaItem(result.image ? "image" : "video", result.image || result.video, result.image ? "pinterest.jpg" : "pinterest.mp4")]);
    if (!items.length) throw emptyApiError("nexray", "Pinterest", "Media Pinterest tidak ditemukan dari tautan tersebut.");
    return { platform: "Pinterest", title: result.title || "Postingan Pinterest", author: result.user?.username || "", items };
  }
  if (hostMatches(host, ["youtube.com", "youtu.be", "youtube-nocookie.com"])) {
    if (mode === "audio") {
      try {
        return await resolveFreeApi(url, mode, fetchImpl);
      } catch { /* nexray di bawah */ }
      const payload = await wrapperJson(WRAPPER_APIS.nexray, "/downloader/ytmp3", { url: href }, fetchImpl, 45_000, { platform: "YouTube" });
      const result = payload.result || {};
      const items = wrapperItems([mediaItem("audio", result.url, "youtube.mp3")]);
      if (!items.length) throw emptyApiError("nexray", "YouTube", "Media YouTube tidak tersedia untuk diunduh.");
      logApiFallback({ provider: "nexray", platform: "YouTube" });
      return { platform: "YouTube", title: result.title || "Video YouTube", author: "", items };
    } else {
      try {
        const payload = await wrapperJson(WRAPPER_APIS.zellrayy, "/download/youtube", { url: href }, fetchImpl, 45_000, { platform: "YouTube" });
        const result = payload.result || {};
        const items = wrapperItems([mediaItem("video", result.download || result.url, "youtube.mp4")]);
        if (items.length) return { platform: "YouTube", title: result.title || "Video YouTube", author: "", items };
        throw emptyApiError("zellrayy", "YouTube", "Media YouTube tidak tersedia untuk diunduh.");
      } catch { /* FreeAPI di bawah */ }
    }
    return resolveFreeApi(url, mode, fetchImpl);
  }
  if (hostMatches(host, ["x.com", "twitter.com", "threads.net", "threads.com", "reddit.com", "redd.it"])) {
    return resolveFreeApi(url, mode, fetchImpl);
  }
  throw new DownloaderError("Tidak ada API wrapper untuk platform ini.");
}

async function resolveFreeApi(url, mode, fetchImpl, timeoutMs = 45_000) {
  const payload = await wrapperJson(WRAPPER_APIS.freeapi, "/api/alldl", { url: url.href }, fetchImpl, timeoutMs, { platform: platformName(url.hostname) });
  const info = payload.mediaInfo || {};
  const mediaUrl = mode === "audio" ? (info.audioUrl || info.musicUrl) : (info.videoUrl || info.audioUrl);
  const type = mode === "audio" || (!info.videoUrl && info.audioUrl) ? "audio" : "video";
  const items = wrapperItems([mediaItem(type, mediaUrl, `media.${type === "audio" ? "mp3" : "mp4"}`)]);
  if (!payload.success || !items.length) throw emptyApiError("freeapi", platformName(url.hostname), "API wrapper tidak mengembalikan media.");
  return { platform: platformName(url.hostname), title: info.title || "Media unduhan", author: info.author || "", items };
}

async function resolveTikTok(url, mode, fetchImpl) {
  const api = `https://www.tikwm.com/api/?url=${encodeURIComponent(url.href)}&hd=1`;
  const payload = await fetchJson(api, { timeoutMs: 30_000, api: { provider: "tikwm", platform: "TikTok" } }, fetchImpl);
  if (payload.code !== 0 || !payload.data) {
    throw emptyApiError("tikwm", "TikTok", payload.msg || "Media TikTok tidak ditemukan.");
  }
  const data = payload.data;
  const items = [];
  if (mode === "audio" && data.music) {
    items.push(mediaItem("audio", absoluteUrl(data.music, "https://www.tikwm.com"), "tiktok.mp3"));
  } else if (Array.isArray(data.images) && data.images.length) {
    items.push(
      ...data.images.slice(0, 10).map((image, index) =>
        mediaItem("image", absoluteUrl(image, "https://www.tikwm.com"), `tiktok-${index + 1}.jpg`),
      ),
    );
  } else if (data.hdplay || data.play) {
    items.push(
      mediaItem("video", absoluteUrl(data.hdplay || data.play, "https://www.tikwm.com"), "tiktok.mp4"),
    );
  }
  if (!items.length || items.some((item) => !item.url)) {
    throw emptyApiError("tikwm", "TikTok", "Media TikTok tidak tersedia untuk diunduh.");
  }
  return {
    platform: "TikTok",
    title: data.title || "Video TikTok",
    author: data.author?.unique_id || data.author?.nickname || "",
    items,
  };
}

function xMediaItems(media = {}) {
  const items = [];
  for (const photo of media.photos || []) {
    if (photo.url) items.push(mediaItem("image", photo.url, "x.jpg"));
  }
  for (const video of media.videos || []) {
    const formats = (video.formats || [])
      .filter((format) => format.url && (!format.container || format.container === "mp4"))
      .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
    const chosen = formats[0]?.url || video.url;
    if (chosen) items.push(mediaItem("video", chosen, "x.mp4"));
  }
  return items;
}

async function resolveX(url, fetchImpl) {
  const match = url.pathname.match(/\/status\/(\d+)/);
  if (!match) throw new DownloaderError("URL X harus berupa tautan postingan.");
  const id = match[1];

  try {
    const payload = await fetchJson(`https://api.fxtwitter.com/status/${id}`, { api: { provider: "fxtwitter", platform: "X" } }, fetchImpl);
    const tweet = payload.tweet;
    const items = xMediaItems(tweet?.media || {});
    if (!items.length) throw emptyApiError("fxtwitter", "X", "Postingan X tidak memiliki media.");
    if (items.length) {
      return {
        platform: "X",
        title: tweet.text || "Postingan X",
        author: tweet.author?.screen_name || "",
        items: items.slice(0, 10),
      };
    }
  } catch {
    // VxTwitter is the fallback below.
  }

  const handle = url.pathname.split("/").filter(Boolean)[0] || "x";
  const payload = await fetchJson(
    `https://api.vxtwitter.com/${encodeURIComponent(handle)}/status/${id}`,
    { api: { provider: "vxtwitter", platform: "X" } },
    fetchImpl,
  );
  const items = (payload.media_extended || [])
    .map((media) => {
      const type = media.type === "image" ? "image" : "video";
      return mediaItem(type, media.url, type === "image" ? "x.jpg" : "x.mp4");
    })
    .filter((item) => item.url);
  if (!items.length) throw emptyApiError("vxtwitter", "X", "Postingan X tidak memiliki media.");
  logApiFallback({ provider: "vxtwitter", platform: "X" });
  return {
    platform: "X",
    title: payload.text || "Postingan X",
    author: payload.user_screen_name || "",
    items: items.slice(0, 10),
  };
}

function extractBalancedJson(text, start) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return "";
}

function parseInstagramMedia(html) {
  const candidates = [html, html.replaceAll('\\"', '"').replaceAll("\\/", "/")];
  for (const candidate of candidates) {
    const marker = '"shortcode_media":';
    const markerIndex = candidate.indexOf(marker);
    if (markerIndex < 0) continue;
    const start = candidate.indexOf("{", markerIndex + marker.length);
    const raw = extractBalancedJson(candidate, start);
    if (!raw) continue;
    try {
      return JSON.parse(raw);
    } catch {
      // Try the next representation.
    }
  }
}

function instagramItems(media) {
  const children = media.edge_sidecar_to_children?.edges?.map((edge) => edge.node) || [];
  const nodes = children.length ? children : [media];
  return nodes
    .flatMap((node, index) => {
      if (node.is_video && node.video_url) {
        return [mediaItem("video", node.video_url, `instagram-${index + 1}.mp4`)];
      }
      if (node.display_url) {
        return [mediaItem("image", node.display_url, `instagram-${index + 1}.jpg`)];
      }
      return [];
    })
    .slice(0, 10);
}

async function resolveInstagram(url, fetchImpl) {
  const match = url.pathname.match(/\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/);
  if (!match) throw new DownloaderError("URL Instagram harus berupa postingan atau reel.");
  const html = await fetchText(
    `https://www.instagram.com/p/${match[1]}/embed/captioned/`,
    { headers: { "accept-language": "id-ID,id;q=0.9,en;q=0.8" }, api: { provider: "instagram-embed", platform: "Instagram" } },
    fetchImpl,
  );
  const media = parseInstagramMedia(html);
  const items = media ? instagramItems(media) : [];
  if (!items.length) {
    throw emptyApiError("instagram-embed", "Instagram", "Media Instagram tidak ditemukan atau postingannya privat.");
  }
  const caption = media.edge_media_to_caption?.edges?.[0]?.node?.text || "Postingan Instagram";
  return {
    platform: "Instagram",
    title: caption,
    author: media.owner?.username || "",
    items,
  };
}

async function resolveReddit(url, fetchImpl) {
  const jsonUrl = new URL(url.href);
  jsonUrl.pathname = `${jsonUrl.pathname.replace(/\/$/, "")}.json`;
  jsonUrl.searchParams.set("raw_json", "1");
  const payload = await fetchJson(jsonUrl.href, { api: { provider: "reddit-json", platform: "Reddit" } }, fetchImpl);
  const post = payload?.[0]?.data?.children?.[0]?.data;
  if (!post) throw emptyApiError("reddit-json", "Reddit", "Postingan Reddit tidak ditemukan.");

  const items = [];
  const video = post.secure_media?.reddit_video?.fallback_url;
  if (video) items.push(mediaItem("video", video, "reddit.mp4"));
  if (!items.length && post.gallery_data?.items && post.media_metadata) {
    for (const galleryItem of post.gallery_data.items.slice(0, 10)) {
      const metadata = post.media_metadata[galleryItem.media_id];
      const image = metadata?.s?.u?.replaceAll("&amp;", "&");
      if (image) items.push(mediaItem("image", image, "reddit.jpg"));
    }
  }
  if (!items.length && /\.(?:jpe?g|png|gif|webp)(?:\?|$)/i.test(post.url || "")) {
    items.push(mediaItem("image", post.url, "reddit.jpg"));
  }
  if (!items.length) throw emptyApiError("reddit-json", "Reddit", "Postingan Reddit tidak memiliki media langsung.");
  return {
    platform: "Reddit",
    title: post.title || "Postingan Reddit",
    author: post.author || "",
    items,
  };
}

function metaContent(html, property) {
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`<meta[^>]+property=["']${escaped}["'][^>]+content=["']([^"']+)["']`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+property=["']${escaped}["']`, "i"),
    new RegExp(`<meta[^>]+name=["']${escaped}["'][^>]+content=["']([^"']+)["']`, "i"),
  ];
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match) return decodeHtml(match[1]);
  }
  return "";
}

function decodeHtml(value) {
  return String(value)
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");
}

async function resolveOpenGraph(url, platform, fetchImpl) {
  const html = await fetchText(url.href, { api: { provider: "opengraph", platform } }, fetchImpl);
  const video = metaContent(html, "og:video:secure_url") || metaContent(html, "og:video");
  const image = metaContent(html, "og:image");
  const title = metaContent(html, "og:title") || `Postingan ${platform}`;
  const items = [];
  if (video) items.push(mediaItem("video", absoluteUrl(video, url.href), "media.mp4"));
  else if (image) items.push(mediaItem("image", absoluteUrl(image, url.href), "media.jpg"));
  if (!items.length || !items[0].url) {
    throw emptyApiError("opengraph", platform, `Media ${platform} tidak ditemukan dari tautan tersebut.`);
  }
  return { platform, title, author: "", items };
}

async function resolveCobalt(url, mode, config, fetchImpl) {
  const endpoint = String(config.downloaderCobaltApiUrl || "").trim();
  if (!endpoint) throw new DownloaderError("Instance Cobalt belum diatur.");
  const headers = {
    accept: "application/json",
    "content-type": "application/json",
  };
  if (config.downloaderCobaltApiKey) {
    headers.authorization = `Api-Key ${config.downloaderCobaltApiKey}`;
  }
  const payload = await fetchJson(
    endpoint,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        url: url.href,
        downloadMode: mode === "audio" ? "audio" : "auto",
        videoQuality: "720",
        filenameStyle: "pretty",
      }),
      timeoutMs: 45_000,
      api: { provider: "cobalt", platform: platformName(url.hostname) },
    },
    fetchImpl,
  );

  let items = [];
  if (["tunnel", "redirect"].includes(payload.status) && payload.url) {
    const type = mode === "audio" ? "audio" : inferType(payload.filename || payload.url);
    items = [mediaItem(type, payload.url, payload.filename || "media")];
  } else if (payload.status === "picker" && Array.isArray(payload.picker)) {
    items = payload.picker.slice(0, 10).map((item, index) =>
      mediaItem(item.type === "photo" ? "image" : item.type, item.url, `media-${index + 1}`),
    );
  }
  if (!items.length) {
    throw emptyApiError("cobalt", platformName(url.hostname), payload.error?.code || "Layanan Cobalt tidak mengembalikan media.");
  }
  return {
    platform: platformName(url.hostname),
    title: payload.filename || "Media unduhan",
    author: "",
    items,
  };
}

function inferType(value = "") {
  if (/\.(?:mp3|m4a|ogg|opus|wav)(?:\?|$)/i.test(value)) return "audio";
  if (/\.(?:jpe?g|png|webp)(?:\?|$)/i.test(value)) return "image";
  if (/\.gif(?:\?|$)/i.test(value)) return "gif";
  return "video";
}

function platformName(hostname) {
  const host = hostname.toLowerCase();
  if (hostMatches(host, ["youtube.com", "youtu.be"])) return "YouTube";
  if (hostMatches(host, ["facebook.com", "fb.watch"])) return "Facebook";
  if (hostMatches(host, ["instagram.com"])) return "Instagram";
  if (hostMatches(host, ["tiktok.com"])) return "TikTok";
  if (hostMatches(host, ["threads.net", "threads.com"])) return "Threads";
  if (hostMatches(host, ["pinterest.com", "pin.it"])) return "Pinterest";
  return "Media";
}

async function resolveYouTube(url, mode, config, fetchImpl) {
  const metadata = await fetchJson(
    `https://www.youtube.com/oembed?url=${encodeURIComponent(url.href)}&format=json`,
    { timeoutMs: 15_000, api: { provider: "youtube-oembed", platform: "YouTube" } },
    fetchImpl,
  ).catch(() => ({}));
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "washinera-ytdl-"));
  const output = path.join(tempDir, "media.%(ext)s");
  const args = [
    "--ignore-config",
    "--no-playlist",
    "--no-warnings",
    "--quiet",
    "--max-filesize",
    "45M",
    "--socket-timeout",
    "30",
    "--retries",
    "2",
    "--js-runtimes",
    `node:${process.execPath}`,
    "-o",
    output,
  ];
  if (mode === "audio") {
    args.push("-x", "--audio-format", "mp3", "--audio-quality", "128K");
  } else {
    args.push(
      "-f",
      "bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4]/bv*[height<=720]+ba/b[height<=720]",
      "--merge-output-format",
      "mp4",
    );
  }
  args.push(url.href);

  try {
    await execFileAsync(String(config.ytdlpPath || "yt-dlp"), args, {
      timeout: 150_000,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, HOME: process.env.HOME || os.homedir() },
    });
    const files = (await fs.readdir(tempDir)).filter((file) => file.startsWith("media."));
    if (!files.length) throw new DownloaderError("Media YouTube tidak dihasilkan.");
    const filePath = path.join(tempDir, files[0]);
    const stat = await fs.stat(filePath);
    if (stat.size > MAX_MEDIA_BYTES) {
      throw new DownloaderError("Media YouTube terlalu besar. Batas 45 MB.");
    }
    const buffer = await fs.readFile(filePath);
    const extension = path.extname(files[0]).slice(1).toLowerCase() || (mode === "audio" ? "mp3" : "mp4");
    return {
      platform: "YouTube",
      title: metadata.title || "Video YouTube",
      author: metadata.author_name || "",
      items: [{
        type: mode === "audio" ? "audio" : "video",
        buffer,
        mimetype: mode === "audio" ? "audio/mpeg" : "video/mp4",
        filename: `youtube.${extension}`,
      }],
    };
  } catch (error) {
    if (error instanceof DownloaderError) {
      logApiFailure({ provider: "yt-dlp", platform: "YouTube", host: "youtube.com", error });
      throw error;
    }
    if (error.code === "ENOENT") {
      const missing = new DownloaderError("yt-dlp belum terpasang di server bot.");
      logApiFailure({ provider: "yt-dlp", platform: "YouTube", host: "youtube.com", error: missing });
      throw missing;
    }
    const detail = String(error.stderr || error.message || "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1);
    const failure = new DownloaderError(
      detail ? `YouTube gagal diunduh: ${detail.slice(0, 180)}` : "YouTube gagal diunduh.",
    );
    logApiFailure({ provider: "yt-dlp", platform: "YouTube", host: "youtube.com", error: failure });
    throw failure;
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

const PLATFORM_HOSTS = {
  tiktok: ["tiktok.com"],
  youtube: ["youtube.com", "youtu.be", "youtube-nocookie.com"],
  facebook: ["facebook.com", "fb.watch"],
  instagram: ["instagram.com"],
  x: ["x.com", "twitter.com"],
  pinterest: ["pinterest.com", "pin.it"],
};

const PLATFORM_LABELS = {
  tiktok: "TikTok",
  youtube: "YouTube",
  facebook: "Facebook",
  instagram: "Instagram",
  x: "X",
  pinterest: "Pinterest",
};

async function resolveDownloader(value, { mode = "auto", config = {}, fetchImpl = fetch, platform = "" } = {}) {
  const url = validatePublicUrl(value);
  const host = url.hostname.toLowerCase();
  if (platform && !hostMatches(host, PLATFORM_HOSTS[platform] || [])) {
    throw new DownloaderError(
      `Perintah ini khusus tautan ${PLATFORM_LABELS[platform] || platform}.`,
    );
  }
  let primaryError;

  try {
    return await resolveWrapper(url, mode, fetchImpl);
  } catch (error) {
    primaryError = error;
  }

  const direct = async (provider, run) => {
    const result = await run();
    logApiFallback({ provider, platform: result.platform });
    return result;
  };
  try {
    if (hostMatches(host, ["youtube.com", "youtu.be", "youtube-nocookie.com"])) {
      return await direct("yt-dlp", () => resolveYouTube(url, mode, config, fetchImpl));
    }
    if (hostMatches(host, ["tiktok.com"])) return await direct("tikwm", () => resolveTikTok(url, mode, fetchImpl));
    if (hostMatches(host, ["x.com", "twitter.com"])) return await direct("fxtwitter", () => resolveX(url, fetchImpl));
    if (hostMatches(host, ["instagram.com"])) return await direct("instagram-embed", () => resolveInstagram(url, fetchImpl));
    if (hostMatches(host, ["reddit.com", "redd.it"])) return await direct("reddit-json", () => resolveReddit(url, fetchImpl));
    if (hostMatches(host, ["facebook.com", "fb.watch"])) {
      return await direct("opengraph", () => resolveOpenGraph(url, "Facebook", fetchImpl));
    }
    if (hostMatches(host, ["pinterest.com", "pin.it"])) {
      return await direct("opengraph", () => resolveOpenGraph(url, "Pinterest", fetchImpl));
    }
    if (hostMatches(host, ["threads.net", "threads.com"])) {
      return await direct("opengraph", () => resolveOpenGraph(url, "Threads", fetchImpl));
    }
    if (/\.(?:mp4|webm|mov|jpe?g|png|gif|webp|mp3|m4a|ogg)(?:\?|$)/i.test(url.href)) {
      return {
        platform: "Media",
        title: "Media unduhan",
        author: "",
        items: [mediaItem(inferType(url.href), url.href, "media")],
      };
    }
  } catch (error) {
    primaryError = primaryError || error;
  }

  const cobalt = await resolveCobalt(url, mode, config, fetchImpl).catch(() => false);
  if (cobalt) {
    logApiFallback({ provider: "cobalt", platform: cobalt.platform });
    return cobalt;
  }
  if (primaryError) throw primaryError;
  throw new DownloaderError(
    "Platform belum didukung langsung. TikTok, YouTube, Instagram, X, Reddit, Facebook, Pinterest, dan Threads dapat dicoba.",
  );
}

const MAX_MUSIC_SECONDS = 600;
const MAX_MUSIC_BYTES = 16 * 1024 * 1024;

function parseDuration(value) {
  if (Number(value) > 0) return Math.round(Number(value));
  const parts = String(value || "").split(":").map(Number);
  if (!parts.length || parts.some((part) => !Number.isFinite(part))) return 0;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

function musicResult({ title, author, duration, thumbnail, sourceUrl, audioUrl }) {
  return {
    title: String(title || "").replace(/\s+/g, " ").slice(0, 200),
    author: String(author || ""),
    duration: parseDuration(duration),
    thumbnail: String(thumbnail || ""),
    sourceUrl: String(sourceUrl || ""),
    audioUrl,
  };
}

// .play: jalur API dicoba paralel, resolve sekaligus unduh audionya.
// OmegaTech YouTube (128 kbps) diutamakan bila selesai dalam tenggang;
// Spotify (OmegaTech search + ZellRayy download), FreeAPI, dan FAA ytplay
// jadi cadangan, jadi kegagalan/macet satu API tidak menahan yang lain.
// Nexray ytmp3 tidak dipakai di .play: URL hasilnya 404 saat diuji, dan
// FreeAPI terukur menggantung >20 detik pada uji 2026-12-17.
async function searchYouTubePick(term, fetchImpl) {
  const search = await wrapperJson(WRAPPER_APIS.zellrayy, "/search/youtube", { q: term }, fetchImpl, 10_000, { platform: "YouTube" });
  const entries = Array.isArray(search.result) ? search.result : [];
  const pick = entries.find((entry) => entry && entry.url && parseDuration(entry.duration) > 0 && parseDuration(entry.duration) <= MAX_MUSIC_SECONDS);
  if (!pick) throw emptyApiError("zellrayy", "YouTube", "Lagu tidak ditemukan atau durasinya lebih dari 10 menit.");
  return pick;
}

async function resolveMusicOmega(term, fetchImpl, pickPromise) {
  const pick = await pickPromise;
  const url = validatePublicUrl(pick.url);
  const payload = await wrapperJson(
    WRAPPER_APIS.omega, "/api/download/YouTube",
    { action: "download", type: "audio", bitrate: "128", url: url.href }, fetchImpl, 12_000, { platform: "YouTube" },
  );
  const data = payload.data || {};
  const audioUrl = data.audio?.mp3?.downloadUrl || data.audio?.m4a?.downloadUrl;
  if (!audioUrl) throw emptyApiError("omega", "YouTube", "Audio tidak tersedia dari OmegaTech.");
  return musicResult({
    title: data.title || pick.title || term,
    author: data.channel || pick.channel?.name || pick.author,
    duration: data.duration || pick.duration,
    thumbnail: data.thumbnail || pick.thumbnail,
    sourceUrl: url.href,
    audioUrl,
  });
}

async function resolveMusicFreeApi(term, fetchImpl, pickPromise) {
  const pick = await pickPromise;
  const url = validatePublicUrl(pick.url);
  const free = await resolveFreeApi(url, "audio", fetchImpl, 12_000);
  return musicResult({
    title: pick.title || free.title || term,
    author: pick.channel?.name || pick.author || free.author,
    duration: pick.duration,
    thumbnail: pick.thumbnail,
    sourceUrl: url.href,
    audioUrl: free.items[0].url,
  });
}

async function resolveMusicSpotify(term, fetchImpl) {
  let track = null;
  try {
    const search = await wrapperJson(
      WRAPPER_APIS.omega, "/api/Search/Spotify",
      { query: term, type: "tracks", limit: "3", preview: "false" }, fetchImpl, 10_000, { platform: "Spotify" },
    );
    track = (search.tracks || []).find((item) => item && item.url && item.durationMs > 0 && item.durationMs <= MAX_MUSIC_SECONDS * 1000);
    if (track) {
      track = { title: track.title, artist: track.artist, duration: track.duration, thumbnail: track.thumb, url: track.url };
    }
  } catch { /* ZellRayy search di bawah */ }
  if (!track) {
    const search = await wrapperJson(WRAPPER_APIS.zellrayy, "/search/spotify", { q: term }, fetchImpl, 10_000, { platform: "Spotify" });
    const pick = (Array.isArray(search.result) ? search.result : [])
      .find((item) => item && item.spotifyUrl && parseDuration(item.duration) > 0 && parseDuration(item.duration) <= MAX_MUSIC_SECONDS);
    if (!pick) throw emptyApiError("zellrayy", "Spotify", "Lagu tidak ditemukan di Spotify.");
    track = { title: pick.name, artist: pick.artist, duration: pick.duration, thumbnail: pick.cover, url: pick.spotifyUrl };
  }
  const payload = await wrapperJson(
    WRAPPER_APIS.zellrayy, "/download/spotify", { url: track.url }, fetchImpl, 12_000, { platform: "Spotify" },
  );
  const result = payload.result || {};
  if (!result.download) throw emptyApiError("zellrayy", "Spotify", "Audio Spotify tidak tersedia.");
  return musicResult({
    title: result.title || track.title,
    author: result.artist || track.artist,
    duration: track.duration,
    thumbnail: result.cover || track.thumbnail,
    sourceUrl: track.url,
    audioUrl: result.download,
  });
}

async function resolveMusicFaa(term, fetchImpl) {
  const payload = await wrapperJson(WRAPPER_APIS.faa, "/faa/ytplay", { query: term }, fetchImpl, 15_000, { platform: "YouTube" });
  const result = payload.result || {};
  if (!result.mp3 || parseDuration(result.duration) > MAX_MUSIC_SECONDS) {
    throw emptyApiError("faa", "YouTube", "Audio tidak tersedia dari FAA.");
  }
  return musicResult({
    title: result.title || term,
    author: result.author,
    duration: result.duration,
    thumbnail: result.thumbnail,
    sourceUrl: result.url,
    audioUrl: result.mp3,
  });
}

// Audio diunduh sendiri dengan timeout dan batas ukuran, bukan diserahkan
// ke stream Baileys {url} yang tidak punya timeout: URL CDN yang macet
// membuat prepareWAMessageMedia menggantung selamanya tanpa error, jadi
// fallback tidak pernah jalan dan user tidak menerima apa pun (2026-12-17).
async function downloadMusicBuffer(audioUrl, fetchImpl, outerSignal, provider = "media-cdn") {
  try {
    return await downloadMusicBufferInner(audioUrl, fetchImpl, outerSignal);
  } catch (error) {
    // Abort dari kita sendiri (provider lain sudah menang) bukan kegagalan API.
    if (!outerSignal?.aborted) {
      logApiFailure({ provider, platform: "YouTube", url: audioUrl, error });
    }
    throw error;
  }
}

async function downloadMusicBufferInner(audioUrl, fetchImpl, outerSignal) {
  const signal = AbortSignal.any([
    AbortSignal.timeout(40_000),
    ...(outerSignal ? [outerSignal] : []),
  ]);
  const response = await fetchImpl(audioUrl, { signal });
  if (!response.ok) {
    const error = new DownloaderError(`Audio HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  const chunks = [];
  let total = 0;
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_MUSIC_BYTES) {
        await reader.cancel().catch(() => {});
        throw new DownloaderError("File lagu terlalu besar. Batas 16 MB.");
      }
      chunks.push(Buffer.from(value));
    }
  } else {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > MAX_MUSIC_BYTES) {
      throw new DownloaderError("File lagu terlalu besar. Batas 16 MB.");
    }
    chunks.push(buffer);
    total = buffer.length;
  }
  if (total < 10_000) throw new DownloaderError("File audio tidak valid.");
  return Buffer.concat(chunks);
}

async function searchMusicWrapper(term, fetchImpl) {
  const pickPromise = searchYouTubePick(term, fetchImpl);
  pickPromise.catch(() => {});
  const providers = [
    { name: "omega", resolve: () => resolveMusicOmega(term, fetchImpl, pickPromise) },
    { name: "spotify", resolve: () => resolveMusicSpotify(term, fetchImpl) },
    { name: "freeapi", resolve: () => resolveMusicFreeApi(term, fetchImpl, pickPromise) },
    { name: "faa", resolve: () => resolveMusicFaa(term, fetchImpl) },
  ];
  // Resolve + unduh diadu antar provider: yang selesai duluan dipakai,
  // yang macet ditinggal lewat timeout unduhnya, sisanya dibatalkan.
  for (const provider of providers) {
    provider.controller = new AbortController();
    provider.attempt = (async () => {
      const value = await provider.resolve();
      const buffer = await downloadMusicBuffer(
        value.audioUrl, fetchImpl, provider.controller.signal, provider.name,
      );
      return { ...value, buffer, provider: provider.name };
    })();
    provider.settled = provider.attempt.then(
      (value) => { provider.value = value; },
      (error) => { provider.error = error; },
    );
  }
  let winner = null;
  try {
    winner = await Promise.any(providers.map((provider) => provider.attempt));
  } catch { /* semua gagal, ditangani di bawah */ }
  const preferred = providers[0];
  if (winner && winner.provider !== preferred.name && !preferred.value && !preferred.error) {
    // Omega 128 kbps file-nya jauh lebih kecil (upload lebih cepat);
    // beri tenggang singkat sebelum memakai cadangan yang sudah selesai.
    await Promise.race([
      preferred.settled,
      new Promise((resolve) => setTimeout(resolve, 4_000)),
    ]);
    if (preferred.value) winner = preferred.value;
  }
  for (const provider of providers) provider.controller.abort();
  if (winner) logApiFallback({ provider: winner.provider, platform: "YouTube" });
  if (!winner) {
    const notFound = providers.find((provider) => provider.error instanceof DownloaderError
      && /tidak ditemukan/.test(provider.error.message));
    throw notFound ? notFound.error : new DownloaderError("Pencarian lagu gagal. Coba lagi nanti.");
  }
  return {
    ...winner,
    mimetype: "audio/mpeg",
    filename: "lagu.mp3",
  };
}

async function searchMusic(query, config = {}, fetchImpl = fetch) {
  const term = String(query || "").trim().slice(0, 200);
  if (!term) throw new DownloaderError("Judul lagu kosong.");
  try {
    return await searchMusicWrapper(term, fetchImpl);
  } catch (error) {
    if (error instanceof DownloaderError && /tidak ditemukan|terlalu besar/.test(error.message)) throw error;
    // yt-dlp lokal fallback terakhir
  }
  const ytdlp = String(config.ytdlpPath || "yt-dlp");
  let stdout;
  try {
    ({ stdout } = await execFileAsync(ytdlp, [
      "--ignore-config", "--no-warnings", "--quiet", "--flat-playlist",
      "--dump-single-json", "--socket-timeout", "30",
      "--js-runtimes", `node:${process.execPath}`,
      `ytsearch5:${term}`,
    ], { timeout: 60_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, HOME: process.env.HOME || os.homedir() } }));
  } catch (error) {
    const failure = new DownloaderError(error.code === "ENOENT"
      ? "yt-dlp belum terpasang di server bot."
      : "Pencarian lagu gagal. Coba lagi nanti.");
    logApiFailure({ provider: "yt-dlp", platform: "YouTube", host: "youtube.com", error: failure });
    throw failure;
  }
  let data;
  try { data = JSON.parse(stdout); } catch {
    const failure = new DownloaderError("Pencarian lagu gagal. Coba lagi nanti.");
    logApiFailure({ provider: "yt-dlp", platform: "YouTube", host: "youtube.com", error: failure });
    throw failure;
  }
  const entries = Array.isArray(data.entries) ? data.entries : [];
  const pick = entries.find((e) => e && e.id && Number(e.duration) > 0 && Number(e.duration) <= MAX_MUSIC_SECONDS);
  if (!pick) throw new DownloaderError("Lagu tidak ditemukan atau durasinya lebih dari 10 menit.");
  const url = new URL(`https://www.youtube.com/watch?v=${pick.id}`);
  const result = await resolveYouTube(url, "audio", config, undefined);
  const item = result.items[0];
  if (item.buffer.length > MAX_MUSIC_BYTES) throw new DownloaderError("File lagu terlalu besar. Batas 16 MB.");
  logApiFallback({ provider: "yt-dlp", platform: "YouTube" });
  return {
    title: String(pick.title || result.title || term).replace(/\s+/g, " ").slice(0, 200),
    author: String(pick.uploader || pick.channel || result.author || ""),
    duration: Number(pick.duration),
    thumbnail: String(pick.thumbnails?.at(-1)?.url || pick.thumbnail || ""),
    sourceUrl: url.href,
    buffer: item.buffer,
    mimetype: "audio/mpeg",
    filename: "lagu.mp3",
  };
}

module.exports = {
  DownloaderError,
  MAX_MEDIA_BYTES,
  downloadMediaBuffer,
  downloadMusicBuffer,
  extractUrl,
  resolveDownloader,
  searchMusic,
  validatePublicUrl,
};
