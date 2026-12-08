'use strict';

const { Events, ChannelType } = require('discord.js');
const { handleDirectMessage } = require('../utils/dmCommands');
const { queueTrapMessage } = require('../utils/trap');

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

      if (!message.inGuild()) return;
      await queueTrapMessage(client, message);
    } catch (err) {
      console.error(`[messageCreate] ${err?.stack ?? err}`);
    }
  },
};
