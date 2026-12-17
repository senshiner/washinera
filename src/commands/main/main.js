"use strict";

const fs = require("node:fs");
const { levelFromXp } = require("../../lib/rpg");
const { card, section, row, formatNumber, formatDuration, xpBar } = require("../../lib/ui");
const { BOT_PHOTO_PATH } = require("../shared");

function registerMain(ctx) {
  const { config, db, startedAt, random, downloadMedia, fetchImpl, register, mentionOf, profilePhotoOf, ownedView, ownedWithStats, thumbCard, teamOf, resolveBattle, betAmount, fieldworkMission, GYMS, LEAGUE, npcTeam, battleLines, parseTradeSide, tradeLabel, battleChallenges, tradeOffers } = ctx;

  register({
    name: "ping",
    aliases: ["p"],
    category: "umum",
    description: "Cek bot aktif",
    cooldownMs: 3_000,
    async run({ message }) {
      const sentAt = Number(message?.messageTimestamp || 0) * 1000;
      const latency = sentAt > 0 ? Math.max(0, Date.now() - sentAt) : 0;
      const duration = latency < 1000
        ? `${formatNumber(latency)} milidetik`
        : `${(latency / 1000).toFixed(2).replace(".", ",")} detik`;
      return `ⓘ _Pong! ${duration}_`;
    },
  });

  register({
    name: "donate",
    aliases: ["donasi", "support"],
    category: "main",
    description: "Donasi",
    cooldownMs: 3_000,
    async run() {
      return { text: card("DONATE", [
        "› https://trakteer.id/senhshine",
        "› https://saweria.co/senshine",
      ]), noOptions: true };
    },
  });

  register({
    name: "menu",
    aliases: ["allmenu", "help"],
    category: "umum",
    description: "Lihat menu",
    cooldownMs: 5_000,
    async run({ isOwner, sender, user, socket }) {
      const fresh = db.getUser(sender.jid) || user || {};
      const xp = fresh.xp || 0;
      const level = levelFromXp(xp);
      const currentThreshold = (level - 1) ** 2 * 100;
      const nextThreshold = level ** 2 * 100;
      const levelXp = xp - currentThreshold;
      const neededXp = nextThreshold - currentThreshold;
      const totalAnimals = db.listAnimals(sender.jid)
        .reduce((sum, item) => sum + item.amount, 0);
      const uptime = formatDuration((Date.now() - startedAt) / 1000);
      const mention = mentionOf(sender);
      const lines = [
        `● *Aktif* · ${uptime}`,
        `${mention.text} 〔${isOwner ? "Owner" : "User"}〕`,
        `Lv.${formatNumber(level)} ${xpBar(levelXp, neededXp)} ${formatNumber(levelXp)}/${formatNumber(neededXp)} XP`,
        `Koin *${formatNumber(fresh.coins || 0)}* · Pokémon *${formatNumber(totalAnimals)}*`,
        row("Streak", `${formatNumber(fresh.daily_streak || 0)} hari`),
      ];
      const options = [
        { id: `${config.prefix}game`, title: "Game" },
        { id: `${config.prefix}maker`, title: "Maker" },
        ...(isOwner ? [{ id: `${config.prefix}owner`, title: "Owner" }] : []),
        { id: `${config.prefix}donate`, title: "Donate" },
      ];

      const caption = card(
        config.botName.toUpperCase(),
        lines,
        `Prefix: ${config.prefix}`,
      );
      if (config.botPhotoUrl) {
        return {
          image: { url: config.botPhotoUrl },
          caption,
          mentions: mention.mentions,
          options,
        };
      }
      try {
        return {
          image: fs.readFileSync(BOT_PHOTO_PATH),
          caption,
          mentions: mention.mentions,
          options,
        };
      } catch {
        return { text: caption, mentions: mention.mentions, options };
      }
    },
  });

  // Kategori menu adalah command asli yang bisa diketik langsung,
  // bukan argumen .menu/.rpg, supaya balasan opsi sama di semua POV.
  const categories = {
    game: ["rpg"],
    maker: ["sticker", "downloader", "play", "toimage", "tovideo", "hd"],
    owner: ["status", "ban", "unban", "addcoin"],
  };
  const label = (name) => (name === "rpg" ? "RPG" : name === "hd" ? "HD" : name[0].toUpperCase() + name.slice(1));
  for (const [key, names] of Object.entries(categories)) {
    register({
      name: key,
      category: "main",
      description: `Menu ${label(key)}`,
      ownerOnly: key === "owner",
      cooldownMs: 3_000,
      async run() {
        return {
          text: card(key.toUpperCase(), names.map((name) => `› ${label(name)}`)),
          options: names.map((name) => ({ id: `${config.prefix}${name}`, title: label(name) })),
        };
      },
    });
  }

  const rpgGroups = [
    ["adventure", "♞", "ADVENTURE", ["hunt", "fieldwork", "gym", "league"]],
    ["pokemon", "◆", "POKÉMON", ["dex", "box", "team", "battle", "evolve", "sell"]],
    ["trainerhub", "◇", "TRAINER HUB", ["profile", "daily", "mart", "gift", "trade", "leaderboard"]],
    ["gamecorner", "✦", "GAME CORNER", ["slots"]],
  ];
  for (const [name, , title, names] of rpgGroups) {
    register({
      name,
      category: "game",
      description: `RPG ${title.toLowerCase()}`,
      cooldownMs: 3_000,
      async run() {
        return {
          text: card(title, names.map((command) => `› ${label(command)}`)),
          options: names.map((command) => `${config.prefix}${command}`),
        };
      },
    });
  }

  register({
    name: "rpg",
    category: "game",
    description: "RPG Pokémon",
    cooldownMs: 3_000,
    async run() {
      return {
        text: card("POKÉMON TRAINER", [
          `§ ${section("◎", "TUTORIAL")}`,
          "› Tutorial",
          ...rpgGroups.flatMap(([, icon, title, names]) => [
            `§ ${section(icon, title)}`,
            ...names.map((name) => `› ${label(name)}`),
          ]),
        ]),
        options: [
          { id: `${config.prefix}tutorial`, title: "Tutorial" },
          ...rpgGroups.map(([name, , title]) => ({ id: `${config.prefix}${name}`, title: title[0] + title.slice(1).toLowerCase() })),
        ],
      };
    },
  });

  register({
    name: "tutorial",
    aliases: ["panduan"],
    category: "rpg",
    description: "Tutorial RPG untuk pemula",
    cooldownMs: 3_000,
    async run() {
      const p = config.prefix;
      return {
        text: card("TUTORIAL RPG", [
          `§ ${section("◎", "URUTAN AMAN")}`,
          `> 1. ${p}daily koin awal`,
          `> 2. ${p}hunt gratis 1x`,
          `> 3. ${p}team auto isi tim`,
          `> 4. ${p}fieldwork cek misi`,
          "> 5. Simpan koin buat hunt",
          "   Jangan slots/gym/league",
          "   sebelum tim kuat.",
          `§ ${section("♞", "ADVENTURE")}`,
          `> ${p}hunt tangkap Pokémon`,
          "   Gratis 1x, lalu 250",
          `> ${p}fieldwork misi mingguan`,
          "   Tangkap 3 tipe target",
          "   Klaim 500 koin + 50 XP",
          `> ${p}gym battle, biaya 100`,
          "   Menang: badge + 300",
          "   Kalah: tetap 10 XP",
          `> ${p}league Elite Four`,
          "   Syarat 8 badge",
          "   Battle 1x seminggu",
          "   Menang semua: 5.000",
          "   koin + 200 XP",
          `§ ${section("◆", "POKÉMON")}`,
          `> ${p}dex data Pokémonmu`,
          `> ${p}box lihat koleksi`,
          `> ${p}team atur 4 slot`,
          `> ${p}team auto terkuat`,
          `> ${p}team 1 pikachu`,
          "   Ganti slot 1 saja",
          `> ${p}battle @user tantang`,
          "   Bayar 10 koin/orang",
          `> ${p}evolve evolusi`,
          "   5 win atau 10 Gym",
          "   Tidak semua bisa evo",
          "   Akhir/legendaris: tidak",
          `> ${p}sell jual Pokémon`,
          "   Duplikat auto-jual",
          "   Jangan sell all awal",
          `§ ${section("◇", "TRAINER HUB")}`,
          `> ${p}profile level/badge`,
          `> ${p}daily koin tiap 20 jam`,
          `> ${p}mart beli ball luck`,
          "   Ball terpakai di hunt",
          `> ${p}gift @user 100 koin`,
          `> ${p}trade tukar Pokémon`,
          "   Cek tawaran dulu",
          `> ${p}leaderboard peringkat`,
          "   Koin + nilai koleksi",
          `§ ${section("✦", "GAME CORNER")}`,
          `> ${p}slots 100 mesin slot`,
          "   Min 10, bisa hilang",
          "   Pakai koin sisa saja.",
        ]),
        keepCommands: true,
        options: [
          { id: `${p}daily`, title: "Daily" },
          { id: `${p}hunt`, title: "Hunt" },
          { id: `${p}team auto`, title: "Team Auto" },
          { id: `${p}rpg`, title: "RPG" },
        ],
      };
    },
  });
}

module.exports = registerMain;
