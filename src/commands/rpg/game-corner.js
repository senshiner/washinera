"use strict";

const { card, formatNumber } = require("../../lib/ui");

function registerGameCorner(ctx) {
  const { config, db, startedAt, random, downloadMedia, fetchImpl, register, mentionOf, profilePhotoOf, ownedView, ownedWithStats, thumbCard, teamOf, resolveBattle, betAmount, fieldworkMission, GYMS, LEAGUE, npcTeam, battleLines, parseTradeSide, tradeLabel, battleChallenges, tradeOffers } = ctx;

  register({
    name: "slots",
    aliases: [],
    category: "rpg",
    description: "Mesin slot",
    cooldownMs: 5_000,
    async run({ sender, user, args }) {
      const bet = betAmount(args, user);
      if (bet < 10) return { text: card("SLOTS", ["Taruh minimal *10 koin*.", `Contoh: ${config.prefix}slots 100`]), noOptions: true };
      if (!db.spendCoins(sender.jid, bet)) return card("SLOTS", ["Koin kurang."]);
      const symbols = ["🍒", "🍋", "⭐", "💎", "7️⃣"];
      const roll = [0, 1, 2].map(() => symbols[Math.floor(random() * symbols.length)]);
      const same = roll.filter((symbol) => symbol === roll[0]).length;
      const multiplier = same === 3 ? (roll[0] === "7️⃣" ? 20 : 8) : same === 2 ? 2 : 0;
      if (multiplier) db.addCoinsXp(sender.jid, bet * multiplier, 0);
      return card("SLOTS", [
        roll.join(" "),
        multiplier
          ? `*Menang* · +${formatNumber(bet * (multiplier - 1))} koin`
          : `*Kalah* · -${formatNumber(bet)} koin`,
      ]);
    },
  });
}

module.exports = registerGameCorner;
