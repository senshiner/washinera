"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const sharp = require("sharp");
const { openDatabase } = require("../src/lib/db");
const { createCommands } = require("../src/commands/index");
const { createHandler } = require("../src/runtime/handler");
const { textToSticker, imageToSticker } = require("../src/lib/sticker");

function setup(fetchOverride, rollsOverride) {
  const db = openDatabase(":memory:");
  const sent = [];
  const socket = {
    async sendMessage(jid, content) {
      sent.push({ jid, ...content });
    },
    async profilePictureUrl() {
      return "https://example.com/pp-user.jpg";
    },
  };
  const config = { botName: "washinera", prefix: ".", ownerNumbers: [] };
  const rolls = rollsOverride || [0.5, 0.024];
  const fetchImpl = async (url) => ({
    ok: true,
    async json() {
      if (String(url).includes("pokemon-species")) {
        return { capture_rate: 190, is_legendary: false, is_mythical: false };
      }
      return {
        id: 25,
        name: "pikachu",
        types: [{ type: { name: "electric" } }],
        stats: [{ base_stat: 320 }],
        sprites: {
          other: {
            "official-artwork": {
              front_default: "https://example.com/pikachu.png",
            },
          },
        },
      };
    },
  });
  const commands = createCommands({
    config,
    db,
    random: () => rolls.shift() ?? 0.5,
    fetchImpl: fetchOverride || fetchImpl,
  });
  return { db, sent, socket, handler: createHandler({ config, db, commands }) };
}

function message(text) {
  return {
    key: {
      remoteJid: "120363000000000000@g.us",
      participant: "6282222222222@s.whatsapp.net",
    },
    pushName: "Pengguna",
    message: { conversation: text },
  };
}

test("hunt, box, sell, daily, and profile share RPG data", async () => {
  const { db, sent, socket, handler } = setup();
  db.touchUser({ jid: "6282222222222@s.whatsapp.net", number: "6282222222222" });
  db.addCoinsXp("6282222222222@s.whatsapp.net", 100, 0);
  await handler(socket, message(".hunt"));
  assert.ok(sent.at(-1).interactive.header.image.url);
  assert.match(sent.at(-1).interactive.body, /Pikachu/);
  assert.doesNotMatch(sent.at(-1).interactive.body, /› \./);
  assert.match(JSON.stringify(sent.at(-1).interactive.nativeFlow.buttons), /\.sell pikachu/);
  assert.deepEqual(sent.at(-1).mentions, ["6282222222222@s.whatsapp.net"]);
  await handler(socket, message(".box"));
  assert.match(sent.at(-1).interactive.body, /Pikachu/);
  await handler(socket, message(".sell pikachu"));
  assert.match(sent.at(-1).interactive.body, /50 koin/);
  await handler(socket, message(".daily"));
  assert.match(sent.at(-1).text, /Koin: \*\+110\*/);
  await handler(socket, message(".profile"));
  assert.ok(sent.at(-1).interactive.header.image.url);
  assert.match(sent.at(-1).interactive.body, /Koin \*260\*/);
  assert.deepEqual(sent.at(-1).mentions, ["6282222222222@s.whatsapp.net"]);
  db.close();
});

test("text and image stickers are webp buffers", async () => {
  const text = await textToSticker("halo washinera");
  assert.equal((await sharp(text).metadata()).format, "webp");
  const png = await sharp({
    create: { width: 20, height: 20, channels: 4, background: "#ff0000" },
  }).png().toBuffer();
  const image = await imageToSticker(png);
  const metadata = await sharp(image).metadata();
  assert.equal(metadata.format, "webp");
  assert.equal(metadata.width, 512);
  assert.equal(metadata.height, 512);
});

test("sticker command sends sticker content", async () => {
  const { db, sent, socket, handler } = setup();
  await handler(socket, message(".sticker halo"));
  assert.ok(Buffer.isBuffer(sent.at(-1).sticker));
  db.close();
});

test("menu uses grouped card UI and hides owner commands", async () => {
  const { db, sent, socket, handler } = setup();
  await handler(socket, message(".menu"));
  assert.match(sent.at(-1).interactive.body, /┏━ \*WASHINERA\*/);
  assert.doesNotMatch(sent.at(-1).interactive.body, /MAIN|GAME|MAKER|\.ping/);
  assert.doesNotMatch(sent.at(-1).interactive.body, /MAKER|MAIN|\.ping/);
  assert.doesNotMatch(sent.at(-1).interactive.body, /\*OWNER\*/);
  db.close();
});

test("box is free and failed hunt keeps free hunt and ball", async () => {
  const failing = async () => { throw new Error("offline"); };
  const { db, socket, handler } = setup(failing, [0.5, 0.5]);
  const jid = "6282222222222@s.whatsapp.net";
  db.touchUser({ jid, number: "6282222222222" });
  db.addItem(jid, "pokeball", 1);
  await handler(socket, message(".box"));
  assert.equal(db.getUser(jid).coins, 0);
  await handler(socket, message(".hunt"));
  assert.equal(db.getUser(jid).last_free_hunt_at, 0);
  assert.equal(db.itemAmount(jid, "pokeball"), 1);
  db.close();
});

test("options keep every RPG command and skip manual-input guidance", async () => {
  const { db, sent, socket, handler } = setup();
  await handler(socket, message(".rpg"));
  const rpgIds = JSON.parse(sent.at(-1).interactive.nativeFlow.buttons[0].buttonParamsJson)
    .sections.flatMap((section) => section.rows.map((row) => row.id));
  assert.deepEqual(rpgIds, [".tutorial", ".adventure", ".pokemon", ".trainerhub", ".gamecorner"]);
  assert.match(sent.at(-1).interactive.body, /TUTORIAL/);
  assert.doesNotMatch(sent.at(-1).interactive.body, /› \./);

  await handler(socket, message(".tutorial"));
  const tutorial = sent.at(-1).interactive.body;
  assert.match(tutorial, /TUTORIAL RPG/);
  assert.match(tutorial, /> 1\. \.daily koin awal/);
  assert.match(tutorial, /> \.hunt tangkap Pokémon/);
  assert.match(tutorial, /Gratis 1x, lalu 250/);
  assert.match(tutorial, /Jangan slots\/gym\/league/);
  assert.match(tutorial, /> \.slots 100 mesin slot/);
  assert.match(tutorial, /> \.team 1 pikachu/);
  assert.match(tutorial, /Tidak semua bisa evo/);
  assert.match(tutorial, /Akhir\/legendaris: tidak/);
  assert.doesNotMatch(tutorial, /→/);
  assert.ok(tutorial.split("\n").every((line) => line !== "┃"));
  assert.ok(tutorial.split("\n").every((line) => line.replace(/\*/g, "").length <= 28));
  const tutorialIds = JSON.parse(sent.at(-1).interactive.nativeFlow.buttons[0].buttonParamsJson)
    .sections.flatMap((section) => section.rows.map((row) => row.id));
  assert.deepEqual(tutorialIds, [".daily", ".hunt", ".team auto", ".rpg"]);

  for (const [command, example] of [
    [".battle", "Contoh: .battle @user"],
    [".gift", "Contoh: .gift @user 100"],
    [".slots", "Contoh: .slots 100"],
    [".trade", ".trade @user pikachu 500koin"],
  ]) {
    const fresh = setup();
    await fresh.handler(fresh.socket, message(command));
    assert.ok(fresh.sent.at(-1).text.includes(example), command);
    assert.equal(fresh.sent.at(-1).interactive, undefined);
    fresh.db.close();
  }

  await handler(socket, message(".mart"));
  const shopIds = JSON.parse(sent.at(-1).interactive.nativeFlow.buttons[0].buttonParamsJson)
    .sections.flatMap((section) => section.rows.map((row) => row.id));
  assert.deepEqual(shopIds, [".buy pokeball 1", ".buy greatball 1", ".buy ultraball 1"]);
  db.close();
});

test("removed commands stay removed and shop aliases mart", async () => {
  const { db, sent, socket, handler } = setup();
  for (const command of [".zoo", ".coinflip 100", ".lottery 7", ".blackjack 100", ".pray", ".curse"]) {
    const before = sent.length;
    await handler(socket, message(command));
    assert.equal(sent.length, before, command);
  }
  await handler(socket, message(".shop"));
  assert.match(sent.at(-1).interactive.body, /POKÉ MART/);
  db.close();
});

test("dex only owned, evolve needs five wins, trade exchanges pokemon for coins", async () => {
  const { db, socket, handler, sent } = setup();
  const jid = "6282222222222@s.whatsapp.net";
  db.touchUser({ jid, number: "6282222222222" });
  db.addAnimal(jid, "pikachu", 1, { name: "Pikachu", rarity: "Umum", price: 50, xp: 2, types: ["Electric"], baseStatTotal: 320, stats: { hp: 35, attack: 55, defense: 40, "special-attack": 50, "special-defense": 50, speed: 90 } });
  await handler(socket, message(".dex eevee"));
  assert.match(sent.at(-1).text, /belum kamu miliki/);
  await handler(socket, message(".evolve pikachu"));
  assert.match(sent.at(-1).text, /0\/5 win/);
  const other = "6283333333333@s.whatsapp.net";
  db.touchUser({ jid: other, number: "6283333333333" });
  db.addCoinsXp(other, 500, 0);
  const tradeMessage = message(".trade @6283333333333 pikachu 500koin");
  tradeMessage.message.extendedTextMessage = { text: ".trade @6283333333333 pikachu 500koin", contextInfo: { mentionedJid: [other] } };
  await handler(socket, tradeMessage);
  const acceptMessage = message(".trade accept");
  acceptMessage.key.participant = other;
  await handler(socket, acceptMessage);
  assert.equal(db.animalAmount(jid, "pikachu"), 0);
  assert.equal(db.animalAmount(other, "pikachu"), 1);
  assert.equal(db.getUser(jid).coins, 500);
  db.close();
});

test("evolve guide explains not every pokemon can evolve", async () => {
  const { evolutionNextOf } = require("../src/lib/pokemon");
  const jid = "6282222222222@s.whatsapp.net";
  const run = async (text) => {
    const ctx = setup();
    ctx.db.touchUser({ jid, number: "6282222222222" });
    const meta = { rarity: "Umum", price: 50, xp: 2, types: ["Electric"], baseStatTotal: 320, stats: { hp: 35 } };
    ctx.db.addAnimal(jid, "pikachu", 1, { ...meta, name: "Pikachu" });
    ctx.db.addAnimal(jid, "raichu", 1, { ...meta, name: "Raichu" });
    await ctx.handler(ctx.socket, message(text));
    const last = ctx.sent.at(-1);
    ctx.db.close();
    return last;
  };
  const guideMsg = await run(".evolve");
  const guide = guideMsg.interactive.body;
  assert.match(guide, /Tidak semua Pokémon bisa/);
  assert.match(guide, /Bentuk akhir\/legendaris/);
  assert.match(guide, /tidak bisa evolusi/);
  const ids = JSON.parse(guideMsg.interactive.nativeFlow.buttons[0].buttonParamsJson)
    .sections.flatMap((section) => section.rows.map((row) => row.id));
  if (evolutionNextOf("raichu") === null) {
    // Local cache knows Raichu is a final form: only Pikachu is offered.
    assert.deepEqual(ids, [".evolve pikachu"]);
    const refused = await run(".evolve raichu");
    assert.match(refused.text, /tidak bisa/);
    assert.match(refused.text, /evolusi berikutnya/);
    const dex = await run(".dex raichu");
    assert.match(dex.interactive.body, /Status evo: \*Tahap akhir\*/);
    assert.doesNotMatch(dex.interactive.body, /Win battle/);
    assert.doesNotMatch(dex.interactive.body, /Gym: \*/);
    assert.doesNotMatch(JSON.stringify(dex.interactive.nativeFlow.buttons), /\.evolve raichu/);
    const dexPikachu = await run(".dex pikachu");
    assert.match(dexPikachu.interactive.body, /Status evo: \*Bisa ke Raichu\*/);
    assert.match(dexPikachu.interactive.body, /Win battle: \*0\/5\*/);
    assert.match(dexPikachu.interactive.body, /Gym: \*0\/10\*/);
  }
});

test("team slot number replaces that exact slot", async () => {
  const { db, sent, socket, handler } = setup();
  const seed = (jid, number) => {
    db.touchUser({ jid, number });
    for (const [species, name, bst] of [["pikachu", "Pikachu", 320], ["eevee", "Eevee", 325], ["snorlax", "Snorlax", 540]]) {
      db.addAnimal(jid, species, 1, { name, rarity: "Umum", price: 50, xp: 2, types: ["Normal"], baseStatTotal: bst, stats: { hp: 50 } });
    }
  };
  const as = (jid, text) => {
    const msg = message(text);
    msg.key.participant = jid;
    return handler(socket, msg);
  };

  const jid = "6284444444444@s.whatsapp.net";
  seed(jid, "6284444444444");
  db.setTeam(jid, 1, "eevee");
  db.setTeam(jid, 2, "snorlax");
  await as(jid, ".team 1 pikachu");
  assert.deepEqual(db.getTeam(jid).map((row) => [row.slot, row.species]), [[1, "pikachu"], [2, "snorlax"]]);
  assert.match(sent.at(-1).interactive.body, /> Ganti slot • \.team 1 pikachu/);

  const dup = "6285555555555@s.whatsapp.net";
  seed(dup, "6285555555555");
  db.setTeam(dup, 1, "eevee");
  db.setTeam(dup, 2, "snorlax");
  await as(dup, ".team 1 snorlax");
  assert.match(sent.at(-1).text, /Sudah ada di slot 2/);
  assert.deepEqual(db.getTeam(dup).map((row) => row.species), ["eevee", "snorlax"]);

  const bad = "6286666666666@s.whatsapp.net";
  seed(bad, "6286666666666");
  await as(bad, ".team 5 pikachu");
  assert.match(sent.at(-1).text, /Slot hanya 1 sampai 4/);
  assert.equal(db.getTeam(bad).length, 0);

  const unowned = "6287777777777@s.whatsapp.net";
  seed(unowned, "6287777777777");
  await as(unowned, ".team 3 mewtwo");
  assert.match(sent.at(-1).text, /Tidak ada di koleksimu/);
  assert.equal(db.getTeam(unowned).length, 0);

  const legacy = "6288888888888@s.whatsapp.net";
  seed(legacy, "6288888888888");
  await as(legacy, ".team pikachu");
  assert.deepEqual(db.getTeam(legacy).map((row) => [row.slot, row.species]), [[1, "pikachu"]]);
  db.close();
});

test("category options are real standalone commands", async () => {
  const { db, sent, socket, handler } = setup();
  let index = 0;
  for (const [command, title] of [
    [".game", /GAME/],
    [".maker", /MAKER/],
    [".adventure", /ADVENTURE/],
    [".pokemon", /POKÉMON/],
    [".trainerhub", /TRAINER HUB/],
    [".gamecorner", /GAME CORNER/],
  ]) {
    const msg = message(command);
    msg.key.participant = `628100000000${index++}@s.whatsapp.net`;
    await handler(socket, msg);
    assert.match(sent.at(-1).interactive.body, title, command);
    const ids = JSON.parse(sent.at(-1).interactive.nativeFlow.buttons[0].buttonParamsJson)
      .sections.flatMap((section) => section.rows.map((row) => row.id));
    assert.ok(ids.every((id) => !/^\.(menu|rpg) /.test(id)), command);
  }
  // .owner hanya untuk owner; pengirim tes bukan owner.
  const before = sent.length;
  await handler(socket, message(".owner"));
  assert.equal(sent.length, before);
  db.close();
});

test("league battle is once a week and BST line carries evolution status", async () => {
  const { evolutionStatusLabel } = require("../src/lib/pokemon");
  const { db, sent, socket, handler } = setup();
  const jid = "6282222222222@s.whatsapp.net";
  db.touchUser({ jid, number: "6282222222222" });
  db.setBadges(jid, 8);
  const stats = { hp: 255, attack: 255, defense: 255, "special-attack": 255, "special-defense": 255, speed: 255 };
  db.addAnimal(jid, "pikachu", 1, { name: "Pikachu", rarity: "Umum", price: 50, xp: 2, types: ["Electric"], baseStatTotal: 320, stats });
  db.setTeam(jid, 1, "pikachu");

  await handler(socket, message(".league battle"));
  assert.match(sent.at(-1).interactive.body, /CHAMPION/);
  assert.equal(db.getUser(jid).coins, 5000);
  assert.ok(db.getUser(jid).last_league_at > 0);
  // Klaim kedua dalam seminggu ditolak, jadi hadiah tidak bisa difarming.
  assert.equal(db.claimLeague(jid), false);
  // Sesudah seminggu boleh lagi.
  assert.equal(db.claimLeague(jid, Date.now() + 8 * 86_400_000), true);
  db.refundLeague(jid, 0);
  assert.equal(db.getUser(jid).last_league_at, 0);

  if (evolutionStatusLabel("pikachu") === "Bisa Evolve") {
    assert.equal(evolutionStatusLabel("shiny-pikachu"), "Bisa Evolve");
    assert.equal(evolutionStatusLabel("raichu"), "Tahap Akhir");
    await handler(socket, message(".dex pikachu"));
    assert.match(sent.at(-1).interactive.body, /BST: \*320 • Bisa Evolve\*/);
  }
  db.close();
});

test("dynamic collection options are capped at ten strongest", async () => {
  const { db, sent, socket, handler } = setup();
  const jid = "6282222222222@s.whatsapp.net";
  db.touchUser({ jid, number: "6282222222222" });
  for (let i = 1; i <= 12; i += 1) {
    db.addAnimal(jid, `poke${i}`, 1, {
      name: `Poke${i}`, rarity: "Umum", price: 50, xp: 2,
      types: ["Normal"], baseStatTotal: i * 10, stats: { hp: 50 },
    });
  }
  db.setTeam(jid, 1, "poke12");
  const idsOf = () => JSON.parse(sent.at(-1).interactive.nativeFlow.buttons[0].buttonParamsJson)
    .sections.flatMap((section) => section.rows.map((row) => row.id));
  const bodyOf = () => sent.at(-1).interactive.body;

  await handler(socket, message(".team"));
  assert.deepEqual(idsOf(), [
    ...Array.from({ length: 10 }, (_, i) => `.team poke${11 - i}`),
    ".team auto",
  ]);
  assert.match(bodyOf(), /Opsi: 10 terkuat/);
  assert.match(bodyOf(), /Lainnya ketik \.team <nama>/);

  await handler(socket, message(".sell"));
  assert.deepEqual(idsOf(), [
    ...Array.from({ length: 10 }, (_, i) => `.sell poke${12 - i}`),
    ".sell all",
  ]);
  assert.match(bodyOf(), /Lainnya ketik \.sell <nama>/);

  await handler(socket, message(".dex"));
  assert.deepEqual(idsOf(), Array.from({ length: 10 }, (_, i) => `.dex poke${12 - i}`));
  assert.match(bodyOf(), /Lainnya ketik \.dex <nama>/);

  await handler(socket, message(".evolve"));
  assert.deepEqual(idsOf(), Array.from({ length: 10 }, (_, i) => `.evolve poke${12 - i}`));
  assert.match(bodyOf(), /Lainnya ketik \.evolve <nama>/);
  db.close();
});
