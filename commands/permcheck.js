'use strict';

const { SlashCommandBuilder, MessageFlags, InteractionContextType } = require('discord.js');
const { runPermissionCheck } = require('../utils/permissions');
const ui = require('../utils/ui');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('permcheck')
    .setDescription('Run the permission and role hierarchy check (sent to your DMs)')
    .setContexts(InteractionContextType.Guild),

  required: () => 'owner',

  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const report = await runPermissionCheck(interaction.guild);
    const clean = report.ok && report.warnings.length === 0;

    // The report goes to the person who ran the command.
    let delivered = false;
    try {
      await interaction.user.send(ui.message(ui.permissionPanel(report)));
      delivered = true;
    } catch (err) {
      console.warn(`[permcheck] Could not DM ${interaction.user.id}: ${err.message}`);
    }

    if (!delivered) {
      // Keep the report ephemeral so it never reaches a server channel.
      await interaction.editReply(ui.message(ui.permissionPanel(
        report,
        'I could not DM you, so the report is shown here (visible only to you).',
      )));
      return;
    }

    const summary = clean
      ? 'The permission check passed. The full report was sent to your DMs.'
      : 'The permission check found issues or warnings. The full report was sent to your DMs.';
    await interaction.editReply(ui.message(clean ? ui.successPanel(summary) : ui.warningPanel(summary)));
  },
};
