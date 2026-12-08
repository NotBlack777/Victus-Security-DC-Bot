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
      if (message) deleted = await message.delete().then(() => true).catch(() => false);
    }
  }

  config.embedChannelId = null;
  config.embedMessageId = null;
  touch(config);
  await save();
  return deleted;
}

module.exports = { refreshSticky, sendEmbed, removeEmbed };
