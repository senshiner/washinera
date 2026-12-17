"use strict";

const fs = require("node:fs");
const { levelFromXp } = require("../../lib/rpg");
const { card, row, formatNumber, xpBar } = require("../../lib/ui");
const { BLANK_PP_PATH, SHOP } = require("../shared");

function registerTrainer(ctx) {
  const { config, db, startedAt, random, downloadMedia, fetchImpl, register, mentionOf, profilePhotoOf, ownedView, ownedWithStats, thumbCard, teamOf, resolveBattle, betAmount, fieldworkMission, GYMS, LEAGUE, npcTeam, battleLines, parseTradeSide, tradeLabel, battleChallenges, tradeOffers } = ctx;

  register({
    name: "daily",
    aliases: ["claim", "bonus", "klaim"],
    category: "rpg",
    description: "Hadiah harian",
    cooldownMs: 5_000,
    async run({ sender, user }) {
      const now = Date.now();
      const elapsed = now - (user.last_daily_at || 0);
      if (elapsed < 20 * 60 * 60 * 1000) {
        const hours = Math.ceil((20 * 60 * 60 * 1000 - elapsed) / 3_600_000);
        return card(
          "HADIAH HARIAN",
          [
            "Hadiah hari ini sudah diambil.",
            row("Coba lagi", `sekitar ${formatNumber(hours)} jam`),
            row("Streak", `${formatNumber(user.daily_streak || 0)} hari`),
          ],
          `Sambil menunggu, coba *${config.prefix}hunt*`,
        );
      }

      const streak = elapsed < 48 * 60 * 60 * 1000 ? (user.daily_streak || 0) + 1 : 1;
      const coins = 100 + Math.min(streak, 10) * 10;
      db.claimDaily(sender.jid, coins, 20, streak, now);
      return card(
        "HADIAH HARIAN",
        [
          row("Koin", `+${formatNumber(coins)}`),
          row("XP", "+20"),
          row("Streak", `${formatNumber(streak)} hari`),
          "Kembali besok untuk menjaga streak",
        ],
      );
    },
  });

  register({
    name: "profile",
    aliases: ["me", "prof", "profil"],
    category: "rpg",
    description: "Profil RPG",
    cooldownMs: 5_000,
    async run({ sender, user, isOwner, socket }) {
      const fresh = db.getUser(sender.jid) || user;
      const xp = fresh.xp || 0;
      const level = levelFromXp(xp);
      const currentThreshold = (level - 1) ** 2 * 100;
      const nextThreshold = level ** 2 * 100;
      const levelXp = xp - currentThreshold;
      const neededXp = nextThreshold - currentThreshold;
      const totalAnimals = db.listAnimals(sender.jid)
        .reduce((sum, item) => sum + item.amount, 0);

      const mention = mentionOf(sender);
      const caption = card(
        "PROFIL",
        [
          `${mention.text} 〔${isOwner ? "Owner" : "User"}〕`,
          `Lv.${formatNumber(level)} ${xpBar(levelXp, neededXp)} ${formatNumber(levelXp)}/${formatNumber(neededXp)} XP`,
          row("Total XP", formatNumber(xp)),
          `Koin *${formatNumber(fresh.coins || 0)}* · Pokémon *${formatNumber(totalAnimals)}*`,
          row("Streak", `${formatNumber(fresh.daily_streak || 0)} hari`),
          row("Badge", `${formatNumber(fresh.badges || 0)}/8`),
          ...(fresh.champion ? ["Gelar: *Champion*"] : []),
        ],
        `*Berburu [${config.prefix}hunt]*`,
      );
      const profilePhoto = await profilePhotoOf(socket, sender, mention);
      if (profilePhoto) {
        return {
          image: { url: profilePhoto },
          caption,
          mentions: mention.mentions,
        };
      }
      try {
        return {
          image: fs.readFileSync(BLANK_PP_PATH),
          caption,
          mentions: mention.mentions,
        };
      } catch {
        return { text: caption, mentions: mention.mentions };
      }
    },
  });

  register({
    name: "leaderboard",
    aliases: ["lb", "peringkat", "rank"],
    category: "rpg",
    description: "Peringkat koin",
    cooldownMs: 10_000,
    async run({ sender }) {
      const rows = db.leaderboard(10, config.ownerNumbers);
      if (!rows.length) {
        return card(
          "PERINGKAT KOIN",
          ["Belum ada data peringkat."],
          `Jadi yang pertama lewat *${config.prefix}daily*`,
        );
      }

      const medals = ["①", "②", "③"];
      const lines = rows.map((item, index) => {
        const rank = medals[index] || `${index + 1}.`;
        const name = String(item.name || item.number || "Pengguna").slice(0, 20);
        return `${rank} *${name}* · ${formatNumber(item.coins)} koin`;
      });
      const mine = db.rankOf(sender.jid, config.ownerNumbers);
      if (mine && mine.rank > 10) {
        lines.push("§ PERINGKATMU");
        lines.push(
          `${mine.rank}. *${String(mine.name || mine.number || "Pengguna").slice(0, 20)}* · ${formatNumber(mine.coins)} koin`,
        );
      }
      return card("PERINGKAT KOIN", lines);
    },
  });

  register({
    name: "mart",
    aliases: ["shop", "toko"],
    category: "rpg",
    description: "Toko Pokémon",
    cooldownMs: 3_000,
    async run({ sender }) {
      return thumbCard(card("POKÉ MART",
        Object.entries(SHOP).flatMap(([item, data]) => [
          `› *${data.name}* · ${formatNumber(data.price)} koin`,
          `  ${data.luck} · punya ${formatNumber(db.itemAmount(sender.jid, item))}`,
        ]),
      ), "https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/items/poke-ball.png", [],
      Object.keys(SHOP).map((item) => `${config.prefix}buy ${item} 1`));
    },
  });

  register({
    name: "buy",
    aliases: ["beli"],
    category: "rpg",
    description: "Beli item",
    cooldownMs: 3_000,
    async run({ sender, args }) {
      const item = String(args[0] || "").toLowerCase();
      const amount = Math.max(1, Math.min(99, Number(args[1]) || 1));
      const data = SHOP[item];
      if (!data) {
        return {
          text: card("POKÉ MART", ["Pilih item yang ingin dibeli."]),
          options: Object.keys(SHOP).map((name) => `${config.prefix}buy ${name} 1`),
        };
      }
      const total = data.price * amount;
      if (!db.spendCoins(sender.jid, total)) {
        return card("POKÉ MART", [`Koin kurang. Butuh *${formatNumber(total)} koin*.`]);
      }
      db.addItem(sender.jid, item, amount);
      return card("POKÉ MART", [
        `*${data.name}* ×${formatNumber(amount)}`,
        `-${formatNumber(total)} koin`,
      ]);
    },
  });

  register({
    name: "gift",
    aliases: ["kirimkoin"],
    category: "rpg",
    description: "Kirim koin",
    cooldownMs: 5_000,
    async run({ sender, message, args }) {
      const mentioned = message.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
      const amount = Math.floor(Number(args.find((arg) => /^\d+$/.test(arg))) || 0);
      if (!mentioned || amount < 1) {
        return { text: card("GIFT", ["Kirim koin ke pemain lain.", `Contoh: ${config.prefix}gift @user 100`]), noOptions: true };
      }
      if (mentioned === sender.jid) return card("GIFT", ["Tidak bisa kirim ke diri sendiri."]);
      db.touchUser({ jid: mentioned, number: mentioned.split("@")[0] });
      if (!db.transferCoins(sender.jid, mentioned, amount)) {
        return card("GIFT", ["Koin kurang."]);
      }
      return {
        text: card("GIFT", [`@${mentioned.split("@")[0]} menerima *${formatNumber(amount)} koin*`]),
        mentions: [mentioned],
      };
    },
  });

  register({
    name: "trade",
    aliases: ["tukar"],
    category: "rpg",
    description: "Tukar Pokémon/koin",
    cooldownMs: 5_000,
    async run({ sender, message, args }) {
      const action = String(args[0] || "").toLowerCase();
      if (action === "accept" || action === "cancel") {
        const offer = tradeOffers.get(sender.jid);
        if (!offer || Date.now() - offer.at > 300_000) return card("TRADE", ["Tidak ada penawaran trade."]);
        tradeOffers.delete(sender.jid);
        if (action === "cancel") return { text: card("TRADE", ["Penawaran ditolak."]), mentions: [offer.from] };
        if (!db.tradeExchange(offer.from, sender.jid, offer.offer, offer.request)) {
          return { text: card("TRADE", ["Trade gagal, Pokémon/koin tidak cukup."]), mentions: [offer.from] };
        }
        return { text: card("TRADE", ["TRADE SUCCESS!", `${tradeLabel(offer.offer)} ditukar ${tradeLabel(offer.request)}`]), mentions: [offer.from] };
      }
      const mentioned = message.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
      const parts = args.filter((arg) => !arg.startsWith("@"));
      const offer = parseTradeSide(parts[0]);
      const request = parseTradeSide(parts[1]);
      if (!mentioned || !offer || !request || mentioned === sender.jid) {
        return { text: card("TRADE", [
          "› Pokémon ke Pokémon",
          `${config.prefix}trade @user pikachu eevee`,
          "› Koin ke Koin",
          `${config.prefix}trade @user 500koin 300koin`,
          "› Pokémon ke Koin",
          `${config.prefix}trade @user pikachu 500koin`,
          "› Koin ke Pokémon",
          `${config.prefix}trade @user 500koin eevee`,
        ]), noOptions: true };
      }
      db.touchUser({ jid: mentioned, number: mentioned.split("@")[0] });
      tradeOffers.set(mentioned, { from: sender.jid, offer, request, at: Date.now() });
      return {
        text: card("TRADE", [
          `@${sender.jid.split("@")[0]} menawarkan:`,
          `${tradeLabel(offer)} ke ${tradeLabel(request)}`,
          "› Accept",
          "› Decline",
        ]),
        mentions: [mentioned, sender.jid],
        options: [
          { id: `${config.prefix}trade accept`, title: "Accept" },
          { id: `${config.prefix}trade cancel`, title: "Decline" },
        ],
      };
    },
  });
}

module.exports = registerTrainer;
