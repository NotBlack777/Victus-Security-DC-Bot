'use strict';

const { SlashCommandBuilder, MessageFlags, InteractionContextType } = require('discord.js');
const actions = require('../utils/actions');
const { confirmPrompt } = require('../utils/confirm');
const ui = require('../utils/ui');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('embed')
    .setDescription('Manage the sticky trap warning panel')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((subcommand) => subcommand
      .setName('send')
      .setDescription('Send the trap panel and keep it sticky')
      .addChannelOption((option) => option
        .setName('channel')
        .setDescription('Channel for the trap panel')
        .setRequired(true)))
    .addSubcommand((subcommand) => subcommand
      .setName('remove')
      .setDescription('Delete the trap panel and stop sticky behaviour'))
    .addSubcommand((subcommand) => subcommand
      .setName('view')
      .setDescription('Show the current trap panel state')),

  required: () => 'owner',

  async execute(interaction, { client }) {
    const guild = interaction.guild;
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'send') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const channel = interaction.options.getChannel('channel', true);
      const result = await actions.embedSend(client, guild, channel.id);
      await interaction.editReply(
        ui.message(result.ok ? ui.successPanel(result.message) : ui.errorPanel(result.message)),
      );
      return;
    }

    if (subcommand === 'remove') {
      const view = await actions.embedView(guild);
      if (!view.channelId) {
        await interaction.reply(ui.message(ui.errorPanel(view.message), { ephemeral: true }));
        return;
      }

      const confirmed = await confirmPrompt(interaction, {
        title: 'Remove the trap panel?',
        description: `This deletes the panel in <#${view.channelId}> and stops the sticky behaviour until you use \`/embed send\` again.`,
        confirmLabel: 'Remove panel',
      });
      if (!confirmed) return;

      const result = await actions.embedRemove(guild);
      await interaction.editReply(
        ui.message(result.ok ? ui.successPanel(result.message) : ui.errorPanel(result.message)),
      );
      return;
    }

    const result = await actions.embedView(guild);
    await interaction.reply(ui.message(ui.infoPanel('Trap panel', result.message), { ephemeral: true }));
  },
};
