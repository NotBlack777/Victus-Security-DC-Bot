'use strict';

const { Routes } = require('discord.js');

/**
 * Register every slash command once.
 *
 * Discord shows a command twice when the same name exists both globally and in
 * the guild. So after registering in one scope, every other scope is cleared:
 *   - GUILD_ID set: commands live in that guild, global and other guilds clear.
 *   - GUILD_ID unset: commands are global, every guild copy clears.
 *
 * The logged-in bot user ID is the application ID, so CLIENT_ID is not needed.
 * @param {import('discord.js').Client} client
 */

async function clearCommands(client, route) {
  try {
    // Read first: an already empty scope needs no write, which saves a REST call
    // on every boot and keeps the command rate-limit budget for real work.
    const existing = await client.rest.get(route);
    if (!Array.isArray(existing) || existing.length === 0) return;
    await client.rest.put(route, { body: [] });
  } catch (err) {
    console.warn(`[commands] Could not clear a duplicate command scope: ${err.message}`);
  }
}

async function registerCommands(client) {
  if (!client.user) throw new Error('Client is not ready; cannot register commands.');

  const body = [...client.commands.values()].map((command) => command.data.toJSON());
  const guildId = (process.env.GUILD_ID || '').trim();
  const applicationId = client.user.id;
  let guildRegistered = false;

  if (guildId) {
    try {
      await client.rest.put(Routes.applicationGuildCommands(applicationId, guildId), { body });
      guildRegistered = true;
      console.log(`[commands] Registered ${body.length} guild command(s) in ${guildId}.`);
    } catch (err) {
      console.warn(`[commands] Guild registration in ${guildId} failed (${err.message}); falling back to global commands.`);
    }
  }

  if (!guildRegistered) {
    await client.rest.put(Routes.applicationCommands(applicationId), { body });
    console.log(`[commands] Registered ${body.length} global command(s).`);
  }

  // Remove the other scope so each command appears only once in Discord.
  if (guildRegistered) {
    await clearCommands(client, Routes.applicationCommands(applicationId));
    for (const guild of client.guilds.cache.values()) {
      if (guild.id !== guildId) {
        await clearCommands(client, Routes.applicationGuildCommands(applicationId, guild.id));
      }
    }
  } else {
    for (const guild of client.guilds.cache.values()) {
      await clearCommands(client, Routes.applicationGuildCommands(applicationId, guild.id));
    }
  }
  console.log('[commands] Cleared duplicate command scopes; each command appears once.');
}

module.exports = { registerCommands };
