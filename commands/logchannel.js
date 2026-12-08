'use strict';

const { SlashCommandBuilder, MessageFlags, InteractionContextType } = require('discord.js');
const actions = require('../utils/actions');
const { successEmbed, errorEmbed, infoEmbed } = require('../utils/embeds');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('logchannel')
    .setDescription('Manage the channel that receives every trap log')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((subcommand) => subcommand
      .setName('set')
      .setDescription('Send trap logs to a channel')
      .addChannelOption((option) => option
        .setName('channel')
        .setDescription('Log channel')
        .setRequired(true)))
    .addSubcommand((subcommand) => subcommand
      .setName('remove')
      .setDescription('Stop sending trap logs'))
    .addSubcommand((subcommand) => subcommand
      .setName('view')
      .setDescription('Show the current log channel')),

  required: (interaction) => (interaction.options.getSubcommand() === 'view' ? 'view' : 'owner'),

  async execute(interaction) {
    const guild = interaction.guild;
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'view') {
      const result = await actions.logChannelView(guild);
      await interaction.reply({ embeds: [infoEmbed('Log channel', result.message)], flags: MessageFlags.Ephemeral });
      return;
    }

    if (subcommand === 'set') {
      const channel = interaction.options.getChannel('channel', true);
      const result = await actions.logChannelSet(guild, channel.id);
      await interaction.reply({
        embeds: [result.ok ? successEmbed(result.message) : errorEmbed(result.message)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const result = await actions.logChannelRemove(guild);
    await interaction.reply({
      embeds: [result.ok ? successEmbed(result.message) : errorEmbed(result.message)],
      flags: MessageFlags.Ephemeral,
    });
  },
};
