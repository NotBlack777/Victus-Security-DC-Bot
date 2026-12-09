'use strict';

const { getGuild, save, touch } = require('./config');
const ui = require('./ui');
const { fetchTextChannel } = require('./resolve');
const { SerialQueue } = require('./queue');

/**
 * Sticky trap panel: keeps the warning panel at the bottom of the configured
 * channel, re-posts it when deleted, and edits the live "Caught" counter.
 * Every new message in the channel removes the old panel and posts a fresh one
 * straight away (no timer and no delay). All operations go through a serial
 * queue so concurrent work never posts duplicate panels.
 */

const stickyQueue = new SerialQueue({ delayMs: 0, name: 'sticky' });

// Our own deletes must not trigger the messageDelete handler (it would repost twice).
// Entries expire so a failed delete can never grow the map forever.
const EXPECTED_DELETE_TTL = 60_000;
const expectedDeletes = new Map();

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
 * Keep the embed last: a new message in the embed channel deletes the old
 * embed and posts a fresh one immediately.
 * @param {import('discord.js').Client} client
 * @param {import('discord.js').Guild} guild
 * @param {string} channelId
 */
function scheduleSticky(client, guild, channelId) {
  if (!client || !guild || !channelId) return Promise.resolve(null);
  const config = getGuild(guild.id);
  if (!config.enabled) return Promise.resolve(null);
  if (!config.embedChannelId || config.embedChannelId !== channelId) return Promise.resolve(null);

  return refreshSticky(client, guild, { force: true, moveToBottom: true });
}

// A burst of messages asks for many reposts. Only the newest one is needed, so
// queued moves that are already superseded do no Discord API work at all.
let pendingMoves = 0;

function refreshSticky(client, guild, options = {}) {
  if (!guild) return Promise.resolve(null);
  if (options.moveToBottom) pendingMoves += 1;

  return stickyQueue.enqueue(() => {
    if (options.moveToBottom) {
      pendingMoves = Math.max(0, pendingMoves - 1);
      // A newer message already asked for another repost: skip this one.
      if (pendingMoves > 0) return null;
    }
    return runRefresh(client, guild, options);
  }).catch((err) => {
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

  if (!moveToBottom) {
    try {
      await message.edit(ui.message(ui.trapPanel(client, config.stats.totalCaught, config.triggerMode)));
      return message;
    } catch (err) {
      // The tracked message may predate Components V2 or be otherwise uneditable.
      // Drop it and post a fresh panel instead of leaving a stale warning.
      console.warn(`[sticky] Could not edit panel in ${guild.id}: ${err.message}; re-posting.`);
      rememberExpectedDelete(message.id);
      await message.delete().catch(() => {});
      return postEmbed(client, guild, channel, config);
    }
  }

  // A new message arrived: remove the old panel and post a fresh one at the bottom.
  rememberExpectedDelete(message.id);
  await message.delete().catch(() => {});
  return postEmbed(client, guild, channel, config);
}

async function postEmbed(client, guild, channel, config) {
  try {
    const sent = await channel.send(ui.message(ui.trapPanel(client, config.stats.totalCaught, config.triggerMode)));
    config.embedChannelId = channel.id;
    config.embedMessageId = sent.id;
    touch(config);
    await save();
    return sent;
  } catch (err) {
    console.error(`[sticky] Could not post panel in guild ${guild.id}: ${err.message}`);
    return null;
  }
}

/**
 * Post a fresh panel in the given channel (used by /embed send), replacing any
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

  const sent = await channel.send(ui.message(ui.trapPanel(client, config.stats.totalCaught, config.triggerMode)));
  config.embedChannelId = channel.id;
  config.embedMessageId = sent.id;
  touch(config);
  await save();
  return sent;
}

/**
 * Remove the tracked panel and stop sticky behaviour.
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
