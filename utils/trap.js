'use strict';

const { getGuild, recordCatch, save } = require('./config');
const { COLORS, trapLogEmbed, removalDmEmbed } = require('./embeds');
const { SerialQueue, sleep } = require('./queue');
const { refreshSticky } = require('./sticky');
const { dmSuperOwner } = require('./notify');
const { fetchTextChannel } = require('./resolve');
const { truncate } = require('./format');

/**
 * Anti-spam-bot trap.
 *
 * A message in a configured ban channel from someone without a whitelisted
 * role leads to a soft ban:
 *   1. safety checks (member fetch, owner, role hierarchy, bannable)
 *   2. DM the user with recovery instructions
 *   3. ban with deleteMessageSeconds = 604800 (wipes 7 days of spam)
 *   4. immediate unban (with retries)
 *   5. counters, sticky embed counter, log entry
 *
 * Catches are processed through a serial queue so a raid does not exhaust the
 * REST rate limits.
 */

const trapQueue = new SerialQueue({ delayMs: 750, name: 'trap' });

const DELETE_SECONDS = 604800;
const UNBAN_ATTEMPTS = 3;

function queueTrapMessage(client, message) {
  // Cheap pre-filter so unrelated guild messages never enter the queue.
  if (!message?.guild) return Promise.resolve(null);
  if (!message.author || message.author.id === client.user?.id) return Promise.resolve(null);

  const config = getGuild(message.guild.id);
  if (!config.enabled) return Promise.resolve(null);
  if (!config.banChannels.includes(message.channelId)) return Promise.resolve(null);

  return trapQueue.enqueue(() => runTrap(client, message)).catch((err) => {
    console.error(`[trap] Unhandled error for message ${message?.id}: ${err?.stack ?? err}`);
    return null;
  });
}

/**
 * @param {import('discord.js').Client} client
 * @param {import('discord.js').Message} message
 */
async function runTrap(client, message) {
  const guild = message.guild;
  const channel = message.channel;
  if (!guild || !channel) return null;

  const config = getGuild(guild.id);
  if (!config.enabled) return null;
  if (!config.banChannels.includes(channel.id)) return null;

  const author = message.author;
  if (!author) return null;
  // The bot never acts on its own messages.
  if (author.id === client.user.id) return null;

  const snapshot = {
    messageId: message.id,
    content: message.content ?? '',
    attachments: [...(message.attachments?.values?.() ?? [])].map((file) => ({ name: file.name, url: file.url })),
    createdAt: message.createdTimestamp,
    channelId: channel.id,
    channelName: channel.name ?? 'unknown',
  };

  const member = await guild.members.fetch({ user: author.id, force: true }).catch(() => null);
  if (!member) {
    return skipCatch(client, config, guild, author, snapshot, 'The member could not be fetched (they may have already left).');
  }

  // Whitelisted roles are the only exemption besides the bot itself.
  const roleIds = [...member.roles.cache.keys()];
  const isWhitelisted = roleIds.some((roleId) => config.whitelistRoles.includes(roleId));
  if (isWhitelisted) return null;
  if (guild.ownerId === author.id) {
    return skipCatch(client, config, guild, author, snapshot, 'The author is the server owner and can never be banned.');
  }
  const me = guild.members.me ?? await guild.members.fetchMe().catch(() => null);
  if (!me) {
    return skipCatch(client, config, guild, author, snapshot, 'The bot member could not be resolved in this guild.');
  }
  if (me.roles.highest.comparePositionTo(member.roles.highest) <= 0) {
    return skipCatch(client, config, guild, author, snapshot, `The member's top role (${member.roles.highest.name}) is at or above the bot's top role (${me.roles.highest.name}); Administrator does not override role hierarchy.`);
  }
  if (!member.bannable) {
    return skipCatch(client, config, guild, author, snapshot, 'Discord reports member.bannable = false for this member.');
  }

  // 1. DM first so the user learns what happened before they lose access.
  const dmDelivered = await sendRemovalDm(client, author, guild);

  // 2. Ban and wipe 7 days of messages across every channel.
  let banned = false;
  let banError = null;
  try {
    await guild.members.ban(author.id, {
      deleteMessageSeconds: DELETE_SECONDS,
      reason: `Security trap: message in #${snapshot.channelName} (${author.username})`,
    });
    banned = true;
  } catch (err) {
    banError = err.message;
    console.error(`[trap] Ban failed for ${author.id} in ${guild.id}: ${err.message}`);
  }

  // 3. Immediate unban = soft ban.
  let unbanned = false;
  let unbanError = null;
  if (banned) {
    for (let attempt = 1; attempt <= UNBAN_ATTEMPTS; attempt += 1) {
      try {
        await guild.members.unban(author.id, 'Soft ban: automatic unban after security trap');
        unbanned = true;
        break;
      } catch (err) {
        unbanError = err.message;
        if (attempt < UNBAN_ATTEMPTS) await sleep(1500 * attempt);
      }
    }
  }

  if (banned && !unbanned) {
    console.error(`[trap] LOUD: unban failed for ${author.id} in ${guild.id}: ${unbanError}`);
    await dmSuperOwner(client, {
      content: [
        `🚨 **UNBAN FAILED** in **${guild.name}** (\`${guild.id}\`)`,
        `User: ${author.username} (\`${author.id}\`)`,
        `The user is currently banned. Manual unban required.`,
        `Error: ${truncate(unbanError || 'unknown error', 500)}`,
      ].join('\n'),
    });
  }

  // 4. Counters + sticky embed counter.
  if (banned) {
    recordCatch(guild.id, {
      userId: author.id,
      username: author.username,
      channelId: channel.id,
      channelName: snapshot.channelName,
    });
    await save();
    await refreshSticky(client, guild, { force: true, moveToBottom: true });
  }

  // 5. Log entry.
  await sendTrapLog(client, config, guild, {
    author,
    member,
    snapshot,
    banned,
    banError,
    unbanned,
    unbanError,
    dmDelivered,
  });

  return { userId: author.id, banned, unbanned, dmDelivered };
}

async function sendRemovalDm(client, author, guild) {
  const inviteUrl = (process.env.INVITE_URL || '').trim();
  try {
    await author.send({ embeds: [removalDmEmbed(client, guild, inviteUrl || null)] });
    return true;
  } catch (err) {
    // Closed DMs are expected; ignore and continue.
    return false;
  }
}

async function skipCatch(client, config, guild, author, snapshot, reason) {
  console.warn(`[trap] Skipped ${author.id} in ${guild.name} (${guild.id}): ${reason}`);
  await sendTrapLog(client, config, guild, {
    author,
    member: null,
    snapshot,
    banned: false,
    banError: reason,
    unbanned: false,
    unbanError: null,
    dmDelivered: false,
    skipped: reason,
  });
  return { skipped: reason };
}

async function sendTrapLog(client, config, guild, data) {
  if (!config.logChannelId) return;
  const channel = await fetchTextChannel(guild, config.logChannelId);
  if (!channel) return;

  const embed = trapLogEmbed({ guild, ...data });
  if (data.skipped) {
    embed.setColor(COLORS.warning);
    embed.setTitle('⚠️ Security trap skipped');
    embed.addFields({ name: 'Skip reason', value: truncate(data.skipped, 900) });
  }

  await channel.send({ embeds: [embed] }).catch((err) => {
    console.error(`[trap] Could not write log to ${channel.id}: ${err.message}`);
  });
}

function queueSize() {
  return trapQueue.pending;
}

module.exports = { queueTrapMessage, runTrap, queueSize, DELETE_SECONDS };
