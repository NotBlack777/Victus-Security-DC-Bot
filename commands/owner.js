'use strict';

const { SlashCommandBuilder, MessageFlags, InteractionContextType } = require('discord.js');
const actions = require('../utils/actions');
const { successEmbed, errorEmbed, infoEmbed } = require('../utils/embeds');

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
      const result = await actions.listOwners(client);
      const description = result.people.length > 0
        ? result.people.map((person, index) => `**${index + 1}.** <@${person.id}> (\`${person.id}\`) — ${person.username}`).join('\n')
        : 'No added owners.';
      await interaction.reply({ embeds: [infoEmbed(`Added Owners (${result.people.length})`, description)], flags: MessageFlags.Ephemeral });
      return;
    }

    const user = interaction.options.getUser('user', true);
    const result = subcommand === 'add'
      ? await actions.addOwner(client, user.id)
      : await actions.removeOwner(client, user.id);

    await interaction.reply({
      embeds: [result.ok ? successEmbed(result.message) : errorEmbed(result.message)],
      flags: MessageFlags.Ephemeral,
    });
  },
};
