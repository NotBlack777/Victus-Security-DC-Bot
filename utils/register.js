'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Routes } = require('discord.js');

/**
 * Register every slash command once, with as few Discord requests as possible.
 *
 * Discord shows a command twice when the same name exists both globally and in
 * the guild. So after registering in one scope, every other scope is cleared:
 *   - GUILD_ID set: commands live in that guild, global and other guilds clear.
 *   - GUILD_ID unset: commands are global, every guild copy clears.
 *
 * Speed rules:
 *   - One bulk PUT for the whole command set, never one PUT per command.
 *   - The command set hash, the scope and the scopes already cleared are saved
 *     in registration.json. A normal boot with no change sends no request.
 *   - Every duplicate scope is cleared in one parallel round.
 *   - FORCE_REGISTER=true skips the saved state and sends every request again.
 *
 * The logged-in bot user ID is the application ID, so CLIENT_ID is not needed.
 */

const STATE_PATH = path.join(__dirname, '..', 'registration.json');
const STATE_VERSION = 1;
const BOOT_AT = Date.now() - Math.round(process.uptime() * 1000);

function scopeKey(guildId) {
  return guildId ? `guild:${guildId}` : 'global';
}

function hashCommands(body) {
  return crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 32);
}

/** FORCE_REGISTER accepts 1, true, yes or on. Anything else means off. */
function forceRequested(env) {
  return /^(1|true|yes|on)$/i.test((env.FORCE_REGISTER || '').trim());
}

function readState(statePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (err) {
    return null;
  }
}

function writeState(statePath, state) {
  try {
    const tempPath = `${statePath}.${process.pid}.tmp`;
    fs.writeFileSync(tempPath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    fs.renameSync(tempPath, statePath);
    return true;
  } catch (err) {
    console.warn(`[commands] Could not save ${path.basename(statePath)}: ${err.message}`);
    return false;
  }
}

/** Clear one scope. Read first: an already empty scope needs no write. */
async function clearCommands(rest, route) {
  const existing = await rest.get(route);
  if (!Array.isArray(existing) || existing.length === 0) return false;
  await rest.put(route, { body: [] });
  return true;
}

/**
 * Register the commands of `client` and clear every duplicate scope.
 * @param {import('discord.js').Client} client
 * @param {{ statePath?: string, env?: object, force?: boolean }} [options]
 * @returns {Promise<object>} a short summary for logs and tests
 */
async function registerCommands(client, options = {}) {
  if (!client.user) throw new Error('Client is not ready; cannot register commands.');

  const env = options.env || process.env;
  const statePath = options.statePath || STATE_PATH;
  const force = options.force === undefined ? forceRequested(env) : Boolean(options.force);
  const startedAt = Date.now();

  const body = [...client.commands.values()].map((command) => command.data.toJSON());
  const guildId = (env.GUILD_ID || '').trim();
  const applicationId = client.user.id;
  const hash = hashCommands(body);
  const target = scopeKey(guildId);

  const saved = readState(statePath);
  const unchanged = Boolean(saved)
    && saved.applicationId === applicationId
    && saved.scope === target
    && saved.hash === hash;
  const skipRegister = !force && unchanged;

  let requests = 0;
  const rest = {
    get(route) {
      requests += 1;
      return client.rest.get(route);
    },
    put(route, payload) {
      requests += 1;
      return client.rest.put(route, payload);
    },
  };

  let active = null;

  // 1. Register in the target scope, or reuse the saved result.
  if (skipRegister) {
    active = guildId ? 'guild' : 'global';
    console.log(`[commands] ${body.length} command(s) unchanged since the last boot; no registration request.`);
  } else if (guildId) {
    try {
      await rest.put(Routes.applicationGuildCommands(applicationId, guildId), { body });
      active = 'guild';
      console.log(`[commands] Registered ${body.length} guild command(s) in ${guildId}.`);
    } catch (err) {
      console.warn(`[commands] Guild registration in ${guildId} failed (${err.message}); falling back to global commands.`);
    }
  }

  if (!active) {
    await rest.put(Routes.applicationCommands(applicationId), { body });
    active = 'global';
    console.log(`[commands] Registered ${body.length} global command(s).`);
  }

  // 2. Clear every other scope so each command appears only once in Discord.
  const scopes = [];
  if (active === 'guild') {
    scopes.push({ key: 'global', route: Routes.applicationCommands(applicationId) });
  }
  for (const guild of client.guilds.cache.values()) {
    if (active === 'guild' && guild.id === guildId) continue;
    scopes.push({ key: scopeKey(guild.id), route: Routes.applicationGuildCommands(applicationId, guild.id) });
  }

  const knownClean = new Set(Array.isArray(saved?.cleanScopes) ? saved.cleanScopes : []);
  const pending = force ? scopes : scopes.filter((scope) => !knownClean.has(scope.key));
  const results = await Promise.allSettled(pending.map((scope) => clearCommands(rest, scope.route)));

  const cleanScopes = new Set();
  const pendingKeys = new Set(pending.map((scope) => scope.key));
  for (const scope of scopes) {
    if (!pendingKeys.has(scope.key)) cleanScopes.add(scope.key);
  }

  let cleared = 0;
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      cleanScopes.add(pending[index].key);
      if (result.value) cleared += 1;
      return;
    }
    console.warn(`[commands] Could not clear a duplicate command scope: ${result.reason?.message ?? result.reason}`);
  });

  if (cleared > 0) {
    console.log(`[commands] Cleared ${cleared} duplicate command scope(s); each command appears once.`);
  }

  // 3. Save the result so the next boot with the same files sends no request.
  writeState(statePath, {
    version: STATE_VERSION,
    applicationId,
    scope: target,
    hash,
    cleanScopes: [...cleanScopes].sort(),
    updatedAt: new Date().toISOString(),
  });

  const elapsedMs = Date.now() - startedAt;
  const sinceBootMs = Date.now() - BOOT_AT;
  console.log(`[commands] Registration ${skipRegister ? 'skipped' : 'done'} in ${elapsedMs} ms (${sinceBootMs} ms after boot) with ${requests} Discord request(s).`);

  return {
    skipped: skipRegister,
    scope: target,
    count: body.length,
    hash,
    requests,
    cleared,
    elapsedMs,
    sinceBootMs,
  };
}

module.exports = { registerCommands, STATE_PATH };
