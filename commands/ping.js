'use strict';

const { SlashCommandBuilder, MessageFlags, InteractionContextType } = require('discord.js');
const { collectPingData } = require('../utils/system');
const ui = require('../utils/ui');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Show latency, memory, CPU, uptime and version information')
    .setContexts(InteractionContextType.Guild),

  required: () => 'view',

  async execute(interaction, { client }) {
    await interaction.reply(ui.message(ui.notePanel('Measuring latency…'), { ephemeral: true }));

    const apiLatency = Date.now() - interaction.createdTimestamp;
    const data = await collectPingData(client, { apiLatency });

    await interaction.editReply(ui.message(ui.pingPanel(data)));
  },
};
