'use strict';

const fs = require('node:fs');
const { ChannelType } = require('discord.js');

const actions = require('./actions');
const presence = require('./presence');
const embeds = require('./embeds');
const { runPermissionCheck } = require('./permissions');
const { collectPingData } = require('./system');
const { CONFIG_PATH } = require('./config');
const { cleanId } = require('./resolve');
const { truncate } = require('./format');

/**
 * Super Owner DM commands. Commands that act on a guild accept an optional
 * trailing guild ID; with a single guild it is used automatically, and with
 * multiple guilds the bot asks for a numbered selection.
 */

const CONFIRM_TIMEOUT = 30_000;
const SELECT_TIMEOUT = 30_000;

const reply = (message, embed) => message.reply({ embeds: [embed] }).catch(() => null);
const replyText = (message, content) => message.reply({ content }).catch(() => null);
const replyResult = (message, result) => reply(message, result.ok ? embeds.successEmbed(result.message) : embeds.errorEmbed(result.message));

/** Show the action result, asking for a DM confirmation first when the action needs one. */
async function removeWithConfirm(message, result, title, force) {
  if (result.ok || !result.needsConfirm) return replyResult(message, result);

  const confirmed = await confirmDM(message, { title, description: result.message });
  if (!confirmed) return null;
  return replyResult(message, await force());
}

function idsFrom(tokens) {
  return tokens.map((token) => cleanId(token)).filter(Boolean);
}

/** First ID in the list that is a guild the bot is actually in. */
function optionalGuildId(client, ids) {
  for (const id of ids) {
    if (client.guilds.cache.has(id)) return id;
  }
  return null;
}

async function handleDirectMessage(client, message) {
  const superOwnerId = (process.env.SUPER_OWNER_ID || '').trim();
  if (!superOwnerId || message.author?.id !== superOwnerId) return;
  if (message.channel?.type !== ChannelType.DM) return;

  const content = (message.content || '').trim();
  if (!content.startsWith('!') || content === '!') return;

  const tokens = content.slice(1).trim().split(/\s+/).filter(Boolean);
  const command = (tokens.shift() || '').toLowerCase();

  try {
    switch (command) {
      case 'help':
        await reply(message, embeds.helpEmbed(client));
        return;
      case 'servers':
        await reply(message, embeds.serversEmbed(client));
        return;
      case 'ping':
        await commandPing(client, message);
        return;
      case 'toggle':
        await commandToggle(client, message, tokens);
        return;
      case 'status':
        await commandStatus(client, message, tokens);
        return;
      case 'stats':
        await commandStats(client, message, tokens);
        return;
      case 'resetstats':
        await commandResetStats(client, message, tokens);
        return;
      case 'prefix':
        await commandPrefix(client, message, tokens);
        return;
      case 'whitelist':
        await commandWhitelist(client, message, tokens);
        return;
      case 'banchannel':
        await commandBanChannel(client, message, tokens);
        return;
      case 'triggermode':
        await commandTriggerMode(client, message, tokens);
        return;
      case 'logchannel':
        await commandLogChannel(client, message, tokens);
        return;
      case 'embed':
        await commandEmbed(client, message, tokens);
        return;
      case 'owner':
        await commandPeople(client, message, tokens, 'owner');
        return;
      case 'junior':
        await commandPeople(client, message, tokens, 'junior');
        return;
      case 'permcheck':
        await commandPermCheck(client, message, tokens);
        return;
      case 'leave':
        await commandLeave(client, message, tokens);
        return;
      case 'config':
        await commandConfig(message, tokens);
        return;
      case 'resync':
        await commandResync(client, message, tokens);
        return;
      default:
        await reply(message, embeds.errorEmbed(`Unknown command \`!${command}\`. Use \`!help\` for the command list.`, 'Unknown command'));
    }
  } catch (err) {
    console.error(`[dm] !${command} failed: ${err?.stack ?? err}`);
    await replyText(message, 'Something went wrong, check logs.');
  }
}

/* -------------------------------------------------------------------------- */
/* Resolvers and confirmation                                                  */
/* -------------------------------------------------------------------------- */

async function resolveGuild(client, message, guildId) {
  if (guildId) {
    const guild = client.guilds.cache.get(guildId);
    if (!guild) {
      await replyText(message, `I am not in a server with ID \`${guildId}\`.`);
      return null;
    }
    return guild;
  }

  const guilds = [...client.guilds.cache.values()];
  if (guilds.length === 0) {
    await replyText(message, 'I am not in any servers.');
    return null;
  }
  if (guilds.length === 1) return guilds[0];

  const list = guilds
    .map((guild, index) => `**${index + 1}.** ${truncate(guild.name, 60)} — \`${guild.id}\``)
    .join('\n');
  await reply(message, embeds.infoEmbed('Which server?', `${list}\n\nReply with a number (30 seconds).`));

  const selection = await message.channel.awaitMessages({
    filter: (incoming) => incoming.author.id === message.author.id && /^\d{1,3}$/.test(incoming.content.trim()),
    max: 1,
    time: SELECT_TIMEOUT,
  }).then((collected) => collected.first()).catch(() => null);

  if (!selection) {
    await replyText(message, 'No server selected (timed out).');
    return null;
  }

  const index = Number(selection.content.trim()) - 1;
  if (!Number.isInteger(index) || index < 0 || index >= guilds.length) {
    await replyText(message, 'Invalid selection.');
    return null;
  }
  return guilds[index];
}

async function confirmDM(message, { title, description }) {
  await reply(message, embeds.confirmEmbed(
    title,
    `${description}\n\nReply \`confirm\` to continue or \`cancel\` to abort (30 seconds).`,
  ));

  const answer = await message.channel.awaitMessages({
    filter: (incoming) => incoming.author.id === message.author.id && /^(confirm|cancel)$/i.test(incoming.content.trim()),
    max: 1,
    time: CONFIRM_TIMEOUT,
  }).then((collected) => collected.first()).catch(() => null);

  if (!answer) {
    await replyText(message, '⏳ Confirmation expired. Nothing changed.');
    return false;
  }
  if (/^cancel$/i.test(answer.content.trim())) {
    await replyText(message, '❎ Cancelled. Nothing changed.');
    return false;
  }
  return true;
}

/* -------------------------------------------------------------------------- */
/* Commands                                                                   */
/* -------------------------------------------------------------------------- */

async function commandPing(client, message) {
  const sent = await message.reply({ content: '🏓 Pinging…' }).catch(() => null);
  const apiLatency = sent ? sent.createdTimestamp - message.createdTimestamp : null;
  const data = await collectPingData(client, { apiLatency });

  if (sent) await sent.edit({ content: null, embeds: [embeds.pingEmbed(data)] }).catch(() => null);
  else await reply(message, embeds.pingEmbed(data));
}

async function commandToggle(client, message, tokens) {
  const state = (tokens[0] || '').toLowerCase();
  if (state !== 'on' && state !== 'off') {
    await replyText(message, 'Usage: `!toggle on|off [guildId]`');
    return;
  }

  const guild = await resolveGuild(client, message, idsFrom(tokens.slice(1))[0]);
  if (!guild) return;

  const result = await actions.setEnabled(client, guild, state === 'on');

  const lines = [
    result.message,
    '',
    `Presence: ${presence.presenceBadge(result.application?.presenceLabel)}`,
    `Application description: ${presence.describeSync(result.application?.descriptionResult)}`,
  ];
  if (result.enabled && result.report && (!result.report.ok || result.report.warnings.length > 0)) {
    lines.push('', '⚠️ A permission report was sent to your DMs.');
  }

  await reply(message, embeds.successEmbed(lines.join('\n'), result.enabled ? 'Trap ON' : 'Trap OFF'));
}

async function commandStatus(client, message, tokens) {
  const guild = await resolveGuild(client, message, idsFrom(tokens)[0]);
  if (!guild) return;
  const report = await actions.buildStatusReport(client, guild);
  await reply(message, embeds.statusEmbed(report));
}

async function commandStats(client, message, tokens) {
  // `!stats reset` also resets the counters, like `/resetstats`.
  if ((tokens[0] || '').toLowerCase() === 'reset') {
    await commandResetStats(client, message, tokens.slice(1));
    return;
  }

  const guild = await resolveGuild(client, message, idsFrom(tokens)[0]);
  if (!guild) return;
  const report = await actions.buildStatsReport(guild);
  await reply(message, embeds.statsEmbed(report));
}

async function commandResetStats(client, message, tokens) {
  const guild = await resolveGuild(client, message, idsFrom(tokens)[0]);
  if (!guild) return;

  const confirmed = await confirmDM(message, {
    title: 'Reset the trap counters?',
    description: `All-time, today, this week and the last 5 caught list for **${truncate(guild.name, 60)}** will be set back to zero. The trap itself stays as it is.`,
  });
  if (!confirmed) return;

  const result = await actions.resetStats(client, guild);
  await replyResult(message, result);
}

async function commandPrefix(client, message, tokens) {
  const subcommand = (tokens[0] || '').toLowerCase();
  const ids = idsFrom(tokens.slice(1));

  if (subcommand === 'view') {
    const guild = await resolveGuild(client, message, optionalGuildId(client, ids));
    if (!guild) return;
    const result = await actions.prefixView(guild);
    await reply(message, embeds.infoEmbed('Command prefix', result.message));
    return;
  }

  if (subcommand === 'remove') {
    const guild = await resolveGuild(client, message, ids[0]);
    if (!guild) return;
    await replyResult(message, await actions.prefixRemove(guild));
    return;
  }

  if (subcommand !== 'set') {
    await replyText(message, 'Usage: `!prefix set|remove|view <prefix> [guildId]`');
    return;
  }

  // The prefix is not an ID, so take the raw word after `set`.
  const rawPrefix = tokens[1];
  if (!rawPrefix) {
    await replyText(message, 'Usage: `!prefix set <prefix> [guildId]`');
    return;
  }
  const guild = await resolveGuild(client, message, ids[0]);
  if (!guild) return;
  await replyResult(message, await actions.prefixSet(guild, rawPrefix));
}

async function commandWhitelist(client, message, tokens) {
  const subcommand = (tokens[0] || '').toLowerCase();
  const ids = idsFrom(tokens.slice(1));

  if (subcommand === 'view') {
    const guild = await resolveGuild(client, message, optionalGuildId(client, ids));
    if (!guild) return;
    const result = await actions.whitelistView(guild);
    const embed = embeds.infoEmbed(`Whitelisted roles (${result.roles.length})`, result.message);
    if (result.removed.length > 0) {
      embed.addFields({ name: 'Cleaned up deleted roles', value: result.removed.map((id) => `\`${id}\``).join(', ') });
    }
    await reply(message, embed);
    return;
  }

  if (subcommand !== 'add' && subcommand !== 'remove') {
    await replyText(message, 'Usage: `!whitelist add|remove|view <roleId> [guildId]`');
    return;
  }
  if (!ids[0]) {
    await replyText(message, `Usage: \`!whitelist ${subcommand} <roleId> [guildId]\``);
    return;
  }

  const guild = await resolveGuild(client, message, ids[1]);
  if (!guild) return;

  if (subcommand === 'add') {
    const result = await actions.whitelistAdd(guild, ids[0]);
    await replyResult(message, result);
    return;
  }

  await removeWithConfirm(
    message,
    await actions.whitelistRemove(guild, ids[0]),
    'Remove the last whitelisted role?',
    () => actions.whitelistRemove(guild, ids[0], { force: true }),
  );
}

async function commandBanChannel(client, message, tokens) {
  const subcommand = (tokens[0] || '').toLowerCase();
  const ids = idsFrom(tokens.slice(1));

  if (subcommand === 'view') {
    const guild = await resolveGuild(client, message, optionalGuildId(client, ids));
    if (!guild) return;
    const result = await actions.banChannelView(guild);
    const embed = embeds.infoEmbed(`Trap channels (${result.channels.length})`, result.message);
    if (result.removed.length > 0) {
      embed.addFields({ name: 'Cleaned up deleted channels', value: result.removed.map((id) => `\`${id}\``).join(', ') });
    }
    await reply(message, embed);
    return;
  }

  if (subcommand !== 'set' && subcommand !== 'remove') {
    await replyText(message, 'Usage: `!banchannel set|remove|view <channelId> [guildId]`');
    return;
  }
  if (!ids[0]) {
    await replyText(message, `Usage: \`!banchannel ${subcommand} <channelId> [guildId]\``);
    return;
  }

  const guild = await resolveGuild(client, message, ids[1]);
  if (!guild) return;

  if (subcommand === 'set') {
    const result = await actions.banChannelSet(guild, ids[0]);
    await replyResult(message, result);
    return;
  }

  await removeWithConfirm(
    message,
    await actions.banChannelRemove(guild, ids[0]),
    'Remove the last trap channel?',
    () => actions.banChannelRemove(guild, ids[0], { force: true }),
  );
}

async function commandTriggerMode(client, message, tokens) {
  const subcommand = (tokens[0] || '').toLowerCase();
  const ids = idsFrom(tokens.slice(1));

  if (subcommand === 'view') {
    const guild = await resolveGuild(client, message, optionalGuildId(client, ids));
    if (!guild) return;
    const result = await actions.triggerModeView(guild);
    await reply(message, embeds.infoEmbed('Trigger mode', result.message));
    return;
  }

  if (subcommand !== 'set') {
    await replyText(message, 'Usage: `!triggermode set|view <mode> [guildId]`');
    return;
  }

  // The mode is a word, not an ID.
  const mode = tokens[1];
  if (!mode) {
    await replyText(message, 'Usage: `!triggermode set all|links|media|links_media [guildId]`');
    return;
  }

  const guild = await resolveGuild(client, message, ids[0]);
  if (!guild) return;
  await replyResult(message, await actions.triggerModeSet(client, guild, mode));
}

async function commandLogChannel(client, message, tokens) {
  const subcommand = (tokens[0] || '').toLowerCase();
  const ids = idsFrom(tokens.slice(1));

  if (subcommand === 'view') {
    const guild = await resolveGuild(client, message, optionalGuildId(client, ids));
    if (!guild) return;
    const result = await actions.logChannelView(guild);
    await reply(message, embeds.infoEmbed('Log channel', result.message));
    return;
  }

  if (subcommand !== 'set' && subcommand !== 'remove') {
    await replyText(message, 'Usage: `!logchannel set|remove|view <channelId> [guildId]`');
    return;
  }

  if (subcommand === 'remove') {
    const guild = await resolveGuild(client, message, ids[0]);
    if (!guild) return;
    const result = await actions.logChannelRemove(guild);
    await replyResult(message, result);
    return;
  }

  if (!ids[0]) {
    await replyText(message, 'Usage: `!logchannel set <channelId> [guildId]`');
    return;
  }

  const guild = await resolveGuild(client, message, ids[1]);
  if (!guild) return;
  const result = await actions.logChannelSet(guild, ids[0]);
  await replyResult(message, result);
}

async function commandEmbed(client, message, tokens) {
  const subcommand = (tokens[0] || '').toLowerCase();
  const ids = idsFrom(tokens.slice(1));

  if (subcommand === 'send') {
    if (!ids[0]) {
      await replyText(message, 'Usage: `!embed send <channelId> [guildId]`');
      return;
    }
    const guild = await resolveGuild(client, message, ids[1]);
    if (!guild) return;
    const result = await actions.embedSend(client, guild, ids[0]);
    await replyResult(message, result);
    return;
  }

  if (subcommand === 'view') {
    const guild = await resolveGuild(client, message, optionalGuildId(client, ids));
    if (!guild) return;
    const result = await actions.embedView(guild);
    await reply(message, embeds.infoEmbed('Trap embed', result.message));
    return;
  }

  if (subcommand !== 'remove') {
    await replyText(message, 'Usage: `!embed send|remove|view <channelId> [guildId]`');
    return;
  }

  // Accept `!embed remove [channelId] [guildId]`; a lone ID may be either.
  let channelId = null;
  let guildId = null;
  if (ids.length >= 2) {
    channelId = ids[0];
    guildId = ids[1];
  } else if (ids.length === 1) {
    if (client.guilds.cache.has(ids[0])) guildId = ids[0];
    else channelId = ids[0];
  }

  const guild = await resolveGuild(client, message, guildId);
  if (!guild) return;

  const view = await actions.embedView(guild);
  if (!view.channelId) {
    await reply(message, embeds.errorEmbed(view.message));
    return;
  }
  if (channelId && channelId !== view.channelId) {
    await reply(message, embeds.errorEmbed(`The tracked trap embed is in <#${view.channelId}>, not <#${channelId}>. Use \`!embed view\` to inspect it.`));
    return;
  }

  const confirmed = await confirmDM(message, {
    title: 'Remove the trap embed?',
    description: `This deletes the embed in <#${view.channelId}> and stops sticky behaviour until \`!embed send\` is used again.`,
  });
  if (!confirmed) return;

  const result = await actions.embedRemove(guild);
  await replyResult(message, result);
}

async function commandPeople(client, message, tokens, kind) {
  const subcommand = (tokens[0] || '').toLowerCase();

  if (subcommand === 'list') {
    const result = await actions.listPeople(client, kind);
    await reply(message, embeds.peopleEmbed(result));
    return;
  }

  if (subcommand !== 'add' && subcommand !== 'remove') {
    await replyText(message, `Usage: \`!${kind} add|remove|list <userId>\``);
    return;
  }

  const userId = idsFrom(tokens.slice(1))[0];
  if (!userId) {
    await replyText(message, `Usage: \`!${kind} ${subcommand} <userId>\``);
    return;
  }

  await replyResult(message, subcommand === 'add'
    ? await actions.addPerson(client, kind, userId)
    : await actions.removePerson(kind, userId));
}

async function commandPermCheck(client, message, tokens) {
  const guild = await resolveGuild(client, message, idsFrom(tokens)[0]);
  if (!guild) return;
  const report = await runPermissionCheck(guild);
  await reply(message, embeds.permissionEmbed(report));
}

async function commandLeave(client, message, tokens) {
  const guildId = idsFrom(tokens)[0];
  if (!guildId) {
    await replyText(message, 'Usage: `!leave <guildId>`');
    return;
  }

  const guild = client.guilds.cache.get(guildId);
  if (!guild) {
    await replyText(message, `I am not in a server with ID \`${guildId}\`.`);
    return;
  }

  const confirmed = await confirmDM(message, {
    title: 'Leave this server?',
    description: `Leave **${truncate(guild.name, 60)}** (\`${guild.id}\`)? The trap stops protecting it. Its configuration block stays in config.json.`,
  });
  if (!confirmed) return;

  try {
    await guild.leave();
    await replyText(message, `👋 Left **${truncate(guild.name, 60)}** (\`${guild.id}\`).`);
  } catch (err) {
    await replyText(message, `Failed to leave the server: ${truncate(err.message, 300)}`);
  }
}

async function commandConfig(message, tokens) {
  const subcommand = (tokens[0] || '').toLowerCase();
  if (subcommand !== 'export') {
    await replyText(message, 'Usage: `!config export`');
    return;
  }

  if (!fs.existsSync(CONFIG_PATH)) {
    await replyText(message, 'config.json does not exist yet.');
    return;
  }

  try {
    await message.reply({ files: [{ attachment: CONFIG_PATH, name: 'config.json' }] });
  } catch (err) {
    await replyText(message, `Could not send config.json: ${truncate(err.message, 300)}`);
  }
}

async function commandResync(client, message, tokens) {
  const guild = await resolveGuild(client, message, idsFrom(tokens)[0]);
  if (!guild) return;

  const result = await presence.syncApplication(client, { force: true });
  const report = await actions.buildStatusReport(client, guild);

  await message.reply({
    content: `Presence: ${presence.presenceBadge(result.presenceLabel)} • application description ${presence.describeSync(result.descriptionResult)}`,
    embeds: [embeds.statusEmbed(report)],
  }).catch(() => null);
}

module.exports = { handleDirectMessage };
