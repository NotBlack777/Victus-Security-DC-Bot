'use strict';

const { SlashCommandBuilder, MessageFlags, InteractionContextType } = require('discord.js');
const actions = require('../utils/actions');
const { successEmbed, errorEmbed, infoEmbed } = require('../utils/embeds');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('triggermode')
    .setDescription('Choose what triggers the trap: every message, links only, images only, or both')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((subcommand) => subcommand
      .setName('set')
      .setDescription('Change what the trap reacts to')
      .addStringOption((option) => option
        .setName('mode')
        .setDescription('What counts as a trap message')
        .setRequired(true)
        .addChoices(
          { name: 'Every message', value: 'all' },
          { name: 'Links only', value: 'links' },
          { name: 'Images only', value: 'media' },
          { name: 'Links or images', value: 'links_media' },
        )))
    .addSubcommand((subcommand) => subcommand
      .setName('view')
      .setDescription('Show the current trigger mode')),

  required: (interaction) => (interaction.options.getSubcommand() === 'view' ? 'view' : 'owner'),

  async execute(interaction, { client }) {
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'view') {
      const result = await actions.triggerModeView(interaction.guild);
      await interaction.reply({ embeds: [infoEmbed('Trigger mode', result.message)], flags: MessageFlags.Ephemeral });
      return;
    }

    const result = await actions.triggerModeSet(client, interaction.guild, interaction.options.getString('mode', true));
    await interaction.reply({
      embeds: [result.ok ? successEmbed(result.message) : errorEmbed(result.message)],
      flags: MessageFlags.Ephemeral,
    });
  },
};
