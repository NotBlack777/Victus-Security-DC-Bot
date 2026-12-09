'use strict';

const { EmbedBuilder } = require('discord.js');
const { truncate, discordTimestamp, formatDuration, formatBytes } = require('./format');

const COLORS = {
  brand: 0x6d28d9,
  trap: 0x4a044e,
  success: 0x16a34a,
  danger: 0xb91c1c,
  warning: 0xb45309,
  neutral: 0x334155,
  info: 0x1d4ed8,
};

const FOOTER = 'Victus Security';

function base(color = COLORS.brand) {
  return new EmbedBuilder().setColor(color).setTimestamp();
}

function withFooter(embed, text = FOOTER) {
  return embed.setFooter({ text });
}

function successEmbed(description, title = 'Success') {
  return withFooter(base(COLORS.success).setTitle(`✅ ${title}`).setDescription(truncate(description, 3500)));
}

function errorEmbed(description, title = 'Error') {
  return withFooter(base(COLORS.danger).setTitle(`⛔ ${title}`).setDescription(truncate(description, 3500)));
}

function warningEmbed(description, title = 'Warning') {
  return withFooter(base(COLORS.warning).setTitle(`⚠️ ${title}`).setDescription(truncate(description, 3500)));
}

function infoEmbed(title, description) {
  return withFooter(base(COLORS.info).setTitle(title).setDescription(truncate(description, 3500)));
}

function confirmEmbed(title, description, danger = false) {
  return withFooter(base(danger ? COLORS.danger : COLORS.warning).setTitle(`❓ ${title}`).setDescription(truncate(description, 3500)));
}

function cancelledEmbed() {
  return withFooter(base(COLORS.neutral).setTitle('Cancelled').setDescription('No changes were made.'));
}

function expiredEmbed() {
  return withFooter(base(COLORS.neutral).setTitle('Confirmation expired').setDescription('No changes were made. Run the command again if you still want to continue.'));
}

function noPermissionEmbed() {
  return errorEmbed('No permission.', 'Access denied');
}

const TRIGGER_RULES = {
  all: 'Any message sent in this channel',
  links: 'Any message with a link',
  media: 'Any message with an image',
  links_media: 'Any message with a link or an image',
};

/**
 * The public trap embed. Unique dark fuchsia theme, distinct from other bots.
 * @param {import('discord.js').Client} client
 * @param {number} count
 * @param {'all'|'links'|'media'|'links_media'} triggerMode
 */
function trapEmbed(client, count, triggerMode = 'all') {
  const total = Number.isFinite(Number(count)) ? Number(count) : 0;
  const rule = TRIGGER_RULES[triggerMode] ?? TRIGGER_RULES.all;
  return new EmbedBuilder()
    .setColor(COLORS.trap)
    .setTitle('**🚫 DO NOT SEND MESSAGES IN THIS CHANNEL**')
    .setDescription([
      'This channel is a **security trap for spam bots**. There is never a reason for a real member to post here.',
      `${rule} is treated as automated spam and the sender is **removed immediately**.`,
    ].join('\n\n'))
    .addFields({
      name: '🪤 Caught',
      value: `\`${total}\` ${total === 1 ? 'account' : 'accounts'} removed`,
      inline: true,
    })
    .addFields({
      name: '🔐 Protected',
      value: 'Every message is scanned automatically',
      inline: true,
    })
    .setFooter({
      text: `${client.user?.username ?? 'Security Bot'} • Security Trap`,
      iconURL: client.user?.displayAvatarURL?.() || undefined,
    })
    .setTimestamp();
}

/**
 * DM sent to a caught user before the soft ban.
 */
function removalDmEmbed(guild, inviteUrl) {
  const lines = [
    `You posted a message in **${guild.name}** and were removed automatically.`,
    '',
    'That channel is a security trap for compromised accounts and spam bots. If you wrote that message yourself, your account may have been taken over.',
    '',
    '**What to do now**',
    '• Change your Discord password immediately',
    '• Enable two-factor authentication (2FA)',
    '• Remove suspicious authorized apps under **Settings → Authorized Apps**',
    '• Review your connected accounts and active sessions',
    '',
    inviteUrl
      ? `Once your account is secured you can rejoin: ${inviteUrl}`
      : 'Once your account is secured, ask a server admin for a new invite.',
  ];

  return new EmbedBuilder()
    .setColor(COLORS.danger)
    .setTitle(`🚫 Removed from ${truncate(guild.name, 80)}`)
    .setDescription(truncate(lines.join('\n'), 3800))
    .setFooter({ text: `${guild.name} • Security`, iconURL: guild.iconURL?.() || undefined })
    .setTimestamp();
}

function permissionEmbed(report) {
  const clean = report.ok && report.warnings.length === 0;
  const embed = base(clean ? COLORS.success : report.ok ? COLORS.warning : COLORS.danger)
    .setTitle(`🛡️ Permission check — ${truncate(report.guildName, 80)}`)
    .setDescription(clean
      ? 'All required permissions are present and the role hierarchy allows soft bans.'
      : 'The bot needs attention before the trap can work reliably.');

  embed.addFields({
    name: 'Administrator',
    value: report.admin ? '✅ Granted' : '➖ Not granted (individual permissions are checked)',
    inline: true,
  });
  embed.addFields({
    name: 'Bot top role',
    value: truncate(report.botTopRole || 'unknown', 100),
    inline: true,
  });
  embed.addFields({
    name: 'Guild',
    value: `\`${report.guildId}\``,
    inline: true,
  });

  if (report.issues.length > 0) {
    embed.addFields({ name: '❌ Issues', value: truncate(report.issues.map((line) => `• ${line}`).join('\n'), 1024) });
  }
  if (report.warnings.length > 0) {
    embed.addFields({ name: '⚠️ Warnings', value: truncate(report.warnings.map((line) => `• ${line}`).join('\n'), 1024) });
  }
  if (clean) {
    embed.addFields({ name: 'Checks', value: '• Core permissions\n• Trap, log and embed channels\n• Role hierarchy', inline: false });
  }

  embed.addFields({
    name: 'Hierarchy note',
    value: report.deep === false
      ? 'The member role hierarchy was not scanned because the trap is OFF. Run `/permcheck` for the full scan.'
      : 'Administrator does not override role hierarchy. Members whose highest role is at or above the bot\'s highest role are skipped, and the server owner is always skipped.',
  });

  return withFooter(embed, `${FOOTER} • ${new Date().toUTCString()}`);
}

function startupEmbed(warnings) {
  return warningEmbed(warnings.map((line) => `• ${line}`).join('\n'), 'Startup configuration notice');
}

function statusEmbed(report) {
  const on = report.enabled;
  const embed = base(on ? COLORS.success : COLORS.neutral)
    .setTitle(`📡 Status — ${truncate(report.guildName, 80)}`)
    .setDescription(on
      ? 'The trap is **ON**: messages in ban channels trigger a soft ban.'
      : 'The trap is **OFF**: ban channels are ignored and the sticky embed is not maintained.');

  embed.addFields({
    name: 'Trap',
    value: on ? '🟢 ON' : '🔴 OFF',
    inline: true,
  });
  embed.addFields({
    name: 'Presence',
    value: `${report.presenceIcon} ${report.actualPresence}${report.presenceMatches ? ' ✅' : ' ❌ (mismatch)'}`,
    inline: true,
  });
  embed.addFields({
    name: 'App description',
    value: report.description === null
      ? '❔ Unavailable (API error)'
      : `${truncate(report.description || '(empty)', 60)}${report.descriptionMatches ? ' ✅' : ' ❌ (mismatch)'}`,
    inline: true,
  });
  embed.addFields({
    name: 'Uptime',
    value: formatDuration(report.uptimeMs),
    inline: true,
  });
  embed.addFields({
    name: 'Ban channels',
    value: `\`${report.banChannelCount}\``,
    inline: true,
  });
  embed.addFields({
    name: 'Whitelisted roles',
    value: `\`${report.whitelistCount}\``,
    inline: true,
  });
  embed.addFields({
    name: 'Trigger mode',
    value: `\`${report.triggerMode ?? 'all'}\``,
    inline: true,
  });
  embed.addFields({
    name: 'Log channel',
    value: report.logChannelId ? `<#${report.logChannelId}>` : '*not set*',
    inline: true,
  });
  embed.addFields({
    name: 'Sticky embed',
    value: report.embedChannelId
      ? `<#${report.embedChannelId}>${report.embedMessageId ? '' : ' *(needs re-post)*'}`
      : '*not set*',
    inline: true,
  });
  embed.addFields({
    name: 'Prefix',
    value: report.prefix ? `\`${report.prefix}\`` : '*not set*',
    inline: true,
  });
  embed.addFields({
    name: 'Expected',
    value: `Presence \`${report.expectedPresence}\` • Description \`${truncate(report.desiredDescription, 40)}\``,
    inline: false,
  });

  return withFooter(embed);
}

function pingEmbed(data) {
  const embed = base(COLORS.brand)
    .setTitle('🏓 Ping & System')
    .addFields(
      { name: 'API latency', value: data.apiLatency === null ? 'n/a' : `\`${data.apiLatency} ms\``, inline: true },
      { name: 'WebSocket', value: `\`${data.wsLatency} ms\``, inline: true },
      { name: 'Server count', value: `\`${data.guildCount}\``, inline: true },
      { name: 'Memory (RSS)', value: `\`${formatBytes(data.rss)}\``, inline: true },
      { name: 'Heap', value: `\`${formatBytes(data.heapUsed)} / ${formatBytes(data.heapTotal)}\``, inline: true },
      { name: 'CPU', value: `\`${data.cpuPercent.toFixed(1)} %\``, inline: true },
      { name: 'Uptime', value: formatDuration(data.clientUptime), inline: true },
      { name: 'Process uptime', value: formatDuration(data.processUptime), inline: true },
      { name: 'Platform', value: `\`${data.platform}\``, inline: true },
      { name: 'Node.js', value: `\`${data.nodeVersion}\``, inline: true },
      { name: 'discord.js', value: `\`v${data.djsVersion}\``, inline: true },
      { name: 'Shards', value: `\`${data.shardCount}\``, inline: true },
    );

  return withFooter(embed);
}

function statsEmbed(report) {
  const embed = base(COLORS.brand)
    .setTitle(`📊 Trap statistics — ${truncate(report.guildName, 80)}`)
    .addFields(
      { name: 'All-time caught', value: `\`${report.total}\``, inline: true },
      { name: 'Caught today', value: `\`${report.today}\``, inline: true },
      { name: 'Caught this week', value: `\`${report.week}\``, inline: true },
    );

  if (report.recent.length === 0) {
    embed.addFields({ name: 'Last 5 caught', value: '*No catches recorded yet.*' });
  } else {
    const lines = report.recent.map((entry) => {
      const time = discordTimestamp(Date.parse(entry.timestamp), 'R');
      const channel = entry.channelId ? `<#${entry.channelId}>` : 'unknown channel';
      return `• **${truncate(entry.username || entry.userId, 40)}** (\`${entry.userId}\`) — ${channel} — ${time}`;
    });
    embed.addFields({ name: 'Last 5 caught', value: truncate(lines.join('\n'), 1024) });
  }

      embed.setFooter({ text: `${FOOTER} • counters are UTC based • reset with /resetstats` }).setTimestamp();
  return embed;
}

function helpEmbed(client) {
  return base(COLORS.brand)
    .setTitle('🤖 Super Owner DM commands')
    .setDescription([
      'All commands use the `!` prefix. Commands that act on a server accept an optional trailing `[guildId]`; if the bot is in one server it is used automatically.',
    ].join('\n'))
    .addFields(
      {
        name: 'General',
        value: [
          '`!help` — this message',
          '`!servers` — list servers, state and channel counts',
          '`!ping` — latency and system information',
          '`!config export` — receive config.json as a file',
        ].join('\n'),
      },
      {
        name: 'Trap control',
        value: [
          '`!toggle on|off [guildId]`',
          '`!status [guildId]`',
          '`!stats [guildId]`',
          '`!resetstats [guildId]` — set the counters back to zero',
          '`!resync [guildId]` — re-apply presence + app description',
        ].join('\n'),
      },
      {
        name: 'Configuration',
        value: [
          '`!whitelist add|remove|view <roleId> [guildId]`',
          '`!banchannel set|remove|view <channelId> [guildId]`',
          '`!triggermode set|view <mode> [guildId]` — all, links, media or links_media',
          '`!logchannel set|remove|view <channelId> [guildId]`',
          '`!embed send|remove <channelId> [guildId]`',
          '`!prefix set|remove|view <prefix> [guildId]` — text commands in the server',
        ].join('\n'),
      },
      {
        name: 'People',
        value: [
          '`!owner add|remove|list <userId>`',
          '`!junior add|remove|list <userId>`',
          '`!permcheck [guildId]`',
          '`!leave <guildId>`',
        ].join('\n'),
      },
    )
    .setFooter({ text: `${FOOTER} • ${client.user?.username ?? 'Security Bot'}` })
    .setTimestamp();
}

function serversEmbed(client) {
  const guilds = [...client.guilds.cache.values()];
  const { getGuild } = require('./config');

  const lines = guilds.map((guild, index) => {
    const cfg = getGuild(guild.id);
    return [
      `**${index + 1}. ${truncate(guild.name, 60)}**`,
      `ID: \`${guild.id}\` • Members: \`${guild.memberCount ?? '?'}\``,
      `Trap: ${cfg.enabled ? '🟢 ON' : '🔴 OFF'} • Ban channels: \`${cfg.banChannels.length}\``,
    ].join('\n');
  });

  return base(COLORS.brand)
    .setTitle(`🏠 Servers (${guilds.length})`)
    .setDescription(truncate(lines.join('\n\n') || '*The bot is not in any servers.*', 4000))
    .setFooter({ text: FOOTER })
    .setTimestamp();
}

function trapLogEmbed({ guild, author, member, snapshot, banned, banError, unbanned, unbanError, dmDelivered, skipped }) {
  const created = author.createdTimestamp;
  const joined = member?.joinedTimestamp;
  const ageDays = Number.isFinite(created) ? Math.max(0, Math.floor((Date.now() - created) / 86400000)) : null;

  const attachments = (snapshot.attachments || []);
  const attachmentLines = attachments.length > 0
    ? attachments.slice(0, 5).map((file) => `[${truncate(file.name || 'file', 40)}](${file.url})`)
    : [];

  const links = (snapshot.content.match(/https?:\/\/\S+/gi) || []).slice(0, 5);
  const resultLines = [
    `Ban: ${banned ? '✅ success' : `❌ failed (${truncate(banError || 'unknown error', 200)})`}`,
    `DM: ${dmDelivered ? '✅ sent' : '➖ failed / closed'}`,
    `Unban: ${banned ? (unbanned ? '✅ success' : `❌ failed (${truncate(unbanError || 'unknown error', 200)})`) : '➖ skipped'}`,
  ];

  const embed = base(banned ? COLORS.danger : COLORS.warning)
    .setTitle(skipped ? '⚠️ Security trap skipped' : '🪤 Security trap triggered')
    .addFields(
      { name: 'User', value: `${author.username}\n\`${author.id}\``, inline: true },
      {
        name: 'Account',
        value: `${discordTimestamp(created, 'f')}${ageDays === null ? '' : `\n${ageDays} day(s) old`}`,
        inline: true,
      },
      {
        name: 'Joined server',
        value: joined ? discordTimestamp(joined, 'f') : 'unknown',
        inline: true,
      },
      { name: 'Channel', value: `<#${snapshot.channelId}>`, inline: true },
      { name: 'Time', value: discordTimestamp(Date.now(), 'f'), inline: true },
      { name: 'Message ID', value: `\`${snapshot.messageId}\``, inline: true },
      {
        name: 'Message content',
        value: snapshot.content ? truncate(snapshot.content, 900) : '*empty*',
      },
      {
        name: 'Attachments / links',
        value: truncate([...attachmentLines, ...links].join('\n') || '*none*', 900),
      },
      skipped ? { name: 'Skip reason', value: truncate(skipped, 900) } : { name: 'Result', value: resultLines.join('\n') },
    )
    .setFooter({ text: `${guild.name} • ${FOOTER}` })
    .setTimestamp();

  return embed;
}

function peopleEmbed({ title, people, empty }) {
  const description = people.length > 0
    ? people.map((person, index) => `**${index + 1}.** <@${person.id}> (\`${person.id}\`) — ${person.username}`).join('\n')
    : empty;
  return infoEmbed(`${title} (${people.length})`, description);
}

module.exports = {
  COLORS,
  successEmbed,
  errorEmbed,
  warningEmbed,
  infoEmbed,
  confirmEmbed,
  cancelledEmbed,
  expiredEmbed,
  noPermissionEmbed,
  trapEmbed,
  removalDmEmbed,
  permissionEmbed,
  startupEmbed,
  statusEmbed,
  pingEmbed,
  statsEmbed,
  helpEmbed,
  serversEmbed,
  peopleEmbed,
  trapLogEmbed,
};
