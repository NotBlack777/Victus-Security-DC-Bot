'use strict';

const { SlashCommandBuilder, MessageFlags, InteractionContextType } = require('discord.js');
const actions = require('../utils/actions');
const { presenceBadge, describeSync } = require('../utils/presence');
const { successEmbed } = require('../utils/embeds');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('toggle')
    .setDescription('Turn the security trap on or off')
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) => option
      .setName('state')
      .setDescription('ON enables soft bans, OFF ignores every trap channel')
      .setRequired(true)
      .addChoices(
        { name: 'on', value: 'on' },
        { name: 'off', value: 'off' },
      )),

  required: () => 'owner',

  async execute(interaction, { client }) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const state = interaction.options.getString('state', true);
    const result = await actions.setEnabled(client, interaction.guild, state === 'on');

    const lines = [
      result.message,
      '',
      `Presence: ${presenceBadge(result.application?.presenceLabel)}`,
      `Application description: ${describeSync(result.application?.descriptionResult)}`,
    ];
    if (result.enabled && result.report && (!result.report.ok || result.report.warnings.length > 0)) {
      lines.push('', '⚠️ A permission report was sent to the Super Owner.');
    }

    await interaction.editReply({
      embeds: [successEmbed(lines.join('\n'), result.enabled ? 'Trap ON' : 'Trap OFF')],
    });
  },
};
