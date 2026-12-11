'use strict';

const {
  ComponentType,
  ButtonStyle,
} = require('discord.js');
const ui = require('./ui');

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
async function confirmPrompt(interaction, {
  title,
  description,
  confirmLabel = 'Confirm',
  confirmStyle = ButtonStyle.Danger,
}) {
  const row = ui.buttonRow([
    ui.button({ customId: 'confirm:yes', label: confirmLabel, style: confirmStyle }),
    ui.button({ customId: 'confirm:no', label: 'Cancel', style: ButtonStyle.Secondary }),
  ]);

  await interaction.reply(ui.message(ui.confirmPanel(title, description, row, true), { ephemeral: true }));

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
    await interaction.editReply(ui.message(ui.expiredPanel())).catch(() => {});
    return false;
  }

  if (component.customId === 'confirm:no') {
    await component.update(ui.message(ui.cancelledPanel())).catch(() => {});
    return false;
  }

  await component.update(ui.message(ui.confirmPanel('Confirmed', 'Applying the change…', null, true))).catch(() => {});
  return true;
}

module.exports = { confirmPrompt };
