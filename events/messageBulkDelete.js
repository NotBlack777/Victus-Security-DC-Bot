'use strict';

const { Events } = require('discord.js');
const { getConfig, save } = require('../utils/config');
const { refreshSticky, consumeExpectedDelete } = require('../utils/sticky');

module.exports = {
  name: Events.MessageBulkDelete,
  async execute(client, messages, channel) {
    try {
      const list = [...(messages?.values?.() ?? [])];
      const guildId = channel?.guildId ?? list[0]?.guildId;
      if (!guildId || list.length === 0) return;

      const guildConfig = getConfig().guilds[guildId];
      if (!guildConfig?.embedMessageId) return;

      // A purge (bulk delete) removes the sticky embed without a MessageDelete event.
      const purged = list.some((message) => message.id === guildConfig.embedMessageId
        && !consumeExpectedDelete(message.id));
      if (!purged) return;

      guildConfig.embedMessageId = null;
      await save();

      // While the trap is OFF the sticky embed is not maintained.
      if (!guildConfig.enabled) return;

      const guild = client.guilds.cache.get(guildId)
        ?? await client.guilds.fetch(guildId).catch(() => null);
      if (guild) await refreshSticky(client, guild, { force: true, moveToBottom: true });
    } catch (err) {
      console.error(`[messageBulkDelete] ${err?.stack ?? err}`);
    }
  },
};
