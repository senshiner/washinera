"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const sharp = require("sharp");
const { createCommands } = require("../commands/index");
const { RateLimiter } = require("./rate_limit");
const { card } = require("../lib/ui");
const {
  generateWAMessageFromContent,
  prepareWAMessageMedia,
} = require("@whiskeysockets/baileys");
const { videoToSticker, videoToAudio } = require("../lib/sticker");
const { toVoiceNote } = require("../lib/voice_note");
const { logApiFailure, withApiContext } = require("../lib/api_log");

function messageText(message) {
  const content = message?.message;
  if (!content) return "";
  return (
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    selectedCommand(content) ||
    ""
  ).trim();
}

function selectedCommand(content) {
  try {
    const params = JSON.parse(
      content?.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson || "{}",
    );
    return typeof params.id === "string" ? params.id : "";
  } catch {
    return "";
  }
}

function optionButtons(text, explicit = []) {
  const found = explicit.length ? explicit : String(text).replace(/https?:\/\/\S+/gi, "").match(/\.[a-z][a-z0-9]*(?: [a-z0-9@._-]+)?/gi) || [];
  const commands = [...new Map(found.map((item) => [typeof item === "string" ? item : item.id, item])).values()].filter((command) => {
    const id = typeof command === "string" ? command : command.id; if (id.includes("<")) return false;
    if (explicit.length) return true;
    const argument = id.split(" ")[1] || "";
    return !argument.startsWith("@") && !/^\d+$/.test(argument) && !/x{3,}/i.test(argument);
  });
  if (!commands.length) return [];
  const sections = [];
  for (let index = 0; index < commands.length; index += 10) {
    sections.push({
      title: sections.length ? `Pilih Opsi ${sections.length + 1}` : "Pilih Opsi",
      rows: commands.slice(index, index + 10).map((command) => {
        const id = typeof command === "string" ? command : command.id;
        // Title baris adalah teks balasan yang tampil saat opsi ditekan.
        // Pakai command asli (.team) supaya POV penekan dan orang lain
        // sama; label lama (Team) membuat pesan tidak tampil di orang lain.
        // Tanpa description: description ikut tampil sebagai baris kedua
        // di balasan (".menu game" lalu "Game"), jadi dihilangkan.
        return { title: id, id };
      }),
    });
  }
  return [{
    name: "single_select",
    buttonParamsJson: JSON.stringify({ title: "Opsi", sections }),
  }];
}

function senderOf(message) {
  const key = message.key || {};
  const jid = key.participant || key.remoteJid || "";
  const alt = key.participantAlt || key.remoteJidAlt || "";
  const numberSource = [jid, alt].find((value) => value.endsWith("@s.whatsapp.net")) || "";
  return { jid, number: numberSource.split("@")[0].split(":")[0] };
}

function createHandler({ config, db, rateLimiter = new RateLimiter(), commands }) {
  const registry = commands || createCommands({ config, db });
  let botThumbnail = null;
  try {
    botThumbnail = fs.readFileSync(path.join(__dirname, "..", "..", "assets", "washinera.jpg"));
  } catch {}

  async function sendCard(socket, chatJid, quoted, text, mentions = [], image = null, options = []) {
    const buttons = optionButtons(text, options);
    if (buttons.length) {
      text = String(text).split("\n").filter((line) =>
        !/^┣━ AKSI$/.test(line) &&
        (!/(^|[^\w])\.[a-z][a-z0-9]*/i.test(line) || /Contoh:/.test(line))
      ).join("\n");
      if (!text.includes("┗━")) text += "\n┗━━━━━━━━━━";
    }
    let thumbnail = Buffer.isBuffer(image) ? image : botThumbnail;
    const thumbnailUrl = image?.url || config.botPhotoUrl;
    if (!Buffer.isBuffer(image) && thumbnailUrl) {
      try {
        const response = await fetch(thumbnailUrl, {
          signal: AbortSignal.timeout(8_000),
        });
        if (!response.ok) {
          const error = new Error(`Thumbnail HTTP ${response.status}`);
          error.status = response.status;
          throw error;
        }
        thumbnail = Buffer.from(await response.arrayBuffer());
      } catch (error) {
        logApiFailure({ provider: "thumbnail", platform: "Kartu", url: thumbnailUrl, error });
      }
    }

    if (!socket?.relayMessage || !socket?.waUploadToServer || !thumbnail) {
      await socket.sendMessage(
        chatJid,
        {
          interactive: {
            header: { image: thumbnailUrl ? { url: thumbnailUrl } : thumbnail },
            body: String(text),
            nativeFlow: { buttons },
          },
          mentions,
        },
        { quoted },
      );
      return;
    }

    let jpegThumbnail = thumbnail;
    try {
      jpegThumbnail = await sharp(thumbnail)
        .resize(300, 300, { fit: "cover" })
        .jpeg({ quality: 88 })
        .toBuffer();
    } catch {}
    // Tanpa viewOnceMessage: wrapper itu membuat kartu tidak bisa
    // di-quote di WA terbaru ("versi WhatsApp Anda tidak mendukungnya")
    // dan menyisakan bubble kosong. Interactive polos + header lokasi
    // mempertahankan thumbnail besar dan Opsi.
    const generated = generateWAMessageFromContent(
      chatJid,
      {
        interactiveMessage: {
          header: {
            hasMediaAttachment: true,
            locationMessage: {
              degreesLatitude: 0,
              degreesLongitude: 0,
              name: "",
              address: "",
              jpegThumbnail,
            },
          },
          body: { text: String(text) },
          nativeFlowMessage: { buttons, messageVersion: 1 },
          contextInfo: {
            mentionedJid: mentions,
            stanzaId: quoted.key?.id,
            participant: quoted.key?.participant || quoted.key?.remoteJid,
            quotedMessage: quoted.message,
          },
        },
      },
      { userJid: socket.user?.id, quoted },
    );
    const additionalNodes = [
      {
        tag: "biz",
        attrs: {
          actual_actors: "2",
          host_storage: "2",
          privacy_mode_ts: String(Math.floor(Date.now() / 1000)),
        },
        content: [
          {
            tag: "interactive",
            attrs: { type: "native_flow", v: "1" },
            content: [
              { tag: "native_flow", attrs: { v: "9", name: "mixed" } },
            ],
          },
          {
            tag: "quality_control",
            attrs: {
              decision_id: crypto.randomBytes(20).toString("hex"),
              source_type: "third_party",
            },
            content: [
              { tag: "decision_source", attrs: { value: "df" } },
            ],
          },
        ],
      },
    ];
    await socket.relayMessage(chatJid, generated.message, {
      messageId: generated.key.id,
      additionalNodes,
    });
  }

  async function sendOptionCard(socket, chatJid, quoted, text, options = [], keepCommands = false) {
    const buttons = optionButtons(text, options);
    const body = String(text).split("\n").filter((line) =>
      !/^┣━ AKSI$/.test(line) &&
      (keepCommands || !/(^|[^\w])\.[a-z][a-z0-9]*/i.test(line) || /Contoh:/.test(line))
    ).join("\n");
    const finalBody = body.includes("┗━") ? body : `${body}\n┗━━━━━━━━━━`;
    if (!socket?.relayMessage) {
      await socket.sendMessage(chatJid, { interactive: { body: finalBody, nativeFlow: { buttons } } }, { quoted });
      return;
    }
    const generated = generateWAMessageFromContent(chatJid, {
      interactiveMessage: {
        header: { title: "", hasMediaAttachment: false },
        body: { text: finalBody },
        nativeFlowMessage: { buttons, messageVersion: 1 },
        contextInfo: {
          stanzaId: quoted.key?.id,
          participant: quoted.key?.participant || quoted.key?.remoteJid,
          quotedMessage: quoted.message,
        },
      },
    }, { userJid: socket.user?.id, quoted });
    await socket.relayMessage(chatJid, generated.message, {
      messageId: generated.key.id,
      additionalNodes: [{
        tag: "biz",
        attrs: { actual_actors: "2", host_storage: "2", privacy_mode_ts: String(Math.floor(Date.now() / 1000)) },
        content: [
          { tag: "interactive", attrs: { type: "native_flow", v: "1" }, content: [{ tag: "native_flow", attrs: { v: "9", name: "mixed" } }] },
          { tag: "quality_control", attrs: { decision_id: crypto.randomBytes(20).toString("hex"), source_type: "third_party" }, content: [{ tag: "decision_source", attrs: { value: "df" } }] },
        ],
      }],
    });
  }

  // Tahap kirim .play diberi timeout: upload/relay yang macet harus
  // reject supaya fallback/kartu GAGAL jalan, bukan menggantung diam.
  function withTimeout(promise, ms, label) {
    return Promise.race([
      promise,
      new Promise((_, reject) => setTimeout(
        () => reject(new Error(`${label} timeout ${Math.round(ms / 1000)} detik`)), ms,
      ).unref?.()),
    ]);
  }

  async function sendPlay(socket, chatJid, quoted, play) {
    const startedAt = Date.now();
    const logPlay = (stage) => console.log(
      `[${new Date().toISOString()}] .play ${stage} (${Date.now() - startedAt} ms, ${play.buffer?.length || 0} byte)`,
    );
    logPlay("mulai kirim");
    // Info lagu sebagai kartu dulu, lalu lagu sebagai voice note pola
    // Kashiwada-MultiDevice (Opus OGG mono + waveform + ptt): voice
    // message selalu diunduh otomatis klien WA, jadi tidak ada tombol
    // unduh manual seperti file audio biasa pola nirwabot.
    // externalAdReply di pesan audio dibuang utuh oleh klien WA akun
    // consumer (terbukti: log terkirim + receipt status 2, tapi bubble
    // tidak tampil di HP), jadi thumbnail/teks tidak ditempel ke audio.
    // Konversi gagal atau file terlalu besar: fallback audio polos.
    let audio = play.buffer;
    if (!audio && play.audioUrl) {
      try {
        const response = await fetch(play.audioUrl, { signal: AbortSignal.timeout(40_000) });
        if (!response.ok) {
          const error = new Error(`Audio HTTP ${response.status}`);
          error.status = response.status;
          throw error;
        }
        audio = Buffer.from(await response.arrayBuffer());
        play.buffer = audio;
      } catch (error) {
        logApiFailure({ provider: "media-cdn", platform: "YouTube", url: play.audioUrl, error });
        throw error;
      }
    }
    if (!audio?.length) throw new Error("Audio kosong");
    let thumbnail;
    if (play.thumbnail) {
      try {
        const response = await fetch(play.thumbnail, { signal: AbortSignal.timeout(8_000) });
        if (!response.ok) {
          const error = new Error(`Thumbnail HTTP ${response.status}`);
          error.status = response.status;
          throw error;
        }
        thumbnail = Buffer.from(await response.arrayBuffer());
      } catch (error) {
        logApiFailure({ provider: "thumbnail", platform: "YouTube", url: play.thumbnail, error });
      }
    }
    const short = (value, max = 60) => {
      const text = String(value || "").replace(/\s+/g, " ").trim();
      return text.length > max ? `${text.slice(0, max - 1).trimEnd()}\u2026` : text;
    };
    const info = card("PLAY", [
      play.title && `> Judul \u2022 ${short(play.title)}`,
      play.author && `> Artis \u2022 ${short(play.author, 40)}`,
      play.durationText && `> Durasi \u2022 ${play.durationText}`,
    ].filter(Boolean));
    // Konversi jalan paralel dengan kirim kartu info.
    const voiceNote = toVoiceNote(audio).then(
      (voice) => ({ voice }),
      (error) => {
        console.error(`[${new Date().toISOString()}] Konversi voice note .play gagal, fallback audio polos:`, error.message);
        return {};
      },
    );
    try {
      await withTimeout(
        sendCard(socket, chatJid, quoted, info, [], thumbnail || null, []),
        30_000, "Kirim info .play",
      );
    } catch (error) {
      console.error(`[${new Date().toISOString()}] Info .play gagal, audio tetap dikirim:`, error.message);
    }
    const { voice } = await voiceNote;
    const content = voice
      ? {
        audio: voice.buffer,
        mimetype: "audio/ogg; codecs=opus",
        ptt: true,
        waveform: voice.waveform,
        seconds: play.duration || voice.seconds,
      }
      : { audio, mimetype: play.mimetype || "audio/mpeg" };
    const sent = await withTimeout(
      socket.sendMessage(chatJid, content, { quoted }),
      90_000, "Kirim audio .play",
    );
    logPlay(`terkirim ${voice ? "voice note" : "audio polos"} ${content.audio.length} byte id=${sent?.key?.id || "-"}`);
  }

  function isCard(text) {
    return String(text).startsWith("┏━");
  }

  return async function handleMessage(socket, message) {
    const text = messageText(message);
    const commandName = text.startsWith(config.prefix)
      ? text.slice(config.prefix.length).trim().split(/\s+/)[0]?.toLowerCase()
      : "";
    return withApiContext(commandName ? `.${commandName}` : "-", () => handle(socket, message));
  };

  async function handle(socket, message) {
    const chatJid = message.key?.remoteJid || "";
    const sender = senderOf(message);
    const isSelfCommand =
      message.key?.fromMe &&
      config.allowSelfCommands &&
      (chatJid.endsWith("@s.whatsapp.net") || chatJid.endsWith("@lid")) &&
      sender.number === config.phoneNumber;
    if (
      !chatJid ||
      (message.key?.fromMe && !isSelfCommand) ||
      chatJid === "status@broadcast" ||
      chatJid.endsWith("@newsletter")
    ) {
      return false;
    }

    const text = messageText(message);
    if (!text.startsWith(config.prefix)) return false;

    const [rawCommand = "", ...args] = text.slice(config.prefix.length).trim().split(/\s+/);
    const command = registry.get(rawCommand.toLowerCase());
    if (!command) return false;

    if (!sender.jid) return false;

    let user = db.touchUser({
      jid: sender.jid,
      number: sender.number,
      name: message.pushName || "",
    });
    const isOwner = Boolean(sender.number && config.ownerNumbers.includes(sender.number));
    if (isOwner && user.coins < 999999999) {
      db.addCoinsXp(sender.jid, 999999999 - user.coins, 0);
      user = db.getUser(sender.jid);
    }

    if (user.banned && !isOwner) return false;
    if ((command.ownerOnly || (config.rpgOwnerOnly && ["rpg", "game"].includes(command.category))) && !isOwner) return false;

    if (!isOwner) {
      const cooldownMs = typeof command.cooldownWhen === "function" && !command.cooldownWhen(args, message)
        ? 0
        : command.cooldownMs;
      const limit = rateLimiter.check(sender.jid, command.name, cooldownMs);
      if (!limit.allowed) {
        if (limit.warn) {
          const seconds = Math.max(1, Math.ceil(limit.retryAfterMs / 1000));
          await socket.sendMessage(
            chatJid,
            {
              text: card(
                "SEBENTAR",
                [`Perintah .${command.name} masih jeda.`],
                `Coba lagi dalam ${seconds} detik`,
              ),
            },
            { quoted: message },
          ).catch(() => {});
        }
        return false;
      }
    }

    const progressReaction = typeof command.progressReaction === "function"
      ? command.progressReaction(args, message)
      : command.progressReaction;
    if (progressReaction) {
      await socket.sendMessage(chatJid, {
        react: { text: progressReaction, key: message.key },
      }).catch(() => {});
    }
    let reply;
    try {
      reply = await command.run({
        socket,
        message,
        chatJid,
        sender,
        user,
        isOwner,
        args,
        text,
        commandName: rawCommand.toLowerCase(),
      });
    } catch (error) {
      console.error(`[${new Date().toISOString()}] Perintah .${command.name} gagal:`, error.message);
      await socket.sendMessage(
        chatJid,
        { text: card("GAGAL", [`Perintah .${command.name} gagal diproses.`, "Coba lagi sebentar lagi."]) },
        { quoted: message },
      ).catch(() => {});
      return true;
    }

    db.recordCommand(sender.jid, chatJid, command.name);
    try {
    if (reply?.carousel?.length) {
      // Header carousel harus imageMessage ter-upload. Thumbnail
      // locationMessage seperti kartu biasa terbukti ditolak WA di
      // carousel ("versi WhatsApp Anda tidak mendukungnya"), jadi foto
      // diperkecil saja supaya unduhannya ringan.
      const cards = await Promise.all(reply.carousel.slice(0, 10).map(async (item) => {
        let header = { title: item.title || "", hasMediaAttachment: false };
        if (item.image) {
          try {
            let image = item.image;
            if (typeof image === "string") {
              try {
                const response = await fetch(image, { signal: AbortSignal.timeout(8_000) });
                if (!response.ok) {
                  const error = new Error(`gambar carousel HTTP ${response.status}`);
                  error.status = response.status;
                  throw error;
                }
                image = Buffer.from(await response.arrayBuffer());
              } catch (error) {
                logApiFailure({ provider: "thumbnail", platform: "Carousel", url: image, error });
                throw error;
              }
            }
            const photo = await sharp(image)
              .resize({ width: 512, withoutEnlargement: true })
              .flatten({ background: "#ffffff" })
              .jpeg({ quality: 70 })
              .toBuffer();
            const prepared = await prepareWAMessageMedia(
              { image: photo },
              { upload: socket.waUploadToServer },
            );
            header = {
              title: item.title || "",
              hasMediaAttachment: true,
              imageMessage: prepared.imageMessage,
            };
          } catch {}
        }
        return {
          header,
          body: { text: item.body || "" },
          footer: { text: item.footer || "" },
          nativeFlowMessage: { buttons: reply.carouselOptions ? optionButtons("", reply.options || []) : [] },
        };
      }));
      const generated = generateWAMessageFromContent(
        chatJid,
        {
          messageContextInfo: { messageSecret: crypto.randomBytes(32) },
          interactiveMessage: {
            body: { text: String(reply.text || "").replace(/\s*\[\.[^\]]+\]/g, "") },
            footer: { text: "" },
            header: { title: reply.title || "", hasMediaAttachment: false },
            carouselMessage: { cards },
          },
        },
        { userJid: socket.user?.id, quoted: message },
      );
      await socket.relayMessage(chatJid, generated.message, {
        messageId: generated.key.id,
        additionalNodes: [{
          tag: "biz",
          attrs: {
            actual_actors: "2",
            host_storage: "2",
            privacy_mode_ts: String(Math.floor(Date.now() / 1000)),
          },
          content: [
            {
              tag: "interactive",
              attrs: { type: "native_flow", v: "1" },
              content: [{ tag: "native_flow", attrs: { v: "9", name: "mixed" } }],
            },
            {
              tag: "quality_control",
              attrs: {
                decision_id: crypto.randomBytes(20).toString("hex"),
                source_type: "third_party",
              },
              content: [{ tag: "decision_source", attrs: { value: "df" } }],
            },
          ],
        }],
      });
      if (reply.afterText) {
        await sendOptionCard(socket, chatJid, message, reply.afterText, reply.options || []);
      } else if (reply.options?.length && !reply.carouselOptions) {
        await sendOptionCard(socket, chatJid, message, card(reply.title || "OPSI", ["Pilih opsi."]), reply.options);
      }
    } else if (reply?.audioSticker) {
      const [webp, audio] = await Promise.all([
        videoToSticker(reply.audioSticker),
        videoToAudio(reply.audioSticker),
      ]);
      const stickerPrepared = await prepareWAMessageMedia(
        { sticker: webp, isAnimated: true },
        { upload: socket.waUploadToServer },
      );
      const audioPrepared = await prepareWAMessageMedia(
        { audio, mimetype: "audio/ogg; codecs=opus", ptt: false },
        { upload: socket.waUploadToServer },
      );
      const stickerMessage = {
        ...stickerPrepared.stickerMessage,
        emojis: "🔊",
        audioMessage: {
          ...audioPrepared.audioMessage,
          contextInfo: {
            mediaDomainInfo: {
              mediaKeyDomain: 1,
              e2EeMediaKey: audioPrepared.audioMessage.mediaKey,
            },
          },
        },
        contextInfo: {
          mediaDomainInfo: {
            mediaKeyDomain: 1,
            e2EeMediaKey: stickerPrepared.stickerMessage.mediaKey,
          },
        },
      };
      const generated = generateWAMessageFromContent(
        chatJid,
        {
          messageContextInfo: { messageSecret: crypto.randomBytes(32) },
          audioStickerMessage: { message: { stickerMessage } },
        },
        { userJid: socket.user?.id, quoted: message },
      );
      await socket.relayMessage(chatJid, generated.message, {
        messageId: generated.key.id,
      });
    } else if (reply?.play) {
      await sendPlay(socket, chatJid, message, reply.play);
    } else if (reply?.sticker) {
      await socket.sendMessage(chatJid, { sticker: reply.sticker }, { quoted: message });
    } else if (reply?.media?.length) {
      for (const [index, media] of reply.media.entries()) {
        const content = {};
        if (media.type === "image") content.image = media.buffer;
        else if (media.type === "audio") {
          content.audio = media.buffer;
          content.mimetype = media.mimetype || "audio/mpeg";
        } else if (media.type === "document") {
          content.document = media.buffer;
          content.mimetype = media.mimetype || "application/octet-stream";
          content.fileName = media.filename || "media";
        } else {
          content.video = media.buffer;
          if (media.type === "gif") content.gifPlayback = true;
        }
        if (index === 0 && reply.caption) content.caption = reply.caption;
        await socket.sendMessage(chatJid, content, { quoted: message });
      }
      if (reply.text) {
        await socket.sendMessage(chatJid, { text: String(reply.text) }, { quoted: message });
      }
    } else if (reply?.image) {
      await sendCard(
        socket,
        chatJid,
        message,
        reply.caption || "",
        reply.mentions || [],
        reply.image,
        reply.options || [],
      );
    } else if (reply?.text) {
      if (!reply.noOptions && optionButtons(reply.text, reply.options || []).length) {
        await sendOptionCard(socket, chatJid, message, reply.text, reply.options || [], reply.keepCommands);
      } else {
        await socket.sendMessage(
          chatJid,
          { text: String(reply.text), mentions: reply.mentions || [] },
          { quoted: message },
        );
      }
    } else if (reply) {
      if (optionButtons(reply).length) {
        await sendOptionCard(socket, chatJid, message, String(reply));
      } else {
        await socket.sendMessage(chatJid, { text: String(reply) }, { quoted: message });
      }
    }
    } catch (error) {
      console.error(`[${new Date().toISOString()}] Balasan .${command.name} gagal dikirim:`, error.message);
      await socket.sendMessage(
        chatJid,
        { text: card("GAGAL", [`Hasil .${command.name} gagal dikirim.`, "Coba lagi sebentar lagi."]) },
        { quoted: message },
      ).catch(() => {});
    }
    return true;
  };
}

module.exports = { createHandler, messageText, senderOf };
