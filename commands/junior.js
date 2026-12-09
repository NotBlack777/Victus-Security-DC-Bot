'use strict';

const { SlashCommandBuilder, MessageFlags, InteractionContextType } = require('discord.js');
const actions = require('../utils/actions');
const ui = require('../utils/ui');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('junior')
    .setDescription('Manage Junior Admins, view-only (Super Owner only)')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((subcommand) => subcommand
      .setName('add')
      .setDescription('Give a user view-only access')
      .addUserOption((option) => option
        .setName('user')
        .setDescription('User to add')
        .setRequired(true)))
    .addSubcommand((subcommand) => subcommand
      .setName('remove')
      .setDescription('Remove Junior Admin access')
      .addUserOption((option) => option
        .setName('user')
        .setDescription('User to remove')
        .setRequired(true)))
    .addSubcommand((subcommand) => subcommand
      .setName('list')
      .setDescription('List all Junior Admins')),

  required: () => 'super',

  async execute(interaction, { client }) {
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'list') {
      const result = await actions.listPeople(client, 'junior');
      await interaction.reply(ui.message(ui.peoplePanel(result), { ephemeral: true }));
      return;
    }

    const user = interaction.options.getUser('user', true);
    const result = subcommand === 'add'
      ? await actions.addPerson(client, 'junior', user.id)
      : await actions.removePerson('junior', user.id);

    await interaction.reply(ui.message(
      result.ok ? ui.successPanel(result.message) : ui.errorPanel(result.message),
      { ephemeral: true },
    ));
  },
};
