'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');

/** Neutral Resync button for the status panel. */
function resyncRow(guildId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`status:resync:${guildId}`)
      .setLabel('Resync')
      .setStyle(ButtonStyle.Secondary),
  );
}

module.exports = { resyncRow };
