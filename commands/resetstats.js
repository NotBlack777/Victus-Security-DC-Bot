'use strict';

const { SlashCommandBuilder, InteractionContextType } = require('discord.js');
const actions = require('../utils/actions');
const { confirmPrompt } = require('../utils/confirm');
const { successEmbed } = require('../utils/embeds');

module.exports = {
  // A separate command, not a `/stats` subcommand: Discord forces users to pick
  // a subcommand once one exists, which would break bare `/stats`.
  data: new SlashCommandBuilder()
    .setName('resetstats')
    .setDescription('Reset the trap counters to zero (all-time, today, this week and the last 5)')
    .setContexts(InteractionContextType.Guild),

  required: () => 'owner',

  async execute(interaction, { client }) {
    const confirmed = await confirmPrompt(interaction, {
      title: 'Reset the trap counters?',
      description: 'All-time, today, this week and the last 5 caught list for this server will be set back to zero. The trap itself stays on or off as it is now.',
      confirmLabel: 'Reset counters',
    });
    if (!confirmed) return;

    const result = await actions.resetStats(client, interaction.guild);
    await interaction.editReply({ embeds: [successEmbed(result.message)], components: [] });
  },
};
