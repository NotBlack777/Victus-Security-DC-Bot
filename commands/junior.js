'use strict';

const { SlashCommandBuilder, MessageFlags, InteractionContextType } = require('discord.js');
const actions = require('../utils/actions');
const { successEmbed, errorEmbed, infoEmbed } = require('../utils/embeds');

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
      const result = await actions.listJuniors(client);
      const description = result.people.length > 0
        ? result.people.map((person, index) => `**${index + 1}.** <@${person.id}> (\`${person.id}\`) — ${person.username}`).join('\n')
        : 'No junior admins.';
      await interaction.reply({ embeds: [infoEmbed(`Junior Admins (${result.people.length})`, description)], flags: MessageFlags.Ephemeral });
      return;
    }

    const user = interaction.options.getUser('user', true);
    const result = subcommand === 'add'
      ? await actions.addJunior(client, user.id)
      : await actions.removeJunior(client, user.id);

    await interaction.reply({
      embeds: [result.ok ? successEmbed(result.message) : errorEmbed(result.message)],
      flags: MessageFlags.Ephemeral,
    });
  },
};
