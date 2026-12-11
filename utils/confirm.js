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
  automodCard = false,
}) {
  const row = ui.buttonRow([
    ui.button({ customId: 'confirm:yes', label: confirmLabel, style: confirmStyle }),
    ui.button({ customId: 'confirm:no', label: 'Cancel', style: ButtonStyle.Secondary }),
  ]);

  const prompt = automodCard
    ? ui.automodConfirmPanel(title, description, row)
    : ui.confirmPanel(title, description, row, true);
  await interaction.reply(ui.message(prompt, { ephemeral: true }));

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
    const panel = automodCard
      ? ui.automodCardPanel({ title: 'Confirmation expired', description: 'No changes were made.', mark: 'warning' })
      : ui.expiredPanel();
    await interaction.editReply(ui.message(panel)).catch(() => {});
    return false;
  }

  if (component.customId === 'confirm:no') {
    const panel = automodCard
      ? ui.automodCardPanel({ title: 'Cancelled', description: 'No changes were made.', mark: 'warning' })
      : ui.cancelledPanel();
    await component.update(ui.message(panel)).catch(() => {});
    return false;
  }

  const panel = automodCard
    ? ui.automodCardPanel({ title: 'Confirmed', description: 'Applying the change…', mark: 'success' })
    : ui.confirmPanel('Confirmed', 'Applying the change…', null, true);
  await component.update(ui.message(panel)).catch(() => {});
  return true;
}

module.exports = { confirmPrompt };
