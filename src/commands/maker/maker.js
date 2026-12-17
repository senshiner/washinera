"use strict";

const { imageToSticker, bratToSticker, stickerToImage, stickerToVideo } = require("../../lib/sticker");
const {
  DownloaderError, downloadMediaBuffer, extractUrl, resolveDownloader, searchMusic,
} = require("../../lib/downloader");
const { enhanceImage } = require("../../lib/upscale");
const { card } = require("../../lib/ui");

function cleanCaption(value, max = 90) {
  const text = String(value || "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/#[\p{L}\p{N}_]+/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function formatBytes(bytes) {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let size = bytes / 1024;
  let unit = units[0];
  for (const next of units.slice(1)) {
    if (size < 1024) break;
    size /= 1024;
    unit = next;
  }
  return `${size.toLocaleString("id-ID", { maximumFractionDigits: 1 })} ${unit}`;
}

function registerMaker(ctx) {
  const { config, db, startedAt, random, downloadMedia, fetchImpl, register, mentionOf, profilePhotoOf, ownedView, ownedWithStats, thumbCard, teamOf, resolveBattle, betAmount, fieldworkMission, GYMS, LEAGUE, npcTeam, battleLines, parseTradeSide, tradeLabel, battleChallenges, tradeOffers } = ctx;

  register({
    name: "sticker",
    aliases: ["s", "stiker"],
    category: "maker",
    description: "Buat stiker",
    cooldownMs: 10_000,
    async run({ message, args }) {
      const quoted = message.message?.extendedTextMessage?.contextInfo?.quotedMessage;
      const image = quoted?.imageMessage || message.message?.imageMessage;
      const video = quoted?.videoMessage || message.message?.videoMessage;
      if (image || video) {
        if (!downloadMedia) {
          return card("STIKER", ["Unduhan media belum tersedia."]);
        }
        const buffer = await downloadMedia(quoted ? { message: quoted } : message);
        if (video) return { audioSticker: buffer };
        return { sticker: await imageToSticker(buffer) };
      }

      const text = args.join(" ").trim();
      if (!text) {
        return { text: card("STIKER", [
          "› Kirim/balas gambar/video",
          "  Contoh: balas gambar .sticker",
          "› Teks jadi stiker",
          "  Contoh: .sticker halo dunia",
        ]), noOptions: true };
      }
      return { sticker: await bratToSticker(text) };
    },
  });

  async function runDownloader({ args, commandName = "downloader" }, platform = "", forcedMode = "") {
    const mode = forcedMode || (["audio", "mp3"].includes(String(args[0] || "").toLowerCase())
      ? "audio"
      : "auto");
    const url = extractUrl(args.join(" "));
    if (!url) {
      if (platform) {
        const label = {
          tiktok: "TIKTOK",
          youtube: "YOUTUBE",
          facebook: "FACEBOOK",
          instagram: "INSTAGRAM",
          x: "X",
          pinterest: "PINTEREST",
        }[platform] || platform.toUpperCase();
        return { text: card(`${label} DOWNLOADER`, ["Kirim URL-nya.", `Contoh: .${commandName} https://...`]), noOptions: true };
      }
      return {
        text: card("DOWNLOADER", ["Pilih platform.", "Contoh: .tiktokdl https://..."]),
        options: ["tiktokdl", "youtubedl", "instagramdl", "facebookdl", "twitterdl", "pinterestdl"].map((name) => `${config.prefix}${name}`),
      };
    }

    try {
      const result = await resolveDownloader(url, { mode, config, fetchImpl, platform });
      const media = [];
      const failures = [];
      for (const item of result.items.slice(0, 10)) {
        try {
          const downloaded = item.buffer
            ? { buffer: item.buffer, mimetype: item.mimetype }
            : await downloadMediaBuffer(item, fetchImpl, 60_000, result.platform);
          media.push({
            type: item.type,
            buffer: downloaded.buffer,
            mimetype: downloaded.mimetype,
            filename: item.filename,
          });
        } catch (error) {
          failures.push({ item, error });
        }
      }

      const title = cleanCaption(result.title || "Media unduhan");
      const author = cleanCaption(result.author, 40).replace(/^@/, "");
      const totalBytes = media.reduce((sum, item) => sum + (item.buffer?.length || 0), 0);
      const caption = card(`${String(result.platform || "Media").toUpperCase()} DOWNLOADER`, [
        `> Judul • ${title}`,
        ...(author ? [`> Dari • @${author}`] : []),
        ...(media.length > 1 ? [`> Media • ${media.length} file`] : []),
        ...(totalBytes ? [`> Ukuran • ${formatBytes(totalBytes)}`] : []),
      ]);
      if (!media.length) {
        const directLinks = failures
          .map(({ item }) => item.url)
          .filter(Boolean)
          .slice(0, 3)
          .join("\n");
        return card(
          "DOWNLOADER MEDSOS",
          [
            failures[0]?.error?.message || "Media gagal diunduh.",
            ...(directLinks ? ["", "Tautan langsung:", directLinks] : []),
          ],
          "Tautan dapat kedaluwarsa",
        );
      }

      return {
        media,
        caption,
        text: failures.length
          ? card(
              "DOWNLOADER MEDSOS",
              [`${failures.length} media lain gagal diunduh.`],
              "Media yang berhasil sudah dikirim",
            )
          : "",
      };
    } catch (error) {
      const message = error instanceof DownloaderError
        ? error.message
        : "Downloader gagal memproses tautan tersebut.";
      return card(
        "DOWNLOADER MEDSOS",
        [message],
        "Pastikan postingannya publik dan tautannya benar",
      );
    }
  }

  register({
    name: "downloader",
    aliases: ["download", "dl"],
    category: "maker",
    description: "Downloader medsos",
    cooldownMs: 15_000,
    run: (context) => runDownloader(context),
  });

  register({
    name: "play",
    aliases: ["musik", "lagu", "song"],
    category: "maker",
    description: "Putar lagu",
    cooldownMs: 20_000,
    // Panduan tanpa judul tidak memasang cooldown, supaya .play <judul>
    // sesudahnya tidak tertelan jeda.
    cooldownWhen: (args) => args.length > 0,
    progressReaction: (args) => (args.length ? "🎵" : ""),
    async run({ args }) {
      const query = args.join(" ").trim();
      if (!query) {
        return { text: card("PLAY", ["Cari dan putar lagu.", "Contoh: .play judul lagu"]), noOptions: true };
      }
      try {
        const startedAt = Date.now();
        const song = await searchMusic(query, config);
        console.log(
          `[${new Date().toISOString()}] .play lagu siap: ${song.title} via ${song.provider || "yt-dlp"}, ${song.buffer?.length || 0} byte, ${Date.now() - startedAt} ms`,
        );
        const minutes = Math.floor(song.duration / 60);
        const seconds = String(song.duration % 60).padStart(2, "0");
        return {
          play: {
            buffer: song.buffer,
            audioUrl: song.audioUrl || "",
            mimetype: song.mimetype,
            title: song.title,
            author: song.author || "",
            duration: song.duration || 0,
            durationText: `${minutes}:${seconds}`,
            thumbnail: song.thumbnail || "",
            sourceUrl: song.sourceUrl || "",
          },
        };
      } catch (error) {
        return card("PLAY", [error instanceof DownloaderError ? error.message : "Lagu gagal diputar."]);
      }
    },
  });

  function quotedSticker(message) {
    const quoted = message.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    return quoted?.stickerMessage ? quoted : null;
  }

  register({
    name: "toimage",
    aliases: ["toimg"],
    category: "maker",
    description: "Stiker jadi gambar",
    cooldownMs: 10_000,
    async run({ message }) {
      const quoted = quotedSticker(message);
      if (!quoted || !downloadMedia) {
        return { text: card("TOIMAGE", ["Balas stikernya.", "Contoh: balas stiker .toimage"]), noOptions: true };
      }
      try {
        const png = await stickerToImage(await downloadMedia({ message: quoted }));
        return { media: [{ type: "image", buffer: png, mimetype: "image/png", filename: "stiker.png" }] };
      } catch {
        return card("TOIMAGE", ["Stiker gagal diubah jadi gambar."]);
      }
    },
  });

  register({
    name: "tovideo",
    aliases: ["tovid"],
    category: "maker",
    description: "Stiker jadi video",
    cooldownMs: 15_000,
    async run({ message }) {
      const quoted = quotedSticker(message);
      if (!quoted || !downloadMedia) {
        return { text: card("TOVIDEO", ["Balas stiker animasinya.", "Contoh: balas stiker .tovideo"]), noOptions: true };
      }
      try {
        const mp4 = await stickerToVideo(await downloadMedia({ message: quoted }));
        return { media: [{ type: "video", buffer: mp4, mimetype: "video/mp4", filename: "stiker.mp4" }] };
      } catch {
        return card("TOVIDEO", ["Stiker gagal diubah jadi video."]);
      }
    },
  });

  register({
    name: "hd",
    aliases: ["remini", "hdr"],
    category: "maker",
    description: "HD-kan foto",
    cooldownMs: 30_000,
    // Panduan tanpa foto tidak memasang cooldown.
    cooldownWhen: (args, message) => Boolean(
      message?.message?.imageMessage
      || message?.message?.extendedTextMessage?.contextInfo?.quotedMessage?.imageMessage,
    ),
    progressReaction: (args, message) => (message?.message?.imageMessage
      || message?.message?.extendedTextMessage?.contextInfo?.quotedMessage?.imageMessage
      ? "✨"
      : ""),
    async run({ message }) {
      const quoted = message.message?.extendedTextMessage?.contextInfo?.quotedMessage;
      const image = quoted?.imageMessage || message.message?.imageMessage;
      if (!image || !downloadMedia) {
        return { text: card("HD FOTO", [
          "Kirim/balas foto.",
          "Contoh: balas foto .hd",
          "Foto dibuat lebih besar",
          "dan tajam.",
        ]), noOptions: true };
      }
      try {
        const result = await enhanceImage(
          await downloadMedia(quoted?.imageMessage ? { message: quoted } : message),
          { fetchImpl },
        );
        return {
          media: [{
            type: "image",
            buffer: result.buffer,
            mimetype: result.mimetype,
            filename: "foto-hd.jpg",
          }],
          caption: card("HD FOTO", [
            `> Ukuran • ${result.inputWidth}×${result.inputHeight} ke ${result.width}×${result.height}`,
            `> File • ${formatBytes(result.buffer.length)}`,
          ]),
        };
      } catch {
        return card("HD FOTO", ["Foto gagal di-HD-kan."]);
      }
    },
  });

  const platformDownloaders = [
    {
      name: "tiktokdl",
      aliases: ["tiktok", "tt", "ttdl", "tiktokdownload"],
      platform: "tiktok",
      description: "Downloader TikTok",
    },
    {
      name: "youtubedl",
      aliases: ["ytdl", "youtubedownload"],
      platform: "youtube",
      description: "Downloader YouTube",
    },
    {
      name: "youtubevideo",
      aliases: ["ytmp4", "ytv", "ytvideo"],
      platform: "youtube",
      mode: "auto",
      description: "Downloader video YouTube",
    },
    {
      name: "youtubeaudio",
      aliases: ["yta", "ytaudio", "ytmp3"],
      platform: "youtube",
      mode: "audio",
      description: "Downloader audio YouTube",
    },
    {
      name: "facebookdl",
      aliases: ["facebook", "fb", "fbdl", "facebookdownload"],
      platform: "facebook",
      description: "Downloader Facebook",
    },
    {
      name: "instagramdl",
      aliases: ["ig", "igdl", "instagram", "instagramdownload"],
      platform: "instagram",
      description: "Downloader Instagram",
    },
    {
      name: "xdl",
      aliases: ["x", "twitter", "twitterdl", "twitterdownload", "xdownload"],
      platform: "x",
      description: "Downloader X",
    },
    {
      name: "pinterestdl",
      aliases: ["pindl", "pinterest", "pinterestdownload"],
      platform: "pinterest",
      description: "Downloader Pinterest",
    },
  ];

  for (const item of platformDownloaders) {
    register({
      name: item.name,
      aliases: item.aliases,
      category: "maker",
      description: item.description,
      hidden: true,
      cooldownMs: 15_000,
      run: (context) => runDownloader(context, item.platform, item.mode || ""),
    });
  }
}

module.exports = registerMaker;
