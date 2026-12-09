'use strict';

require('dotenv').config();

const fs = require('node:fs');
const path = require('node:path');
const { Client, Collection, GatewayIntentBits, Partials } = require('discord.js');
const { initConfig, save } = require('./utils/config');

/* -------------------------------------------------------------------------- */
/* Process-level failsafes                                                     */
/* -------------------------------------------------------------------------- */

process.on('unhandledRejection', (reason) => {
  console.error('[process] Unhandled promise rejection:', reason);
});

process.on('uncaughtException', (error) => {
  console.error('[process] Uncaught exception, exiting:', error);
  process.exit(1);
});

/* -------------------------------------------------------------------------- */
/* Environment                                                                 */
/* -------------------------------------------------------------------------- */

const readEnv = (name) => (process.env[name] || '').trim();

// The bot user ID is the application ID, so no CLIENT_ID is needed.
const token = readEnv('DISCORD_TOKEN');
const missing = ['DISCORD_TOKEN', 'SUPER_OWNER_ID'].filter((name) => !readEnv(name));
if (missing.length > 0) {
  console.error(`[startup] Missing required environment variable(s): ${missing.join(', ')}. Copy .env.example to .env and fill it in.`);
  process.exit(1);
}
if (!readEnv('GUILD_ID')) {
  console.warn('[startup] GUILD_ID is not set; slash commands are registered globally (Discord may take up to an hour to show them).');
}
if (!readEnv('INVITE_URL')) {
  console.warn('[startup] INVITE_URL is not set; soft-ban DMs will tell users to ask an admin for an invite.');
}

/* -------------------------------------------------------------------------- */
/* Client                                                                      */
/* -------------------------------------------------------------------------- */

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages,
  ],
  partials: [Partials.Channel, Partials.Message],
  allowedMentions: { parse: ['users'], repliedUser: false },
});

client.commands = new Collection();

function loadModules(directory, handleModule) {
  if (!fs.existsSync(directory)) return;
  const files = fs.readdirSync(directory).filter((name) => name.endsWith('.js')).sort();
  for (const file of files) {
    const filePath = path.join(directory, file);
    try {
      handleModule(require(filePath), filePath);
    } catch (err) {
      console.error(`[startup] Failed to load ${file}: ${err.message}`);
    }
  }
}

loadModules(path.join(__dirname, 'commands'), (command, filePath) => {
  if (!command?.data?.name || typeof command.execute !== 'function') {
    console.warn(`[startup] Skipping invalid command module ${path.basename(filePath)}.`);
    return;
  }
  client.commands.set(command.data.name, command);
});

loadModules(path.join(__dirname, 'events'), (event, filePath) => {
  if (!event?.name || typeof event.execute !== 'function') {
    console.warn(`[startup] Skipping invalid event module ${path.basename(filePath)}.`);
    return;
  }
  const handler = (...args) => {
    Promise.resolve(event.execute(client, ...args)).catch((err) => {
      console.error(`[event:${event.name}] ${err?.stack ?? err}`);
    });
  };
  if (event.once) client.once(event.name, handler);
  else client.on(event.name, handler);
});

/* -------------------------------------------------------------------------- */
/* Config                                                                      */
/* -------------------------------------------------------------------------- */

const { warnings } = initConfig();
client.startupWarnings = warnings;
for (const warning of warnings) console.warn(`[config] ${warning}`);
void save();

/* -------------------------------------------------------------------------- */
/* Login                                                                       */
/* -------------------------------------------------------------------------- */

client.login(token).catch((err) => {
  console.error(`[startup] Login failed: ${err.message}`);
  process.exit(1);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    console.log(`[shutdown] Received ${signal}; closing gateway connection.`);
    try {
      client.destroy();
    } catch {
      // Ignore shutdown errors.
    }
    process.exit(0);
  });
}
