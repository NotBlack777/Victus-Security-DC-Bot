'use strict';

const { Events } = require('discord.js');
const { getGuild, save } = require('../utils/config');
const { registerCommands } = require('../utils/register');
const presence = require('../utils/presence');
const { runPermissionCheck, sendPermissionReport } = require('../utils/permissions');
const { refreshSticky } = require('../utils/sticky');
const { dmSuperOwner } = require('../utils/notify');
const { startupEmbed } = require('../utils/embeds');

module.exports = {
  name: Events.ClientReady,
  once: true,
  async execute(client) {
    console.log(`[ready] Logged in as ${client.user.tag} — ${client.guilds.cache.size} guild(s).`);

    try {
      await registerCommands(client);
    } catch (err) {
      console.error(`[ready] Slash command registration failed: ${err.message}`);
    }

    try {
      await presence.hydrateDescription(client);
      await presence.syncApplication(client, { force: true });
    } catch (err) {
      console.error(`[ready] Presence/description sync failed: ${err.message}`);
    }

    if (Array.isArray(client.startupWarnings) && client.startupWarnings.length > 0) {
      const delivered = await dmSuperOwner(client, { embeds: [startupEmbed(client.startupWarnings)] });
      if (!delivered) console.warn('[ready] Startup warnings could not be delivered to the Super Owner.');
    }

    for (const guild of client.guilds.cache.values()) {
      try {
        const config = getGuild(guild.id);
        // The full member scan only matters while the trap can ban members.
        const report = await runPermissionCheck(guild, { deep: config.enabled });
        await sendPermissionReport(client, report);
        await refreshSticky(client, guild, { force: false });
      } catch (err) {
        console.error(`[ready] Startup check failed for guild ${guild.id}: ${err.stack ?? err}`);
      }
    }

    await save();
    console.log('[ready] Startup complete.');
  },
};
