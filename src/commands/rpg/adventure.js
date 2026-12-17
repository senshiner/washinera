"use strict";

const { catchPokemon, evolutionStatusLabel } = require("../../lib/pokemon");
const { card, row, formatNumber, formatDuration } = require("../../lib/ui");
const { RARITY_MARKERS } = require("../shared");

function registerAdventure(ctx) {
  const { config, db, startedAt, random, downloadMedia, fetchImpl, register, mentionOf, profilePhotoOf, ownedView, ownedWithStats, thumbCard, teamOf, resolveBattle, betAmount, fieldworkMission, GYMS, LEAGUE, npcTeam, battleLines, parseTradeSide, tradeLabel, battleChallenges, tradeOffers } = ctx;

  register({
    name: "hunt",
    aliases: ["berburu"],
    category: "rpg",
    description: "Tangkap Pokémon",
    cooldownMs: 15_000,
    async run({ sender, user }) {
      const freeHunt = db.useFreeHunt(sender.jid);
      if (!freeHunt && !db.spendCoins(sender.jid, 250)) {
        return card("POKÉMON", ["Butuh *250 koin* untuk berburu."], `*Harian [${config.prefix}daily]*`);
      }
      const balls = [
        ["ultraball", 0.08, "Ultra Ball"],
        ["greatball", 0.04, "Great Ball"],
        ["pokeball", 0.015, "Poké Ball"],
      ];
      const ball = balls.find(([item]) => db.itemAmount(sender.jid, item) > 0);
      let pokemon;
      try {
        pokemon = await catchPokemon(random, fetchImpl, ball?.[1] || 0);
      } catch {
        if (freeHunt) db.refundFreeHunt(sender.jid, user.last_free_hunt_at);
        else db.addCoinsXp(sender.jid, 250, 0);
        return card(
          "POKÉMON",
          ["PokeAPI sedang tidak bisa dihubungi."],
          `Coba lagi dengan *${config.prefix}hunt*`,
        );
      }
      if (ball) db.useItem(sender.jid, ball[0]);
      const shiny = random() < 0.01;
      if (shiny) {
        pokemon = {
          ...pokemon,
          slug: `shiny-${pokemon.slug}`,
          name: `Shiny ${pokemon.name}`,
          price: pokemon.price * 5,
          xp: pokemon.xp * 3,
        };
      }
      const duplicate = db.animalAmount(sender.jid, pokemon.slug) > 0;
      if (duplicate) {
        db.addCoinsXp(sender.jid, pokemon.price, pokemon.xp);
      } else {
        db.addAnimal(sender.jid, pokemon.slug, 1, pokemon);
        db.addCoinsXp(sender.jid, 0, pokemon.xp);
      }
      if (pokemon.types.includes(fieldworkMission().type)) db.addFieldwork(sender.jid, fieldworkMission().week);
      const mention = mentionOf(sender);
      const caption = card(
        "POKÉMON DITANGKAP",
        [
          mention.text,
          `${RARITY_MARKERS[pokemon.rarity] || "○"} *${pokemon.name}* #${String(pokemon.id).padStart(4, "0")}`,
          row("Tipe", pokemon.types.join(" / ") || "-"),
          row("Kelangkaan", pokemon.rarity),
          `HP ${pokemon.stats.hp} · ATK ${pokemon.stats.attack} · DEF ${pokemon.stats.defense}`,
          `SpA ${pokemon.stats["special-attack"]} · SpD ${pokemon.stats["special-defense"]} · SPD ${pokemon.stats.speed}`,
          row("BST", `${formatNumber(pokemon.baseStatTotal)}${evolutionStatusLabel(pokemon.slug) ? ` • ${evolutionStatusLabel(pokemon.slug)}` : ""}`),
          `XP *+${formatNumber(pokemon.xp)}* · Nilai *${formatNumber(pokemon.price)} koin*`,
          ...(ball ? [`Memakai *${ball[2]}*`] : []),
          ...(duplicate ? [`Duplikat otomatis dijual · *+${formatNumber(pokemon.price)} koin*`] : []),
          "§ AKSI",
          `› ${config.prefix}box`,
          `› ${config.prefix}sell ${pokemon.slug}`,
        ],
      );
      if (pokemon.image) {
        return {
          image: { url: pokemon.image },
          caption,
          mentions: mention.mentions,
        };
      }
      return { text: caption, mentions: mention.mentions };
    },
  });

  register({
    name: "fieldwork",
    aliases: ["misi"],
    category: "rpg",
    description: "Misi mingguan Professor",
    cooldownMs: 3_000,
    async run({ sender, args }) {
      const mission = fieldworkMission();
      if (String(args[0] || "").toLowerCase() === "claim") {
        if (!db.claimFieldwork(sender.jid, mission.week, mission.target, mission.coins, mission.xp)) {
          return card("FIELDWORK", ["Misi belum selesai atau hadiah sudah diambil."]);
        }
        return card("FIELDWORK", [`Hadiah diterima: *${formatNumber(mission.coins)} koin* · *+${mission.xp} XP*`]);
      }
      const state = db.fieldwork(sender.jid, mission.week);
      return {
        text: card("FIELDWORK", [
          `Tangkap *${mission.target} Pokémon*`,
          `tipe ${mission.type} minggu ini.`,
          row("Progres", `${formatNumber(Math.min(state.progress, mission.target))}/${mission.target}`),
          row("Hadiah", `${formatNumber(mission.coins)} koin · +${mission.xp} XP`),
          ...(state.claimed ? ["Status: *SELESAI*"] : []),
        ]),
        options: state.progress >= mission.target && !state.claimed ? [`${config.prefix}fieldwork claim`] : [`${config.prefix}hunt`],
      };
    },
  });

  register({
    name: "gym",
    category: "rpg",
    description: "Tantangan Gym",
    cooldownMs: 10_000,
    async run({ sender, user, args }) {
      const badges = user.badges || 0;
      const index = Math.min(GYMS.length - 1, Math.max(0, (Number(args[0]) || badges + 1) - 1));
      const [name, type, ids] = GYMS[index];
      if (String(args[0] || "").toLowerCase() !== "battle" && !/^\d+$/.test(String(args[0] || ""))) {
        return {
          text: card("GYM", [
            row("Badge", `${formatNumber(badges)}/8`),
            `Berikutnya: *${name} Gym*`,
            `Tipe ${type}`,
            "Biaya battle *100 koin*",
            "Bisa diulang",
          ]),
          options: [`${config.prefix}gym battle`],
        };
      }
      const team = teamOf(sender.jid).map((entry) => entry.pokemon);
      if (!team.length) return { text: card("GYM", ["Slot Pokémon masih kosong."]), options: [`${config.prefix}team auto`] };
      if (!db.spendCoins(sender.jid, 100)) return card("GYM", ["Butuh *100 koin* untuk battle Gym."]);
      let opponents;
      try { opponents = await npcTeam(ids); } catch { db.addCoinsXp(sender.jid, 100, 0); return card("GYM", ["PokeAPI sedang tidak bisa dihubungi."]); }
      const result = resolveBattle(team, opponents);
      db.addGymRuns(sender.jid, team.map((pokemon) => pokemon.species));
      const win = result.winner === 0;
      if (win) {
        db.addWins(sender.jid, team.map((pokemon) => pokemon.species));
        db.setBadges(sender.jid, index + 1);
        db.addCoinsXp(sender.jid, 300, 40);
      } else db.addCoinsXp(sender.jid, 0, 10);
      return thumbCard(card(`${name.toUpperCase()} GYM`, [
        ...battleLines(result),
        win ? `*Menang* · Badge ${index + 1}/8 · +300 koin · +40 XP` : "*Kalah* · +10 XP",
      ]), opponents[opponents.length - 1]?.image, [], [`${config.prefix}gym`, `${config.prefix}league`]);
    },
  });

  register({
    name: "league",
    aliases: ["liga"],
    category: "rpg",
    description: "Pokémon League",
    cooldownMs: 10_000,
    async run({ sender, user, args }) {
      if ((user.badges || 0) < 8) return { text: card("POKÉMON LEAGUE", ["Butuh *8 Badge*.", `Badge kamu ${formatNumber(user.badges || 0)}/8.`]), options: [`${config.prefix}gym`] };
      const readyAt = (user.last_league_at || 0) + 7 * 86_400_000;
      const waitMs = readyAt - Date.now();
      if (String(args[0] || "").toLowerCase() !== "battle") {
        return {
          text: card("POKÉMON LEAGUE", [
            "Elite Four lalu Champion.",
            "Kalah di ronde mana pun, ulang dari ronde 1.",
            "Hadiah hanya jika menang semua.",
            "Battle *1x seminggu*.",
            ...(waitMs > 0 ? [`Bisa battle lagi dalam *${formatDuration(waitMs / 1000)}*.`] : []),
          ]),
          options: waitMs > 0 ? [`${config.prefix}profile`] : [`${config.prefix}league battle`],
        };
      }
      const team = teamOf(sender.jid).map((entry) => entry.pokemon);
      if (!team.length) return { text: card("POKÉMON LEAGUE", ["Slot Pokémon masih kosong."]), options: [`${config.prefix}team auto`] };
      if (!db.claimLeague(sender.jid)) {
        const freshWaitMs = (db.getUser(sender.jid)?.last_league_at || 0) + 7 * 86_400_000 - Date.now();
        return {
          text: card("POKÉMON LEAGUE", [
            "League battle hanya *1x seminggu*.",
            `Bisa battle lagi dalam *${formatDuration(Math.max(0, freshWaitMs) / 1000)}*.`,
          ]),
          options: [`${config.prefix}profile`],
        };
      }
      const lines = [];
      for (let round = 0; round < LEAGUE.length; round += 1) {
        const [name, ids] = LEAGUE[round];
        let opponents;
        try { opponents = await npcTeam(ids); } catch {
          db.refundLeague(sender.jid, user.last_league_at || 0);
          return card("POKÉMON LEAGUE", ["PokeAPI sedang tidak bisa dihubungi."]);
        }
        const result = resolveBattle(team, opponents);
        lines.push(`Ronde ${round + 1} · ${name}: *${result.winner === 0 ? "Menang" : "Kalah"}*`);
        if (result.winner !== 0) {
          db.addCoinsXp(sender.jid, 0, 15);
          return { text: card("POKÉMON LEAGUE", [...lines, "Ulang dari ronde 1.", "+15 XP", "Battle lagi minggu depan."]), options: [`${config.prefix}profile`] };
        }
      }
      db.addWins(sender.jid, team.map((pokemon) => pokemon.species));
      db.setChampion(sender.jid);
      db.addCoinsXp(sender.jid, 5000, 200);
      return { text: card("POKÉMON LEAGUE", [...lines, "*CHAMPION* · +5.000 koin · +200 XP", "Battle lagi minggu depan."]), options: [`${config.prefix}profile`] };
    },
  });
}

module.exports = registerAdventure;
