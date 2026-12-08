'use strict';

const { Events } = require('discord.js');
const presence = require('../utils/presence');

module.exports = {
  name: Events.ShardReady,
  async execute(client, shardId) {
    try {
      console.log(`[shard] Shard ${shardId} ready; applying presence.`);
      presence.applyPresence(client);
    } catch (err) {
      console.error(`[shardReady] ${err?.stack ?? err}`);
    }
  },
};
