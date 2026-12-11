'use strict';

const { Events, ChannelType } = require('discord.js');
const { handleDirectMessage } = require('../utils/dmCommands');
const { handlePrefixMessage } = require('../utils/prefixCommands');
const { queueTrapMessage } = require('../utils/trap');
const { scheduleSticky } = require('../utils/sticky');
const { getGuild } = require('../utils/config');
const automod = require('../utils/automod');

module.exports = {
  name: Events.MessageCreate,
  async execute(client, message) {
    try {
      if (!message?.author || message.author.id === client.user?.id) return;

      if (message.channel?.type === ChannelType.DM) {
        // Ignore bots and never reply to unknown DM authors.
        if (message.author.bot) return;
        await handleDirectMessage(client, message);
        return;
      }

      if (!message.inGuild() || !message.guild) return;

      const config = getGuild(message.guild.id);
      const trapChannel = config.enabled && config.banChannels.includes(message.channelId);

      // Keep the sticky panel at the bottom on EVERY message, trap channels
      // included. The sticky queue is separate from the trap queue, so a ban
      // never blocks the repost.
      const stickyPromise = config.enabled && config.embedChannelId === message.channelId
        ? scheduleSticky(client, message.guild, message.channelId)
        : null;

      // The trap always wins over a prefix command in a trap channel.
      if (trapChannel) {
        await Promise.all([queueTrapMessage(client, message), stickyPromise]);
        return;
      }

      await stickyPromise;

      void automod.handleMessage(message);
      await handlePrefixMessage(client, message);
    } catch (err) {
      console.error(`[messageCreate] ${err?.stack ?? err}`);
    }
  },
};
