'use strict';

const { Routes } = require('discord.js');

/**
 * Register every slash command. Guild registration is instant when GUILD_ID is
 * set; otherwise commands are registered globally (Discord may take a while to
 * propagate them).
 * @param {import('discord.js').Client} client
 */
async function registerCommands(client) {
  if (!client.user) throw new Error('Client is not ready; cannot register commands.');

  const body = [...client.commands.values()].map((command) => command.data.toJSON());
  const guildId = (process.env.GUILD_ID || '').trim();

  // CLIENT_ID is the application ID from .env. Only use it when it matches the
  // logged-in bot, so a stale value can never register commands on another app.
  const configuredClientId = (process.env.CLIENT_ID || '').trim();
  const clientId = configuredClientId === client.user.id ? configuredClientId : client.user.id;
  if (configuredClientId && configuredClientId !== client.user.id) {
    console.warn('[commands] CLIENT_ID does not match the logged-in bot; registering commands with the bot user ID instead.');
  }

  if (guildId) {
    try {
      await client.rest.put(Routes.applicationGuildCommands(clientId, guildId), { body });
      console.log(`[commands] Registered ${body.length} guild command(s) in ${guildId}.`);
      return;
    } catch (err) {
      console.warn(`[commands] Guild registration in ${guildId} failed (${err.message}); falling back to global commands.`);
    }
  }

  await client.rest.put(Routes.applicationCommands(clientId), { body });
  console.log(`[commands] Registered ${body.length} global command(s).`);
}

module.exports = { registerCommands };
