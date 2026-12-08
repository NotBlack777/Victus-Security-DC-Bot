'use strict';

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  MessageFlags,
} = require('discord.js');
const { confirmEmbed, cancelledEmbed, expiredEmbed } = require('./embeds');

/**
 * Show a Confirm / Cancel button prompt that only the invoking user can use.
 * Resolves true when confirmed, false when cancelled or expired.
 *
 * The message is left untouched on confirmation so the caller can edit it with
 * the final result via interaction.editReply().
 *
 * @param {import('discord.js').ChatInputCommandInteraction} interaction
 * @param {{ title: string, description: string, confirmLabel?: string }} options
 */
async function confirmPrompt(interaction, { title, description, confirmLabel = 'Confirm' }) {
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('confirm:yes')
      .setLabel(confirmLabel)
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId('confirm:no')
      .setLabel('Cancel')
      .setStyle(ButtonStyle.Secondary),
  );

  await interaction.reply({
    embeds: [confirmEmbed(title, description, true)],
    components: [row],
    flags: MessageFlags.Ephemeral,
  });

  const message = await interaction.fetchReply().catch(() => null);
  if (!message) return false;

  const component = await message
    .awaitMessageComponent({
      componentType: ComponentType.Button,
      filter: (buttonInteraction) => buttonInteraction.user.id === interaction.user.id,
      time: 30_000,
    })
    .catch(() => null);

  if (!component) {
    await interaction.editReply({ embeds: [expiredEmbed()], components: [] }).catch(() => {});
    return false;
  }

  if (component.customId === 'confirm:no') {
    await component.update({ embeds: [cancelledEmbed()], components: [] }).catch(() => {});
    return false;
  }

  await component.update({ embeds: [confirmEmbed('Confirmed', 'Applying the change…', true)], components: [] }).catch(() => {});
  return true;
}

module.exports = { confirmPrompt };
