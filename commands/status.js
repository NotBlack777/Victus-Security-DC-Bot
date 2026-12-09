'use strict';

const { SlashCommandBuilder, MessageFlags, InteractionContextType } = require('discord.js');
const actions = require('../utils/actions');
const ui = require('../utils/ui');
const { resyncRow } = require('../utils/components');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('status')
    .setDescription('Show trap state, presence/description sync, uptime and counts')
    .setContexts(InteractionContextType.Guild),

  required: () => 'view',

  async execute(interaction, { client }) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const report = await actions.buildStatusReport(client, interaction.guild);
    await interaction.editReply(
      ui.message(ui.statusPanel(report, resyncRow(interaction.guildId))),
    );
  },
};
