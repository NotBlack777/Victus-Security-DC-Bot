'use strict';

const { SlashCommandBuilder, MessageFlags, InteractionContextType } = require('discord.js');
const { runPermissionCheck } = require('../utils/permissions');
const { permissionEmbed, successEmbed, warningEmbed } = require('../utils/embeds');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('permcheck')
    .setDescription('Run the permission and role hierarchy check (sent to your DMs)')
    .setContexts(InteractionContextType.Guild),

  required: () => 'owner',

  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const report = await runPermissionCheck(interaction.guild);
    const embed = permissionEmbed(report);
    const clean = report.ok && report.warnings.length === 0;

    // The report goes to the person who ran the command.
    let delivered = false;
    try {
      await interaction.user.send({ embeds: [embed] });
      delivered = true;
    } catch (err) {
      console.warn(`[permcheck] Could not DM ${interaction.user.id}: ${err.message}`);
    }

    if (!delivered) {
      // Keep the report ephemeral so it never reaches a server channel.
      await interaction.editReply({
        content: 'I could not DM you, so the report is shown here (visible only to you).',
        embeds: [embed],
      });
      return;
    }

    const summary = clean
      ? 'The permission check passed. The full report was sent to your DMs.'
      : 'The permission check found issues or warnings. The full report was sent to your DMs.';
    await interaction.editReply({ embeds: [clean ? successEmbed(summary) : warningEmbed(summary)] });
  },
};
