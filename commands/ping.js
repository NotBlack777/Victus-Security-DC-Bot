'use strict';

const { SlashCommandBuilder, MessageFlags, InteractionContextType } = require('discord.js');
const { collectPingData } = require('../utils/system');
const { pingEmbed } = require('../utils/embeds');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Show latency, memory, CPU, uptime and version information')
    .setContexts(InteractionContextType.Guild),

  required: () => 'view',

  async execute(interaction, { client }) {
    await interaction.reply({
      content: '🏓 Pinging…',
      flags: MessageFlags.Ephemeral,
    });

    const apiLatency = Date.now() - interaction.createdTimestamp;
    const data = await collectPingData(client, { apiLatency });

    await interaction.editReply({ content: null, embeds: [pingEmbed(data)] });
  },
};
