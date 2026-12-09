'use strict';

const { Events } = require('discord.js');
const { getConfig, save } = require('../utils/config');
const { refreshSticky, consumeExpectedDelete } = require('../utils/sticky');

module.exports = {
  name: Events.MessageDelete,
  async execute(client, message) {
    try {
      if (!message?.id || !message.guildId) return;
      // Our own repost deletes the old embed on purpose; do not react to it.
      if (consumeExpectedDelete(message.id)) return;

      const guildConfig = getConfig().guilds[message.guildId];
      if (!guildConfig || guildConfig.embedMessageId !== message.id) return;

      guildConfig.embedMessageId = null;
      await save();

      // While the trap is OFF the sticky embed is not maintained.
      if (!guildConfig.enabled) return;

      const guild = client.guilds.cache.get(message.guildId)
        ?? await client.guilds.fetch(message.guildId).catch(() => null);
      if (guild) await refreshSticky(client, guild, { force: true, moveToBottom: true });
    } catch (err) {
      console.error(`[messageDelete] ${err?.stack ?? err}`);
    }
  },
};
