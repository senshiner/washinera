"use strict";

const { getPokemon, getEvolution, evolutionNextOf, evolutionStatusLabel, titleName } = require("../../lib/pokemon");
const { card, row, formatNumber } = require("../../lib/ui");
const { RARITY_MARKERS } = require("../shared");

function bstWithEvo(species, bst) {
  const label = evolutionStatusLabel(species);
  return `${formatNumber(bst || 0)}${label ? ` • ${label}` : ""}`;
}

// Opsi dinamis dari koleksi dibatasi 10 terkuat supaya daftar Opsi
// tidak memanjang; sisanya tetap bisa diketik manual.
const MAX_DYNAMIC_OPTIONS = 10;

function strongestOptions(items) {
  return [...items]
    .sort((a, b) => (b.bst || 0) - (a.bst || 0) || a.species.localeCompare(b.species))
    .slice(0, MAX_DYNAMIC_OPTIONS);
}

function manualOptionNote(items, example) {
  return items.length > MAX_DYNAMIC_OPTIONS
    ? ["Opsi: 10 terkuat.", `Lainnya ketik ${example}`]
    : [];
}

function registerPokemon(ctx) {
  const { config, db, startedAt, random, downloadMedia, fetchImpl, register, mentionOf, profilePhotoOf, ownedView, ownedWithStats, thumbCard, teamOf, resolveBattle, betAmount, fieldworkMission, GYMS, LEAGUE, npcTeam, battleLines, parseTradeSide, tradeLabel, battleChallenges, tradeOffers } = ctx;

  register({
    name: "box",
    aliases: ["koleksi"],
    category: "rpg",
    description: "Koleksi Pokémon",
    cooldownMs: 5_000,
    async run({ sender }) {
      const owned = await ownedWithStats(sender.jid);
      if (!owned.length) {
        return card(
          "KOLEKSI POKÉMON",
          ["Koleksimu masih kosong."],
          `Mulai dengan *${config.prefix}hunt*`,
        );
      }
      const total = owned.reduce((sum, item) => sum + item.amount, 0);
      const totalValue = owned.reduce(
        (sum, item) => sum + item.amount * item.price,
        0,
      );
      const sorted = [...owned].sort((a, b) => (b.bst || 0) - (a.bst || 0));
      const carouselItems = sorted.filter((item) => item.image).slice(0, 3);
      const hasCarousel = owned.filter((item) => item.image).length >= 2;
      const rest = hasCarousel
        ? owned.filter((item) => !carouselItems.includes(item))
        : owned;
      const lines = rest.map((item) => {
        const marker = RARITY_MARKERS[item.rarity] || "○";
        const value = item.amount * item.price;
        return `${marker} *${item.name}* · ${formatNumber(value)} koin`;
      });
      const strongest = [...owned].sort((a, b) => (b.bst || 0) - (a.bst || 0))[0];
      const withImage = owned.filter((item) => item.image);
      if (withImage.length >= 2) {
        return {
          title: "KOLEKSI POKÉMON",
          text: "",
          afterText: card("KOLEKSI POKÉMON", [
            row("Total", `${formatNumber(total)} Pokémon`),
            row("Nilai koleksi", `${formatNumber(totalValue)} koin`),
            ...(lines.length ? ["§ LAINNYA", ...lines] : []),
          ], `*Jual [${config.prefix}sell]*`),
          footer: "",
          image: strongest?.image ? { url: strongest.image } : null,
          options: [`${config.prefix}sell`, `${config.prefix}team`],
          carousel: carouselItems.map((item) => ({
            title: item.name,
            image: item.image,
            body: item.stats?.hp
              ? `HP ${item.stats.hp} · ATK ${item.stats.attack} · DEF ${item.stats.defense}\nSpA ${item.stats["special-attack"]} · SpD ${item.stats["special-defense"]} · SPD ${item.stats.speed}\nBST ${bstWithEvo(item.species, item.bst)}`
              : item.rarity,
            footer: `${item.rarity} · ${formatNumber(item.amount * item.price)} koin`,
          })),
        };
      }
      return thumbCard(card(
        "KOLEKSI POKÉMON",
        [
          row("Total", `${formatNumber(total)} Pokémon`),
          row("Nilai koleksi", `${formatNumber(totalValue)} koin`),
          ...lines,
        ],
        `*Jual [${config.prefix}sell]*`,
      ), strongest?.image, [], [`${config.prefix}sell`, `${config.prefix}team`]);
    },
  });

  register({
    name: "sell",
    aliases: ["jual"],
    category: "rpg",
    description: "Jual Pokémon",
    cooldownMs: 5_000,
    async run({ sender, args }) {
      const query = String(args[0] || "").toLowerCase();
      const ownedItems = db.listAnimals(sender.jid).map(ownedView);
      if (query === "all") {
        if (!ownedItems.length) {
          return card(
            "JUAL POKÉMON",
            ["Koleksimu masih kosong."],
            `Mulai dengan *${config.prefix}hunt*`,
          );
        }
        let total = 0;
        let count = 0;
        for (const owned of ownedItems) {
          total += owned.amount * owned.price;
          count += owned.amount;
          db.sellAnimal(sender.jid, owned.species, owned.amount, owned.price);
        }
        return card(
          "PENJUALAN BERHASIL",
          [
            `Semua Pokémon terjual: *${formatNumber(count)}*`,
            row("Total diterima", `${formatNumber(total)} koin`),
            row("Saldo koin", formatNumber(db.getUser(sender.jid)?.coins || 0)),
          ],
          `Lihat saldo dengan *${config.prefix}profile*`,
        );
      }
      const item = ownedItems.find(
        (candidate) =>
          candidate.species === query ||
          candidate.name.toLowerCase().replace(/\s+/g, "-") === query,
      );
      if (!item) {
        return {
          text: card("JUAL POKÉMON", [
            "Pilih Pokémon yang ingin dijual.",
            ...manualOptionNote(ownedItems, `${config.prefix}sell <nama>`),
          ]),
          options: [...strongestOptions(ownedItems).map((owned) => `${config.prefix}sell ${owned.species}`), `${config.prefix}sell all`],
          keepCommands: true,
        };
      }
      const amount = item.amount;
      if (!Number.isInteger(amount) || amount < 1 || amount > item.amount) {
        return card(
          "JUAL POKÉMON",
          [
            `Kamu punya *${item.name}* ×${formatNumber(item.amount)}.`,
            "Jumlah yang ingin dijual tidak tersedia.",
          ],
          `Coba *${config.prefix}sell ${item.species}*`,
        );
      }
      const total = amount * item.price;
      db.sellAnimal(sender.jid, item.species, amount, item.price);
      return thumbCard(card(
        "PENJUALAN BERHASIL",
        [
          `${RARITY_MARKERS[item.rarity] || "○"} *${item.name}*`,
          row("BST", bstWithEvo(item.species, item.bst)),
          row("Total diterima", `${formatNumber(total)} koin`),
          row("Saldo koin", formatNumber(db.getUser(sender.jid)?.coins || 0)),
        ],
      ), item.image, [], [`${config.prefix}box`, `${config.prefix}hunt`]);
    },
  });

  register({
    name: "team",
    aliases: ["tim"],
    category: "rpg",
    description: "Tim Pokémon",
    cooldownMs: 3_000,
    async run({ sender, args }) {
      const joined = args.join("").toLowerCase().replace(/^set/, "");
      if (joined === "auto") {
        const strongest = db.listAnimals(sender.jid).map(ownedView)
          .sort((a, b) => (b.bst || 0) - (a.bst || 0))
          .slice(0, 4);
        [1, 2, 3, 4].forEach((slot) => db.clearTeam(sender.jid, slot));
        strongest.forEach((pokemon, index) => db.setTeam(sender.jid, index + 1, pokemon.species));
      } else if (joined.startsWith("clear")) {
        const slot = Number(joined.replace("clear", ""));
        if ([1, 2, 3, 4].includes(slot)) db.clearTeam(sender.jid, slot);
      } else if (joined) {
        // .team 1 pikachu mengganti slot 1 persis; .team pikachu lama
        // tetap mengisi slot kosong atau mengganti yang terlemah.
        const slotMatch = joined.match(/^(\d+)(.*)$/);
        const slotArg = slotMatch ? Number(slotMatch[1]) : null;
        const species = slotMatch ? slotMatch[2] : joined;
        if (slotArg !== null && ![1, 2, 3, 4].includes(slotArg)) {
          return card("TIM POKÉMON", [
            "Slot hanya 1 sampai 4.",
            `> Ganti slot • ${config.prefix}team 1 pikachu`,
          ]);
        }
        if (slotArg !== null && !species) {
          return card("TIM POKÉMON", [
            `Sebut Pokémon untuk slot ${slotArg}.`,
            `> Ganti slot • ${config.prefix}team ${slotArg} pikachu`,
          ]);
        }
        const occupied = new Set(teamOf(sender.jid).map((entry) => entry.slot));
        const slot = slotArg
          || [1, 2, 3, 4].find((candidate) => !occupied.has(candidate));
        const weakest = !slot
          ? teamOf(sender.jid).sort((a, b) => (a.pokemon.bst || 0) - (b.pokemon.bst || 0))[0]
          : null;
        const targetSlot = slot || weakest?.slot;
        if (!targetSlot) {
          return card("TIM POKÉMON", ["Semua slot sudah penuh."]);
        }
        if (!db.animalAmount(sender.jid, species)) {
          return card("TIM POKÉMON", ["Tidak ada di koleksimu."]);
        }
        const duplicate = teamOf(sender.jid).find(
          (entry) => entry.slot !== targetSlot && entry.pokemon.species === species,
        );
        if (duplicate) {
          return card("TIM POKÉMON", [`Sudah ada di slot ${duplicate.slot}.`]);
        }
        db.setTeam(sender.jid, targetSlot, species);
      }
      const team = new Map(teamOf(sender.jid).map((entry) => [entry.slot, entry.pokemon]));
      const filled = [1, 2, 3, 4].filter((slot) => team.get(slot)?.image);
      const inTeam = new Set([...team.values()].filter(Boolean).map((pokemon) => pokemon.species));
      const cadangan = db.listAnimals(sender.jid).map(ownedView)
        .filter((pokemon) => !inTeam.has(pokemon.species));
      const teamOptions = [...strongestOptions(cadangan).map((pokemon) => `${config.prefix}team ${pokemon.species}`), `${config.prefix}team auto`];
      const teamNote = manualOptionNote(cadangan, `${config.prefix}team <nama>`);
      const cadanganCard = card("TIM POKÉMON", [
        ...[1, 2, 3, 4].map((slot) => team.get(slot)
          ? `Slot ${slot}: *${team.get(slot).name}*`
          : `Slot ${slot}: kosong`),
        "§ CADANGAN",
        ...(cadangan.length
          ? cadangan.map((pokemon) => `› *${pokemon.name}* · ${pokemon.rarity} · BST ${bstWithEvo(pokemon.species, pokemon.bst)}`)
          : ["› Tidak ada cadangan"]),
        ...teamNote,
        `> Ganti slot • ${config.prefix}team 1 pikachu`,
      ]);
      if (filled.length >= 1) {
        return {
          title: "TIM POKÉMON",
          text: ["Slot Pokémon", ...teamNote, `> Ganti slot • ${config.prefix}team 1 pikachu`].join("\n"),
          afterText: "",
          keepCommands: true,
          carouselOptions: true,
          options: teamOptions,
          carousel: filled.map((slot) => {
            const pokemon = team.get(slot);
            return {
              title: `Slot ${slot} · ${pokemon.name}`,
              image: pokemon.image,
              body: pokemon.stats?.hp
                ? `HP ${pokemon.stats.hp} · ATK ${pokemon.stats.attack} · DEF ${pokemon.stats.defense}\nSpA ${pokemon.stats["special-attack"]} · SpD ${pokemon.stats["special-defense"]} · SPD ${pokemon.stats.speed}\nBST ${bstWithEvo(pokemon.species, pokemon.bst)}`
                : pokemon.rarity,
              footer: pokemon.types || "",
            };
          }),
        };
      }
      return { text: cadanganCard, options: teamOptions, keepCommands: true };
    },
  });

  register({
    name: "battle",
    aliases: ["bertarung"],
    category: "rpg",
    description: "Battle Pokémon",
    cooldownMs: 10_000,
    async run({ sender, message }) {
      const mentioned = message.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
      if (!mentioned) {
        return {
          text: card("BATTLE", ["Tantang pemain lain.", `Contoh: ${config.prefix}battle @user`]),
          noOptions: true,
        };
      }
      if (mentioned === sender.jid) return card("BATTLE", ["Tidak bisa battle melawan diri sendiri."]);
      if (!teamOf(sender.jid).length) {
        return card("BATTLE", [
          "Slot Pokémon masih kosong.",
          `Isi slot *[${config.prefix}team]*`,
        ]);
      }
      if (!teamOf(mentioned).length) {
        return {
          text: card("BATTLE", [`@${mentioned.split("@")[0]} belum mengisi slot.`]),
          mentions: [mentioned],
          noOptions: true,
        };
      }
      if (!db.spendCoins(sender.jid, 10)) return card("BATTLE", ["Butuh *10 koin* untuk battle."]);
      battleChallenges.set(mentioned, { challenger: sender.jid, at: Date.now() });
      return {
        text: card("BATTLE", [
          `@${sender.jid.split("@")[0]} menantangmu.`,
          "› Accept",
          "› Decline",
        ]),
        mentions: [mentioned, sender.jid],
        options: [
          { id: `${config.prefix}accept`, title: "Accept" },
          { id: `${config.prefix}decline`, title: "Decline" },
        ],
      };
    },
  });

  register({
    name: "accept",
    aliases: ["terima"],
    category: "rpg",
    description: "Terima battle",
    cooldownMs: 3_000,
    async run({ sender }) {
      const challenge = battleChallenges.get(sender.jid);
      if (!challenge || Date.now() - challenge.at > 300_000) {
        return card("BATTLE", ["Tidak ada tantangan battle."]);
      }
      if (!teamOf(sender.jid).length) {
        return card("BATTLE", [
          "Slot Pokémon masih kosong.",
          `Isi slot *[${config.prefix}team]*`,
        ]);
      }
      battleChallenges.delete(sender.jid);
      if (!db.spendCoins(sender.jid, 10)) {
        db.addCoinsXp(challenge.challenger, 10, 0);
        return card("BATTLE", ["Butuh *10 koin* untuk battle."]);
      }
      const challengerTeam = teamOf(challenge.challenger).map((entry) => entry.pokemon);
      const opponentTeam = teamOf(sender.jid).map((entry) => entry.pokemon);
      const result = resolveBattle(challengerTeam, opponentTeam);
      const winnerJid = result.winner === 0 ? challenge.challenger : sender.jid;
      const loserJid = result.winner === 0 ? sender.jid : challenge.challenger;
      const winnerTeam = result.winner === 0 ? challengerTeam : opponentTeam;
      db.addWins(winnerJid, winnerTeam.map((pokemon) => pokemon.species));
      db.addCoinsXp(winnerJid, 20, 15);
      db.addCoinsXp(loserJid, 0, 3);
      return thumbCard(card("BATTLE", [
        ...result.log,
        `Pemenang: *@${winnerJid.split("@")[0]}*`,
        "+20 koin · +15 XP",
      ]), winnerTeam[0]?.image, [challenge.challenger, sender.jid]);
    },
  });

  register({
    name: "decline",
    aliases: ["tolak"],
    category: "rpg",
    description: "Tolak battle",
    cooldownMs: 3_000,
    async run({ sender }) {
      const challenge = battleChallenges.get(sender.jid);
      if (!challenge) return card("BATTLE", ["Tidak ada tantangan battle."]);
      battleChallenges.delete(sender.jid);
      db.addCoinsXp(challenge.challenger, 10, 0);
      return card("BATTLE", ["Tantangan ditolak."]);
    },
  });

  register({
    name: "dex",
    aliases: ["pokedex"],
    category: "rpg",
    description: "Pokédex milikmu",
    cooldownMs: 3_000,
    async run({ sender, args }) {
      const owned = await ownedWithStats(sender.jid);
      const query = String(args[0] || "").toLowerCase();
      if (!query) {
        if (!owned.length) return { text: card("NATIONAL POKÉDEX", ["Belum ada Pokémon terdaftar."]), options: [`${config.prefix}hunt`] };
        return {
          text: card("NATIONAL POKÉDEX", [
            row("Terdaftar", `${formatNumber(owned.length)} spesies`),
            "§ REGISTERED",
            ...owned.map((item) => `◆ *${item.name}*${item.pokeId ? ` #${String(item.pokeId).padStart(4, "0")}` : ""}`),
            ...manualOptionNote(owned, `${config.prefix}dex <nama>`),
          ]),
          options: strongestOptions(owned).map((item) => `${config.prefix}dex ${item.species}`),
          keepCommands: true,
        };
      }
      const item = owned.find((candidate) => candidate.species === query);
      if (!item) return card("NATIONAL POKÉDEX", ["Pokémon itu belum kamu miliki."]);
      let detail = item;
      try { detail = { ...item, ...(await getPokemon(item.species.replace(/^shiny-/, ""), fetchImpl)), name: item.name }; } catch {}
      const evoNext = evolutionNextOf(item.species);
      return thumbCard(card("NATIONAL POKÉDEX", [
        `◆ *${item.name}*${detail.id ? ` #${String(detail.id).padStart(4, "0")}` : ""}`,
        row("Tipe", (detail.types?.join ? detail.types.join(" / ") : item.types) || "-"),
        ...(detail.height ? [row("Tinggi", `${detail.height} m`), row("Berat", `${detail.weight} kg`)] : []),
        "§ BASE STATS",
        `HP ${detail.stats.hp} · ATK ${detail.stats.attack} · DEF ${detail.stats.defense}`,
        `SpA ${detail.stats["special-attack"]} · SpD ${detail.stats["special-defense"]} · SPD ${detail.stats.speed}`,
        row("BST", bstWithEvo(item.species, detail.baseStatTotal || item.bst)),
        ...(evoNext ? [
          row("Win battle", `${formatNumber(item.wins)}/5`),
          row("Gym", `${formatNumber(item.gymRuns)}/10`),
        ] : []),
        row("Status evo", evoNext ? `Bisa ke ${titleName(evoNext)}` : evoNext === null ? "Tahap akhir" : "Belum diketahui"),
        "Status: *REGISTERED*",
      ]), item.image, [], [`${config.prefix}box`, ...(evoNext === null ? [] : [`${config.prefix}evolve ${item.species}`])]);
    },
  });

  register({
    name: "evolve",
    aliases: ["evolusi"],
    category: "rpg",
    description: "Evolusi Pokémon yang bisa berevolusi",
    cooldownMs: 5_000,
    async run({ sender, args }) {
      const owned = db.listAnimals(sender.jid).map(ownedView);
      const query = String(args[0] || "").toLowerCase();
      const item = owned.find((candidate) => candidate.species === query);
      if (!item) {
        const evolvable = owned.filter((pokemon) => evolutionNextOf(pokemon.species) !== null);
        return {
          text: card("EVOLUTION", [
            "Tidak semua Pokémon bisa",
            "berevolusi. Hanya yang",
            "punya evolusi berikutnya.",
            "Bentuk akhir/legendaris",
            "tidak bisa evolusi.",
            "Syarat: *5 win / 10 Gym*.",
            ...(evolvable.length ? ["Pilih Pokémon di Opsi."] : ["Belum ada yang bisa evo."]),
            ...manualOptionNote(evolvable, `${config.prefix}evolve <nama>`),
          ]),
          options: evolvable.length
            ? strongestOptions(evolvable).map((pokemon) => `${config.prefix}evolve ${pokemon.species}`)
            : [`${config.prefix}box`, `${config.prefix}hunt`],
          keepCommands: true,
        };
      }
      if (evolutionNextOf(item.species) === null) {
        return card("EVOLUTION", [
          `*${item.name}* tidak bisa`,
          "berevolusi. Bentuk akhir/",
          "legendaris tidak punya",
          "evolusi berikutnya.",
        ]);
      }
      if (item.wins < 5 && item.gymRuns < 10) return card("EVOLUTION", [`*${item.name}* ${formatNumber(item.wins)}/5 win.`, `Gym ${formatNumber(item.gymRuns)}/10.`]);
      let next;
      try { next = await getEvolution(item.species, fetchImpl); } catch { return card("EVOLUTION", ["PokeAPI sedang tidak bisa dihubungi."]); }
      if (!next) return card("EVOLUTION", [`*${item.name}* tidak punya evolusi berikutnya.`]);
      if (item.species.startsWith("shiny-")) next = { ...next, slug: `shiny-${next.slug}`, name: `Shiny ${next.name}`, price: next.price * 5, xp: next.xp * 3 };
      if (!db.evolveAnimal(sender.jid, item.species, next)) return card("EVOLUTION", ["Evolusi gagal."]);
      return {
        title: "EVOLUTION",
        text: "",
        afterText: card("EVOLUTION", [`*${item.name}* berevolusi menjadi *${next.name}*.`, "EVOLUTION SUCCESS!"]),
        options: [`${config.prefix}dex ${next.slug}`, `${config.prefix}box`],
        carousel: [
          { title: item.name, image: item.image, body: "Sebelum evolusi", footer: "" },
          { title: next.name, image: next.image, body: "Sesudah evolusi", footer: next.rarity },
        ].filter((entry) => entry.image),
      };
    },
  });
}

module.exports = registerPokemon;
