"use strict";

const { card, row, formatNumber, formatDuration } = require("../../lib/ui");
const { ownerFormatCard, targetJid, maskNumber } = require("../shared");

function registerOwner(ctx) {
  const { config, db, startedAt, random, downloadMedia, fetchImpl, register, mentionOf, profilePhotoOf, ownedView, ownedWithStats, thumbCard, teamOf, resolveBattle, betAmount, fieldworkMission, GYMS, LEAGUE, npcTeam, battleLines, parseTradeSide, tradeLabel, battleChallenges, tradeOffers } = ctx;

  register({
    name: "addcoin",
    aliases: ["tambahkoin"],
    category: "owner",
    description: "Tambah koin user",
    ownerOnly: true,
    cooldownMs: 0,
    async run({ message, args }) {
      const mentioned = message.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
      const numbers = args.map((arg) => arg.replace(/\D/g, "")).filter(Boolean);
      const amount = Math.floor(Number(numbers.at(-1)) || 0);
      let target = mentioned;
      if (!target && numbers.length >= 2) {
        let number = numbers[0];
        if (number.startsWith("0")) number = `62${number.slice(1)}`;
        target = `${number}@s.whatsapp.net`;
      }
      if (!target || amount < 1) {
        return {
          text: card("ADDCOIN", [
            `Contoh: ${config.prefix}addcoin @user 1000`,
            `Contoh: ${config.prefix}addcoin 08xxxxxxxxxx 1000`,
          ]),
          noOptions: true,
        };
      }
      db.touchUser({ jid: target, number: target.split("@")[0] });
      db.addCoinsXp(target, amount, 0);
      return {
        text: card("ADDCOIN", [
          `@${target.split("@")[0]} menerima *${formatNumber(amount)} koin*`,
        ]),
        mentions: [target],
      };
    },
  });

  register({
    name: "status",
    aliases: ["server", "uptime", "runtime"],
    category: "owner",
    description: "Status bot",
    ownerOnly: true,
    cooldownMs: 0,
    async run() {
      const stats = db.stats();
      const uptime = formatDuration((Date.now() - startedAt) / 1000);
      return card(
        `Status ${config.botName}`,
        [
          "● *Aktif dan terhubung*",
          row("Uptime", uptime),
          row("Pengguna", formatNumber(stats.users)),
          row("Diblokir", formatNumber(stats.banned)),
          row("Perintah tercatat", formatNumber(stats.commands)),
        ],
        "Khusus owner",
      );
    },
  });

  register({
    name: "ban",
    aliases: ["banuser", "bu"],
    category: "owner",
    description: "Blokir pengguna",
    ownerOnly: true,
    cooldownMs: 0,
    async run({ args }) {
      const jid = targetJid(args[0]);
      if (!jid) return ownerFormatCard(config.prefix, "ban");
      db.touchUser({ jid, number: jid.split("@")[0] });
      db.setBanned(jid, true);
      return card(
        "PENGGUNA DIBLOKIR",
        [`Pengguna *${maskNumber(jid)}* tidak dapat memakai bot.`],
        `Buka dengan *${config.prefix}unban*`,
      );
    },
  });

  register({
    name: "unban",
    aliases: ["unbanuser", "ubu"],
    category: "owner",
    description: "Buka blokir",
    ownerOnly: true,
    cooldownMs: 0,
    async run({ args }) {
      const jid = targetJid(args[0]);
      if (!jid) return ownerFormatCard(config.prefix, "unban");
      db.touchUser({ jid, number: jid.split("@")[0] });
      db.setBanned(jid, false);
      return card(
        "BLOKIR DIBUKA",
        [`Pengguna *${maskNumber(jid)}* dapat memakai bot lagi.`],
        "Khusus owner",
      );
    },
  });
}

module.exports = registerOwner;
