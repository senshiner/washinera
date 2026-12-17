"use strict";

const fs = require("node:fs");
const { logApiFailure, logApiFallback } = require("./api_log");
const path = require("node:path");

const API = "https://pokeapi.co/api/v2";
const CACHE_FILE = path.join(__dirname, "..", "..", "data", "pokemon-cache.json");
let diskCache = null;
function loadDiskCache() {
  if (diskCache) return diskCache;
  try {
    const parsed = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
    diskCache = Array.isArray(parsed) ? parsed : parsed.pokemon || [];
  } catch { diskCache = []; }
  return diskCache;
}
function cachedPokemon(id) {
  const key = String(id).replace(/^shiny-/, "").toLowerCase();
  return loadDiskCache().find((item) => String(item.id) === key || item.slug === key) || null;
}
const MAX_POKEMON_ID = 1025;
const cache = new Map();

const RARITY = {
  Umum: { rank: 0, basePrice: 20, xp: 2 },
  "Tidak umum": { rank: 1, basePrice: 60, xp: 5 },
  Langka: { rank: 2, basePrice: 180, xp: 10 },
  Epik: { rank: 3, basePrice: 450, xp: 25 },
  Legendaris: { rank: 4, basePrice: 1500, xp: 100 },
};

function titleName(value = "") {
  return String(value)
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function rarityOf(species, baseStatTotal) {
  if (species.is_legendary || species.is_mythical) return "Legendaris";
  const captureRate = Number(species.capture_rate || 255);
  if (captureRate <= 45 || baseStatTotal >= 540) return "Epik";
  if (captureRate <= 90 || baseStatTotal >= 500) return "Langka";
  if (captureRate <= 150 || baseStatTotal >= 430) return "Tidak umum";
  return "Umum";
}

async function fetchJson(url, fetchImpl) {
  try {
    const response = await fetchImpl(url, {
      headers: { accept: "application/json", "user-agent": "washinera/0.1" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const error = new Error(`PokeAPI HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return await response.json();
  } catch (error) {
    logApiFailure({ provider: "pokeapi", platform: "Pokémon", url, error });
    throw error;
  }
}

async function getPokemon(id, fetchImpl = fetch) {
  if (cache.has(id)) return cache.get(id);
  try {
  const [pokemon, species] = await Promise.all([
    fetchJson(`${API}/pokemon/${id}`, fetchImpl),
    fetchJson(`${API}/pokemon-species/${id}`, fetchImpl),
  ]);
  const baseStatTotal = (pokemon.stats || []).reduce(
    (sum, item) => sum + Number(item.base_stat || 0),
    0,
  );
  const rarity = rarityOf(species, baseStatTotal);
  const tier = RARITY[rarity];
  const result = {
    id: pokemon.id,
    slug: pokemon.name,
    name: titleName(pokemon.name),
    types: (pokemon.types || []).map((item) => titleName(item.type?.name)),
    rarity,
    baseStatTotal,
    stats: Object.fromEntries((pokemon.stats || []).map((item) => [
      item.stat?.name,
      Number(item.base_stat || 0),
    ])),
    height: (pokemon.height || 0) / 10,
    weight: (pokemon.weight || 0) / 10,
    price: Math.round((tier.basePrice + baseStatTotal / 10) / 5) * 5,
    xp: tier.xp,
    image:
      pokemon.sprites?.other?.["official-artwork"]?.front_default ||
      pokemon.sprites?.front_default ||
      "",
  };
  cache.set(id, result);
  return result;
  } catch (error) {
    const fallback = fetchImpl === fetch ? cachedPokemon(id) : null;
    if (fallback) {
      logApiFallback({ provider: "pokeapi-cache", platform: "Pokémon" });
      cache.set(id, fallback);
      return fallback;
    }
    throw error;
  }
}

function minimumRank(random, boost = 0) {
  const roll = random();
  if (roll < 0.03 + boost) return RARITY.Legendaris.rank;
  if (roll < 0.1 + boost * 2) return RARITY.Epik.rank;
  if (roll < 0.3 + boost * 3) return RARITY.Langka.rank;
  return RARITY.Umum.rank;
}

async function catchPokemon(random = Math.random, fetchImpl = fetch, boost = 0) {
  const wantedRank = minimumRank(random, boost);
  let last;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const id = 1 + Math.floor(random() * MAX_POKEMON_ID);
    last = await getPokemon(id, fetchImpl);
    if (RARITY[last.rarity].rank >= wantedRank) return last;
  }
  return last;
}

async function getEvolution(slug, fetchImpl = fetch) {
  const base = String(slug).replace(/^shiny-/, "");
  try {
  const species = await fetchJson(`${API}/pokemon-species/${base}`, fetchImpl);
  const chainUrl = species.evolution_chain?.url;
  if (!chainUrl) return false;
  const chain = await fetchJson(chainUrl, fetchImpl);
  let next = null;
  const walk = (node) => {
    if (node.species?.name === base) next = node.evolves_to?.[0]?.species?.name || null;
    for (const child of node.evolves_to || []) walk(child);
  };
  walk(chain.chain);
  return next ? getPokemon(next, fetchImpl) : false;
  } catch (error) {
    const current = fetchImpl === fetch ? cachedPokemon(base) : null;
    if (current && "evolutionNext" in current) {
      logApiFallback({ provider: "pokeapi-cache", platform: "Pokémon" });
      return current.evolutionNext ? getPokemon(current.evolutionNext, fetchImpl) : false;
    }
    throw error;
  }
}

// Synchronous cache lookup: next slug, null when known final form,
// empty string when the local cache has no data for this species.
function evolutionNextOf(slug) {
  const current = cachedPokemon(String(slug).replace(/^shiny-/, ""));
  if (!current || !("evolutionNext" in current)) return "";
  return current.evolutionNext || null;
}

// Label status evolusi untuk baris BST: "Bisa Evolve", "Tahap Akhir",
// atau kosong bila cache lokal tidak tahu (clone publik tanpa cache).
function evolutionStatusLabel(slug) {
  const next = evolutionNextOf(slug);
  if (next) return "Bisa Evolve";
  if (next === null) return "Tahap Akhir";
  return "";
}

module.exports = { catchPokemon, getPokemon, getEvolution, evolutionNextOf, evolutionStatusLabel, titleName };
