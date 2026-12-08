'use strict';

const { SlashCommandBuilder, MessageFlags, InteractionContextType } = require('discord.js');
const actions = require('../utils/actions');
const { confirmPrompt } = require('../utils/confirm');
const { successEmbed, errorEmbed, infoEmbed } = require('../utils/embeds');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('banchannel')
    .setDescription('Manage the trap channels where any message triggers a soft ban')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((subcommand) => subcommand
      .setName('set')
      .setDescription('Add a trap channel')
      .addChannelOption((option) => option
        .setName('channel')
        .setDescription('Channel to use as a trap')
        .setRequired(true)))
    .addSubcommand((subcommand) => subcommand
      .setName('remove')
      .setDescription('Remove a trap channel')
      .addChannelOption((option) => option
        .setName('channel')
        .setDescription('Channel to remove')
        .setRequired(true)))
    .addSubcommand((subcommand) => subcommand
      .setName('view')
      .setDescription('List all trap channels')),

  required: (interaction) => (interaction.options.getSubcommand() === 'view' ? 'view' : 'owner'),

  async execute(interaction) {
    const guild = interaction.guild;
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'view') {
      const result = await actions.banChannelView(guild);
      const embed = infoEmbed(`Trap channels (${result.channels.length})`, result.message);
      if (result.removed.length > 0) {
        embed.addFields({
          name: 'Cleaned up deleted channels',
          value: result.removed.map((id) => `\`${id}\``).join(', '),
        });
      }
      await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
      return;
    }

    const channel = interaction.options.getChannel('channel', true);

    if (subcommand === 'set') {
      const result = await actions.banChannelSet(guild, channel.id);
      await interaction.reply({
        embeds: [result.ok ? successEmbed(result.message) : errorEmbed(result.message)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const result = await actions.banChannelRemove(guild, channel.id);
    if (result.ok || !result.needsConfirm) {
      await interaction.reply({
        embeds: [result.ok ? successEmbed(result.message) : errorEmbed(result.message)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const confirmed = await confirmPrompt(interaction, {
      title: 'Remove the last trap channel?',
      description: result.message,
      confirmLabel: 'Remove channel',
    });
    if (!confirmed) return;

    const forced = await actions.banChannelRemove(guild, channel.id, { force: true });
    await interaction.editReply({
      embeds: [forced.ok ? successEmbed(forced.message) : errorEmbed(forced.message)],
      components: [],
    });
  },
};
