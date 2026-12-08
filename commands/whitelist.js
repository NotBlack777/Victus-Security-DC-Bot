'use strict';

const { SlashCommandBuilder, MessageFlags, InteractionContextType } = require('discord.js');
const actions = require('../utils/actions');
const { confirmPrompt } = require('../utils/confirm');
const { successEmbed, errorEmbed, infoEmbed } = require('../utils/embeds');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('whitelist')
    .setDescription('Manage roles that are exempt from the security trap')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((subcommand) => subcommand
      .setName('add')
      .setDescription('Whitelist a role (members with it are never caught)')
      .addRoleOption((option) => option
        .setName('role')
        .setDescription('Role to whitelist')
        .setRequired(true)))
    .addSubcommand((subcommand) => subcommand
      .setName('remove')
      .setDescription('Remove a role from the whitelist')
      .addRoleOption((option) => option
        .setName('role')
        .setDescription('Role to remove')
        .setRequired(true)))
    .addSubcommand((subcommand) => subcommand
      .setName('view')
      .setDescription('List all whitelisted roles')),

  required: (interaction) => (interaction.options.getSubcommand() === 'view' ? 'view' : 'owner'),

  async execute(interaction) {
    const guild = interaction.guild;
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'view') {
      const result = await actions.whitelistView(guild);
      const embed = infoEmbed(`Whitelisted roles (${result.roles.length})`, result.message);
      if (result.removed.length > 0) {
        embed.addFields({
          name: 'Cleaned up deleted roles',
          value: result.removed.map((id) => `\`${id}\``).join(', '),
        });
      }
      await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
      return;
    }

    const role = interaction.options.getRole('role', true);

    if (subcommand === 'add') {
      const result = await actions.whitelistAdd(guild, role.id);
      await interaction.reply({
        embeds: [result.ok ? successEmbed(result.message) : errorEmbed(result.message)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const result = await actions.whitelistRemove(guild, role.id);
    if (result.ok || !result.needsConfirm) {
      await interaction.reply({
        embeds: [result.ok ? successEmbed(result.message) : errorEmbed(result.message)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const confirmed = await confirmPrompt(interaction, {
      title: 'Remove the last whitelisted role?',
      description: result.message,
      confirmLabel: 'Remove role',
    });
    if (!confirmed) return;

    const forced = await actions.whitelistRemove(guild, role.id, { force: true });
    await interaction.editReply({
      embeds: [forced.ok ? successEmbed(forced.message) : errorEmbed(forced.message)],
      components: [],
    });
  },
};
