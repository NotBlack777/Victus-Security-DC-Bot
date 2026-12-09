'use strict';

const { getGuild, save, touch } = require('./config');
const { trapEmbed } = require('./embeds');
const { fetchTextChannel } = require('./resolve');
const { SerialQueue } = require('./queue');

/**
 * Sticky trap embed: keeps the warning embed at the bottom of the configured
 * channel, re-posts it when deleted, and edits the live "Caught" counter.
 * All operations go through a serial queue so concurrent catches never post
 * duplicate embeds.
 */

const stickyQueue = new SerialQueue({ delayMs: 200, name: 'sticky' });

// Our own deletes must not trigger the messageDelete handler (it would repost twice).
// Entries expire so a failed delete can never grow the map forever.
const EXPECTED_DELETE_TTL = 60_000;
const expectedDeletes = new Map();
const pending = new Map();

function rememberExpectedDelete(messageId) {
  expectedDeletes.set(messageId, Date.now());
  const timer = setTimeout(() => expectedDeletes.delete(messageId), EXPECTED_DELETE_TTL);
  if (typeof timer.unref === 'function') timer.unref();
}

/**
 * True once for a message that this module deletes on purpose.
 * @param {string} messageId
 */
function consumeExpectedDelete(messageId) {
  if (!expectedDeletes.has(messageId)) return false;
  expectedDeletes.delete(messageId);
  return true;
}

/**
 * Keep the embed last: after a new message in the embed channel, move the embed
 * back to the bottom. Calls are coalesced per guild so a burst of messages
 * causes one repost, not one per message.
 * @param {import('discord.js').Client} client
 * @param {import('discord.js').Guild} guild
 * @param {string} channelId
 * @param {number} delayMs
 */
function scheduleSticky(client, guild, channelId, delayMs = 1200) {
  if (!client || !guild || !channelId) return;
  const config = getGuild(guild.id);
  if (!config.enabled) return;
  if (!config.embedChannelId || config.embedChannelId !== channelId) return;

  const existing = pending.get(guild.id);
  if (existing) clearTimeout(existing);

  const timer = setTimeout(() => {
    pending.delete(guild.id);
    refreshSticky(client, guild, { moveToBottom: true });
  }, Math.max(0, Number(delayMs) || 0));
  if (typeof timer.unref === 'function') timer.unref();
  pending.set(guild.id, timer);
}

function refreshSticky(client, guild, options = {}) {
  if (!guild) return Promise.resolve(null);
  return stickyQueue.enqueue(() => runRefresh(client, guild, options)).catch((err) => {
    console.error(`[sticky] Refresh failed for guild ${guild.id}: ${err.message}`);
    return null;
  });
}

async function runRefresh(client, guild, { force = false, moveToBottom = false } = {}) {
  const config = getGuild(guild.id);
  if (!config.embedChannelId) return null;
  // While the trap is OFF the sticky embed is not maintained (spec: no sticky reposts).
  if (!config.enabled && !force) return null;

  const channel = await fetchTextChannel(guild, config.embedChannelId);
  if (!channel) {
    console.warn(`[sticky] Embed channel ${config.embedChannelId} in ${guild.id} is missing or not text based.`);
    return null;
  }

  let message = null;
  if (config.embedMessageId) {
    message = await channel.messages.fetch(config.embedMessageId).catch(() => null);
  }

  if (!message) return postEmbed(client, guild, channel, config);

  const last = await channel.messages.fetch({ limit: 1 })
    .then((messages) => messages.first())
    .catch(() => null);
  const isLast = !!last && last.id === message.id;

  if (isLast || !moveToBottom) {
    await message.edit({ embeds: [trapEmbed(client, config.stats.totalCaught)] }).catch((err) => {
      console.warn(`[sticky] Could not edit embed in ${guild.id}: ${err.message}`);
    });
    return message;
  }

  // Push the embed back to the bottom after trap activity.
  rememberExpectedDelete(message.id);
  await message.delete().catch(() => {});
  return postEmbed(client, guild, channel, config);
}

async function postEmbed(client, guild, channel, config) {
  try {
    const sent = await channel.send({ embeds: [trapEmbed(client, config.stats.totalCaught)] });
    config.embedChannelId = channel.id;
    config.embedMessageId = sent.id;
    touch(config);
    await save();
    return sent;
  } catch (err) {
    console.error(`[sticky] Could not post embed in guild ${guild.id}: ${err.message}`);
    return null;
  }
}

/**
 * Post a fresh embed in the given channel (used by /embed send), replacing any
 * previously tracked message.
 */
async function sendEmbed(client, guild, channel) {
  const config = getGuild(guild.id);

  if (config.embedChannelId && config.embedMessageId) {
    const oldChannel = await fetchTextChannel(guild, config.embedChannelId);
    if (oldChannel) {
      const oldMessage = await oldChannel.messages.fetch(config.embedMessageId).catch(() => null);
      if (oldMessage) await oldMessage.delete().catch(() => {});
    }
    config.embedMessageId = null;
  }

  const sent = await channel.send({ embeds: [trapEmbed(client, config.stats.totalCaught)] });
  config.embedChannelId = channel.id;
  config.embedMessageId = sent.id;
  touch(config);
  await save();
  return sent;
}

/**
 * Remove the tracked embed and stop sticky behaviour.
 */
async function removeEmbed(guild) {
  const config = getGuild(guild.id);
  let deleted = false;

  if (config.embedChannelId && config.embedMessageId) {
    const channel = await fetchTextChannel(guild, config.embedChannelId);
    if (channel) {
      const message = await channel.messages.fetch(config.embedMessageId).catch(() => null);
      if (message) {
        rememberExpectedDelete(message.id);
        deleted = await message.delete().then(() => true).catch(() => false);
      }
    }
  }

  config.embedChannelId = null;
  config.embedMessageId = null;
  touch(config);
  await save();
  return deleted;
}

module.exports = { refreshSticky, scheduleSticky, consumeExpectedDelete, sendEmbed, removeEmbed };
