'use strict';

const { SlashCommandBuilder, MessageFlags, InteractionContextType } = require('discord.js');
const actions = require('../utils/actions');
const { confirmPrompt } = require('../utils/confirm');
const { successEmbed, errorEmbed, infoEmbed } = require('../utils/embeds');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('embed')
    .setDescription('Manage the sticky trap warning embed')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((subcommand) => subcommand
      .setName('send')
      .setDescription('Send the trap embed and keep it sticky')
      .addChannelOption((option) => option
        .setName('channel')
        .setDescription('Channel for the trap embed')
        .setRequired(true)))
    .addSubcommand((subcommand) => subcommand
      .setName('remove')
      .setDescription('Delete the trap embed and stop sticky behaviour'))
    .addSubcommand((subcommand) => subcommand
      .setName('view')
      .setDescription('Show the current trap embed state')),

  required: () => 'owner',

  async execute(interaction, { client }) {
    const guild = interaction.guild;
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'send') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const channel = interaction.options.getChannel('channel', true);
      const result = await actions.embedSend(client, guild, channel.id);
      await interaction.editReply({
        embeds: [result.ok ? successEmbed(result.message) : errorEmbed(result.message)],
      });
      return;
    }

    if (subcommand === 'remove') {
      const view = await actions.embedView(guild);
      if (!view.channelId) {
        await interaction.reply({ embeds: [errorEmbed(view.message)], flags: MessageFlags.Ephemeral });
        return;
      }

      const confirmed = await confirmPrompt(interaction, {
        title: 'Remove the trap embed?',
        description: `This deletes the embed in <#${view.channelId}> and stops the sticky behaviour until you use \`/embed send\` again.`,
        confirmLabel: 'Remove embed',
      });
      if (!confirmed) return;

      const result = await actions.embedRemove(guild);
      await interaction.editReply({
        embeds: [result.ok ? successEmbed(result.message) : errorEmbed(result.message)],
        components: [],
      });
      return;
    }

    const result = await actions.embedView(guild);
    await interaction.reply({ embeds: [infoEmbed('Trap embed', result.message)], flags: MessageFlags.Ephemeral });
  },
};
