'use strict';

const { PermissionFlagsBits } = require('discord.js');
const { getGuild } = require('./config');
const { permissionEmbed } = require('./embeds');
const { dmSuperOwner } = require('./notify');
const { truncate } = require('./format');

const REQUIRED_PERMISSIONS = [
  { name: 'Ban Members', flag: PermissionFlagsBits.BanMembers },
  { name: 'Manage Messages', flag: PermissionFlagsBits.ManageMessages },
  { name: 'View Channel', flag: PermissionFlagsBits.ViewChannel },
  { name: 'Send Messages', flag: PermissionFlagsBits.SendMessages },
  { name: 'Embed Links', flag: PermissionFlagsBits.EmbedLinks },
  { name: 'Read Message History', flag: PermissionFlagsBits.ReadMessageHistory },
];

const REQUIRED_CHANNEL_PERMISSIONS = [
  { name: 'View Channel', flag: PermissionFlagsBits.ViewChannel },
  { name: 'Send Messages', flag: PermissionFlagsBits.SendMessages },
  { name: 'Embed Links', flag: PermissionFlagsBits.EmbedLinks },
  { name: 'Read Message History', flag: PermissionFlagsBits.ReadMessageHistory },
];

/**
 * Permission + hierarchy check for one guild.
 * Administrator satisfies the individual permission checks, but never the
 * role hierarchy: a member whose top role is at or above the bot's top role
 * cannot be banned.
 *
 * The member scan is the expensive part (one full member fetch), so it only
 * runs when `deep` is true. Startup uses a shallow check while the trap is OFF.
 * @param {import('discord.js').Guild} guild
 * @param {{ deep?: boolean }} options
 */
async function runPermissionCheck(guild, { deep = true } = {}) {
  const issues = [];
  const warnings = [];

  const me = guild.members.me ?? await guild.members.fetchMe().catch(() => null);
  if (!me) {
    return {
      guildId: guild.id,
      guildName: guild.name ?? 'unknown',
      ok: false,
      admin: false,
      botTopRole: null,
      deep,
      issues: ['The bot member could not be resolved in this server.'],
      warnings: [],
      blockedMembers: [],
      checkedAt: Date.now(),
    };
  }

  const admin = me.permissions.has(PermissionFlagsBits.Administrator);

  if (!admin) {
    const missing = REQUIRED_PERMISSIONS
      .filter((permission) => !me.permissions.has(permission.flag))
      .map((permission) => permission.name);
    if (missing.length > 0) {
      issues.push(`Missing server permissions: ${missing.join(', ')}.`);
    }
  }

  const config = getGuild(guild.id);
  const channelIds = [...new Set([
    ...config.banChannels,
    config.logChannelId,
    config.embedChannelId,
  ].filter(Boolean))];

  for (const channelId of channelIds) {
    let channel = guild.channels.cache.get(channelId);
    if (!channel) channel = await guild.channels.fetch(channelId).catch(() => null);
    if (!channel) {
      issues.push(`Configured channel \`${channelId}\` no longer exists — remove it from the configuration.`);
      continue;
    }
    if (typeof channel.isTextBased !== 'function' || !channel.isTextBased()) {
      issues.push(`<#${channelId}> is not a text channel.`);
      continue;
    }
    const permissions = channel.permissionsFor(me);
    const missing = REQUIRED_CHANNEL_PERMISSIONS
      .filter((permission) => !permissions || !permissions.has(permission.flag))
      .map((permission) => permission.name);
    if (missing.length > 0) {
      issues.push(`In <#${channelId}> I am missing: ${missing.join(', ')}.`);
    }
  }

  const botTopRole = me.roles.highest;
  let blocked = [];

  if (deep) {
    let members;
    try {
      members = await guild.members.fetch({ withPresences: false });
    } catch (err) {
      members = guild.members.cache;
      warnings.push(`Could not fetch the full member list (${err.message}); the hierarchy check used cached members only.`);
    }

    blocked = [...members.values()].filter((member) => (
      member.id !== me.id
      && member.id !== guild.ownerId
      && !member.user?.bot
      && member.roles.highest.position >= botTopRole.position
    ));

    if (botTopRole.position <= 1) {
      warnings.push(`My highest role (${botTopRole.name}) is below every custom role. Move my role above the roles of members I need to ban.`);
    }
    if (blocked.length > 0) {
      const names = blocked.slice(0, 8).map((member) => member.user?.username ?? member.id).join(', ');
      warnings.push(`${blocked.length} member(s) have a role at or above my highest role (${botTopRole.name}) and cannot be banned, so the trap will skip them: ${truncate(names, 300)}${blocked.length > 8 ? ', …' : ''}`);
    }
  }

  return {
    guildId: guild.id,
    guildName: guild.name ?? 'unknown',
    ok: issues.length === 0,
    admin,
    botTopRole: botTopRole.name,
    deep,
    issues,
    warnings,
    blockedMembers: blocked.slice(0, 25).map((member) => member.id),
    checkedAt: Date.now(),
  };
}

/**
 * Send a permission report to the Super Owner only (never a server channel).
 */
async function sendPermissionReport(client, report) {
  if (!report) return false;
  if (report.ok && report.warnings.length === 0) return false;
  return dmSuperOwner(client, { embeds: [permissionEmbed(report)] });
}

module.exports = { runPermissionCheck, sendPermissionReport };
