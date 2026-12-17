"use strict";

const path = require("node:path");
const { getPokemon } = require("../lib/pokemon");
const { cachedProfilePhoto } = require("../lib/profile_photos");
const { card, formatNumber } = require("../lib/ui");
const { logApiFailure } = require("../lib/api_log");


const RARITY_MARKERS = {
  Umum: "○",
  "Tidak umum": "◐",
  Langka: "◆",
  Epik: "✦",
  Legendaris: "★",
};

const BOT_PHOTO_PATH = path.join(__dirname, "..", "..", "assets", "washinera.jpg");
const BLANK_PP_PATH = path.join(__dirname, "..", "..", "assets", "whatsapp-blank-pp.jpg");


const SHOP = {
  pokeball: { name: "Poké Ball", price: 100, luck: "+1,5% luck hunt" },
  greatball: { name: "Great Ball", price: 300, luck: "+4% luck hunt" },
  ultraball: { name: "Ultra Ball", price: 800, luck: "+8% luck hunt" },
};

function createHelpers({ db, random, fetchImpl }) {
  function mentionOf(sender) {
    const id = sender.number || String(sender.jid || "").split("@")[0].split(":")[0];
    const jid = sender.number ? `${sender.number}@s.whatsapp.net` : sender.jid;
    return { text: `@${id}`, mentions: jid ? [jid] : [] };
  }

  async function profilePhotoOf(socket, sender, mention) {
    const cached = cachedProfilePhoto(sender, mention);
    if (cached) return cached;
    if (!socket?.profilePictureUrl) return "";
    const candidates = [...new Set([mention.mentions[0], sender.jid].filter(Boolean))];
    for (const jid of candidates) {
      try {
        await socket.presenceSubscribe?.(jid);
      } catch {}
      for (const type of ["preview", "image"]) {
        try {
          const url = await Promise.race([
            socket.profilePictureUrl(jid, type, 8_000),
            new Promise((resolve) => setTimeout(() => resolve(""), 8_000)),
          ]);
          if (url) return url;
        } catch (error) {
          logApiFailure({
            provider: "whatsapp-pp",
            platform: "WhatsApp",
            host: "whatsapp.net",
            error: new Error(`PP ${type}: ${error?.message || error}`),
          });
        }
      }
    }
    return "";
  }

  function ownedView(item) {
    return {
      species: item.species,
      amount: item.amount,
      name: item.name || item.species,
      rarity: item.rarity || "Umum",
      price: item.price || 0,
      image: item.image_url || "",
      types: item.types || "",
      bst: item.bst || 0,
      wins: item.wins || 0,
      gymRuns: item.gym_runs || 0,
      pokeId: item.poke_id || 0,
      stats: (() => { try { return JSON.parse(item.stats_json || "{}"); } catch { return {}; } })(),
    };
  }

  async function ownedWithStats(jid) {
    const owned = db.listAnimals(jid).map(ownedView);
    for (const item of owned) {
      if (!item.stats?.hp && !item.species.startsWith("shiny-")) {
        try {
          const fresh = await getPokemon(item.species, fetchImpl);
          item.stats = fresh.stats;
          item.bst = fresh.baseStatTotal;
          db.addAnimal(jid, item.species, 0, fresh);
        } catch {}
      }
    }
    return owned;
  }

  function thumbCard(caption, image, mentions = [], options = []) {
    if (!image) return { text: caption, mentions, options };
    return {
      image: typeof image === "string" ? { url: image } : image,
      caption,
      mentions,
      options,
    };
  }

  function teamOf(jid) {
    const owned = new Map(db.listAnimals(jid).map((item) => [item.species, ownedView(item)]));
    return db.getTeam(jid)
      .map((row) => ({ slot: row.slot, pokemon: owned.get(row.species) }))
      .filter((entry) => entry.pokemon);
  }

  function fighter(pokemon) {
    const stats = pokemon.stats || {};
    return {
      name: pokemon.name,
      hp: (stats.hp || 50) * 2,
      attack: Math.max(stats.attack || 50, stats["special-attack"] || 50),
      defense: Math.max(stats.defense || 50, stats["special-defense"] || 50),
      speed: stats.speed || 50,
    };
  }

  function resolveBattle(challengerTeam, opponentTeam) {
    const sides = [challengerTeam.map(fighter), opponentTeam.map(fighter)];
    const log = [];
    let turn = sides[0][0].speed >= sides[1][0].speed ? 0 : 1;
    for (let round = 0; round < 30 && sides[0].length && sides[1].length; round += 1) {
      const attacker = sides[turn][0];
      const defender = sides[1 - turn][0];
      const damage = Math.max(5, Math.round(attacker.attack * (0.8 + random() * 0.4) - defender.defense * 0.35));
      defender.hp -= damage;
      log.push(`${attacker.name} atk ${defender.name} *-${damage} HP*`);
      if (defender.hp <= 0) {
        log.push(`*${defender.name} pingsan*`);
        sides[1 - turn].shift();
      }
      turn = 1 - turn;
    }
    return { winner: sides[0].length ? 0 : 1, log: log.slice(-8) };
  }

  function betAmount(args, user) {
    const raw = String(args.find((arg) => /^\d+$|all/i.test(arg)) || "");
    if (/all/i.test(raw)) return user.coins || 0;
    return Math.floor(Number(raw) || 0);
  }

  const FIELDWORK_TYPES = ["Grass", "Fire", "Water", "Electric", "Psychic", "Dragon", "Dark", "Fairy"];
  function fieldworkMission(now = new Date()) {
    const weekStart = new Date(now);
    weekStart.setHours(0, 0, 0, 0);
    weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
    const week = weekStart.toISOString().slice(0, 10);
    const index = Math.floor(weekStart.getTime() / (7 * 86_400_000)) % FIELDWORK_TYPES.length;
    return { week, type: FIELDWORK_TYPES[index], target: 3, coins: 500, xp: 50 };
  }

  const GYMS = [
    ["Boulder", "Rock", [74, 95]], ["Cascade", "Water", [120, 121]],
    ["Thunder", "Electric", [25, 26]], ["Rainbow", "Grass", [71, 45]],
    ["Soul", "Poison", [109, 89]], ["Marsh", "Psychic", [64, 65]],
    ["Volcano", "Fire", [58, 59]], ["Earth", "Ground", [51, 34]],
  ];
  const LEAGUE = [
    ["Elite Lorelei", [87, 91, 131]], ["Elite Bruno", [95, 107, 68]],
    ["Elite Agatha", [42, 93, 94]], ["Elite Lance", [130, 142, 149]],
    ["Champion", [18, 65, 112, 6]],
  ];
  async function npcTeam(ids) {
    return Promise.all(ids.map((id) => getPokemon(id, fetchImpl)));
  }
  function battleLines(result) {
    return result.log;
  }

  function parseTradeSide(raw) {
    const value = String(raw || "").toLowerCase();
    const coins = value.match(/^(\d+)koin$/);
    if (coins) return { coins: Number(coins[1]) };
    return value ? { species: value } : null;
  }
  function tradeLabel(side) {
    return side.coins ? `${formatNumber(side.coins)} koin` : side.species;
  }

  return {
    mentionOf, profilePhotoOf, ownedView, ownedWithStats, thumbCard, teamOf,
    resolveBattle, betAmount, fieldworkMission, GYMS, LEAGUE, npcTeam,
    battleLines, parseTradeSide, tradeLabel,
    battleChallenges: new Map(), tradeOffers: new Map(),
  };
}

function ownerFormatCard(prefix, name) {
  return {
    text: card(
      "FORMAT PERINTAH",
      [`Contoh: ${prefix}${name} 628xxxxxxxxxx`],
      "Gunakan nomor lengkap dengan kode negara",
    ),
    noOptions: true,
  };
}

function targetJid(value = "") {
  const number = String(value).replace(/\D/g, "");
  return number ? `${number}@s.whatsapp.net` : "";
}

function maskNumber(jid) {
  const number = jid.split("@")[0];
  return `••••${number.slice(-4)}`;
}

module.exports = {
  RARITY_MARKERS, BOT_PHOTO_PATH, BLANK_PP_PATH, SHOP,
  createHelpers, ownerFormatCard, targetJid, maskNumber,
};
