'use strict';

const { SlashCommandBuilder, MessageFlags, InteractionContextType } = require('discord.js');
const actions = require('../utils/actions');
const { statsEmbed } = require('../utils/embeds');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('stats')
    .setDescription('Show caught statistics and the last 5 caught accounts')
    .setContexts(InteractionContextType.Guild),

  required: () => 'view',

  async execute(interaction) {
    const report = await actions.buildStatsReport(interaction.guild);
    await interaction.reply({ embeds: [statsEmbed(report)], flags: MessageFlags.Ephemeral });
  },
};
