'use strict';

const {
  Events,
  PermissionFlagsBits,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
} = require('discord.js');
const { getTier, hasTier } = require('../utils/tiers');
const ui = require('../utils/ui');
const actions = require('../utils/actions');
const presence = require('../utils/presence');
const { resyncRow } = require('../utils/components');
const { getGuild } = require('../utils/config');
const automod = require('../utils/automod');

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
      if (interaction.isModalSubmit?.()) {
        if (interaction.customId.startsWith('automod:')) await handleAutoModModal(client, interaction);
        return;
      }
      if (interaction.isChannelSelectMenu?.() || interaction.isRoleSelectMenu?.()) {
        if (interaction.customId.startsWith('automod:')) await handleAutoModExemptionSelect(client, interaction);
        return;
      }
      if (interaction.isStringSelectMenu()) {
        if (interaction.customId.startsWith('automod:')) {
          await handleAutoModSelect(client, interaction);
          return;
        }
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
  const permissions = interaction.memberPermissions;
  const isGuildAdmin = command.allowGuildAdmins && (
    permissions?.has?.(PermissionFlagsBits.Administrator)
    || permissions?.has?.(PermissionFlagsBits.ManageGuild)
  );
  if (!hasTier(tier, required) && !isGuildAdmin) {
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
  if (interaction.customId.startsWith('automod:')) {
    await handleAutoModButton(client, interaction);
    return;
  }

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
  const note = `Presence re-applied. Application description: ${presence.describeSync(result.descriptionResult)}`;

  const report = await actions.buildStatusReport(client, guild);
  await interaction.editReply(
    ui.message(ui.statusPanel(report, resyncRow(guild.id), note)),
  ).catch(() => {});
}

async function mayConfigure(interaction, guild) {
  const tier = getTier(interaction.user.id);
  if (tier === 'super' || tier === 'owner') return true;
  const member = interaction.member
    ?? guild.members.cache.get(interaction.user.id)
    ?? await guild.members.fetch(interaction.user.id).catch(() => null);
  const permissions = interaction.memberPermissions ?? member?.permissions;
  return Boolean(permissions?.has?.(PermissionFlagsBits.Administrator)
    || permissions?.has?.(PermissionFlagsBits.ManageGuild));
}

async function getAutoModGuild(client, interaction, guildId, ownerId) {
  if (interaction.user.id !== ownerId) return null;
  const guild = client.guilds.cache.get(guildId)
    ?? await client.guilds.fetch(guildId).catch(() => null);
  if (!guild || !await mayConfigure(interaction, guild)) return null;
  return guild;
}

async function updateAutoModPanel(interaction, guild, selected = 'anti_spam') {
  const config = getGuild(guild.id).automod;
  await interaction.update(ui.message(ui.automodPanel(
    config,
    guild.id,
    interaction.user.id,
    selected,
    { showExemptionSelectors: Boolean(interaction.guild) },
  )));
}

async function handleAutoModSelect(client, interaction) {
  const [, action, moduleName, guildId, ownerId] = interaction.customId.split(':');
  const resolvedGuildId = action === 'select' ? moduleName : guildId;
  const resolvedOwnerId = action === 'select' ? guildId : ownerId;
  const selectedModule = action === 'select' ? interaction.values?.[0] : moduleName;
  const guild = await getAutoModGuild(client, interaction, resolvedGuildId, resolvedOwnerId);
  if (!guild) {
    await interaction.reply(ui.message(ui.noPermissionPanel(), { ephemeral: true })).catch(() => {});
    return;
  }
  if (action === 'action') {
    const result = await automod.setModuleSetting(guild.id, selectedModule, 'action', interaction.values?.[0]);
    if (!result.ok) {
      await interaction.reply(ui.message(ui.errorPanel(result.message), { ephemeral: true }));
      return;
    }
    await updateAutoModPanel(interaction, guild, selectedModule);
    return;
  }
  if (action === 'select') await updateAutoModPanel(interaction, guild, selectedModule || 'anti_spam');
}

async function handleAutoModExemptionSelect(client, interaction) {
  const [, action, moduleName, guildId, ownerId] = interaction.customId.split(':');
  const guild = await getAutoModGuild(client, interaction, guildId, ownerId);
  if (!guild) {
    await interaction.reply(ui.message(ui.noPermissionPanel(), { ephemeral: true })).catch(() => {});
    return;
  }
  const setting = action === 'exempt-channel' ? 'exemptChannel' : 'exemptRole';
  const results = await Promise.all(interaction.values.map((id) => automod.setModuleSetting(guild.id, moduleName, setting, id)));
  const failures = results.filter((result) => !result.ok);
  if (failures.length > 0) {
    await interaction.reply(ui.message(ui.warningPanel(failures.map((result) => result.message).join('\n')), { ephemeral: true }));
    return;
  }
  await updateAutoModPanel(interaction, guild, moduleName);
}

async function handleAutoModButton(client, interaction) {
  const parts = interaction.customId.split(':');
  const action = parts[1];
  const moduleScoped = action === 'toggle' || action === 'tune';
  const moduleName = moduleScoped ? parts[2] : null;
  const guildId = moduleScoped ? parts[3] : parts[2];
  const ownerId = moduleScoped ? parts[4] : parts[3];
  const guild = await getAutoModGuild(client, interaction, guildId, ownerId);
  if (!guild) {
    await interaction.reply(ui.message(ui.noPermissionPanel(), { ephemeral: true })).catch(() => {});
    return;
  }

  if (action === 'toggle') {
    if (!automod.LABELS[moduleName]) {
      await interaction.reply(ui.message(ui.errorPanel('Unknown AutoMod module.'), { ephemeral: true }));
      return;
    }
    const config = getGuild(guild.id).automod;
    if (!await automod.setModuleEnabled(guild.id, moduleName, !config.modules[moduleName]?.enabled)) {
      await interaction.reply(ui.message(ui.errorPanel('Could not save this module state to persistent config.'), { ephemeral: true }));
      return;
    }
    await updateAutoModPanel(interaction, guild, moduleName);
    return;
  }
  if (action === 'master') {
    const enabled = !getGuild(guild.id).automod.enabled;
    await automod.setEnabled(guild.id, enabled, client);
    await updateAutoModPanel(interaction, guild);
    return;
  }
  if (action === 'tune') {
    const modal = new ModalBuilder()
      .setCustomId(`automod:tune-submit:${moduleName}:${guildId}:${ownerId}`)
      .setTitle(`Tune ${automod.LABELS[moduleName] || moduleName}`);
    const setting = new TextInputBuilder()
      .setCustomId('setting')
      .setLabel('Setting name')
      .setPlaceholder('messages, seconds, action, exemptChannel, wordAdd, domainAdd')
      .setStyle(TextInputStyle.Short)
      .setRequired(true)
      .setMaxLength(40);
    const value = new TextInputBuilder()
      .setCustomId('value')
      .setLabel('New value')
      .setPlaceholder('Threshold, action, channel/role ID, word, or domain')
      .setStyle(TextInputStyle.Short)
      .setRequired(true)
      .setMaxLength(100);
    modal.addComponents(
      new ActionRowBuilder().addComponents(setting),
      new ActionRowBuilder().addComponents(value),
    );
    await interaction.showModal(modal);
    return;
  }
  if (action === 'all-off') {
    const row = ui.buttonRow([
      ui.button({ customId: `automod:confirm-all-off:${guild.id}:${ownerId}`, label: 'Disable all modules' }),
      ui.button({ customId: `automod:cancel-all-off:${guild.id}:${ownerId}`, label: 'Cancel' }),
    ]);
    await interaction.update(ui.message(ui.confirmPanel(
      'Disable every AutoMod module?',
      'This turns off the master switch and every module. Existing strikes and settings remain saved.',
      row,
      true,
    )));
    return;
  }
  if (action === 'confirm-all-off') {
    const config = getGuild(guild.id).automod;
    for (const name of Object.keys(config.modules)) config.modules[name].enabled = false;
    await automod.setEnabled(guild.id, false, client);
    await updateAutoModPanel(interaction, guild);
    return;
  }
  if (action === 'cancel-all-off') {
    await updateAutoModPanel(interaction, guild);
  }
}

async function handleAutoModModal(client, interaction) {
  const [, action, moduleName, guildId, ownerId] = interaction.customId.split(':');
  if (action !== 'tune-submit') return;
  const guild = await getAutoModGuild(client, interaction, guildId, ownerId);
  if (!guild) {
    await interaction.reply(ui.message(ui.noPermissionPanel(), { ephemeral: true })).catch(() => {});
    return;
  }
  const setting = interaction.fields.getTextInputValue('setting').trim();
  const value = interaction.fields.getTextInputValue('value').trim();
  let result;
  if (setting === 'wordAdd' || setting === 'wordRemove') {
    result = await automod.changeWord(guild.id, value, setting === 'wordRemove');
  } else if (setting === 'domainAdd' || setting === 'domainRemove') {
    result = setting === 'domainAdd' ? await automod.addDomain(guild.id, value) : await automod.removeDomain(guild.id, value);
  } else {
    result = await automod.setModuleSetting(guild.id, moduleName, setting, value);
  }
  await interaction.reply(ui.message(
    result.ok ? ui.resultPanel(result) : ui.errorPanel(result.message),
    { ephemeral: interaction.inGuild() },
  ));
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
