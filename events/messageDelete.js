'use strict';

const { Events } = require('discord.js');
const { getConfig, save } = require('../utils/config');
const { refreshSticky } = require('../utils/sticky');

module.exports = {
  name: Events.MessageDelete,
  async execute(client, message) {
    try {
      if (!message?.id) return;

      const config = getConfig();
      for (const [guildId, guildConfig] of Object.entries(config.guilds)) {
        if (guildConfig.embedMessageId !== message.id) continue;

        guildConfig.embedMessageId = null;
        await save();

        // While the trap is OFF the sticky embed is not maintained.
        if (!guildConfig.enabled) return;

        const guild = client.guilds.cache.get(guildId)
          ?? await client.guilds.fetch(guildId).catch(() => null);
        if (guild) await refreshSticky(client, guild, { force: true, moveToBottom: true });
        return;
      }
    } catch (err) {
      console.error(`[messageDelete] ${err?.stack ?? err}`);
    }
  },
};
