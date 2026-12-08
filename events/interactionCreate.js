'use strict';

const { Events, MessageFlags } = require('discord.js');
const { getTier, hasTier } = require('../utils/tiers');
const { noPermissionEmbed, errorEmbed, statusEmbed } = require('../utils/embeds');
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
    await interaction.reply({ embeds: [errorEmbed('Unknown command.')], flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }

  if (!interaction.inGuild() || !interaction.guild) {
    await interaction.reply({ embeds: [errorEmbed('This bot only works inside a server.')], flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }

  const tier = getTier(interaction.user.id);
  const required = typeof command.required === 'function' ? command.required(interaction) : 'owner';
  if (!hasTier(tier, required)) {
    await interaction.reply({ embeds: [noPermissionEmbed()], flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }

  await command.execute(interaction, { client, tier });
}

async function handleButton(client, interaction) {
  if (!interaction.customId.startsWith('status:resync')) return;

  const tier = getTier(interaction.user.id);
  if (!hasTier(tier, 'owner')) {
    await interaction.reply({ embeds: [noPermissionEmbed()], flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }

  const guildId = interaction.customId.split(':')[2];
  const guild = client.guilds.cache.get(guildId)
    ?? await client.guilds.fetch(guildId).catch(() => null);
  if (!guild) {
    await interaction.reply({ content: 'That server is no longer available.', flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }

  await interaction.deferUpdate();

  const result = await presence.syncApplication(client, { force: true });
  const note = `✅ Presence re-applied. Application description: ${presence.describeSync(result.descriptionResult)}`;

  const report = await actions.buildStatusReport(client, guild);
  await interaction.editReply({
    content: note,
    embeds: [statusEmbed(report)],
    components: [resyncRow(guild.id)],
  }).catch(() => {});
}

async function safeError(interaction) {
  const payload = { embeds: [errorEmbed('Something went wrong, check logs.')], flags: MessageFlags.Ephemeral };
  try {
    if (interaction.deferred && !interaction.replied) {
      await interaction.editReply({ embeds: payload.embeds });
    } else if (interaction.replied) {
      await interaction.followUp(payload);
    } else if (interaction.isRepliable()) {
      await interaction.reply(payload);
    }
  } catch {
    // Nothing else we can do; the stack was already logged.
  }
}
