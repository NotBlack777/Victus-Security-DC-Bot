'use strict';

const { SlashCommandBuilder, InteractionContextType } = require('discord.js');
const { NAMES } = require('../utils/help');
const ui = require('../utils/ui');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('Show every command, its usage and who can run it')
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) => option
      .setName('command')
      .setDescription('Show one command in detail')
      .addChoices(...NAMES.map((name) => ({ name, value: name })))),

  required: () => 'view',

  async execute(interaction, { client }) {
    const name = interaction.options.getString('command');
    const panel = name ? ui.helpCommandPanel(client, name) : ui.helpMenuPanel(client);
    await interaction.reply(ui.message(panel, { ephemeral: true }));
  },
};
