"use strict";

const fs = require("node:fs");
const path = require("node:path");

const CACHE_PATH = path.join(__dirname, "..", "..", "data", "profile-photos.json");

function readCache() {
  try {
    return JSON.parse(fs.readFileSync(CACHE_PATH, "utf8"));
  } catch {
    return {};
  }
}

function rememberContacts(contacts = []) {
  const cache = readCache();
  let changed = false;
  for (const contact of contacts) {
    const url = contact?.imgUrl;
    if (!url || url === "changed" || url === "removed") continue;
    for (const id of [contact.id, contact.lid, contact.phoneNumber]) {
      if (id && cache[id] !== url) {
        cache[id] = url;
        changed = true;
      }
    }
  }
  if (changed) {
    fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true });
    fs.writeFileSync(CACHE_PATH, JSON.stringify(cache));
  }
}

function cachedProfilePhoto(sender, mention) {
  const cache = readCache();
  const candidates = [
    sender?.jid,
    mention?.mentions?.[0],
    sender?.number ? `${sender.number}@s.whatsapp.net` : "",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (cache[candidate]) return cache[candidate];
  }
  return "";
}

module.exports = { cachedProfilePhoto, rememberContacts };
