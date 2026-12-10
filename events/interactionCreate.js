'use strict';

const { Events } = require('discord.js');
const { getTier, hasTier } = require('../utils/tiers');
const ui = require('../utils/ui');
const actions = require('../utils/actions');
const presence = require('../utils/presence');
const { resyncRow } = require('../utils/components');

module.exports = {
  name: Events.InteractionCreate,
  async execute(client, interaction) {
    try {
      if (interaction.isChatInputCommand()) {
        await handleCommand(client, interaction);
        return;
      }
      if (interaction.isButton()) {
        await handleButton(client, interaction);
        return;
      }
      if (interaction.isStringSelectMenu()) {
        await handleHelpSelect(client, interaction);
      }
    } catch (err) {
      console.error(`[interaction] ${err?.stack ?? err}`);
      await safeError(interaction);
    }
  },
};

async function handleCommand(client, interaction) {
  const command = client.commands.get(interaction.commandName);
  if (!command) {
    await interaction.reply(ui.message(ui.errorPanel('Unknown command. Use `/help` to see every command.'), { ephemeral: true })).catch(() => {});
    return;
  }

  if (!interaction.inGuild() || !interaction.guild) {
    await interaction.reply(ui.message(ui.errorPanel('This bot only works inside a server.'), { ephemeral: true })).catch(() => {});
    return;
  }

  const tier = getTier(interaction.user.id);
  const required = typeof command.required === 'function' ? command.required(interaction) : 'owner';
  if (!hasTier(tier, required)) {
    await interaction.reply(ui.message(ui.noPermissionPanel(), { ephemeral: true })).catch(() => {});
    return;
  }

  await command.execute(interaction, { client, tier });
}

async function handleHelpSelect(client, interaction) {
  if (interaction.customId !== 'help:group') return;

  const tier = getTier(interaction.user.id);
  if (!hasTier(tier, 'view')) {
    await interaction.reply(ui.message(ui.noPermissionPanel(), { ephemeral: true })).catch(() => {});
    return;
  }

  const selected = interaction.values?.[0] ?? null;
  await interaction.deferUpdate();
  await interaction.editReply(ui.message(ui.helpMenuPanel(client, { selected })))
    .catch((err) => console.error(`[help] Could not update the help menu: ${err.message}`));
}

async function handleButton(client, interaction) {
  if (interaction.customId === 'help:home') {
    const tier = getTier(interaction.user.id);
    if (!hasTier(tier, 'view')) {
      await interaction.reply(ui.message(ui.noPermissionPanel(), { ephemeral: true })).catch(() => {});
      return;
    }
    await interaction.deferUpdate();
    await interaction.editReply(ui.message(ui.helpMenuPanel(client))).catch(() => {});
    return;
  }

  if (!interaction.customId.startsWith('status:resync')) return;

  const tier = getTier(interaction.user.id);
  if (!hasTier(tier, 'owner')) {
    await interaction.reply(ui.message(ui.noPermissionPanel(), { ephemeral: true })).catch(() => {});
    return;
  }

  const guildId = interaction.customId.split(':')[2];
  const guild = client.guilds.cache.get(guildId)
    ?? await client.guilds.fetch(guildId).catch(() => null);
  if (!guild) {
    await interaction.reply(ui.message(ui.notePanel('That server is no longer available.', 'danger'), { ephemeral: true })).catch(() => {});
    return;
  }

  await interaction.deferUpdate();

  const result = await presence.syncApplication(client, { force: true });
  const note = `✅ Presence re-applied. Application description: ${presence.describeSync(result.descriptionResult)}`;

  const report = await actions.buildStatusReport(client, guild);
  await interaction.editReply(
    ui.message(ui.statusPanel(report, resyncRow(guild.id), note)),
  ).catch(() => {});
}

async function safeError(interaction) {
  const panel = ui.errorPanel('Something went wrong, check logs.');
  try {
    if (interaction.deferred && !interaction.replied) {
      await interaction.editReply(ui.message(panel));
    } else if (interaction.replied) {
      await interaction.followUp(ui.message(panel, { ephemeral: true }));
    } else if (interaction.isRepliable()) {
      await interaction.reply(ui.message(panel, { ephemeral: true }));
    }
  } catch {
    // Nothing else we can do; the stack was already logged.
  }
}
