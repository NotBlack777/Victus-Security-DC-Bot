'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');

function resyncRow(guildId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`status:resync:${guildId}`)
      .setLabel('Resync')
      .setEmoji('🔄')
      .setStyle(ButtonStyle.Primary),
  );
}

module.exports = { resyncRow };
