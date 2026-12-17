"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

function openDatabase(file = path.join(__dirname, "..", "..", "data", "washinera.db")) {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      jid TEXT PRIMARY KEY,
      number TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL DEFAULT '',
      banned INTEGER NOT NULL DEFAULT 0,
      command_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS command_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_jid TEXT NOT NULL,
      chat_jid TEXT NOT NULL,
      command TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_command_log_created_at
      ON command_log(created_at);
    CREATE TABLE IF NOT EXISTS inventory (
      user_jid TEXT NOT NULL,
      item TEXT NOT NULL,
      amount INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_jid, item)
    );
    CREATE TABLE IF NOT EXISTS team (
      user_jid TEXT NOT NULL,
      slot INTEGER NOT NULL,
      species TEXT NOT NULL,
      PRIMARY KEY (user_jid, slot)
    );
    CREATE TABLE IF NOT EXISTS animals (
      user_jid TEXT NOT NULL,
      species TEXT NOT NULL,
      amount INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_jid, species)
    );
  `);

  const userColumns = db.prepare("PRAGMA table_info(users)").all().map((row) => row.name);
  for (const [name, definition] of [
    ["coins", "INTEGER NOT NULL DEFAULT 0"],
    ["xp", "INTEGER NOT NULL DEFAULT 0"],
    ["last_daily_at", "INTEGER NOT NULL DEFAULT 0"],
    ["daily_streak", "INTEGER NOT NULL DEFAULT 0"],
    ["last_free_hunt_at", "INTEGER NOT NULL DEFAULT 0"],
    ["badges", "INTEGER NOT NULL DEFAULT 0"],
    ["champion", "INTEGER NOT NULL DEFAULT 0"],
    ["fieldwork_week", "TEXT NOT NULL DEFAULT ''"],
    ["fieldwork_progress", "INTEGER NOT NULL DEFAULT 0"],
    ["fieldwork_claimed", "INTEGER NOT NULL DEFAULT 0"],
    ["gym_attempts", "INTEGER NOT NULL DEFAULT 0"],
    ["last_league_at", "INTEGER NOT NULL DEFAULT 0"],
  ]) {
    if (!userColumns.includes(name)) {
      db.exec(`ALTER TABLE users ADD COLUMN ${name} ${definition}`);
    }
  }

  const animalColumns = db.prepare("PRAGMA table_info(animals)").all().map((row) => row.name);
  for (const [name, definition] of [
    ["name", "TEXT NOT NULL DEFAULT ''"],
    ["rarity", "TEXT NOT NULL DEFAULT ''"],
    ["price", "INTEGER NOT NULL DEFAULT 0"],
    ["xp", "INTEGER NOT NULL DEFAULT 0"],
    ["image_url", "TEXT NOT NULL DEFAULT ''"],
    ["types", "TEXT NOT NULL DEFAULT ''"],
    ["bst", "INTEGER NOT NULL DEFAULT 0"],
    ["stats_json", "TEXT NOT NULL DEFAULT '{}'"],
    ["wins", "INTEGER NOT NULL DEFAULT 0"],
    ["poke_id", "INTEGER NOT NULL DEFAULT 0"],
    ["gym_runs", "INTEGER NOT NULL DEFAULT 0"],
  ]) {
    if (!animalColumns.includes(name)) {
      db.exec(`ALTER TABLE animals ADD COLUMN ${name} ${definition}`);
    }
  }

  const touch = db.prepare(`
    INSERT INTO users (jid, number, name, created_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(jid) DO UPDATE SET
      number = CASE WHEN excluded.number <> '' THEN excluded.number ELSE users.number END,
      name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE users.name END,
      last_seen_at = excluded.last_seen_at
  `);
  const getUser = db.prepare("SELECT * FROM users WHERE jid = ?");
  const countCommand = db.prepare(
    "UPDATE users SET command_count = command_count + 1 WHERE jid = ?",
  );
  const logCommand = db.prepare(
    "INSERT INTO command_log (user_jid, chat_jid, command, created_at) VALUES (?, ?, ?, ?)",
  );
  const setBanned = db.prepare("UPDATE users SET banned = ? WHERE jid = ?");
  const addAnimal = db.prepare(`
    INSERT INTO animals (
      user_jid, species, amount, name, rarity, price, xp, image_url, types, bst, stats_json, poke_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_jid, species) DO UPDATE SET
      amount = amount + excluded.amount,
      name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE animals.name END,
      rarity = CASE WHEN excluded.rarity <> '' THEN excluded.rarity ELSE animals.rarity END,
      price = CASE WHEN excluded.price > 0 THEN excluded.price ELSE animals.price END,
      xp = CASE WHEN excluded.xp > 0 THEN excluded.xp ELSE animals.xp END,
      image_url = CASE WHEN excluded.image_url <> '' THEN excluded.image_url ELSE animals.image_url END,
      types = CASE WHEN excluded.types <> '' THEN excluded.types ELSE animals.types END,
      bst = CASE WHEN excluded.bst > 0 THEN excluded.bst ELSE animals.bst END,
      stats_json = CASE WHEN excluded.stats_json <> '{}' THEN excluded.stats_json ELSE animals.stats_json END,
      poke_id = CASE WHEN excluded.poke_id > 0 THEN excluded.poke_id ELSE animals.poke_id END
  `);
  const listAnimals = db.prepare(
    "SELECT * FROM animals WHERE user_jid = ? AND amount > 0 ORDER BY species",
  );
  const getAnimal = db.prepare(
    "SELECT amount FROM animals WHERE user_jid = ? AND species = ?",
  );
  const removeAnimal = db.prepare(
    "UPDATE animals SET amount = amount - ? WHERE user_jid = ? AND species = ? AND amount >= ?",
  );
  const addCoinsXp = db.prepare(
    "UPDATE users SET coins = coins + ?, xp = xp + ? WHERE jid = ?",
  );
  const claimDaily = db.prepare(`
    UPDATE users
    SET coins = coins + ?, xp = xp + ?, last_daily_at = ?, daily_streak = ?
    WHERE jid = ?
  `);
  const leaderboard = db.prepare(`
    SELECT users.jid, users.number, users.name, users.xp,
      users.coins + COALESCE((SELECT SUM(amount * price) FROM animals WHERE user_jid = users.jid), 0) AS coins
    FROM users WHERE banned = 0 ORDER BY coins DESC, xp DESC LIMIT ?
  `);
  const addItem = db.prepare(`
    INSERT INTO inventory (user_jid, item, amount) VALUES (?, ?, ?)
    ON CONFLICT(user_jid, item) DO UPDATE SET amount = amount + excluded.amount
  `);
  const getItem = db.prepare(
    "SELECT amount FROM inventory WHERE user_jid = ? AND item = ?",
  );
  const removeItem = db.prepare(
    "UPDATE inventory SET amount = amount - ? WHERE user_jid = ? AND item = ? AND amount >= ?",
  );
  const spendCoins = db.prepare(
    "UPDATE users SET coins = coins - ? WHERE jid = ? AND coins >= ?",
  );
  const stats = db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM users WHERE banned = 1) AS banned,
      (SELECT COUNT(*) FROM command_log) AS commands
  `);

  return {
    touchUser({ jid, number = "", name = "" }, now = Date.now()) {
      touch.run(jid, number, name, now, now);
      return getUser.get(jid);
    },
    getUser(jid) {
      return getUser.get(jid);
    },
    recordCommand(userJid, chatJid, command, now = Date.now()) {
      countCommand.run(userJid);
      logCommand.run(userJid, chatJid, command, now);
    },
    setBanned(jid, banned) {
      return setBanned.run(banned ? 1 : 0, jid).changes > 0;
    },
    stats() {
      return stats.get();
    },
    addAnimal(userJid, species, amount = 1, meta = {}) {
      addAnimal.run(
        userJid,
        species,
        amount,
        meta.name || "",
        meta.rarity || "",
        meta.price || 0,
        meta.xp || 0,
        meta.image || "",
        (meta.types || []).join(", "),
        meta.baseStatTotal || meta.bst || 0,
        JSON.stringify(meta.stats || {}),
        meta.id || meta.poke_id || 0,
      );
    },
    listAnimals(userJid) {
      return listAnimals.all(userJid);
    },
    animalAmount(userJid, species) {
      return getAnimal.get(userJid, species)?.amount || 0;
    },
    sellAnimal(userJid, species, amount, price) {
      const removed = removeAnimal.run(amount, userJid, species, amount).changes;
      if (!removed) return false;
      db.prepare("DELETE FROM team WHERE user_jid = ? AND species = ?").run(userJid, species);
      addCoinsXp.run(amount * price, 0, userJid);
      return true;
    },
    addCoinsXp(userJid, coins, xp) {
      addCoinsXp.run(coins, xp, userJid);
    },
    claimDaily(userJid, coins, xp, streak, now = Date.now()) {
      claimDaily.run(coins, xp, now, streak, userJid);
    },
    leaderboard(limit = 10, excludeNumbers = []) {
      return leaderboard.all(100000)
        .filter((row) => !excludeNumbers.includes(row.number))
        .slice(0, limit);
    },
    rankOf(jid) {
      const rows = leaderboard.all(100000);
      const index = rows.findIndex((row) => row.jid === jid);
      return index === -1 ? null : { rank: index + 1, ...rows[index] };
    },
    itemAmount(userJid, item) {
      return getItem.get(userJid, item)?.amount || 0;
    },
    addItem(userJid, item, amount = 1) {
      addItem.run(userJid, item, amount);
    },
    useItem(userJid, item, amount = 1) {
      return removeItem.run(amount, userJid, item, amount).changes > 0;
    },
    spendCoins(userJid, amount) {
      return spendCoins.run(amount, userJid, amount).changes > 0;
    },
    transferCoins(fromJid, toJid, amount) {
      if (!spendCoins.run(amount, fromJid, amount).changes) return false;
      addCoinsXp.run(amount, 0, toJid);
      return true;
    },
    getTeam(userJid) {
      return db.prepare("SELECT * FROM team WHERE user_jid = ? ORDER BY slot").all(userJid);
    },
    setTeam(userJid, slot, species) {
      db.prepare(`INSERT INTO team (user_jid, slot, species) VALUES (?, ?, ?)
        ON CONFLICT(user_jid, slot) DO UPDATE SET species = excluded.species`)
        .run(userJid, slot, species);
    },
    clearTeam(userJid, slot) {
      db.prepare("DELETE FROM team WHERE user_jid = ? AND slot = ?").run(userJid, slot);
    },
    useFreeHunt(jid, now = Date.now()) {
      const dayStart = new Date(now);
      dayStart.setHours(0, 0, 0, 0);
      return db.prepare(
        "UPDATE users SET last_free_hunt_at = ? WHERE jid = ? AND last_free_hunt_at < ?",
      ).run(now, jid, dayStart.getTime()).changes > 0;
    },
    refundFreeHunt(jid, previous = 0) {
      db.prepare("UPDATE users SET last_free_hunt_at = ? WHERE jid = ?")
        .run(previous || 0, jid);
    },
    addWins(userJid, speciesList) {
      const stmt = db.prepare("UPDATE animals SET wins = wins + 1 WHERE user_jid = ? AND species = ? AND amount > 0");
      for (const species of speciesList) stmt.run(userJid, species);
    },
    evolveAnimal(userJid, fromSpecies, toMeta) {
      db.exec("BEGIN");
      try {
        const current = db.prepare("SELECT * FROM animals WHERE user_jid = ? AND species = ? AND amount > 0").get(userJid, fromSpecies);
        if (!current || (current.wins < 5 && (current.gym_runs || 0) < 10)) { db.exec("ROLLBACK"); return false; }
        db.prepare("UPDATE animals SET amount = amount - 1, wins = 0, gym_runs = 0 WHERE user_jid = ? AND species = ?").run(userJid, fromSpecies);
        const duplicate = db.prepare("SELECT amount FROM animals WHERE user_jid = ? AND species = ? AND amount > 0").get(userJid, toMeta.slug);
        if (duplicate) {
          addCoinsXp.run(toMeta.price, toMeta.xp, userJid);
        } else {
          addAnimal.run(userJid, toMeta.slug, 1, toMeta.name || "", toMeta.rarity || "", toMeta.price || 0, toMeta.xp || 0, toMeta.image || "", (toMeta.types || []).join(", "), toMeta.baseStatTotal || 0, JSON.stringify(toMeta.stats || {}), toMeta.id || 0);
          addCoinsXp.run(0, toMeta.xp || 0, userJid);
        }
        db.prepare("UPDATE team SET species = ? WHERE user_jid = ? AND species = ?").run(toMeta.slug, userJid, fromSpecies);
        db.exec("COMMIT");
        return true;
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    },
    addGymRuns(userJid, speciesList) {
      const stmt = db.prepare("UPDATE animals SET gym_runs = gym_runs + 1 WHERE user_jid = ? AND species = ? AND amount > 0");
      for (const species of speciesList) stmt.run(userJid, species);
      db.prepare("UPDATE users SET gym_attempts = gym_attempts + 1 WHERE jid = ?").run(userJid);
      const attempts = db.prepare("SELECT gym_attempts FROM users WHERE jid = ?").get(userJid)?.gym_attempts || 0;
      db.prepare("UPDATE users SET badges = MAX(badges, MIN(8, ?)) WHERE jid = ?").run(Math.floor(attempts / 8), userJid);
    },
    setBadges(userJid, badges) {
      db.prepare("UPDATE users SET badges = MAX(badges, ?) WHERE jid = ?").run(badges, userJid);
    },
    claimLeague(jid, now = Date.now()) {
      // League battle 1x seminggu: klaim atomik supaya hadiah
      // 5.000 koin tidak bisa difarming.
      return db.prepare(
        "UPDATE users SET last_league_at = ? WHERE jid = ? AND last_league_at <= ?",
      ).run(now, jid, now - 7 * 86_400_000).changes > 0;
    },
    refundLeague(jid, previous = 0) {
      db.prepare("UPDATE users SET last_league_at = ? WHERE jid = ?")
        .run(previous || 0, jid);
    },
    setChampion(userJid) {
      db.prepare("UPDATE users SET champion = 1 WHERE jid = ?").run(userJid);
    },
    fieldwork(userJid, week) {
      const user = getUser.get(userJid);
      if (user.fieldwork_week !== week) {
        db.prepare("UPDATE users SET fieldwork_week = ?, fieldwork_progress = 0, fieldwork_claimed = 0 WHERE jid = ?").run(week, userJid);
        return { progress: 0, claimed: 0 };
      }
      return { progress: user.fieldwork_progress, claimed: user.fieldwork_claimed };
    },
    addFieldwork(userJid, week) {
      const state = this.fieldwork(userJid, week);
      if (!state.claimed) db.prepare("UPDATE users SET fieldwork_progress = fieldwork_progress + 1 WHERE jid = ?").run(userJid);
    },
    claimFieldwork(userJid, week, target, coins, xp) {
      const state = this.fieldwork(userJid, week);
      if (state.claimed || state.progress < target) return false;
      db.prepare("UPDATE users SET fieldwork_claimed = 1 WHERE jid = ?").run(userJid);
      addCoinsXp.run(coins, xp, userJid);
      return true;
    },
    tradeExchange(fromJid, toJid, offer, request) {
      const valid = (side) => side.coins ? true : db.prepare("SELECT amount FROM animals WHERE user_jid = ? AND species = ?").get(side.jid, side.species)?.amount > 0;
      db.exec("BEGIN");
      try {
        const sides = [
          { jid: fromJid, ...offer },
          { jid: toJid, ...request },
        ];
        for (const side of sides) {
          if (side.coins) {
            if (!spendCoins.run(side.coins, side.jid, side.coins).changes) throw new Error("coins");
          } else if (!valid(side)) throw new Error("pokemon");
        }
        const moved = [];
        for (const side of sides) {
          if (!side.coins) {
            const row = db.prepare("SELECT * FROM animals WHERE user_jid = ? AND species = ?").get(side.jid, side.species);
            removeAnimal.run(1, side.jid, side.species, 1);
            db.prepare("DELETE FROM team WHERE user_jid = ? AND species = ?").run(side.jid, side.species);
            moved.push({ to: side.jid === fromJid ? toJid : fromJid, row });
          }
        }
        for (const side of sides) {
          if (side.coins) addCoinsXp.run(side.coins, 0, side.jid === fromJid ? toJid : fromJid);
        }
        for (const { to, row } of moved) {
          const duplicate = db.prepare("SELECT amount FROM animals WHERE user_jid = ? AND species = ? AND amount > 0").get(to, row.species);
          if (duplicate) addCoinsXp.run(row.price, 0, to);
          else addAnimal.run(to, row.species, 1, row.name, row.rarity, row.price, row.xp, row.image_url, row.types, row.bst, row.stats_json, row.poke_id || 0);
        }
        db.exec("COMMIT");
        return true;
      } catch { db.exec("ROLLBACK"); return false; }
    },
    close() {
      db.close();
    },
  };
}

module.exports = { openDatabase };
