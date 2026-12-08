'use strict';

const { SlashCommandBuilder, MessageFlags, InteractionContextType } = require('discord.js');
const { runPermissionCheck, permissionEmbed } = require('../utils/permissions');
const { successEmbed, warningEmbed, errorEmbed } = require('../utils/embeds');
const { truncate } = require('../utils/format');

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

    // The report goes to the person who ran the command.
    let delivered = false;
    try {
      await interaction.user.send({ embeds: [embed] });
      delivered = true;
    } catch (err) {
      console.warn(`[permcheck] Could not DM ${interaction.user.id}: ${err.message}`);
    }

    if (delivered) {
      const summary = report.ok && report.warnings.length === 0
        ? 'The permission check passed. The full report was sent to your DMs.'
        : 'The permission check found issues or warnings. The full report was sent to your DMs.';
      const embedResult = report.ok && report.warnings.length === 0
        ? successEmbed(summary)
        : warningEmbed(summary);
      await interaction.editReply({ embeds: [embedResult] });
      return;
    }

    // DM failed: keep the report ephemeral so it never reaches a server channel.
    const fallback = [
      'I could not DM you, so the report is shown here (visible only to you).',
      '',
      ...report.issues.map((issue) => `❌ ${issue}`),
      ...report.warnings.map((warning) => `⚠️ ${warning}`),
    ];
    await interaction.editReply({
      embeds: [report.ok ? warningEmbed(truncate(fallback.join('\n'), 3500), 'Permission report (DM failed)') : errorEmbed(truncate(fallback.join('\n'), 3500), 'Permission report (DM failed)')],
    });
  },
};
