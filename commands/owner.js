'use strict';

const { SlashCommandBuilder, MessageFlags, InteractionContextType } = require('discord.js');
const actions = require('../utils/actions');
const ui = require('../utils/ui');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('owner')
    .setDescription('Manage Added Owners (Super Owner only)')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((subcommand) => subcommand
      .setName('add')
      .setDescription('Give a user Added Owner access')
      .addUserOption((option) => option
        .setName('user')
        .setDescription('User to promote')
        .setRequired(true)))
    .addSubcommand((subcommand) => subcommand
      .setName('remove')
      .setDescription('Remove Added Owner access')
      .addUserOption((option) => option
        .setName('user')
        .setDescription('User to demote')
        .setRequired(true)))
    .addSubcommand((subcommand) => subcommand
      .setName('list')
      .setDescription('List all Added Owners')),

  required: () => 'super',

  async execute(interaction, { client }) {
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'list') {
      const result = await actions.listPeople(client, 'owner');
      await interaction.reply(ui.message(ui.peoplePanel(result), { ephemeral: true }));
      return;
    }

    const user = interaction.options.getUser('user', true);
    const result = subcommand === 'add'
      ? await actions.addPerson(client, 'owner', user.id)
      : await actions.removePerson('owner', user.id);

    await interaction.reply(ui.message(
      result.ok ? ui.successPanel(result.message) : ui.errorPanel(result.message),
      { ephemeral: true },
    ));
  },
};
