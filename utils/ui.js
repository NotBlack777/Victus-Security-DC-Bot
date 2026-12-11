'use strict';

/**
 * Victus Guard interface library.
 *
 * Every user-facing message the bot sends is built here with the Discord
 * Components V2 builders: containers, sections, text displays, separators,
 * thumbnails, media galleries and file components. Nothing uses embeds.
 *
 * Design rules:
 *   - Monochrome. Containers carry no accent colour at all.
 *   - Hierarchy comes from headings, small muted labels, spacing and separators.
 *   - No emoji. State is written as a word, graphics come from the canvas art.
 *   - Short copy and one footer line: "Victus Security".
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
  ChannelSelectMenuBuilder,
  RoleSelectMenuBuilder,
  SeparatorSpacingSize,
  MessageFlags,
  AttachmentBuilder,
} = require('discord.js');

const { buildCatalog } = require('./help');
const { renderBanner, renderBadge } = require('./banner');
const { renderCard } = require('./card');
const { truncate, discordTimestamp, formatDuration, formatBytes } = require('./format');

const FOOTER = 'Victus Security';
const IS_V2 = MessageFlags.IsComponentsV2;

// Discord limits for a Components V2 message. A message may hold 40 components
// and 4000 characters across every text field, so the shared builder below
// keeps a little margin and spends one running text budget.
const MAX_COMPONENTS = 40;
const TEXT_LIMIT = 4000;
const TEXT_BUDGET = 3900;
const MAX_AUTOMOD_CARD_ROWS = 80;

// Component types Discord accepts at the top level of a V2 message.
const TOP_LEVEL_TYPES = new Set([1, 9, 10, 12, 13, 14, 17]);
const ACTION_ROW_TYPES = new Set([2, 3, 5, 6, 7, 8]);

// Discord's per-component limits, checked by validatePayload.
const BUTTON_LABEL_LIMIT = 80;
const CUSTOM_ID_LIMIT = 100;
const SELECT_HINT_LIMIT = 150;
const SELECT_OPTION_LIMIT = 25;
const OPTION_LABEL_LIMIT = 100;
const OPTION_DESCRIPTION_LIMIT = 100;

// The interface is monochrome and text only.
const COLOUR_KEYS = new Set(['color', 'colour', 'accent_color', 'accentColor', 'accent_colour']);
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{2B50}]/u;

// The counter name used in the public trap panel.
const THREAT_LABEL = 'Threats neutralized';

/* -------------------------------------------------------------------------- */
/* Primitives                                                                  */
/* -------------------------------------------------------------------------- */

const text = (content) => new TextDisplayBuilder().setContent(content);

const divider = (large = false) => new SeparatorBuilder()
  .setSpacing(large ? SeparatorSpacingSize.Large : SeparatorSpacingSize.Small)
  .setDivider(true);

/** A small muted label above a value: the only "colour" in the design. */
const field = (label, value) => ({ label, value });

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

/** A card is one rendered PNG with the whole overview inside it. */
function cardAsset(spec) {
  const image = renderCard(spec);
  if (!image) return null;
  return { url: `attachment://${image.name}`, file: new AttachmentBuilder(image.buffer, { name: image.name }) };
}

/** A clock age in plain words, for text that goes into a card. */
function plainAge(milliseconds) {
  if (!Number.isFinite(milliseconds)) return 'unknown time';
  const seconds = Math.max(0, Math.floor((Date.now() - milliseconds) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
/** Strip markdown and mentions, because a card draws plain text only. */
function plainText(value, max = 600) {
  return truncate(String(value ?? '')
    .replace(/<#(\d+)>/g, '#$1')
    .replace(/<@!?(\d+)>/g, '@$1')
    .replace(/<t:(\d+):[a-zA-Z]>/g, (match, seconds) => plainAge(Number(seconds) * 1000))
    .replace(/\*\*/g, '')
    .replace(/`/g, ''), max);
}

/* -------------------------------------------------------------------------- */
/* Base panel                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * One neutral container: banner, heading with a mark, description, fields,
 * button rows and the footer.
 *
 * @param {object} options
 * @param {string|null} [options.banner] banner art variant
 * @param {string|null} [options.badge] mark variant, used as the thumbnail
 * @param {string|null} [options.thumbnailUrl] explicit thumbnail (overrides badge)
 * @param {string|null} [options.eyebrow] small line above the title
 * @param {number} [options.titleLevel=2] markdown heading level for the title
 * @param {string|null} [options.title]
 * @param {string|null} [options.description]
 * @param {Array<string|{label:string,value:string}|{row:import('discord.js').ActionRowBuilder}>} [options.body]
 * @param {string|null} [options.footer]
 */
function basePanel({
  banner = null,
  card = null,
  badge = null,
  thumbnailUrl = null,
  eyebrow = null,
  titleLevel = 2,
  title = null,
  description = null,
  body = [],
  footer = FOOTER,
} = {}) {
  const container = new ContainerBuilder();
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

  // The card, when one is given, is the whole overview and takes the place of
  // the banner. A card replaces its text body in the panels that use it.
  let artAdded = false;
  if (card) {
    const asset = cardAsset(card);
    if (asset) {
      container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(
          new MediaGalleryItemBuilder()
            .setURL(asset.url)
            .setDescription(truncate(card.title ?? FOOTER, 200)),
        ),
      );
      files.push(asset.file);
      artAdded = true;
    }
  }

  if (!artAdded && banner) {
    const asset = bannerAsset(banner);
    if (asset) {
      container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(
          new MediaGalleryItemBuilder().setURL(asset.url).setDescription(FOOTER),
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

  const headingLines = [];
  if (eyebrow) headingLines.push(`-# ${eyebrow}`);
  if (title) headingLines.push(`${'#'.repeat(Math.max(1, Math.min(3, titleLevel)))} ${title}`);

  if (headingLines.length > 0) {
    const heading = spend(headingLines.join('\n'), 460);
    if (heading) {
      if (thumbUrl) {
        container.addSectionComponents(
          new SectionBuilder()
            .addTextDisplayComponents(text(heading))
            .setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbUrl).setDescription(FOOTER)),
        );
      } else {
        container.addTextDisplayComponents(text(heading));
      }
    }
    if (title) plain.push(title);
  }

  if (description) {
    const copy = spend(description, 3500);
    if (copy) {
      if (headingLines.length > 0) container.addSeparatorComponents(divider());
      container.addTextDisplayComponents(text(copy));
    }
    plain.push(description);
  }

  // Fields are grouped into one text display so the panel stays compact, with
  // one blank line between entries for a calm rhythm.
  let pending = [];
  let bodyDividerAdded = false;
  let wroteSomething = headingLines.length > 0 || Boolean(description);

  // One hairline between the introduction and the first block of details.
  const openBody = () => {
    if (wroteSomething && !bodyDividerAdded) {
      container.addSeparatorComponents(divider());
      bodyDividerAdded = true;
    }
  };

  const flushFields = () => {
    if (pending.length === 0) return;
    const content = spend(pending.join('\n\n'), 3500);
    if (content) {
      openBody();
      container.addTextDisplayComponents(text(content));
    }
    pending = [];
    wroteSomething = true;
  };

  for (const item of body) {
    if (!item) continue;
    if (typeof item === 'string') {
      pending.push(item);
      plain.push(item);
      continue;
    }
    if (item.row) {
      flushFields();
      openBody();
      container.addActionRowComponents(item.row);
      wroteSomething = true;
      continue;
    }
    if (item.label !== undefined) {
      pending.push(`-# ${item.label}\n${item.value}`);
      plain.push(`${item.label}: ${item.value}`);
    }
  }
  flushFields();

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
 * A panel made of one card image, an optional button row and the footer.
 * `fallback` returns the text panel for hosts that cannot render a card.
 * @param {{ card: object, actions?: Array<object>, fallback: () => ReturnType<typeof basePanel> }} options
 */
function cardPanel({ card, actions = [], fallback }) {
  const asset = cardAsset(card);
  if (!asset) return fallback();

  const container = new ContainerBuilder();
  container.addMediaGalleryComponents(
    new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder()
        .setURL(asset.url)
        .setDescription(truncate(card.title ?? FOOTER, 200)),
    ),
  );

  for (const row of actions) {
    if (!row) continue;
    container.addSeparatorComponents(divider());
    container.addActionRowComponents(row);
  }

  container.addSeparatorComponents(divider());
  container.addTextDisplayComponents(text(`-# ${FOOTER}`));

  return {
    components: [container],
    files: [asset.file],
    plain: [card.eyebrow, card.title, card.subtitle].filter(Boolean).join(' '),
  };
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

      for (const key of Object.keys(component)) {
        if (COLOUR_KEYS.has(key) && component[key] !== null && component[key] !== undefined) {
          problems.push(`colour is not allowed (${key})`);
        }
      }

      for (const name of ['content', 'label', 'placeholder', 'description', 'title']) {
        if (typeof component[name] === 'string') {
          chars += component[name].length;
          if (component[name].length > TEXT_LIMIT) {
            problems.push(`${name} is longer than ${TEXT_LIMIT} characters`);
          }
          if (EMOJI.test(component[name])) problems.push(`emoji is not allowed in ${name}`);
        }
      }

      if (component.type === 2) {
        if (typeof component.label !== 'string' || component.label.length === 0) {
          problems.push('a button needs a label');
        } else if (component.label.length > BUTTON_LABEL_LIMIT) {
          problems.push(`a button label is longer than ${BUTTON_LABEL_LIMIT} characters`);
        }
        if (typeof component.custom_id !== 'string' || component.custom_id.length === 0) {
          problems.push('a button needs a custom_id');
        } else if (component.custom_id.length > CUSTOM_ID_LIMIT) {
          problems.push(`a custom_id is longer than ${CUSTOM_ID_LIMIT} characters`);
        }
      }

      if (component.type === 3) {
        if (typeof component.custom_id !== 'string' || component.custom_id.length === 0) {
          problems.push('a select menu needs a custom_id');
        } else if (component.custom_id.length > CUSTOM_ID_LIMIT) {
          problems.push(`a custom_id is longer than ${CUSTOM_ID_LIMIT} characters`);
        }
        if (typeof component.placeholder === 'string' && component.placeholder.length > SELECT_HINT_LIMIT) {
          problems.push(`a select placeholder is longer than ${SELECT_HINT_LIMIT} characters`);
        }
        const options = component.options ?? [];
        if (!Array.isArray(options) || options.length === 0) {
          problems.push('a select menu needs options');
        } else if (options.length > SELECT_OPTION_LIMIT) {
          problems.push(`a select menu holds more than ${SELECT_OPTION_LIMIT} options`);
        }
        for (const option of options) {
          if (typeof option?.label !== 'string' || option.label.length === 0 || option.label.length > OPTION_LABEL_LIMIT) {
            problems.push(`a select option label must be 1 to ${OPTION_LABEL_LIMIT} characters`);
          }
          if (typeof option?.value !== 'string' || option.value.length === 0 || option.value.length > CUSTOM_ID_LIMIT) {
            problems.push(`a select option value must be 1 to ${CUSTOM_ID_LIMIT} characters`);
          }
          if (typeof option?.description === 'string') {
            if (option.description.length > OPTION_DESCRIPTION_LIMIT) {
              problems.push(`a select option description is longer than ${OPTION_DESCRIPTION_LIMIT} characters`);
            }
            if (EMOJI.test(option.description) || EMOJI.test(option.label ?? '')) {
              problems.push('emoji is not allowed in a select option');
            }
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
/* Result panels                                                               */
/* -------------------------------------------------------------------------- */

function successPanel(description, title = 'Done') {
  return basePanel({ badge: 'success', title, description });
}

function errorPanel(description, title = 'That did not work') {
  return basePanel({ badge: 'danger', title, description });
}

function warningPanel(description, title = 'Heads up') {
  return basePanel({ badge: 'warning', title, description });
}

function infoPanel(title, description, body = []) {
  return basePanel({ badge: 'info', title, description, body });
}

function automodCardPanel({
  eyebrow = 'Victus Guard · AutoMod',
  title,
  description = '',
  body = [],
  mark = 'info',
  badge = null,
  metrics = null,
  groups = null,
  groupColumns = 1,
  pills = null,
  actions = [],
}) {
  const rows = Array.isArray(groups) && groups.length > 0
    ? []
    : body
      .filter((entry) => typeof entry === 'string' || (entry && typeof entry === 'object' && 'label' in entry && 'value' in entry))
      .slice(0, MAX_AUTOMOD_CARD_ROWS)
      .map((entry) => (typeof entry === 'string'
        ? { label: 'Details', value: plainText(entry) }
        : { label: plainText(entry.label, 120), value: plainText(entry.value) }));

  if (rows.length > 0) {
    const totalEntries = body.filter((entry) => typeof entry === 'string' || (entry && typeof entry === 'object' && 'label' in entry && 'value' in entry)).length;
    const omittedRows = totalEntries - rows.length;
    if (omittedRows > 0) rows.push({ label: 'More', value: `${omittedRows} additional item(s) omitted from this image.` });
  }

  const defaultBadge = badge || (mark === 'success'
    ? { label: 'UPDATED', tone: 'ok' }
    : mark === 'danger'
      ? { label: 'FAILED', tone: 'danger' }
      : mark === 'warning'
        ? { label: 'CONFIRM', tone: 'warn' }
        : null);

  return cardPanel({
    card: {
      eyebrow: plainText(eyebrow, 80),
      title: plainText(title, 180),
      subtitle: plainText(description, 450),
      badge: defaultBadge,
      metrics,
      groups,
      groupColumns,
      rows,
      pills,
      mark,
    },
    actions,
    fallback: () => basePanel({
      eyebrow: plainText(eyebrow, 80),
      title,
      description,
      body,
    }),
  });
}

function automodStatusPanel(automodConfig, modules = []) {
  const on = Boolean(automodConfig?.enabled);
  const modList = Array.isArray(modules) && modules.length > 0
    ? modules
    : Object.keys(automodConfig?.modules || {}).map((name) => [name, name]);

  const enabledCount = modList.filter(([name]) => automodConfig?.modules?.[name]?.enabled).length;
  const totalActions = modList.reduce(
    (sum, [name]) => sum + (automodConfig?.stats?.actionedByModule?.[name] ?? 0),
    0,
  );

  const toRow = ([name, label]) => {
    const mod = automodConfig?.modules?.[name] || {};
    const count = automodConfig?.stats?.actionedByModule?.[name] ?? 0;
    const state = mod.enabled ? 'ON' : 'OFF';
    return {
      label,
      value: `${state} · ${mod.action || 'delete'} · ${count}x`,
      tone: mod.enabled ? 'ok' : 'muted',
      mono: true,
    };
  };

  const splitAt = Math.ceil(modList.length / 2);
  const leftModules = modList.slice(0, splitAt).map(toRow);
  const rightModules = modList.slice(splitAt).map(toRow);

  const fallbackBody = modList.map(([name, label]) => {
    const mod = automodConfig?.modules?.[name] || {};
    const count = automodConfig?.stats?.actionedByModule?.[name] ?? 0;
    return field(label, `${mod.enabled ? 'ON' : 'OFF'} · action ${mod.action || 'delete'} · ${count} actioned`);
  });

  return automodCardPanel({
    eyebrow: 'AutoMod status',
    title: 'Victus AutoMod',
    description: on
      ? 'Enabled protection modules are actively monitoring messages.'
      : 'Master switch is off. Protection modules are paused.',
    mark: on ? 'success' : 'neutral',
    badge: {
      label: on ? 'ENABLED' : 'DISABLED',
      tone: on ? 'ok' : 'neutral',
    },
    metrics: [
      {
        label: 'Master switch',
        value: on ? 'ON' : 'OFF',
        detail: on ? 'Protection active' : 'Paused',
        accent: on ? 'purple' : null,
        mono: false,
      },
      {
        label: 'Active modules',
        value: `${enabledCount} / ${modList.length}`,
        detail: `${modList.length - enabledCount} disabled`,
      },
      {
        label: 'Total actions',
        value: String(totalActions),
        detail: 'Across all modules',
        accent: totalActions > 0 ? 'yellow' : null,
      },
    ],
    groupColumns: 2,
    groups: [
      { title: 'Content & spam', rows: leftModules, empty: 'No modules configured.' },
      { title: 'Threats & raids', rows: rightModules, empty: 'No modules configured.' },
    ],
    pills: [
      { label: on ? 'AutoMod ON' : 'AutoMod OFF', accent: on ? 'purple' : null },
      `${enabledCount} active`,
      `${totalActions} actioned`,
    ],
    body: fallbackBody,
  });
}

function automodInfoPanel(title, description, body = []) {
  return automodCardPanel({ title, description, body });
}

function automodSuccessPanel(description, title = 'Done') {
  return automodCardPanel({ title, description, mark: 'success' });
}

function automodErrorPanel(description, title = 'That did not work') {
  return automodCardPanel({ title, description, mark: 'danger' });
}

function automodResultPanel(result) {
  return result?.ok
    ? automodSuccessPanel(result.message)
    : automodErrorPanel(result?.message ?? 'The action failed.');
}

function automodConfirmPanel(title, description, row, mark = 'warning') {
  return automodCardPanel({
    title,
    description,
    mark,
    actions: row ? [row] : [],
  });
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

/** A compact text-only panel with no banner, mark or footer. */
function notePanel(content) {
  return basePanel({ title: null, description: content, footer: null });
}

function confirmPanel(title, description, row, danger = false) {
  return basePanel({
    badge: danger ? 'danger' : 'warning',
    eyebrow: hardState('Please confirm'),
    title,
    description,
    body: row ? [{ row }] : [],
  });
}

/** A quiet uppercase line for state, used as the panel eyebrow. */
function hardState(label) {
  return String(label).toUpperCase();
}

function cancelledPanel() {
  return basePanel({
    badge: 'neutral',
    title: 'Cancelled',
    description: 'Nothing changed.',
  });
}

function expiredPanel() {
  return basePanel({
    badge: 'neutral',
    title: 'Confirmation expired',
    description: 'Nothing changed. Run the command again if you still want to continue.',
  });
}

function noPermissionPanel() {
  return basePanel({
    badge: 'danger',
    eyebrow: hardState('Access denied'),
    title: 'You cannot run this',
    description: 'Your rank is too low for this command. Ask an owner if you need access.',
  });
}

function startupPanel(warnings) {
  return basePanel({
    badge: 'warning',
    eyebrow: hardState('Startup'),
    title: 'Configuration notice',
    description: warnings.map((line) => `• ${line}`).join('\n'),
  });
}

/* -------------------------------------------------------------------------- */
/* Public trap panel                                                           */
/* -------------------------------------------------------------------------- */

/** The disabled pill under the warning text. */
function threatCounterRow(total) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('trap:counter')
      .setLabel(`${THREAT_LABEL} · ${total}`)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(true),
  );
}

/**
 * The sticky panel in the configured trap channel. Public: it must never show
 * a setting, a channel, a role or the trigger mode.
 * @param {import('discord.js').Client} client
 * @param {number} count
 */
function trapPanel(client, count) {
  const total = Number.isFinite(Number(count)) ? Math.max(0, Math.floor(Number(count))) : 0;
  const avatar = client?.user?.displayAvatarURL?.({ extension: 'png', size: 256 }) || null;

  return basePanel({
    banner: 'trap',
    thumbnailUrl: avatar,
    eyebrow: hardState('Victus Guard'),
    titleLevel: 1,
    title: 'This channel is a dead end.',
    description: [
      'It is a bait channel. No real member needs to post here.',
      'Every message is read as automated spam. The account is soft-banned: it leaves the server now, comes back at once, and its recent messages are cleared.',
    ].join('\n\n'),
    body: [
      field('What happens next', 'The message is removed and the account is out for a moment. Nothing is held against a real member.'),
      field('Removed by mistake?', 'Secure your account first, then ask a moderator for a fresh invite.'),
      { row: threatCounterRow(total) },
    ],
    footer: FOOTER,
  });
}

/** DM sent to a caught user before the soft ban. */
function removalDmPanel(guild, inviteUrl) {
  const lines = [
    `You posted in **${truncate(guild.name, 80)}** and were removed by the security trap.`,
    '',
    'That channel is a bait channel for spam bots and compromised accounts. If you wrote that message yourself, someone else may be using your account.',
  ];

  return basePanel({
    banner: 'danger',
    eyebrow: hardState('Security notice'),
    title: 'You were removed from the server',
    description: lines.join('\n'),
    body: [
      field('Secure your account', [
        '• Change your Discord password now',
        '• Turn on two-factor authentication',
        '• Remove unknown apps under Settings → Authorized Apps',
        '• Review your active sessions and connected accounts',
      ].join('\n')),
      field('Rejoin', inviteUrl
        ? `Once your account is safe, use this link: ${inviteUrl}`
        : 'Ask a server admin for a fresh invite once your account is safe.'),
    ],
    footer: FOOTER,
  });
}

/** Super Owner alert, e.g. a failed unban. */
function alertPanel(title, description) {
  return basePanel({ badge: 'danger', eyebrow: hardState('Super Owner'), title, description });
}

/* -------------------------------------------------------------------------- */
/* Status / diagnostics (private only)                                         */
/* -------------------------------------------------------------------------- */

function permissionPanel(report, note = null) {
  const clean = report.ok && report.warnings.length === 0;
  const state = clean ? 'success' : report.ok ? 'warning' : 'danger';

  // Shown when the host cannot render a card.
  const textPanel = () => {
    const body = [];
    if (note) body.push(note);
    body.push(
      field('Administrator', report.admin ? 'Granted' : 'Not granted (single permissions are checked instead)'),
      field('Bot top role', truncate(report.botTopRole || 'unknown', 100)),
      field('Server', `\`${report.guildId}\``),
    );

    if (report.issues.length > 0) {
      body.push(field('Issues', report.issues.map((line) => `• ${line}`).join('\n')));
    }
    if (report.warnings.length > 0) {
      body.push(field('Warnings', report.warnings.map((line) => `• ${line}`).join('\n')));
    }
    if (clean) {
      body.push(field('Checked', '• Core permissions\n• Trap, log and panel channels\n• Role hierarchy'));
    }
    body.push(field(
      'Hierarchy note',
      report.deep === false
        ? 'The member hierarchy was not scanned because the trap is OFF. Run `/permcheck` for the full scan.'
        : 'Administrator does not bypass role hierarchy. The server owner is always skipped.',
    ));

    return basePanel({
      badge: state,
      eyebrow: hardState('Permission check'),
      title: truncate(report.guildName, 80),
      description: clean
        ? 'Every required permission is present and the hierarchy allows soft bans.'
        : 'The bot needs attention before the trap can work reliably.',
      body,
    });
  };

  const rows = [];
  if (note) rows.push({ label: 'Note', value: plainText(note) });
  rows.push(
    { label: 'Administrator', value: report.admin ? 'Granted' : 'Not granted (single permissions are checked instead)' },
    { label: 'Bot top role', value: truncate(report.botTopRole || 'unknown', 100) },
    { label: 'Server', value: String(report.guildId) },
  );
  if (report.issues.length > 0) {
    rows.push({ label: 'Issues', value: report.issues.map((line) => `• ${plainText(line, 200)}`).join('\n') });
  }
  if (report.warnings.length > 0) {
    rows.push({ label: 'Warnings', value: report.warnings.map((line) => `• ${plainText(line, 200)}`).join('\n') });
  }
  rows.push({
    label: 'Hierarchy',
    value: report.deep === false
      ? 'The member hierarchy was not scanned because the trap is OFF.'
      : 'Administrator does not bypass role hierarchy. The server owner is always skipped.',
  });

  return cardPanel({
    card: {
      eyebrow: 'Permission check',
      title: truncate(report.guildName, 80),
      subtitle: clean
        ? 'Every required permission is present and the hierarchy allows soft bans.'
        : 'The bot needs attention before the trap can work reliably.',
      rows,
      pills: [
        clean ? 'All checks pass' : report.ok ? 'Warnings' : 'Issues',
        `${report.issues.length} issue(s)`,
        `${report.warnings.length} warning(s)`,
        report.admin ? 'Administrator' : 'Single permissions',
      ],
      mark: state,
    },
    fallback: textPanel,
  });
}

function statusPanel(report, row = null, note = null) {
  const on = Boolean(report.enabled);
  const textPanel = () => {
    const body = [];
    if (note) body.push(note);
    body.push(
      field('Trap', on ? '**ON** — messages in trap channels trigger a soft ban' : '**OFF** — trap channels are ignored'),
      field('Presence', `${report.actualPresence} (${report.presenceMatches ? 'matches' : 'differs from expected'})`),
      field('App description', report.description === null
        ? 'Unavailable'
        : `${truncate(report.description || '(empty)', 60)} (${report.descriptionMatches ? 'matches' : 'differs'})`),
      field('Uptime', formatDuration(report.uptimeMs)),
      field('Trap channels', `\`${report.banChannelCount}\``),
      field('Whitelisted roles', `\`${report.whitelistCount}\``),
      field('Trigger mode', `\`${report.triggerMode ?? 'all'}\``),
      field('Log channel', report.logChannelId ? `<#${report.logChannelId}>` : '*not set*'),
      field('Sticky panel', report.embedChannelId
        ? `<#${report.embedChannelId}>${report.embedMessageId ? '' : ' (needs a re-post)'}`
        : '*not set*'),
      field('Prefix', report.prefix ? `\`${report.prefix}\`` : '*not set*'),
      field('Expected', `Presence \`${report.expectedPresence}\`\nDescription \`${truncate(report.desiredDescription, 40)}\``),
    );
    if (row) body.push({ row });

    return basePanel({
      badge: on ? 'success' : 'neutral',
      eyebrow: hardState('Trap status'),
      title: truncate(report.guildName, 80),
      description: on
        ? 'The trap is armed and watchful.'
        : 'The trap is asleep. Trap channels do nothing and the sticky panel is not maintained.',
      body,
    });
  };

  const syncRows = [
    {
      label: 'Presence',
      value: `${report.actualPresence} (${report.presenceMatches ? 'matches' : 'differs'})`,
      tone: report.presenceMatches ? 'ok' : 'warn',
      mono: true,
    },
    {
      label: 'App description',
      value: report.description === null
        ? 'Unavailable'
        : `${truncate(report.description || '(empty)', 36)} (${report.descriptionMatches ? 'matches' : 'differs'})`,
      tone: report.descriptionMatches ? 'ok' : 'warn',
    },
    {
      label: 'Expected',
      value: `Presence ${report.expectedPresence} · ${truncate(report.desiredDescription, 28)}`,
      tone: 'muted',
    },
  ];
  if (note) syncRows.unshift({ label: 'Note', value: plainText(note), tone: 'purple' });

  const configRows = [
    {
      label: 'Trigger mode',
      value: String(report.triggerMode ?? 'all'),
      mono: true,
      tone: 'purple',
    },
    {
      label: 'Log channel',
      value: report.logChannelId ? `#${report.logChannelId}` : 'not set',
      mono: Boolean(report.logChannelId),
      tone: report.logChannelId ? 'default' : 'muted',
    },
    {
      label: 'Sticky panel',
      value: report.embedChannelId
        ? `#${report.embedChannelId}${report.embedMessageId ? '' : ' (re-post)'}`
        : 'not set',
      mono: Boolean(report.embedChannelId),
      tone: report.embedChannelId ? 'default' : 'muted',
    },
    {
      label: 'Prefix',
      value: report.prefix || 'not set',
      mono: Boolean(report.prefix),
      tone: report.prefix ? 'default' : 'muted',
    },
  ];

  return cardPanel({
    card: {
      eyebrow: 'Trap status',
      title: truncate(report.guildName, 80),
      subtitle: on
        ? 'The trap is armed and watchful.'
        : 'The trap is asleep. Trap channels do nothing and the sticky panel is not maintained.',
      badge: {
        label: on ? 'ARMED' : 'ASLEEP',
        tone: on ? 'ok' : 'neutral',
      },
      metrics: [
        {
          label: 'Trap state',
          value: on ? 'ON' : 'OFF',
          detail: on ? 'Soft bans active' : 'Channels ignored',
          accent: on ? 'purple' : null,
          mono: false,
        },
        {
          label: 'Uptime',
          value: formatDuration(report.uptimeMs),
          detail: 'Current session',
        },
        {
          label: 'Trap channels',
          value: String(report.banChannelCount),
          detail: report.banChannelCount === 1 ? '1 monitored channel' : `${report.banChannelCount} monitored channels`,
        },
        {
          label: 'Whitelisted roles',
          value: String(report.whitelistCount),
          detail: report.whitelistCount === 1 ? '1 exempt role' : `${report.whitelistCount} exempt roles`,
        },
      ],
      groupColumns: 2,
      groups: [
        { title: 'Sync & presence', rows: syncRows },
        { title: 'Server configuration', rows: configRows },
      ],
      pills: [
        { label: on ? 'Trap ON' : 'Trap OFF', accent: on ? 'purple' : null },
        `${report.banChannelCount} channel(s)`,
        `${report.whitelistCount} role(s)`,
        String(report.triggerMode ?? 'all'),
      ],
      mark: on ? 'success' : 'neutral',
    },
    actions: row ? [row] : [],
    fallback: textPanel,
  });
}

function pingPanel(data) {
  const api = data.apiLatency === null || data.apiLatency === undefined ? 'n/a' : `${data.apiLatency} ms`;

  const textPanel = () => basePanel({
    eyebrow: hardState('System'),
    title: 'Latency and load',
    body: [
      field('Latency', `API \`${api}\` · WebSocket \`${data.wsLatency} ms\``),
      field('Memory', `RSS \`${formatBytes(data.rss)}\` · Heap \`${formatBytes(data.heapUsed)} / ${formatBytes(data.heapTotal)}\``),
      field('Load', `CPU \`${data.cpuPercent.toFixed(1)} %\` · Shards \`${data.shardCount}\` · Servers \`${data.guildCount}\``),
      field('Uptime', `Client ${formatDuration(data.clientUptime)} · Process ${formatDuration(data.processUptime)}`),
      field('Runtime', `Node.js \`${data.nodeVersion}\` · discord.js \`v${data.djsVersion}\` · \`${data.platform}\``),
    ],
  });

  const healthy = data.wsLatency < 250 && (data.apiLatency === null || data.apiLatency === undefined || data.apiLatency < 400);

  return cardPanel({
    card: {
      eyebrow: 'System',
      title: 'Latency & load',
      subtitle: 'Live gateway telemetry and process runtime.',
      badge: {
        label: healthy ? 'HEALTHY' : 'ELEVATED',
        tone: healthy ? 'ok' : 'warn',
      },
      metrics: [
        {
          label: 'API latency',
          value: api,
          detail: 'REST round-trip',
          accent: 'purple',
        },
        {
          label: 'WebSocket',
          value: `${data.wsLatency} ms`,
          detail: 'Gateway heartbeat',
        },
        {
          label: 'CPU load',
          value: `${data.cpuPercent.toFixed(1)}%`,
          detail: 'Process average',
        },
        {
          label: 'Topology',
          value: `${data.guildCount} / ${data.shardCount}`,
          detail: 'Servers / Shards',
        },
      ],
      groupColumns: 2,
      groups: [
        {
          title: 'Memory & uptime',
          rows: [
            { label: 'RSS memory', value: formatBytes(data.rss), mono: true },
            { label: 'Heap used', value: `${formatBytes(data.heapUsed)} / ${formatBytes(data.heapTotal)}`, mono: true },
            { label: 'Client uptime', value: formatDuration(data.clientUptime), mono: true },
            { label: 'Process uptime', value: formatDuration(data.processUptime), mono: true },
          ],
        },
        {
          title: 'Runtime environment',
          rows: [
            { label: 'Node.js', value: String(data.nodeVersion), mono: true, tone: 'purple' },
            { label: 'discord.js', value: `v${data.djsVersion}`, mono: true },
            { label: 'Host OS', value: String(data.platform), mono: true },
          ],
        },
      ],
      pills: [
        { label: `API ${api}`, accent: 'purple' },
        `WebSocket ${data.wsLatency} ms`,
        `CPU ${data.cpuPercent.toFixed(1)}%`,
        `${data.guildCount} server(s)`,
        `${data.shardCount} shard(s)`,
      ],
      mark: 'brand',
    },
    fallback: textPanel,
  });
}

/**
 * Result of /setup: one line per step plus the final check.
 * @param {{ guildName: string, steps: Array<{label: string, state: 'ok'|'skip'|'fail', detail: string}>, report: object|null, permission: object|null }} data
 */
function setupPanel({ guildName, steps = [], report = null, permission = null }) {
  const marks = { ok: 'Done', skip: 'Skipped', fail: 'Failed' };
  const anyFail = steps.some((step) => step.state === 'fail');
  const hasIssues = permission ? permission.issues.length > 0 : false;
  const state = anyFail || hasIssues ? 'danger' : report?.enabled ? 'success' : 'warning';

  const body = [
    field('Steps', steps
      .map((step) => `**${marks[step.state] ?? 'Step'}** — ${step.label}\n${truncate(step.detail, 300)}`)
      .join('\n\n')),
  ];

  if (report) {
    body.push(field('Final check', [
      `Trap: ${report.enabled ? '**ON**' : '**OFF**'}`,
      `Trap channels: \`${report.banChannelCount}\``,
      `Whitelisted roles: \`${report.whitelistCount}\``,
      `Log channel: ${report.logChannelId ? `<#${report.logChannelId}>` : '*not set*'}`,
      `Sticky panel: ${report.embedChannelId ? `<#${report.embedChannelId}>${report.embedMessageId ? '' : ' (needs a re-post)'}` : '*not set*'}`,
      `Trigger mode: \`${report.triggerMode ?? 'all'}\``,
      `Presence: ${report.actualPresence}`,
    ].join('\n')));
  }

  if (permission) {
    body.push(field('Permissions', permission.ok
      ? 'All required permissions and channel access are present.'
      : 'Issues found, see below.'));
    if (permission.issues.length > 0) {
      body.push(field('Issues', permission.issues.map((line) => `• ${line}`).join('\n')));
    }
    if (permission.warnings.length > 0) {
      body.push(field('Warnings', permission.warnings.map((line) => `• ${line}`).join('\n')));
    }
  }

  return basePanel({
    badge: state,
    eyebrow: hardState('Setup'),
    title: truncate(guildName, 80),
    description: report?.enabled
      ? 'The trap is ON. Test it once from a second account and check the log channel.'
      : 'Setup finished, but the trap is OFF. Run `/toggle on` when you are ready.',
    body,
  });
}

function statsPanel(report) {
  const automodCounts = Object.entries(report.automodCounts || {})
    .map(([module, count]) => `${module.replace(/_/g, ' ')}: ${count}`)
    .join(' · ') || 'No AutoMod actions recorded.';
  const textPanel = () => {
    const body = [
      field('All time', `\`${report.total}\``),
      field('Today', `\`${report.today}\``),
      field('Last 7 days', `\`${report.week}\``),
      field('AutoMod actions by module', automodCounts),
    ];

    if (report.recent.length === 0) {
      body.push(field('Last five', '*No catches recorded yet.*'));
    } else {
      body.push(field('Last five', report.recent.map((entry) => {
        const time = discordTimestamp(Date.parse(entry.timestamp), 'R');
        const channel = entry.channelId ? `<#${entry.channelId}>` : 'unknown channel';
        return `• **${truncate(entry.username || entry.userId, 40)}** (\`${entry.userId}\`) — ${channel} — ${time}`;
      }).join('\n')));
    }

    return basePanel({
      eyebrow: hardState('Catch log'),
      title: truncate(report.guildName, 80),
      description: 'Counters use UTC days. `/resetstats` sets them back to zero.',
      body,
    });
  };

  const recentRows = report.recent.map((entry) => {
    const channel = entry.channelId ? `#${entry.channelId}` : 'unknown channel';
    return {
      label: truncate(entry.username || entry.userId, 34),
      value: `${channel} · ${plainAge(Date.parse(entry.timestamp))}`,
      mono: true,
    };
  });

  return cardPanel({
    card: {
      eyebrow: 'Catch log',
      title: truncate(report.guildName, 80),
      subtitle: 'Counters use UTC days. /resetstats sets them back to zero.',
      badge: {
        label: report.today > 0 ? `${report.today} TODAY` : 'QUIET',
        tone: report.today > 0 ? 'warn' : 'brand',
      },
      metrics: [
        {
          label: 'All time',
          value: String(report.total),
          detail: 'Total soft bans',
          accent: 'purple',
        },
        {
          label: 'Today (UTC)',
          value: String(report.today),
          detail: report.today > 0 ? 'Active catches' : 'No catches today',
          accent: report.today > 0 ? 'yellow' : null,
        },
        {
          label: 'Last 7 days',
          value: String(report.week),
          detail: 'Rolling 7-day window',
        },
      ],
      groups: [
        {
          title: 'AutoMod actions',
          rows: [{ label: 'By module', value: automodCounts, mono: true }],
        },
        {
          title: 'Last five catches',
          rows: recentRows,
          empty: 'No catches recorded yet.',
        },
      ],
      pills: [
        { label: `${report.total} all time`, accent: 'purple' },
        `${report.today} today`,
        `${report.week} this week`,
      ],
      mark: report.today > 0 ? 'warning' : 'brand',
    },
    fallback: textPanel,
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
    button({ customId: 'help:home', label: 'All commands' }),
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
    const body = group.commands.map((entry) => field(
      `/${entry.name}`,
      [entry.description, ...entry.usage.map((line) => `\`${line}\``), `-# ${entry.access}`].join('\n'),
    ));
    body.push({ row: helpRow(groups, group.key) });
    body.push({ row: helpHomeRow() });

    return basePanel({
      eyebrow: hardState('Command guide'),
      title: group.label,
      description: group.description,
      body,
      footer: `${FOOTER} · ${total} commands`,
    });
  }

  const body = groups
    .filter((item) => item.commands.length > 0)
    .map((item) => field(
      item.label,
      item.commands.map((entry) => `\`/${entry.name}\` — ${truncate(entry.description, 120)}`).join('\n'),
    ));

  body.push(field('In a DM', 'Every command also works from a DM with the `!` prefix, for example `!status` or `!toggle on`.'));
  body.push({ row: helpRow(groups) });

  return basePanel({
    eyebrow: hardState('Command guide'),
    title: 'What this bot can do',
    description: 'Pick a group for every usage line, or run `/help command:<name>` for one command.',
    body,
    footer: `${FOOTER} · ${total} commands`,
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
    eyebrow: hardState('Command'),
    title: `/${entry.name}`,
    description: entry.description,
    body: [
      field('Usage', entry.usage.map((line) => `\`${line}\``).join('\n')),
      field('Who can run it', entry.access),
      field('Group', group ? group.label : 'Other'),
      { row: helpRow(groups, entry.group) },
      { row: helpHomeRow() },
    ],
    footer: `${FOOTER} · /help for the full list`,
  });
}

function helpPanel(client) {
  return basePanel({
    eyebrow: hardState('Super Owner DMs'),
    title: 'Commands by direct message',
    description: 'All commands use the `!` prefix. `!preview` is open to Added Owners too; every other command is Super Owner only. Commands that act on a server accept an optional trailing `[guildId]`; when the bot is in one server it is used automatically.',
    body: [
      field('General', [
        '`!help` — this message',
        '`!servers` — list servers, state and channel counts',
        '`!ping` — latency and system information',
        '`!preview` — every banner and badge panel, one message each',
        '`!config export` — receive config.json as a file',
      ].join('\n')),
      field('Trap control', [
        '`!toggle on|off [guildId]`',
        '`!status [guildId]`',
        '`!stats [guildId]`',
        '`!resetstats [guildId]` — set the counters back to zero',
        '`!resync [guildId]` — re-apply presence and description',
      ].join('\n')),
      field('Configuration', [
        '`!whitelist add|remove|view <roleId> [guildId]`',
        '`!banchannel set|remove|view <channelId> [guildId]`',
        '`!triggermode set|view <mode> [guildId]` — all, links, media or links_media',
        '`!logchannel set|remove|view <channelId> [guildId]`',
        '`!embed send|remove <channelId> [guildId]`',
        '`!prefix set|remove|view <prefix> [guildId]` — text commands in the server',
      ].join('\n')),
      field('People', [
        '`!owner add|remove|list <userId>`',
        '`!junior add|remove|list <userId>`',
        '`!permcheck [guildId]`',
        '`!leave <guildId>`',
      ].join('\n')),
    ],
    footer: FOOTER,
  });
}

function serversPanel(client) {
  const { getGuild } = require('./config');
  const guilds = [...client.guilds.cache.values()];

  const textPanel = () => {
    const body = guilds.map((guild, index) => {
      const config = getGuild(guild.id);
      return field(
        `${index + 1}. ${truncate(guild.name, 60)}`,
        [
          `ID \`${guild.id}\` · ${guild.memberCount ?? '?'} members`,
          `Trap ${config.enabled ? 'ON' : 'OFF'} · ${config.banChannels.length} trap channel(s)`,
        ].join('\n'),
      );
    });

    if (body.length === 0) body.push(field('Servers', '*The bot is not in any server.*'));

    return basePanel({
      eyebrow: hardState('Servers'),
      title: `${guilds.length} connected`,
      body,
    });
  };

  // A card holds a short list. A long list stays as text so nothing is cut.
  if (guilds.length > 8) return textPanel();

  const rows = guilds.map((guild, index) => {
    const config = getGuild(guild.id);
    return {
      label: `${index + 1}. ${truncate(guild.name, 40)}`,
      value: `${guild.memberCount ?? '?'} members · trap ${config.enabled ? 'ON' : 'OFF'} · ${config.banChannels.length} channel(s)`,
    };
  });
  if (rows.length === 0) rows.push({ label: 'Servers', value: 'The bot is not in any server.' });

  const armed = guilds.filter((guild) => getGuild(guild.id).enabled).length;

  return cardPanel({
    card: {
      eyebrow: 'Servers',
      title: `${guilds.length} connected`,
      subtitle: guilds.length === 0
        ? 'Invite the bot to a server to start the trap.'
        : 'Every server the bot is in, with its trap state.',
      rows,
      pills: [`${guilds.length} server(s)`, `${armed} armed`],
      mark: guilds.length === 0 ? 'neutral' : 'info',
    },
    fallback: textPanel,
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
    `Ban: ${banned ? 'success' : `failed (${truncate(banError || 'unknown error', 200)})`}`,
    `DM: ${dmDelivered ? 'sent' : 'failed or closed'}`,
    `Unban: ${banned ? (unbanned ? 'success' : `failed (${truncate(unbanError || 'unknown error', 200)})`) : 'skipped'}`,
  ];

  return basePanel({
    badge: skipped ? 'warning' : 'danger',
    eyebrow: hardState('Trap log'),
    title: skipped ? 'Trap skipped' : 'Trap triggered',
    body: [
      field('User', `${author.username}\n\`${author.id}\``),
      field('Account', `${discordTimestamp(created, 'f')}${ageDays === null ? '' : `\n${ageDays} day(s) old`}`),
      field('Joined server', joined ? discordTimestamp(joined, 'f') : 'unknown'),
      field('Channel', `<#${snapshot.channelId}>`),
      field('Time', discordTimestamp(Date.now(), 'f')),
      field('Message ID', `\`${snapshot.messageId}\``),
      field('Message content', snapshot.content ? truncate(snapshot.content, 900) : '*empty*'),
      field('Attachments and links', truncate([...attachmentLines, ...links].join('\n') || '*none*', 900)),
      skipped
        ? field('Skip reason', truncate(skipped, 900))
        : field('Result', resultLines.join('\n')),
    ],
    footer: `${FOOTER} · ${truncate(guild.name, 80)}`,
  });
}

function peoplePanel({ title, people, empty }) {
  const description = people.length > 0
    ? people.map((person, index) => `**${index + 1}.** <@${person.id}> (\`${person.id}\`) — ${person.username}`).join('\n')
    : empty;
  return basePanel({
    badge: 'info',
    eyebrow: hardState('Access'),
    title: `${title} (${people.length})`,
    description,
  });
}

/* -------------------------------------------------------------------------- */
/* Config export (file component)                                              */
/* -------------------------------------------------------------------------- */

/**
 * A panel that ships config.json as a downloadable file component.
 * @param {string} filePath
 */
function configExportPanel(filePath) {
  const container = new ContainerBuilder();
  const files = [new AttachmentBuilder(filePath, { name: 'config.json' })];

  container
    .addTextDisplayComponents(text(`-# ${hardState('Config')}\n## Export`))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text('The current `config.json` is attached below.'))
    .addSeparatorComponents(divider())
    .addFileComponents(new FileBuilder().setURL('attachment://config.json'))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(`-# ${FOOTER}`));

  return { components: [container], files, plain: 'Config export: config.json attached.' };
}

/* -------------------------------------------------------------------------- */
/* Canvas art preview (DM only)                                                */
/* -------------------------------------------------------------------------- */

// Every variant the canvas renderer can draw.
const BANNER_VARIANTS = ['brand', 'danger', 'trap'];
const BADGE_VARIANTS = ['brand', 'success', 'warning', 'danger', 'info', 'neutral'];

// One sample card for the art tour: the same card the ping panel sends.
const CARD_PREVIEW = {
  eyebrow: 'Preview',
  title: 'Card',
  subtitle: 'One rendered image holds the whole overview.',
  rows: [
    { label: 'Canvas', value: 'Rendered PNG on the server' },
    { label: 'Font', value: 'Bundled Inter, no system font needed' },
    { label: 'Fallback', value: 'The text panel, when canvas cannot load' },
  ],
  pills: ['Ping', 'Status', 'Stats'],
  mark: 'info',
};

/**
 * One panel that shows a single canvas variant, so all art can be seen without
 * a real trap event.
 * @param {{ kind: 'banner'|'badge', variant: string }} options
 */
function previewPanel({ kind, variant }) {
  if (kind === 'card') {
    return cardPanel({
      card: CARD_PREVIEW,
      fallback: () => basePanel({
        eyebrow: hardState('Preview'),
        title: 'Card',
        description: 'Canvas or the bundled font is not available here, so no card image is attached.',
      }),
    });
  }

  const banner = kind === 'banner' ? variant : null;
  const badge = kind === 'banner' ? 'brand' : variant;

  return basePanel({
    banner,
    badge,
    eyebrow: hardState('Preview'),
    title: `${kind === 'banner' ? 'Banner' : 'Badge'}: ${variant}`,
    description: kind === 'banner'
      ? `The \`${variant}\` banner is the wide image at the top. The \`brand\` badge is the thumbnail next to this heading.`
      : `The \`${variant}\` badge is the square thumbnail next to this heading. This panel has no banner.`,
    body: [
      field('Kind', kind === 'banner' ? 'Banner in a media gallery' : 'Badge as a section thumbnail'),
    ],
  });
}

/**
 * The whole art tour: one overview, then one panel per banner and per badge.
 * @returns {Array<ReturnType<typeof basePanel>>}
 */
function artPreviewPanels() {
  const artReady = BANNER_VARIANTS.every((variant) => renderBanner(variant))
    && BADGE_VARIANTS.every((variant) => renderBadge(variant));

  const overview = basePanel({
    badge: 'info',
    eyebrow: hardState('Preview'),
    title: 'Canvas art',
    description: artReady
      ? 'Every card, banner and badge is sent below, one panel each. No trap event runs.'
      : 'Canvas is not available on this host. The panels below use the text-only fallback and attach no image.',
    body: [
      field('Cards', `\`card\` — the overview image that the ping, status, stats, servers and permcheck panels send`),
      field('Banners', BANNER_VARIANTS.map((variant) => `\`${variant}\``).join(' · ')),
      field('Badges', BADGE_VARIANTS.map((variant) => `\`${variant}\``).join(' · ')),
      field('Total', `\`${BANNER_VARIANTS.length + BADGE_VARIANTS.length + 1}\` panels follow this one.`),
    ],
  });

  return [
    overview,
    previewPanel({ kind: 'card', variant: 'card' }),
    ...BANNER_VARIANTS.map((variant) => previewPanel({ kind: 'banner', variant })),
    ...BADGE_VARIANTS.map((variant) => previewPanel({ kind: 'badge', variant })),
  ];
}

function automodPanel(config, guildId, userId, selected = 'anti_spam', { showExemptionSelectors = true } = {}) {
  const moduleNames = [
    ['anti_spam', 'Anti-spam'],
    ['anti_link', 'Anti-link'],
    ['bad_words', 'Bad words'],
    ['caps', 'Caps'],
    ['emoji', 'Emoji'],
    ['zalgo', 'Zalgo'],
    ['mentions', 'Mentions'],
    ['scam', 'Scam'],
    ['raid', 'Anti-raid'],
  ];
  const active = config.modules[selected] || config.modules.anti_spam;
  const options = moduleNames.map(([value, label]) => new StringSelectMenuOptionBuilder()
    .setLabel(label)
    .setValue(value)
    .setDefault(value === selected));
  const rows = [
    {
      row: new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`automod:select:${guildId}:${userId}`)
          .setPlaceholder('Choose a module to inspect')
          .addOptions(...options),
      ),
    },
    {
      row: new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`automod:action:${selected}:${guildId}:${userId}`)
          .setPlaceholder(`Set ${selected === 'raid' ? 'raid response' : 'module punishment'}`)
          .addOptions(...(selected === 'raid'
            ? [['slowmode', 'Slowmode'], ['lockdown', 'Lockdown']]
            : [['delete', 'Delete message'], ['warn', 'Warn by DM'], ['timeout', 'Timeout'], ['kick', 'Kick'], ['softban', 'Soft ban'], ['ban', 'Ban']])
            .map(([value, label]) => new StringSelectMenuOptionBuilder()
              .setLabel(label)
              .setValue(value)
              .setDefault(value === config.modules[selected].action))),
      ),
    },
  ];
  if (showExemptionSelectors) {
    rows.push(
      {
        row: new ActionRowBuilder().addComponents(
          new ChannelSelectMenuBuilder()
            .setCustomId(`automod:exempt-channel:${selected}:${guildId}:${userId}`)
            .setPlaceholder('Add module-exempt channels')
            .setMinValues(1)
            .setMaxValues(25),
        ),
      },
      {
        row: new ActionRowBuilder().addComponents(
          new RoleSelectMenuBuilder()
            .setCustomId(`automod:exempt-role:${selected}:${guildId}:${userId}`)
            .setPlaceholder('Add module-exempt roles')
            .setMinValues(1)
            .setMaxValues(25),
        ),
      },
    );
  }
  for (let offset = 0; offset < moduleNames.length; offset += 5) {
    rows.push({
      row: buttonRow(moduleNames.slice(offset, offset + 5).map(([name, label]) => button({
        customId: `automod:toggle:${name}:${guildId}:${userId}`,
        label: `${label} ${config.modules[name].enabled ? 'ON' : 'OFF'}`,
      }))),
    });
  }
  rows.push({
    row: buttonRow([
      button({
        customId: `automod:master:${guildId}:${userId}`,
        label: `AutoMod ${config.enabled ? 'ON' : 'OFF'}`,
      }),
      button({
        customId: `automod:tune:${selected}:${guildId}:${userId}`,
        label: 'Tune settings',
      }),
      button({
        customId: `automod:all-off:${guildId}:${userId}`,
        label: 'Disable all modules',
      }),
    ]),
  });
  const settings = Object.entries(active)
    .filter(([key]) => !['enabled', 'exemptChannels', 'exemptRoles', 'words'].includes(key))
    .map(([key, value]) => field(key, String(value)));
  settings.push(field('Action', active.action));
  settings.push(field('Exempt channels', active.exemptChannels.length ? active.exemptChannels.map((id) => `<#${id}>`).join(', ') : 'none'));
  settings.push(field('Exempt roles', active.exemptRoles.length ? active.exemptRoles.map((id) => `<@&${id}>`).join(', ') : 'none'));
  if (selected === 'bad_words') settings.push(field('Configured words', String(active.words.length)));
  if (selected === 'anti_link') settings.push(field('Allowed domains', String(config.allowedDomains.length)));

  const selectedLabel = moduleNames.find(([name]) => name === selected)?.[1] || selected;
  const thresholdRows = Object.entries(active)
    .filter(([key]) => !['enabled', 'exemptChannels', 'exemptRoles', 'words', 'action'].includes(key))
    .map(([key, value]) => ({ label: key, value: String(value), mono: true }));
  if (thresholdRows.length === 0) {
    thresholdRows.push({ label: 'Thresholds', value: 'Default preset', tone: 'muted' });
  }

  const exemptionRows = [
    {
      label: 'Exempt channels',
      value: active.exemptChannels.length ? `${active.exemptChannels.length} channel(s)` : 'none',
      mono: Boolean(active.exemptChannels.length),
      tone: active.exemptChannels.length ? 'default' : 'muted',
    },
    {
      label: 'Exempt roles',
      value: active.exemptRoles.length ? `${active.exemptRoles.length} role(s)` : 'none',
      mono: Boolean(active.exemptRoles.length),
      tone: active.exemptRoles.length ? 'default' : 'muted',
    },
  ];
  if (selected === 'bad_words') {
    exemptionRows.push({ label: 'Configured words', value: String(active.words.length), mono: true });
  }
  if (selected === 'anti_link') {
    exemptionRows.push({ label: 'Allowed domains', value: String(config.allowedDomains.length), mono: true });
  }

  const overview = automodCardPanel({
    eyebrow: 'AutoMod control panel',
    title: selectedLabel,
    description: 'Select a module below to inspect thresholds, set punishments, or toggle protection.',
    mark: config.enabled ? 'success' : 'neutral',
    badge: {
      label: config.enabled ? 'ENABLED' : 'DISABLED',
      tone: config.enabled ? 'ok' : 'neutral',
    },
    metrics: [
      {
        label: 'Master switch',
        value: config.enabled ? 'ON' : 'OFF',
        detail: config.enabled ? 'AutoMod active' : 'AutoMod paused',
        accent: config.enabled ? 'purple' : null,
        mono: false,
      },
      {
        label: 'Selected module',
        value: active.enabled ? 'ON' : 'OFF',
        detail: selectedLabel,
        accent: active.enabled ? 'purple' : null,
        mono: false,
      },
      {
        label: 'Response',
        value: String(active.action),
        detail: 'Module punishment',
      },
    ],
    groupColumns: 2,
    groups: [
      { title: 'Thresholds & limits', rows: thresholdRows },
      { title: 'Exemptions & lists', rows: exemptionRows },
    ],
    pills: [
      { label: config.enabled ? 'AutoMod ON' : 'AutoMod OFF', accent: config.enabled ? 'purple' : null },
      `${selectedLabel} ${active.enabled ? 'ON' : 'OFF'}`,
      `Action: ${active.action}`,
    ],
    body: [
      field('Selected module', `${selectedLabel} · ${active.enabled ? 'ON' : 'OFF'}`),
      ...settings,
      field('Controls', 'Use the punishment selector, exemption selectors, or “Tune settings” to adjust thresholds and lists without running a text command.'),
    ],
  });
  const controls = basePanel({ body: rows });
  return {
    components: [...overview.components, ...controls.components],
    files: [...(overview.files || []), ...(controls.files || [])],
    plain: [overview.plain, controls.plain].filter(Boolean).join('\n'),
  };
}

function automodLogPanel({ user, module, reason, action, snippet, channelId }) {
  const panel = basePanel({
    eyebrow: 'Victus Guard · AutoMod action',
    title: module,
    description: `**User:** ${user.username} (\`${user.id}\`)\n**Channel:** <#${channelId}>\n**Reason:** ${reason}\n**Action:** ${action}`,
    body: [field('Message snippet', `> ${truncate(String(snippet || '[no content]').replace(/@/g, '@\u200B'), 500)}`)],
  });
  panel.allowedMentions = { parse: [] };
  return panel;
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
  IS_V2,
  THREAT_LABEL,
  message,
  basePanel,
  cardPanel,
  text,
  divider,
  field,
  buttonRow,
  button,
  MAX_COMPONENTS,
  TEXT_LIMIT,
  TEXT_BUDGET,
  BANNER_VARIANTS,
  BADGE_VARIANTS,
  previewPanel,
  artPreviewPanels,
  validatePayload,
  resultPanel,
  successPanel,
  errorPanel,
  warningPanel,
  infoPanel,
  automodCardPanel,
  automodStatusPanel,
  automodInfoPanel,
  automodSuccessPanel,
  automodErrorPanel,
  automodResultPanel,
  automodConfirmPanel,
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
  automodPanel,
  automodLogPanel,
  helpRow,
  helpMenuPanel,
  helpCommandPanel,
  helpPanel,
  serversPanel,
  trapLogPanel,
  peoplePanel,
  configExportPanel,
};
