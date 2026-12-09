'use strict';

const { Events, ChannelType } = require('discord.js');
const { handleDirectMessage } = require('../utils/dmCommands');
const { handlePrefixMessage } = require('../utils/prefixCommands');
const { queueTrapMessage } = require('../utils/trap');
const { scheduleSticky } = require('../utils/sticky');
const { getGuild } = require('../utils/config');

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

      // The trap always wins over a prefix command in a trap channel.
      const config = getGuild(message.guild.id);
      const trapChannel = config.enabled && config.banChannels.includes(message.channelId);
      await queueTrapMessage(client, message);
      if (trapChannel) return;

      const handled = await handlePrefixMessage(client, message);
      if (handled) return;

      // Keep the sticky panel below the newest message.
      scheduleSticky(client, message.guild, message.channelId);
    } catch (err) {
      console.error(`[messageCreate] ${err?.stack ?? err}`);
    }
  },
};
