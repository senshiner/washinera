"use strict";

const { createHelpers } = require("./shared");
const registerMain = require("./main/main");
const registerAdventure = require("./rpg/adventure");
const registerPokemon = require("./rpg/pokemon");
const registerTrainer = require("./rpg/trainer");
const registerGameCorner = require("./rpg/game-corner");
const registerMaker = require("./maker/maker");
const registerOwner = require("./owner/owner");

function createCommands({
  config,
  db,
  startedAt = Date.now(),
  random = Math.random,
  downloadMedia,
  fetchImpl = fetch,
}) {
  const commands = new Map();
  function register(commandDefinition) {
    commands.set(commandDefinition.name, commandDefinition);
    for (const alias of commandDefinition.aliases || []) {
      commands.set(alias, commandDefinition);
    }
  }
  const ctx = {
    config, db, startedAt, random, downloadMedia, fetchImpl, register,
    ...createHelpers({ db, random, fetchImpl }),
  };
  registerMain(ctx);
  registerAdventure(ctx);
  registerPokemon(ctx);
  registerTrainer(ctx);
  registerGameCorner(ctx);
  registerMaker(ctx);
  registerOwner(ctx);
  return commands;
}

module.exports = { createCommands };
