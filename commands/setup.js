'use strict';

const { SlashCommandBuilder, MessageFlags, InteractionContextType, ChannelType } = require('discord.js');
const actions = require('../utils/actions');
const { getGuild } = require('../utils/config');
const { runPermissionCheck } = require('../utils/permissions');
const ui = require('../utils/ui');

/**
 * One-command setup.
 *
 * Runs the five setup steps in order:
 *   1. whitelist the staff role (optional)
 *   2. add the trap channel
 *   3. post the sticky panel
 *   4. set the log channel (optional)
 *   5. arm the trap (optional, on by default)
 *
 * Every step is reported in one panel together with the final check, so the
 * owner sees exactly what worked and what still needs attention.
 */

module.exports = {
  data: new SlashCommandBuilder()
    .setName('setup')
    .setDescription('Set up the trap in one command and show a final check')
    .setContexts(InteractionContextType.Guild)
    .addChannelOption((option) => option
      .setName('trap_channel')
      .setDescription('Channel used as the trap and for the sticky panel')
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
      .setRequired(true))
    .addRoleOption((option) => option
      .setName('staff_role')
      .setDescription('Role that is never caught (optional)'))
    .addChannelOption((option) => option
      .setName('log_channel')
      .setDescription('Channel for catch logs (optional)')
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    .addBooleanOption((option) => option
      .setName('arm')
      .setDescription('Turn the trap ON at the end (default: true)')),

  required: () => 'owner',

  async execute(interaction, { client }) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const guild = interaction.guild;
    const trapChannel = interaction.options.getChannel('trap_channel', true);
    const staffRole = interaction.options.getRole('staff_role');
    const logChannel = interaction.options.getChannel('log_channel');
    const arm = interaction.options.getBoolean('arm') ?? true;

    const config = getGuild(guild.id);
    const steps = [];

    const done = (label, message) => steps.push({ label, state: 'ok', detail: message });
    const skipped = (label, message) => steps.push({ label, state: 'skip', detail: message });
    const failed = (label, message) => steps.push({ label, state: 'fail', detail: message });

    // 1. Staff role whitelist (optional).
    if (!staffRole) {
      skipped('Staff role', 'No role given, so every member is a trap target.');
    } else if (config.whitelistRoles.includes(staffRole.id)) {
      done('Staff role', `<@&${staffRole.id}> is already whitelisted.`);
    } else {
      const result = await actions.whitelistAdd(guild, staffRole.id);
      if (result.ok) done('Staff role', result.message);
      else failed('Staff role', result.message);
    }

    // 2. Trap channel.
    let trapChannelOk = false;
    if (config.banChannels.includes(trapChannel.id)) {
      trapChannelOk = true;
      done('Trap channel', `<#${trapChannel.id}> is already a trap channel.`);
    } else {
      const result = await actions.banChannelSet(guild, trapChannel.id);
      trapChannelOk = result.ok;
      if (result.ok) done('Trap channel', result.message);
      else failed('Trap channel', result.message);
    }

    // 3. Sticky panel. Sending it again replaces any tracked panel.
    let panelOk = false;
    if (!trapChannelOk) {
      failed('Sticky panel', 'Skipped because the trap channel is not set.');
    } else {
      const result = await actions.embedSend(client, guild, trapChannel.id);
      panelOk = result.ok;
      if (result.ok) done('Sticky panel', result.message);
      else failed('Sticky panel', result.message);
    }

    // 4. Log channel (optional).
    if (!logChannel) {
      skipped('Log channel', 'No channel given, so catches are not logged.');
    } else {
      const result = await actions.logChannelSet(guild, logChannel.id);
      if (result.ok) done('Log channel', result.message);
      else failed('Log channel', result.message);
    }

    // 5. Arm the trap.
    let permission = null;
    if (!arm) {
      skipped('Arm the trap', 'Left OFF. Run `/toggle on` when you are ready.');
    } else if (!trapChannelOk || !panelOk) {
      skipped('Arm the trap', 'Left OFF because an earlier step failed.');
    } else {
      const result = await actions.setEnabled(client, guild, true);
      if (result.ok) done('Arm the trap', result.message);
      else failed('Arm the trap', result.message);
    }

    permission = await runPermissionCheck(guild, { deep: arm });
    const report = await actions.buildStatusReport(client, guild);

    await interaction.editReply(ui.message(ui.setupPanel({
      guildName: guild.name ?? 'unknown',
      steps,
      report,
      permission,
    })));
  },
};
