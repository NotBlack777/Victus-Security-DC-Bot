'use strict';

const { Events } = require('discord.js');
const presence = require('../utils/presence');

module.exports = {
  name: Events.ShardResume,
  async execute(client, shardId) {
    try {
      console.log(`[shard] Shard ${shardId} resumed; re-applying presence.`);
      presence.applyPresence(client);
    } catch (err) {
      console.error(`[shardResume] ${err?.stack ?? err}`);
    }
  },
};
