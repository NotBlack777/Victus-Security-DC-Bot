'use strict';

/**
 * Shared actions. Every slash command and every Super Owner DM command calls
 * into this module so the behaviour is identical in both places.
 *
 * Result convention:
 *   { ok: boolean, message: string, needsConfirm?: boolean, ...extra }
 */

const { PermissionFlagsBits } = require('discord.js');
const {
  getGlobal,
  getGuild,
  save,
  touch,
  caughtToday,
  caughtThisWeek,
} = require('./config');
const { fetchTextChannel, fetchRole, fetchUser, cleanId } = require('./resolve');
const { refreshSticky, sendEmbed, removeEmbed } = require('./sticky');
const presence = require('./presence');
const { runPermissionCheck } = require('./permissions');
const { truncate } = require('./format');

const ok = (message, extra = {}) => ({ ok: true, message, ...extra });
const fail = (message, extra = {}) => ({ ok: false, message, ...extra });

/* -------------------------------------------------------------------------- */
/* Whitelist                                                                   */
/* -------------------------------------------------------------------------- */

async function cleanupWhitelistRoles(guild) {
  const config = getGuild(guild.id);
  const kept = [];
  const removed = [];

  for (const roleId of config.whitelistRoles) {
    let role = guild.roles.cache.get(roleId);
    if (!role) role = await guild.roles.fetch(roleId).catch(() => null);
    if (role) kept.push(roleId);
    else removed.push(roleId);
  }

  if (removed.length > 0) {
    config.whitelistRoles = kept;
    touch(config);
    await save();
  }
  return removed;
}

async function whitelistAdd(guild, roleId) {
  const role = await fetchRole(guild, roleId);
  if (!role) return fail('That role does not exist in this server.');
  if (role.id === guild.id) return fail('`@everyone` cannot be whitelisted. Create a dedicated role instead.');
  if (role.managed) return fail('Bot/integration managed roles cannot be whitelisted.');

  const config = getGuild(guild.id);
  if (config.whitelistRoles.includes(role.id)) {
    return fail(`<@&${role.id}> is already whitelisted.`);
  }

  config.whitelistRoles.push(role.id);
  touch(config);
  await save();
  return ok(`<@&${role.id}> was added to the whitelist.`, { roleId: role.id });
}

async function whitelistRemove(guild, roleId, { force = false } = {}) {
  const id = cleanId(roleId);
  const config = getGuild(guild.id);

  if (!id || !config.whitelistRoles.includes(id)) {
    return fail('That role is not whitelisted.');
  }
  if (config.whitelistRoles.length === 1 && !force) {
    return {
      ok: false,
      needsConfirm: true,
      message: `Removing <@&${id}> would leave the whitelist empty, so every member (including admins) becomes a trap target. Continue?`,
      roleId: id,
    };
  }

  config.whitelistRoles = config.whitelistRoles.filter((entry) => entry !== id);
  touch(config);
  await save();
  return ok(`<@&${id}> was removed from the whitelist.`, { roleId: id });
}

async function whitelistView(guild) {
  const removed = await cleanupWhitelistRoles(guild);
  const config = getGuild(guild.id);
  return {
    ok: true,
    roles: [...config.whitelistRoles],
    removed,
    message: config.whitelistRoles.length > 0
      ? config.whitelistRoles.map((id) => `<@&${id}>`).join('\n')
      : 'No whitelisted roles. Every member is a trap target while the trap is ON.',
  };
}

/* -------------------------------------------------------------------------- */
/* Ban channels                                                                */
/* -------------------------------------------------------------------------- */

async function cleanupBanChannels(guild) {
  const config = getGuild(guild.id);
  const kept = [];
  const removed = [];

  for (const channelId of config.banChannels) {
    const channel = await fetchTextChannel(guild, channelId);
    if (channel) kept.push(channel.id);
    else removed.push(channelId);
  }

  if (removed.length > 0) {
    config.banChannels = kept;
    touch(config);
    await save();
  }
  return removed;
}

async function banChannelSet(guild, channelId) {
  const channel = await fetchTextChannel(guild, channelId);
  if (!channel) return fail('That channel does not exist in this server or is not a text channel.');

  const config = getGuild(guild.id);
  if (config.banChannels.includes(channel.id)) {
    return fail(`<#${channel.id}> is already a ban channel.`);
  }

  config.banChannels.push(channel.id);
  touch(config);
  await save();
  return ok(`<#${channel.id}> is now a ban channel.`, { channelId: channel.id });
}

async function banChannelRemove(guild, channelId, { force = false } = {}) {
  const id = cleanId(channelId);
  const config = getGuild(guild.id);

  if (!id || !config.banChannels.includes(id)) {
    return fail('That channel is not a ban channel.');
  }
  if (config.banChannels.length === 1 && !force) {
    return {
      ok: false,
      needsConfirm: true,
      message: `Removing <#${id}> would leave the trap with no ban channels and no messages would trigger a soft ban. Continue?`,
      channelId: id,
    };
  }

  config.banChannels = config.banChannels.filter((entry) => entry !== id);
  touch(config);
  await save();
  return ok(`<#${id}> was removed from the ban channels.`, { channelId: id });
}

async function banChannelView(guild) {
  const removed = await cleanupBanChannels(guild);
  const config = getGuild(guild.id);
  return {
    ok: true,
    channels: [...config.banChannels],
    removed,
    message: config.banChannels.length > 0
      ? config.banChannels.map((id) => `<#${id}>`).join('\n')
      : 'No ban channels configured. The trap cannot trigger yet.',
  };
}

/* -------------------------------------------------------------------------- */
/* Log channel                                                                 */
/* -------------------------------------------------------------------------- */

async function logChannelSet(guild, channelId) {
  const channel = await fetchTextChannel(guild, channelId);
  if (!channel) return fail('That channel does not exist in this server or is not a text channel.');

  const config = getGuild(guild.id);
  config.logChannelId = channel.id;
  touch(config);
  await save();
  return ok(`Trap logs will be sent to <#${channel.id}>.`, { channelId: channel.id });
}

async function logChannelRemove(guild) {
  const config = getGuild(guild.id);
  if (!config.logChannelId) return fail('No log channel is configured.');
  const previous = config.logChannelId;
  config.logChannelId = null;
  touch(config);
  await save();
  return ok(`Log channel <#${previous}> was removed.`, { channelId: previous });
}

async function logChannelView(guild) {
  const config = getGuild(guild.id);
  return {
    ok: true,
    channelId: config.logChannelId,
    message: config.logChannelId ? `<#${config.logChannelId}>` : 'No log channel configured (catches are not logged).',
  };
}

/* -------------------------------------------------------------------------- */
/* Sticky trap embed                                                           */
/* -------------------------------------------------------------------------- */

async function embedSend(client, guild, channelId) {
  const channel = await fetchTextChannel(guild, channelId);
  if (!channel) return fail('That channel does not exist in this server or is not a text channel.');

  const me = guild.members.me ?? await guild.members.fetchMe().catch(() => null);
  const permissions = me ? channel.permissionsFor(me) : null;
  if (!permissions || !permissions.has([
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.EmbedLinks,
  ])) {
    return fail(`I cannot send embeds in <#${channel.id}>. Check View Channel, Send Messages and Embed Links.`);
  }

  try {
    const sent = await sendEmbed(client, guild, channel);
    return ok(`Trap embed sent to <#${channel.id}> and sticky tracking is active.`, {
      channelId: channel.id,
      messageId: sent.id,
    });
  } catch (err) {
    return fail(`Failed to send the trap embed: ${truncate(err.message, 300)}`);
  }
}

async function embedRemove(guild) {
  const config = getGuild(guild.id);
  if (!config.embedChannelId) return fail('No trap embed is configured.');

  const channelId = config.embedChannelId;
  let deleted = false;
  try {
    deleted = await removeEmbed(guild);
  } catch (err) {
    return fail(`Failed to remove the trap embed: ${truncate(err.message, 300)}`);
  }
  return ok(deleted
    ? `Trap embed removed from <#${channelId}> and sticky behaviour stopped.`
    : `Sticky tracking stopped. The embed in <#${channelId}> was already gone.`, { channelId });
}

async function embedView(guild) {
  const config = getGuild(guild.id);
  if (!config.embedChannelId) {
    return { ok: true, channelId: null, messageId: null, exists: false, message: 'No trap embed configured. Use `/embed send`.' };
  }

  let exists = false;
  const channel = await fetchTextChannel(guild, config.embedChannelId);
  if (channel && config.embedMessageId) {
    exists = !!(await channel.messages.fetch(config.embedMessageId).catch(() => null));
  }

  return {
    ok: true,
    channelId: config.embedChannelId,
    messageId: config.embedMessageId,
    exists,
    message: [
      `Channel: <#${config.embedChannelId}>`,
      `Message ID: ${config.embedMessageId ? `\`${config.embedMessageId}\`` : '*missing*'}`,
      `State: ${exists ? '✅ present' : '❌ missing (it will be re-posted when the trap is ON)'}`,
      `Sticky: ${config.enabled ? 'active' : 'paused (trap OFF)'}`,
    ].join('\n'),
  };
}

/* -------------------------------------------------------------------------- */
/* Toggle / status / stats                                                     */
/* -------------------------------------------------------------------------- */

async function setEnabled(client, guild, enabled) {
  const config = getGuild(guild.id);
  config.enabled = !!enabled;
  touch(config);
  await save();

  const application = await presence.syncApplication(client, { force: true });

  let report = null;
  if (config.enabled) {
    report = await runPermissionCheck(guild);
    if (!report.ok || report.warnings.length > 0) {
      const { sendPermissionReport } = require('./permissions');
      await sendPermissionReport(client, report);
    }
    await refreshSticky(client, guild, { force: true });
  }

  return {
    ok: true,
    enabled: config.enabled,
    message: config.enabled
      ? 'The trap is now ON. Messages in ban channels trigger a soft ban.'
      : 'The trap is now OFF. Ban channels are ignored and the sticky embed is paused.',
    application,
    report,
  };
}

async function buildStatusReport(client, guild) {
  const config = getGuild(guild.id);
  const expectedPresence = presence.globalLabel();
  const actualPresence = presence.readPresence(client);
  const desiredDescription = presence.desiredDescription();
  const application = await presence.fetchApplication(client);
  const description = application && typeof application.description === 'string'
    ? application.description.trim()
    : null;

  return {
    guildName: guild.name ?? 'unknown',
    enabled: config.enabled,
    expectedPresence,
    actualPresence,
    presenceIcon: actualPresence === 'ON' ? '🟢' : actualPresence === 'OFF' ? '🔴' : '❔',
    presenceMatches: actualPresence === expectedPresence,
    description,
    desiredDescription,
    descriptionMatches: description !== null && description === desiredDescription,
    uptimeMs: client.uptime ?? 0,
    banChannelCount: config.banChannels.length,
    whitelistCount: config.whitelistRoles.length,
    logChannelId: config.logChannelId,
    embedChannelId: config.embedChannelId,
    embedMessageId: config.embedMessageId,
  };
}

async function buildStatsReport(guild) {
  const config = getGuild(guild.id);
  return {
    guildName: guild.name ?? 'unknown',
    total: config.stats.totalCaught,
    today: caughtToday(guild.id),
    week: caughtThisWeek(guild.id),
    recent: config.stats.recent.slice(0, 5),
  };
}

/* -------------------------------------------------------------------------- */
/* Owners and junior admins (Super Owner only)                                 */
/* -------------------------------------------------------------------------- */

async function listPeople(client, ids) {
  return Promise.all(ids.map(async (id) => {
    const user = await fetchUser(client, id);
    return { id, username: user?.username ?? 'unknown user' };
  }));
}

async function addOwner(client, userId) {
  const id = cleanId(userId);
  if (!id) return fail('Provide a valid user ID or mention.');

  const superOwnerId = (process.env.SUPER_OWNER_ID || '').trim();
  if (id === superOwnerId) return fail('That user is the Super Owner and already has full access.');

  const global = getGlobal();
  if (global.owners.includes(id)) return fail('That user is already an added owner.');

  const user = await fetchUser(client, id);
  if (!user) return fail('Could not find a Discord user with that ID.');

  global.owners.push(id);
  await save();
  return ok(`<@${id}> (\`${user.username}\`) is now an Added Owner.`, { userId: id });
}

async function removeOwner(client, userId) {
  const id = cleanId(userId);
  if (!id) return fail('Provide a valid user ID or mention.');

  const global = getGlobal();
  if (!global.owners.includes(id)) return fail('That user is not an added owner.');

  global.owners = global.owners.filter((entry) => entry !== id);
  await save();
  return ok(`<@${id}> is no longer an Added Owner.`, { userId: id });
}

async function listOwners(client) {
  const global = getGlobal();
  const people = await listPeople(client, global.owners);
  return { ok: true, people, message: people.length > 0 ? 'Added Owners are listed below.' : 'No added owners.' };
}

async function addJunior(client, userId) {
  const id = cleanId(userId);
  if (!id) return fail('Provide a valid user ID or mention.');

  const superOwnerId = (process.env.SUPER_OWNER_ID || '').trim();
  if (id === superOwnerId) return fail('That user is the Super Owner and already has full access.');

  const global = getGlobal();
  if (global.juniors.includes(id)) return fail('That user is already a junior admin.');

  const user = await fetchUser(client, id);
  if (!user) return fail('Could not find a Discord user with that ID.');

  global.juniors.push(id);
  await save();
  return ok(`<@${id}> (\`${user.username}\`) is now a Junior Admin (view-only).`, { userId: id });
}

async function removeJunior(client, userId) {
  const id = cleanId(userId);
  if (!id) return fail('Provide a valid user ID or mention.');

  const global = getGlobal();
  if (!global.juniors.includes(id)) return fail('That user is not a junior admin.');

  global.juniors = global.juniors.filter((entry) => entry !== id);
  await save();
  return ok(`<@${id}> is no longer a Junior Admin.`, { userId: id });
}

async function listJuniors(client) {
  const global = getGlobal();
  const people = await listPeople(client, global.juniors);
  return { ok: true, people, message: people.length > 0 ? 'Junior Admins are listed below.' : 'No junior admins.' };
}

module.exports = {
  cleanupWhitelistRoles,
  whitelistAdd,
  whitelistRemove,
  whitelistView,
  cleanupBanChannels,
  banChannelSet,
  banChannelRemove,
  banChannelView,
  logChannelSet,
  logChannelRemove,
  logChannelView,
  embedSend,
  embedRemove,
  embedView,
  setEnabled,
  buildStatusReport,
  buildStatsReport,
  addOwner,
  removeOwner,
  listOwners,
  addJunior,
  removeJunior,
  listJuniors,
};
