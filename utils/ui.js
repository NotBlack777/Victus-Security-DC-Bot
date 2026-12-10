'use strict';

/**
 * Victus Components V2 layout library.
 *
 * Every user-facing message the bot sends is built here with the Discord
 * Components V2 builders: containers, sections, text displays, separators,
 * media galleries, thumbnails and file components. Nothing uses embeds.
 *
 * Panels are plain objects of the shape `{ components, files, plain }`:
 *   - `components` are the top-level builders for the message
 *   - `files` are the attachments referenced with `attachment://`
 *   - `plain` is an optional text summary retained for logging/debug
 *
 * Use `message(panel, { ephemeral })` to turn a panel into a send/edit payload
 * that carries the required `MessageFlags.IsComponentsV2` flag.
 */

const {
  ContainerBuilder,
  SectionBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  ThumbnailBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  FileBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  SeparatorSpacingSize,
  MessageFlags,
  AttachmentBuilder,
} = require('discord.js');

const { COLORS } = require('./theme');
const { buildCatalog } = require('./help');
const { renderBanner, renderBadge } = require('./banner');
const { truncate, discordTimestamp, formatDuration, formatBytes } = require('./format');

const FOOTER = 'Victus Security';
const IS_V2 = MessageFlags.IsComponentsV2;

// Discord limits for a Components V2 message. A message may hold 40 components
// and 4000 characters across every text field, so the shared builder below
// keeps a little margin and spends one running text budget.
const MAX_COMPONENTS = 40;
const TEXT_LIMIT = 4000;
const TEXT_BUDGET = 3900;

// Component types Discord accepts at the top level of a V2 message.
const TOP_LEVEL_TYPES = new Set([1, 9, 10, 12, 13, 14, 17]);
const ACTION_ROW_TYPES = new Set([2, 3, 5, 6, 7, 8]);

const TRIGGER_RULES = {
  all: 'Any message sent in this channel',
  links: 'Any message with a link',
  media: 'Any message with an image',
  links_media: 'Any message with a link or an image',
};

/* -------------------------------------------------------------------------- */
/* Primitives                                                                  */
/* -------------------------------------------------------------------------- */

const text = (content) => new TextDisplayBuilder().setContent(content);

const divider = (large = false) => new SeparatorBuilder()
  .setSpacing(large ? SeparatorSpacingSize.Large : SeparatorSpacingSize.Small)
  .setDivider(true);

function bannerAsset(variant) {
  const image = renderBanner(variant);
  if (!image) return null;
  return { url: `attachment://${image.name}`, file: new AttachmentBuilder(image.buffer, { name: image.name }) };
}

function badgeAsset(variant) {
  const image = renderBadge(variant);
  if (!image) return null;
  return { url: `attachment://${image.name}`, file: new AttachmentBuilder(image.buffer, { name: image.name }) };
}

/* -------------------------------------------------------------------------- */
/* Base panel                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * @param {object} options
 * @param {string} [options.accent='brand'] status key from theme COLORS
 * @param {string} [options.banner] banner variant key
 * @param {string} [options.badge] badge variant key (used as the section thumbnail)
 * @param {string} [options.thumbnailUrl] explicit thumbnail URL (overrides badge)
 * @param {number} [options.titleLevel=2] markdown heading level for the title
 * @param {string} [options.title]
 * @param {string} [options.description]
 * @param {Array<string|{label:string,value:string}|{row:import('discord.js').ActionRowBuilder}>} [options.body]
 * @param {string|null} [options.footer]
 */
function basePanel({
  accent = 'brand',
  banner = null,
  badge = null,
  thumbnailUrl = null,
  titleLevel = 2,
  title = null,
  description = null,
  body = [],
  footer = FOOTER,
} = {}) {
  const container = new ContainerBuilder().setAccentColor(COLORS[accent] ?? COLORS.brand);
  const files = [];
  const plain = [];

  // One budget shared by every text field, so a long panel is trimmed instead
  // of being rejected by Discord for breaking the 4000 character limit.
  let budget = TEXT_BUDGET;
  const spend = (value, limit = 3500) => {
    if (budget <= 0) return '';
    const out = truncate(String(value ?? ''), Math.max(0, Math.min(limit, budget)));
    budget -= out.length;
    return out;
  };

  if (banner) {
    const asset = bannerAsset(banner);
    if (asset) {
      container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(
          new MediaGalleryItemBuilder().setURL(asset.url).setDescription('Victus Security'),
        ),
      );
      files.push(asset.file);
    }
  }

  let thumbUrl = thumbnailUrl;
  if (!thumbUrl && badge) {
    const asset = badgeAsset(badge);
    if (asset) {
      thumbUrl = asset.url;
      files.push(asset.file);
    }
  }

  if (title) {
    const heading = spend(`${'#'.repeat(Math.max(1, Math.min(3, titleLevel)))} ${title}`, 250);
    if (heading) {
      if (thumbUrl) {
        container.addSectionComponents(
          new SectionBuilder()
            .addTextDisplayComponents(text(heading))
            .setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbUrl).setDescription('Victus Security')),
        );
      } else {
        container.addTextDisplayComponents(text(heading));
      }
    }
    plain.push(title);
  }

  if (description) {
    const copy = spend(description, 3500);
    if (copy) {
      if (title) container.addSeparatorComponents(divider());
      container.addTextDisplayComponents(text(copy));
    }
    plain.push(description);
  }

  const hasBodyContent = body.some((item) => item && (typeof item === 'string' || item.label !== undefined));
  if (hasBodyContent && (title || description)) container.addSeparatorComponents(divider());

  for (const item of body) {
    if (!item) continue;
    if (typeof item === 'string') {
      const chunk = spend(item, 3500);
      if (chunk) container.addTextDisplayComponents(text(chunk));
      plain.push(item);
    } else if (item.row) {
      if (title || description || hasBodyContent) container.addSeparatorComponents(divider());
      container.addActionRowComponents(item.row);
    } else if (item.label !== undefined) {
      const chunk = spend(`**${item.label}**\n${item.value}`, 3500);
      if (chunk) container.addTextDisplayComponents(text(chunk));
      plain.push(`${item.label}: ${item.value}`);
    }
  }

  if (footer !== null) {
    const mark = spend(`-# ${footer}`, 200);
    if (mark) {
      container.addSeparatorComponents(divider());
      container.addTextDisplayComponents(text(mark));
    }
  }

  return { components: [container], files, plain: plain.join('\n') };
}

/**
 * Turn a panel into a message payload with the Components V2 flag.
 * @param {ReturnType<typeof basePanel>} panel
 * @param {{ ephemeral?: boolean }} [options]
 */
function message(panel, { ephemeral = false } = {}) {
  const payload = {
    components: panel.components ?? [],
    flags: IS_V2 | (ephemeral ? MessageFlags.Ephemeral : 0),
  };
  if (panel.files && panel.files.length > 0) payload.files = panel.files;
  // Keep any allowed-mentions rules the panel asked for; the client default
  // (users only, no reply ping) applies otherwise.
  if (panel.allowedMentions) payload.allowedMentions = panel.allowedMentions;
  return payload;
}

/**
 * Check a Components V2 payload against the limits Discord enforces.
 * Used by the self-check so a broken panel is caught before it is sent.
 * @param {object} payload
 * @returns {string[]} problems; an empty list means the payload is valid
 */
function validatePayload(payload) {
  const problems = [];
  if (!payload || typeof payload !== 'object') return ['payload is not an object'];
  if ((payload.flags & IS_V2) !== IS_V2) problems.push('missing IsComponentsV2 flag');
  if ('content' in payload) problems.push('content is not allowed with Components V2');
  if ('embeds' in payload) problems.push('embeds are not allowed with Components V2');
  if (payload.poll) problems.push('polls are not allowed with Components V2');
  if (payload.stickers) problems.push('stickers are not allowed with Components V2');

  const components = payload.components ?? [];
  if (!Array.isArray(components) || components.length === 0) problems.push('no components');

  const fileNames = new Set((payload.files ?? []).map((file) => String(file?.name ?? file?.attachment ?? '')));
  const attachments = new Set();
  let count = 0;
  let chars = 0;

  const collectAttachments = (value) => {
    if (typeof value === 'string') {
      if (value.startsWith('attachment://')) attachments.add(value.slice('attachment://'.length));
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value) collectAttachments(entry);
      return;
    }
    if (value && typeof value === 'object') {
      for (const entry of Object.values(value)) collectAttachments(entry);
    }
  };

  const walk = (list, depth) => {
    for (const raw of list ?? []) {
      const component = typeof raw?.toJSON === 'function' ? raw.toJSON() : raw;
      if (!component) continue;
      count += 1;

      if (depth === 0 && !TOP_LEVEL_TYPES.has(component.type)) {
        problems.push(`top-level component type ${component.type} is not allowed`);
      }
      if (component.type === 17 && depth !== 0) problems.push('containers cannot be nested');

      if (component.type === 1) {
        const children = component.components ?? [];
        if (children.length === 0) problems.push('empty action row');
        if (children.length > 5) problems.push('an action row holds more than 5 components');
        if (children.some((child) => !ACTION_ROW_TYPES.has(child.type))) {
          problems.push('an action row holds an unsupported component');
        }
        const selects = children.filter((child) => child.type >= 3 && child.type <= 8);
        if (selects.length > 0 && children.length > 1) problems.push('a select menu must be alone in its action row');
      }

      if (component.type === 9) {
        const displays = (component.components ?? []).filter((child) => child.type === 10).length;
        if (displays < 1 || displays > 3) problems.push('a section needs 1 to 3 text displays');
      }

      for (const field of ['content', 'label', 'placeholder', 'description', 'title']) {
        if (typeof component[field] === 'string') {
          chars += component[field].length;
          if (component[field].length > TEXT_LIMIT) {
            problems.push(`${field} is longer than ${TEXT_LIMIT} characters`);
          }
        }
      }

      collectAttachments(component);
      walk(component.components, depth + 1);
    }
  };

  walk(components, 0);
  for (const name of attachments) {
    if (!fileNames.has(name)) problems.push(`no attachment for ${name}`);
  }
  if (count > MAX_COMPONENTS) problems.push(`too many components (${count})`);
  if (chars > TEXT_LIMIT) problems.push(`text is longer than ${TEXT_LIMIT} characters (${chars})`);
  return problems;
}

/* -------------------------------------------------------------------------- */
/* Result panels (section header + badge)                                      */
/* -------------------------------------------------------------------------- */

function successPanel(description, title = 'Success') {
  return basePanel({ accent: 'success', badge: 'success', title, description });
}

function errorPanel(description, title = 'Error') {
  return basePanel({ accent: 'danger', badge: 'danger', title, description });
}

function warningPanel(description, title = 'Warning') {
  return basePanel({ accent: 'warning', badge: 'warning', title, description });
}

function infoPanel(title, description, body = []) {
  return basePanel({ accent: 'info', badge: 'info', title, description, body });
}

/**
 * The one shared result panel: a tick for a success, a cross for a failure.
 * Every command and DM command uses this instead of repeating the ternary.
 * @param {{ ok: boolean, message: string }} result
 */
function resultPanel(result) {
  return result?.ok
    ? successPanel(result.message)
    : errorPanel(result?.message ?? 'The action failed.');
}

/** A compact text-only panel with no banner, badge or footer. */
function notePanel(content, variant = 'neutral') {
  return basePanel({ accent: variant, title: null, description: content, footer: null });
}

function confirmPanel(title, description, row, danger = false) {
  return basePanel({
    accent: danger ? 'danger' : 'warning',
    badge: danger ? 'danger' : 'warning',
    title,
    description,
    body: row ? [{ row }] : [],
  });
}

function cancelledPanel() {
  return basePanel({
    accent: 'neutral',
    badge: 'neutral',
    title: 'Cancelled',
    description: 'No changes were made.',
  });
}

function expiredPanel() {
  return basePanel({
    accent: 'neutral',
    badge: 'neutral',
    title: 'Confirmation expired',
    description: 'No changes were made. Run the command again if you still want to continue.',
  });
}

function noPermissionPanel() {
  return errorPanel('No permission.', 'Access denied');
}

function startupPanel(warnings) {
  return warningPanel(warnings.map((line) => `• ${line}`).join('\n'), 'Startup configuration notice');
}

/* -------------------------------------------------------------------------- */
/* Public trap panel                                                           */
/* -------------------------------------------------------------------------- */

/**
 * The sticky trap panel shown in the configured channel.
 * @param {import('discord.js').Client} client
 * @param {number} count
 * @param {'all'|'links'|'media'|'links_media'} triggerMode
 */
function trapPanel(client, count, triggerMode = 'all') {
  const total = Number.isFinite(Number(count)) ? Number(count) : 0;
  const rule = TRIGGER_RULES[triggerMode] ?? TRIGGER_RULES.all;
  const avatar = client?.user?.displayAvatarURL?.({ extension: 'png', size: 256 }) || null;

  return basePanel({
    accent: 'trap',
    banner: 'trap',
    thumbnailUrl: avatar,
    titleLevel: 1,
    title: '🚫 DO NOT SEND MESSAGES IN THIS CHANNEL',
    description: [
      'This channel is a **security trap for spam bots**. There is never a reason for a real member to post here.',
      `${rule} is treated as automated spam and the sender is **removed immediately**.`,
    ].join('\n\n'),
    body: [
      { label: '🪤 Caught', value: `\`${total}\` ${total === 1 ? 'account' : 'accounts'} removed` },
      { label: '🔐 Protected', value: 'Every message is scanned automatically' },
    ],
    footer: `${client?.user?.username ?? 'Security Bot'} • Security Trap`,
  });
}

/** DM sent to a caught user before the soft ban. */
function removalDmPanel(guild, inviteUrl) {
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

  return basePanel({
    accent: 'danger',
    banner: 'danger',
    title: `🚫 Removed from ${truncate(guild.name, 80)}`,
    description: lines.join('\n'),
    footer: `${guild.name} • Security`,
  });
}

/** Super Owner alert, e.g. a failed unban. */
function alertPanel(title, description) {
  return basePanel({ accent: 'danger', banner: 'danger', title, description });
}

/* -------------------------------------------------------------------------- */
/* Status / diagnostics                                                        */
/* -------------------------------------------------------------------------- */

function permissionPanel(report, note = null) {
  const clean = report.ok && report.warnings.length === 0;
  const variant = clean ? 'success' : report.ok ? 'warning' : 'danger';
  const body = [];
  if (note) body.push(note);
  body.push(
    { label: 'Administrator', value: report.admin ? '✅ Granted' : '➖ Not granted (individual permissions are checked)' },
    { label: 'Bot top role', value: truncate(report.botTopRole || 'unknown', 100) },
    { label: 'Guild', value: `\`${report.guildId}\`` },
  );

  if (report.issues.length > 0) {
    body.push({ label: '❌ Issues', value: report.issues.map((line) => `• ${line}`).join('\n') });
  }
  if (report.warnings.length > 0) {
    body.push({ label: '⚠️ Warnings', value: report.warnings.map((line) => `• ${line}`).join('\n') });
  }
  if (clean) {
    body.push({ label: 'Checks', value: '• Core permissions\n• Trap, log and panel channels\n• Role hierarchy' });
  }
  body.push({
    label: 'Hierarchy note',
    value: report.deep === false
      ? 'The member role hierarchy was not scanned because the trap is OFF. Run `/permcheck` for the full scan.'
      : "Administrator does not override role hierarchy. Members whose highest role is at or above the bot's highest role are skipped, and the server owner is always skipped.",
  });

  return basePanel({
    accent: variant,
    banner: variant,
    title: `🛡️ Permission check — ${truncate(report.guildName, 80)}`,
    description: clean
      ? 'All required permissions are present and the role hierarchy allows soft bans.'
      : 'The bot needs attention before the trap can work reliably.',
    body,
    footer: `${FOOTER} • ${new Date().toUTCString()}`,
  });
}

function statusPanel(report, row = null, note = null) {
  const on = report.enabled;
  const variant = on ? 'success' : 'neutral';
  const body = [];
  if (note) body.push(note);
  body.push(
    { label: 'Trap', value: on ? '🟢 ON' : '🔴 OFF' },
    { label: 'Presence', value: `${report.presenceIcon} ${report.actualPresence}${report.presenceMatches ? ' ✅' : ' ❌ (mismatch)'}` },
    {
      label: 'App description',
      value: report.description === null
        ? '❔ Unavailable (API error)'
        : `${truncate(report.description || '(empty)', 60)}${report.descriptionMatches ? ' ✅' : ' ❌ (mismatch)'}`,
    },
    { label: 'Uptime', value: formatDuration(report.uptimeMs) },
    { label: 'Ban channels', value: `\`${report.banChannelCount}\`` },
    { label: 'Whitelisted roles', value: `\`${report.whitelistCount}\`` },
    { label: 'Trigger mode', value: `\`${report.triggerMode ?? 'all'}\`` },
    { label: 'Log channel', value: report.logChannelId ? `<#${report.logChannelId}>` : '*not set*' },
    {
      label: 'Sticky panel',
      value: report.embedChannelId
        ? `<#${report.embedChannelId}>${report.embedMessageId ? '' : ' *(needs re-post)*'}`
        : '*not set*',
    },
    { label: 'Prefix', value: report.prefix ? `\`${report.prefix}\`` : '*not set*' },
    { label: 'Expected', value: `Presence \`${report.expectedPresence}\` • Description \`${truncate(report.desiredDescription, 40)}\`` },
  );
  if (row) body.push({ row });

  return basePanel({
    accent: variant,
    banner: variant,
    title: `📡 Status — ${truncate(report.guildName, 80)}`,
    description: on
      ? 'The trap is **ON**: messages in ban channels trigger a soft ban.'
      : 'The trap is **OFF**: ban channels are ignored and the sticky panel is not maintained.',
    body,
  });
}

function pingPanel(data) {
  return basePanel({
    accent: 'brand',
    banner: 'brand',
    title: '🏓 Ping & System',
    body: [
      { label: 'API latency', value: data.apiLatency === null ? 'n/a' : `\`${data.apiLatency} ms\`` },
      { label: 'WebSocket', value: `\`${data.wsLatency} ms\`` },
      { label: 'Server count', value: `\`${data.guildCount}\`` },
      { label: 'Memory (RSS)', value: `\`${formatBytes(data.rss)}\`` },
      { label: 'Heap', value: `\`${formatBytes(data.heapUsed)} / ${formatBytes(data.heapTotal)}\`` },
      { label: 'CPU', value: `\`${data.cpuPercent.toFixed(1)} %\`` },
      { label: 'Uptime', value: formatDuration(data.clientUptime) },
      { label: 'Process uptime', value: formatDuration(data.processUptime) },
      { label: 'Platform', value: `\`${data.platform}\`` },
      { label: 'Node.js', value: `\`${data.nodeVersion}\`` },
      { label: 'discord.js', value: `\`v${data.djsVersion}\`` },
      { label: 'Shards', value: `\`${data.shardCount}\`` },
    ],
  });
}

/**
 * Result of /setup: one line per step plus the final check.
 * @param {{ guildName: string, steps: Array<{label: string, state: 'ok'|'skip'|'fail', detail: string}>, report: object|null, permission: object|null }} data
 */
function setupPanel({ guildName, steps = [], report = null, permission = null }) {
  const icons = { ok: '✅', skip: '➖', fail: '❌' };
  const anyFail = steps.some((step) => step.state === 'fail');
  const hasIssues = permission ? permission.issues.length > 0 : false;
  const variant = anyFail || hasIssues ? 'danger' : report?.enabled ? 'success' : 'warning';

  const body = [
    {
      label: 'Steps',
      value: steps.map((step) => `${icons[step.state] ?? '•'} **${step.label}** — ${truncate(step.detail, 500)}`).join('\n'),
    },
  ];

  if (report) {
    body.push({
      label: 'Final check',
      value: [
        `Trap: ${report.enabled ? '🟢 ON' : '🔴 OFF'}`,
        `Trap channels: \`${report.banChannelCount}\``,
        `Whitelisted roles: \`${report.whitelistCount}\``,
        `Log channel: ${report.logChannelId ? `<#${report.logChannelId}>` : '*not set*'}`,
        `Sticky panel: ${report.embedChannelId ? `<#${report.embedChannelId}>${report.embedMessageId ? '' : ' *(needs re-post)*'}` : '*not set*'}`,
        `Trigger mode: \`${report.triggerMode ?? 'all'}\``,
        `Presence: ${report.presenceIcon} ${report.actualPresence}`,
      ].join('\n'),
    });
  }

  if (permission) {
    body.push({
      label: 'Permissions',
      value: permission.ok
        ? '✅ All required permissions and channel access are present.'
        : '❌ Issues found, see below.',
    });
    if (permission.issues.length > 0) {
      body.push({ label: '❌ Issues', value: permission.issues.map((line) => `• ${line}`).join('\n') });
    }
    if (permission.warnings.length > 0) {
      body.push({ label: '⚠️ Warnings', value: permission.warnings.map((line) => `• ${line}`).join('\n') });
    }
  }

  return basePanel({
    accent: variant,
    banner: variant,
    title: `🧭 Setup — ${truncate(guildName, 80)}`,
    description: report?.enabled
      ? 'The trap is ON. Test it once from a second account and check the log channel.'
      : 'Setup finished, but the trap is OFF. Run `/toggle on` when you are ready.',
    body,
    footer: `${FOOTER} • ${new Date().toUTCString()}`,
  });
}

function statsPanel(report) {
  const body = [
    { label: 'All-time caught', value: `\`${report.total}\`` },
    { label: 'Caught today', value: `\`${report.today}\`` },
    { label: 'Caught this week', value: `\`${report.week}\`` },
  ];

  if (report.recent.length === 0) {
    body.push({ label: 'Last 5 caught', value: '*No catches recorded yet.*' });
  } else {
    const lines = report.recent.map((entry) => {
      const time = discordTimestamp(Date.parse(entry.timestamp), 'R');
      const channel = entry.channelId ? `<#${entry.channelId}>` : 'unknown channel';
      return `• **${truncate(entry.username || entry.userId, 40)}** (\`${entry.userId}\`) — ${channel} — ${time}`;
    });
    body.push({ label: 'Last 5 caught', value: lines.join('\n') });
  }

  return basePanel({
    accent: 'brand',
    banner: 'brand',
    title: `📊 Trap statistics — ${truncate(report.guildName, 80)}`,
    body,
    footer: `${FOOTER} • counters are UTC based • reset with /resetstats`,
  });
}

/* -------------------------------------------------------------------------- */
/* Help menu                                                                   */
/* -------------------------------------------------------------------------- */

/** The group selector shared by every help panel. */
function helpRow(groups, selected = null) {
  const choices = groups
    .filter((group) => group.commands.length > 0)
    .slice(0, 25)
    .map((group) => new StringSelectMenuOptionBuilder()
      .setLabel(group.label)
      .setValue(group.key)
      .setDescription(truncate(`${group.commands.length} command${group.commands.length === 1 ? '' : 's'}`, 100))
      .setDefault(group.key === selected));

  // A select menu must be alone in its action row, so the home button gets a
  // row of its own.
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('help:group')
      .setPlaceholder('Choose a group')
      .addOptions(...choices),
  );
}

function helpHomeRow() {
  return new ActionRowBuilder().addComponents(
    button({ customId: 'help:home', label: 'All commands', emoji: '🏠' }),
  );
}

/**
 * The `/help` overview, or one group in detail when `selected` is given.
 * @param {import('discord.js').Client} client
 * @param {{ selected?: string|null }} [options]
 */
function helpMenuPanel(client, { selected = null } = {}) {
  const { groups, total } = buildCatalog(client);
  const group = selected ? groups.find((item) => item.key === selected) : null;

  if (group && group.commands.length > 0) {
    const body = group.commands.map((entry) => ({
      label: `/${entry.name}`,
      value: [
        entry.description,
        ...entry.usage.map((line) => `\`${line}\``),
        `-# ${entry.access}`,
      ].join('\n'),
    }));
    body.push({ row: helpRow(groups, group.key) });
    body.push({ row: helpHomeRow() });

    return basePanel({
      accent: 'brand',
      banner: 'brand',
      badge: 'brand',
      title: group.label,
      description: group.description,
      body,
      footer: `${FOOTER} • ${total} commands • the menu switches group`,
    });
  }

  const body = groups
    .filter((item) => item.commands.length > 0)
    .map((item) => ({
      label: item.label,
      value: item.commands.map((entry) => `\`/${entry.name}\` — ${truncate(entry.description, 120)}`).join('\n'),
    }));

  body.push({
    label: 'Super Owner DMs',
    value: 'Every command above also works from a DM with the `!` prefix, for example `!status` or `!toggle on`.',
  });
  body.push({ row: helpRow(groups) });

  return basePanel({
    accent: 'brand',
    banner: 'brand',
    badge: 'brand',
    title: '🤖 Command guide',
    description: 'Pick a group for every usage line, or run `/help command:<name>` for one command.',
    body,
    footer: `${FOOTER} • ${total} commands`,
  });
}

/**
 * One command in detail, used by `/help command:<name>`.
 * @param {import('discord.js').Client} client
 * @param {string} name
 */
function helpCommandPanel(client, name) {
  const { groups, entries } = buildCatalog(client);
  const entry = entries.find((item) => item.name === name);
  if (!entry) {
    return errorPanel(`There is no command named \`${name}\`. Run \`/help\` to see every command.`, 'Unknown command');
  }

  const group = groups.find((item) => item.key === entry.group);
  return basePanel({
    accent: 'brand',
    banner: 'brand',
    badge: 'brand',
    title: `/${entry.name}`,
    description: entry.description,
    body: [
      { label: 'Usage', value: entry.usage.map((line) => `\`${line}\``).join('\n') },
      { label: 'Who can run it', value: entry.access },
      { label: 'Group', value: group ? group.label : 'Other' },
      { row: helpRow(groups, entry.group) },
      { row: helpHomeRow() },
    ],
    footer: `${FOOTER} • /help for the full list`,
  });
}

function helpPanel(client) {
  return basePanel({
    accent: 'brand',
    banner: 'brand',
    badge: 'brand',
    title: '🤖 Super Owner DM commands',
    description: 'All commands use the `!` prefix. Commands that act on a server accept an optional trailing `[guildId]`; if the bot is in one server it is used automatically. In a server, `/help` opens the interactive command guide.',
    body: [
      {
        label: 'General',
        value: [
          '`!help` — this message',
          '`!servers` — list servers, state and channel counts',
          '`!ping` — latency and system information',
          '`!config export` — receive config.json as a file',
        ].join('\n'),
      },
      {
        label: 'Trap control',
        value: [
          '`!toggle on|off [guildId]`',
          '`!status [guildId]`',
          '`!stats [guildId]`',
          '`!resetstats [guildId]` — set the counters back to zero',
          '`!resync [guildId]` — re-apply presence + app description',
        ].join('\n'),
      },
      {
        label: 'Configuration',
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
        label: 'People',
        value: [
          '`!owner add|remove|list <userId>`',
          '`!junior add|remove|list <userId>`',
          '`!permcheck [guildId]`',
          '`!leave <guildId>`',
        ].join('\n'),
      },
    ],
    footer: `${FOOTER} • ${client.user?.username ?? 'Security Bot'}`,
  });
}

function serversPanel(client) {
  const { getGuild } = require('./config');
  const guilds = [...client.guilds.cache.values()];

  const lines = guilds.map((guild, index) => {
    const config = getGuild(guild.id);
    return [
      `**${index + 1}. ${truncate(guild.name, 60)}**`,
      `ID: \`${guild.id}\` • Members: \`${guild.memberCount ?? '?'}\``,
      `Trap: ${config.enabled ? '🟢 ON' : '🔴 OFF'} • Ban channels: \`${config.banChannels.length}\``,
    ].join('\n');
  });

  return basePanel({
    accent: 'brand',
    banner: 'brand',
    title: `🏠 Servers (${guilds.length})`,
    description: truncate(lines.join('\n\n') || '*The bot is not in any servers.*', 3500),
  });
}

function trapLogPanel({ guild, author, member, snapshot, banned, banError, unbanned, unbanError, dmDelivered, skipped }) {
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

  const variant = banned ? 'danger' : 'warning';
  return basePanel({
    accent: variant,
    banner: variant,
    title: skipped ? '⚠️ Security trap skipped' : '🪤 Security trap triggered',
    body: [
      { label: 'User', value: `${author.username}\n\`${author.id}\`` },
      { label: 'Account', value: `${discordTimestamp(created, 'f')}${ageDays === null ? '' : `\n${ageDays} day(s) old`}` },
      { label: 'Joined server', value: joined ? discordTimestamp(joined, 'f') : 'unknown' },
      { label: 'Channel', value: `<#${snapshot.channelId}>` },
      { label: 'Time', value: discordTimestamp(Date.now(), 'f') },
      { label: 'Message ID', value: `\`${snapshot.messageId}\`` },
      { label: 'Message content', value: snapshot.content ? truncate(snapshot.content, 900) : '*empty*' },
      { label: 'Attachments / links', value: truncate([...attachmentLines, ...links].join('\n') || '*none*', 900) },
      skipped
        ? { label: 'Skip reason', value: truncate(skipped, 900) }
        : { label: 'Result', value: resultLines.join('\n') },
    ],
    footer: `${guild.name} • ${FOOTER}`,
  });
}

function peoplePanel({ title, people, empty }) {
  const description = people.length > 0
    ? people.map((person, index) => `**${index + 1}.** <@${person.id}> (\`${person.id}\`) — ${person.username}`).join('\n')
    : empty;
  return infoPanel(`${title} (${people.length})`, description);
}

/* -------------------------------------------------------------------------- */
/* Config export (file component)                                              */
/* -------------------------------------------------------------------------- */

/**
 * A panel that ships config.json as a downloadable file component.
 * @param {string} filePath
 */
function configExportPanel(filePath) {
  const container = new ContainerBuilder().setAccentColor(COLORS.brand);
  const files = [new AttachmentBuilder(filePath, { name: 'config.json' })];

  const banner = bannerAsset('brand');
  if (banner) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(banner.url).setDescription('Victus Security'),
      ),
    );
    files.unshift(banner.file);
  }

  container
    .addTextDisplayComponents(text('## 📁 Config export'))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text('The current `config.json` is attached below.'))
    .addSeparatorComponents(divider())
    .addFileComponents(new FileBuilder().setURL('attachment://config.json'))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(`-# ${FOOTER}`));

  return { components: [container], files, plain: 'Config export: config.json attached.' };
}

/* -------------------------------------------------------------------------- */
/* Button rows                                                                 */
/* -------------------------------------------------------------------------- */

function buttonRow(buttons) {
  return new ActionRowBuilder().addComponents(...buttons);
}

function button({ customId, label, style = ButtonStyle.Secondary, emoji = null }) {
  const builder = new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style);
  if (emoji) builder.setEmoji(emoji);
  return builder;
}

module.exports = {
  FOOTER,
  TRIGGER_RULES,
  IS_V2,
  message,
  basePanel,
  text,
  divider,
  buttonRow,
  button,
  MAX_COMPONENTS,
  TEXT_LIMIT,
  TEXT_BUDGET,
  validatePayload,
  resultPanel,
  successPanel,
  errorPanel,
  warningPanel,
  infoPanel,
  notePanel,
  confirmPanel,
  cancelledPanel,
  expiredPanel,
  noPermissionPanel,
  startupPanel,
  trapPanel,
  removalDmPanel,
  alertPanel,
  permissionPanel,
  statusPanel,
  pingPanel,
  setupPanel,
  statsPanel,
  helpRow,
  helpMenuPanel,
  helpCommandPanel,
  helpPanel,
  serversPanel,
  trapLogPanel,
  peoplePanel,
  configExportPanel,
};
