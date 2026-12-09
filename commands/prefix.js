'use strict';

const { SlashCommandBuilder, MessageFlags, InteractionContextType } = require('discord.js');
const actions = require('../utils/actions');
const ui = require('../utils/ui');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('prefix')
    .setDescription('Set, remove or show the text prefix for commands in this server')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((subcommand) => subcommand
      .setName('set')
      .setDescription('Turn prefix commands on (for example vg!status)')
      .addStringOption((option) => option
        .setName('prefix')
        .setDescription('Prefix text, 1 to 8 characters, no spaces (for example vg!)')
        .setRequired(true)))
    .addSubcommand((subcommand) => subcommand
      .setName('remove')
      .setDescription('Turn prefix commands off in this server'))
    .addSubcommand((subcommand) => subcommand
      .setName('view')
      .setDescription('Show the current prefix')),

  required: (interaction) => (interaction.options.getSubcommand() === 'view' ? 'view' : 'owner'),

  async execute(interaction) {
    const guild = interaction.guild;
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'view') {
      const result = await actions.prefixView(guild);
      await interaction.reply(ui.message(ui.infoPanel('Command prefix', result.message), { ephemeral: true }));
      return;
    }

    const result = subcommand === 'set'
      ? await actions.prefixSet(guild, interaction.options.getString('prefix', true))
      : await actions.prefixRemove(guild);

    await interaction.reply(ui.message(
      result.ok ? ui.successPanel(result.message) : ui.errorPanel(result.message),
      { ephemeral: true },
    ));
  },
};
