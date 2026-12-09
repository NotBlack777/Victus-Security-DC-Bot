'use strict';

require('dotenv').config();

const fs = require('node:fs');
const path = require('node:path');
const { Client, Collection, Events, GatewayIntentBits, Partials } = require('discord.js');
const { initConfig, save } = require('./utils/config');
const { createLogger, installConsoleLogging } = require('./utils/log');

/* -------------------------------------------------------------------------- */
/* Logging                                                                     */
/* -------------------------------------------------------------------------- */

installConsoleLogging();
const log = createLogger('startup');

/* -------------------------------------------------------------------------- */
/* Environment                                                                 */
/* -------------------------------------------------------------------------- */

const readEnv = (name) => (process.env[name] || '').trim();

// The bot user ID is the application ID, so no CLIENT_ID is needed.
const token = readEnv('DISCORD_TOKEN');
const missing = ['DISCORD_TOKEN', 'SUPER_OWNER_ID'].filter((name) => !readEnv(name));
if (missing.length > 0) {
  log.error(`Missing required environment variable(s): ${missing.join(', ')}. Copy .env.example to .env and fill it in.`);
  process.exit(1);
}
if (!readEnv('GUILD_ID')) {
  log.warn('GUILD_ID is not set; slash commands are registered globally (Discord may take up to an hour to show them).');
}
if (!readEnv('INVITE_URL')) {
  log.warn('INVITE_URL is not set; soft-ban DMs will tell users to ask an admin for an invite.');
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
      log.error(`Failed to load ${file}: ${err.message}`);
    }
  }
}

loadModules(path.join(__dirname, 'commands'), (command, filePath) => {
  if (!command?.data?.name || typeof command.execute !== 'function') {
    log.warn(`Skipping invalid command module ${path.basename(filePath)}.`);
    return;
  }
  client.commands.set(command.data.name, command);
});

loadModules(path.join(__dirname, 'events'), (event, filePath) => {
  if (!event?.name || typeof event.execute !== 'function') {
    log.warn(`Skipping invalid event module ${path.basename(filePath)}.`);
    return;
  }
  const handler = (...args) => {
    Promise.resolve(event.execute(client, ...args)).catch((err) => {
      log.error(`[event:${event.name}] ${err?.stack ?? err}`);
    });
  };
  if (event.once) client.once(event.name, handler);
  else client.on(event.name, handler);
});

/* -------------------------------------------------------------------------- */
/* Gateway connection state                                                    */
/* -------------------------------------------------------------------------- */

client.on(Events.ShardDisconnect, (event, shardId) => {
  log.warn(`Gateway disconnected (shard ${shardId}, code ${event?.code ?? 'unknown'}). Reconnecting automatically.`);
});

client.on(Events.ShardReconnecting, (shardId) => {
  log.warn(`Gateway reconnecting (shard ${shardId}).`);
});

client.on(Events.ShardResume, (shardId, replayed) => {
  log.info(`Gateway resumed (shard ${shardId}, ${replayed} event(s) replayed).`);
});

client.on(Events.ShardError, (error, shardId) => {
  log.error(`Gateway error on shard ${shardId}: ${error?.stack ?? error}`);
});

/* -------------------------------------------------------------------------- */
/* Config                                                                      */
/* -------------------------------------------------------------------------- */

const { warnings } = initConfig();
client.startupWarnings = warnings;
for (const warning of warnings) log.warn(`[config] ${warning}`);
void save();

/* -------------------------------------------------------------------------- */
/* Shutdown                                                                    */
/* -------------------------------------------------------------------------- */

let shuttingDown = false;

async function shutdown(reason, code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(`Shutting down (${reason}); saving the config and closing the gateway connection.`);
  try {
    await save();
  } catch (err) {
    log.error(`Could not save the config during shutdown: ${err.message}`);
  }
  try {
    client.destroy();
  } catch {
    // Ignore shutdown errors.
  }
  process.exit(code);
}

process.on('unhandledRejection', (reason) => {
  log.error(`Unhandled promise rejection: ${reason?.stack ?? reason}`);
});

process.on('uncaughtException', (error) => {
  log.error(`Uncaught exception: ${error?.stack ?? error}`);
  void shutdown('uncaughtException', 1);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    void shutdown(signal);
  });
}

/* -------------------------------------------------------------------------- */
/* Login                                                                       */
/* -------------------------------------------------------------------------- */

client.login(token).catch((err) => {
  log.error(`Login failed: ${err.message}`);
  void shutdown('login failed', 1);
});
