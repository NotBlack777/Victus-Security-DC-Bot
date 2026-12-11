'use strict';

const { Events } = require('discord.js');
const { getGuild, save } = require('../utils/config');
const { registerCommands } = require('../utils/register');
const presence = require('../utils/presence');
const { runPermissionCheck, sendPermissionReport } = require('../utils/permissions');
const { refreshSticky } = require('../utils/sticky');
const { dmSuperOwner } = require('../utils/notify');
const ui = require('../utils/ui');
const automod = require('../utils/automod');

module.exports = {
  name: Events.ClientReady,
  once: true,
  async execute(client) {
    const startedAt = Date.now();
    console.log(`[ready] Logged in as ${client.user.tag} — ${client.guilds.cache.size} guild(s).`);

    // Command registration runs next to the rest of the startup work, so a slow
    // request never delays presence, warnings or the trap checks.
    const registration = registerCommands(client).catch((err) => {
      console.error(`[ready] Slash command registration failed: ${err.message}`);
      return null;
    });

    const startup = (async () => {
      try {
        await presence.hydrateDescription(client);
        await presence.syncApplication(client, { force: true });
      } catch (err) {
        console.error(`[ready] Presence/description sync failed: ${err.message}`);
      }
      await automod.recoverRaidResponses(client).catch((err) => {
        console.error(`[ready] Raid response recovery failed: ${err?.stack ?? err}`);
      });

      if (Array.isArray(client.startupWarnings) && client.startupWarnings.length > 0) {
        const delivered = await dmSuperOwner(client, ui.message(ui.startupPanel(client.startupWarnings)));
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
    })();

    await Promise.all([registration, startup]);
    console.log(`[ready] Startup complete in ${Date.now() - startedAt} ms.`);
  },
};
