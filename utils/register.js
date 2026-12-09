'use strict';

const { Routes } = require('discord.js');

/**
 * Register every slash command. Guild registration is instant when GUILD_ID is
 * set; otherwise commands are registered globally (Discord may take a while to
 * propagate them).
 *
 * The logged-in bot user ID is the application ID, so CLIENT_ID is not needed.
 * @param {import('discord.js').Client} client
 */
async function registerCommands(client) {
  if (!client.user) throw new Error('Client is not ready; cannot register commands.');

  const body = [...client.commands.values()].map((command) => command.data.toJSON());
  const guildId = (process.env.GUILD_ID || '').trim();
  const applicationId = client.user.id;

  if (guildId) {
    try {
      await client.rest.put(Routes.applicationGuildCommands(applicationId, guildId), { body });
      console.log(`[commands] Registered ${body.length} guild command(s) in ${guildId}.`);
      return;
    } catch (err) {
      console.warn(`[commands] Guild registration in ${guildId} failed (${err.message}); falling back to global commands.`);
    }
  }

  await client.rest.put(Routes.applicationCommands(applicationId), { body });
  console.log(`[commands] Registered ${body.length} global command(s).`);
}

module.exports = { registerCommands };
