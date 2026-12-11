'use strict';

/**
 * JSON persistence for the security bot.
 *
 * Everything lives in config.json next to package.json:
 *   {
 *     "version": 1,
 *     "global": { "owners": [], "juniors": [] },
 *     "guilds": { "<guildId>": { ... } }
 *   }
 *
 * Writes are atomic (temp file + rename) and the previous file is copied to
 * config.backup.json before every write. A missing or corrupted config falls
 * back to the backup and finally to safe defaults with the trap disabled.
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CONFIG_PATH = path.join(ROOT, 'config.json');
const BACKUP_PATH = path.join(ROOT, 'config.backup.json');
const MAX_RECENT = 50;
const MAX_DAILY_DAYS = 120;
const SNOWFLAKE = /^\d{17,20}$/;

// What makes a message in a ban channel count as a trap message.
const TRIGGER_MODES = ['all', 'links', 'media', 'links_media'];
const TRIGGER_MODE_LABELS = {
  all: 'every message',
  links: 'links only',
  media: 'images only',
  links_media: 'links or images',
};
const AUTOMOD_MODULES = [
  'anti_spam', 'anti_link', 'bad_words', 'caps', 'emoji', 'zalgo', 'mentions', 'scam', 'raid',
];
const AUTOMOD_ACTIONS = ['delete', 'warn', 'timeout', 'kick', 'softban', 'ban'];

function defaultAutoModConfig() {
  const modules = {};
  const actionedByModule = {};
  for (const name of AUTOMOD_MODULES) {
    modules[name] = {
      enabled: false, action: 'delete', durationMinutes: 10,
      exemptChannels: [], exemptRoles: [],
    };
    actionedByModule[name] = 0;
  }
  Object.assign(modules.anti_spam, { messages: 5, seconds: 5, duplicateCount: 3, mentionLimit: 5 });
  Object.assign(modules.anti_link, { mode: 'allowlist', allowInvites: false });
  Object.assign(modules.bad_words, { words: [] });
  Object.assign(modules.caps, { minLength: 12, ratio: 0.75 });
  Object.assign(modules.emoji, { limit: 12 });
  Object.assign(modules.zalgo, { combiningLimit: 8 });
  Object.assign(modules.mentions, { limit: 5, everyone: true });
  Object.assign(modules.scam, { crossChannelWindow: 30 });
  Object.assign(modules.raid, {
    joinCount: 8, seconds: 10, action: 'slowmode', slowmodeSeconds: 30,
    lockdownSeconds: 300, newAccountDays: 7,
  });
  return {
    enabled: false,
    modules,
    allowedDomains: [],
    ownInviteCode: null,
    strikeExpiryHours: 24,
    strikeThresholds: [
      { count: 3, action: 'timeout', durationMinutes: 10 },
      { count: 5, action: 'softban', durationMinutes: 60 },
    ],
    strikes: {},
    stats: { actionedByModule },
    raidResponse: null,
  };
}

function normalizeTriggerMode(value) {
  return TRIGGER_MODES.includes(value) ? value : 'all';
}

function triggerModeLabel(mode) {
  return TRIGGER_MODE_LABELS[mode] ?? TRIGGER_MODE_LABELS.all;
}

let config = null;
let writeChain = Promise.resolve();

function defaultConfig() {
  return {
    version: 1,
    global: { owners: [], juniors: [] },
    guilds: {},
  };
}

function defaultGuildConfig() {
  const now = new Date().toISOString();
  return {
    whitelistRoles: [],
    banChannels: [],
    logChannelId: null,
    embedChannelId: null,
    embedMessageId: null,
    triggerMode: 'all',
    prefix: null,
    enabled: false,
    automod: defaultAutoModConfig(),
    stats: { totalCaught: 0, daily: {}, recent: [] },
    createdAt: now,
    updatedAt: now,
  };
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeId(value) {
  if (typeof value === 'number') value = String(value);
  return typeof value === 'string' && SNOWFLAKE.test(value) ? value : null;
}

function normalizeIdList(value) {
  if (!Array.isArray(value)) return [];
  const ids = [];
  for (const item of value) {
    const id = normalizeId(item);
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function normalizePrefix(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^\S{1,8}$/.test(trimmed)) return null;
  // A leading slash is reserved for slash commands.
  if (trimmed.startsWith('/')) return null;
  return trimmed;
}

function normalizeTimestamp(value, fallback) {
  if (typeof value === 'string' && !Number.isNaN(Date.parse(value))) return value;
  return fallback;
}

function normalizeRecentEntry(entry) {
  if (!isPlainObject(entry)) return null;
  const userId = normalizeId(entry.userId);
  if (!userId) return null;
  return {
    userId,
    username: typeof entry.username === 'string' ? entry.username.slice(0, 100) : 'unknown',
    channelId: normalizeId(entry.channelId),
    channelName: typeof entry.channelName === 'string' ? entry.channelName.slice(0, 100) : 'unknown',
    timestamp: normalizeTimestamp(entry.timestamp, new Date().toISOString()),
  };
}

function boundedNumber(value, fallback, min, max) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

function normalizeAutoMod(source) {
  const defaults = defaultAutoModConfig();
  const raw = isPlainObject(source) ? source : {};
  const rawModules = isPlainObject(raw.modules) ? raw.modules : {};
  const modules = {};
  for (const name of AUTOMOD_MODULES) {
    const base = defaults.modules[name];
    const entry = isPlainObject(rawModules[name]) ? rawModules[name] : {};
    const normalized = {
      ...base,
      enabled: entry.enabled === true,
      action: AUTOMOD_ACTIONS.includes(entry.action) ? entry.action : base.action,
      exemptChannels: normalizeIdList(entry.exemptChannels),
      exemptRoles: normalizeIdList(entry.exemptRoles),
    };
    for (const key of ['messages', 'seconds', 'duplicateCount', 'mentionLimit', 'minLength', 'limit', 'combiningLimit', 'crossChannelWindow', 'slowmodeSeconds', 'lockdownSeconds', 'newAccountDays', 'joinCount', 'durationMinutes']) {
      const max = key === 'minLength' ? 2000
        : key === 'durationMinutes' ? 40320
          : key === 'seconds' ? 120
            : key === 'crossChannelWindow' ? 30
              : key === 'messages' || key === 'mentionLimit' || key === 'limit' ? 100
                : key === 'duplicateCount' ? 20
                  : key === 'joinCount' ? 500
                    : key === 'slowmodeSeconds' ? 21600
                      : key === 'combiningLimit' ? 500
                        : 100000;
      if (key in base) normalized[key] = boundedNumber(
        entry[key],
        base[key],
        1,
        max,
      );
    }
    if ('ratio' in base) normalized.ratio = boundedNumber(entry.ratio, base.ratio, 0.1, 1);
    if ('allowInvites' in base) normalized.allowInvites = entry.allowInvites === true;
    if ('everyone' in base) normalized.everyone = entry.everyone !== false;
    if ('mode' in base) normalized.mode = entry.mode === 'block_all' ? 'block_all' : 'allowlist';
    if ('words' in base) normalized.words = Array.isArray(entry.words)
      ? [...new Set(entry.words.filter((word) => typeof word === 'string').map((word) => word.trim().slice(0, 100)).filter(Boolean))].slice(0, 500)
      : [];
    if (name === 'raid') normalized.action = entry.action === 'lockdown' ? 'lockdown' : 'slowmode';
    modules[name] = normalized;
  }

  const strikes = {};
  if (isPlainObject(raw.strikes)) {
    for (const [userId, records] of Object.entries(raw.strikes)) {
      if (!SNOWFLAKE.test(userId) || !Array.isArray(records)) continue;
      strikes[userId] = records
        .filter((record) => isPlainObject(record) && Number.isFinite(Number(record.at)))
        .slice(-100)
        .map((record) => ({ at: Number(record.at), module: String(record.module || '').slice(0, 40) }));
    }
  }
  const rawStats = isPlainObject(raw.stats) ? raw.stats : {};
  const actionedByModule = {};
  for (const name of AUTOMOD_MODULES) {
    actionedByModule[name] = boundedNumber(rawStats.actionedByModule?.[name], 0, 0, Number.MAX_SAFE_INTEGER);
  }
  const strikeThresholds = Array.isArray(raw.strikeThresholds)
    ? raw.strikeThresholds
      .filter((entry) => isPlainObject(entry) && AUTOMOD_ACTIONS.includes(entry.action))
      .map((entry) => ({
        count: Math.floor(boundedNumber(entry.count, 3, 1, 1000)),
        action: entry.action,
        durationMinutes: Math.floor(boundedNumber(entry.durationMinutes, 10, 1, 40320)),
      }))
      .sort((a, b) => a.count - b.count)
      .slice(0, 10)
    : defaults.strikeThresholds;
  const rawRaidResponse = isPlainObject(raw.raidResponse) ? raw.raidResponse : null;
  const raidResponse = rawRaidResponse && ['slowmode', 'lockdown'].includes(rawRaidResponse.action)
    && Number.isFinite(Number(rawRaidResponse.expiresAt))
    && Array.isArray(rawRaidResponse.channels)
    ? {
      action: rawRaidResponse.action,
      expiresAt: Number(rawRaidResponse.expiresAt),
      channels: rawRaidResponse.channels.filter((entry) => isPlainObject(entry) && normalizeId(entry.channelId))
        .slice(0, 500)
        .map((entry) => rawRaidResponse.action === 'slowmode'
          ? { channelId: normalizeId(entry.channelId), rateLimitPerUser: Math.floor(boundedNumber(entry.rateLimitPerUser, 0, 0, 21600)) }
          : {
            channelId: normalizeId(entry.channelId),
            allow: /^\d+$/.test(String(entry.allow)) ? String(entry.allow) : '0',
            deny: /^\d+$/.test(String(entry.deny)) ? String(entry.deny) : '0',
            existed: entry.existed === true,
          }),
    }
    : null;

  return {
    enabled: raw.enabled === true,
    modules,
    allowedDomains: Array.isArray(raw.allowedDomains)
      ? [...new Set(raw.allowedDomains.filter((domain) => typeof domain === 'string')
        .map((domain) => domain.toLowerCase().trim().replace(/^\.+|\.+$/g, ''))
        .filter((domain) => /^[a-z0-9.-]{1,253}$/.test(domain)))].slice(0, 500)
      : [],
    ownInviteCode: typeof raw.ownInviteCode === 'string' && /^[a-zA-Z0-9-]{2,32}$/.test(raw.ownInviteCode) ? raw.ownInviteCode : null,
    strikeExpiryHours: boundedNumber(raw.strikeExpiryHours, defaults.strikeExpiryHours, 1, 8760),
    strikeThresholds,
    strikes,
    stats: { actionedByModule },
    raidResponse,
  };
}

function normalizeGuildConfig(raw) {
  const source = isPlainObject(raw) ? raw : {};
  const stats = isPlainObject(source.stats) ? source.stats : {};
  const now = new Date().toISOString();

  const daily = {};
  if (isPlainObject(stats.daily)) {
    for (const [day, count] of Object.entries(stats.daily)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      const numeric = Number(count);
      if (!Number.isFinite(numeric) || numeric < 0) continue;
      daily[day] = Math.floor(numeric);
    }
  }

  const recent = Array.isArray(stats.recent)
    ? stats.recent.map(normalizeRecentEntry).filter(Boolean).slice(0, MAX_RECENT)
    : [];

  const totalCaught = Number(stats.totalCaught);
  return {
    whitelistRoles: normalizeIdList(source.whitelistRoles),
    banChannels: normalizeIdList(source.banChannels),
    logChannelId: normalizeId(source.logChannelId),
    embedChannelId: normalizeId(source.embedChannelId),
    embedMessageId: normalizeId(source.embedMessageId),
    triggerMode: normalizeTriggerMode(source.triggerMode),
    prefix: normalizePrefix(source.prefix),
    enabled: source.enabled === true,
    automod: normalizeAutoMod(source.automod),
    stats: {
      totalCaught: Number.isFinite(totalCaught) && totalCaught > 0 ? Math.floor(totalCaught) : 0,
      daily,
      recent,
    },
    createdAt: normalizeTimestamp(source.createdAt, now),
    updatedAt: normalizeTimestamp(source.updatedAt, now),
  };
}

function normalizeConfig(raw) {
  const source = isPlainObject(raw) ? raw : {};
  const global = isPlainObject(source.global) ? source.global : {};
  const guilds = {};

  if (isPlainObject(source.guilds)) {
    for (const [guildId, guildConfig] of Object.entries(source.guilds)) {
      if (!SNOWFLAKE.test(guildId)) continue;
      guilds[guildId] = normalizeGuildConfig(guildConfig);
    }
  }

  return {
    version: 1,
    global: {
      owners: normalizeIdList(global.owners),
      juniors: normalizeIdList(global.juniors),
    },
    guilds,
  };
}

function readJsonFile(file) {
  const text = fs.readFileSync(file, 'utf8');
  const parsed = JSON.parse(text);
  if (!isPlainObject(parsed)) throw new Error('root value is not a JSON object');
  return parsed;
}

function loadFromDisk() {
  const warnings = [];
  let source = null;

  if (fs.existsSync(CONFIG_PATH)) {
    try {
      source = readJsonFile(CONFIG_PATH);
    } catch (err) {
      warnings.push(`config.json is corrupted (${err.message}).`);
      try {
        fs.copyFileSync(CONFIG_PATH, `${CONFIG_PATH}.corrupt-${Date.now()}`);
        warnings.push('The corrupted file was kept as config.json.corrupt-<timestamp>.');
      } catch (copyErr) {
        warnings.push(`Could not preserve the corrupted config file (${copyErr.message}).`);
      }
    }
  }

  if (!source && fs.existsSync(BACKUP_PATH)) {
    try {
      source = readJsonFile(BACKUP_PATH);
      warnings.push('Configuration restored from config.backup.json.');
    } catch (err) {
      warnings.push(`config.backup.json is corrupted (${err.message}).`);
    }
  }

  return { source, warnings };
}

/**
 * Load (or create) the config. Safe to call once at startup.
 * @returns {{ warnings: string[], fresh: boolean, config: object }}
 */
function initConfig() {
  const { source, warnings } = loadFromDisk();
  let fresh = false;

  if (!source) {
    fresh = true;
    config = defaultConfig();
    warnings.push('No usable configuration found. Starting with safe defaults (trap OFF).');
  } else {
    config = normalizeConfig(source);
  }

  return { warnings, fresh };
}

function getConfig() {
  if (!config) config = defaultConfig();
  return config;
}

function getGlobal() {
  return getConfig().global;
}

/**
 * Get (and lazily create) the per-guild config block.
 * @param {string} guildId
 */
function getGuild(guildId) {
  const store = getConfig();
  const id = String(guildId);
  if (!store.guilds[id]) store.guilds[id] = defaultGuildConfig();
  return store.guilds[id];
}

function touch(guildConfig) {
  if (guildConfig) guildConfig.updatedAt = new Date().toISOString();
}

async function writeAtomic(serialized) {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      await fs.promises.copyFile(CONFIG_PATH, BACKUP_PATH);
    }
  } catch (err) {
    console.warn(`[config] Could not write backup file: ${err.message}`);
  }

  const tempPath = `${CONFIG_PATH}.${process.pid}.tmp`;
  await fs.promises.mkdir(ROOT, { recursive: true });
  await fs.promises.writeFile(tempPath, serialized, 'utf8');
  await fs.promises.rename(tempPath, CONFIG_PATH);
}

/**
 * Persist the in-memory config. Writes are serialized so overlapping saves
 * can never interleave.
 */
function save() {
  let serialized;
  try {
    serialized = JSON.stringify(getConfig(), null, 2);
  } catch (err) {
    console.error(`[config] Could not serialize config: ${err.message}`);
    return Promise.resolve(false);
  }

  writeChain = writeChain.then(async () => {
    await writeAtomic(serialized);
    return true;
  }).catch((err) => {
    console.error(`[config] Failed to save config.json: ${err.message}`);
    return false;
  });

  return writeChain;
}

function utcDayKey(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function recentDayKeys(days, from = new Date()) {
  const keys = [];
  for (let offset = 0; offset < days; offset += 1) {
    const date = new Date(from.getTime() - offset * 24 * 60 * 60 * 1000);
    keys.push(utcDayKey(date));
  }
  return keys;
}

/**
 * Record a successful catch: all-time counter, per-day counter, recent list.
 * @param {string} guildId
 * @param {{ userId: string, username: string, channelId?: string, channelName?: string }} entry
 */
function recordCatch(guildId, entry) {
  const guildConfig = getGuild(guildId);
  const stats = guildConfig.stats;

  stats.totalCaught += 1;
  const today = utcDayKey();
  stats.daily[today] = (stats.daily[today] || 0) + 1;

  const dayKeys = Object.keys(stats.daily).sort();
  if (dayKeys.length > MAX_DAILY_DAYS) {
    for (const key of dayKeys.slice(0, dayKeys.length - MAX_DAILY_DAYS)) delete stats.daily[key];
  }

  stats.recent.unshift({
    userId: String(entry.userId),
    username: typeof entry.username === 'string' ? entry.username.slice(0, 100) : 'unknown',
    channelId: entry.channelId ? String(entry.channelId) : null,
    channelName: typeof entry.channelName === 'string' ? entry.channelName.slice(0, 100) : 'unknown',
    timestamp: new Date().toISOString(),
  });
  if (stats.recent.length > MAX_RECENT) stats.recent.length = MAX_RECENT;

  touch(guildConfig);
  return stats;
}

function caughtToday(guildId) {
  const stats = getGuild(guildId).stats;
  return stats.daily[utcDayKey()] || 0;
}

/** Rolling window: today plus the previous six UTC days. */
function caughtThisWeek(guildId) {
  const stats = getGuild(guildId).stats;
  return recentDayKeys(7).reduce((sum, key) => sum + (stats.daily[key] || 0), 0);
}

module.exports = {
  CONFIG_PATH,
  BACKUP_PATH,
  TRIGGER_MODES,
  normalizeTriggerMode,
  triggerModeLabel,
  AUTOMOD_MODULES,
  AUTOMOD_ACTIONS,
  defaultAutoModConfig,
  initConfig,
  getConfig,
  getGlobal,
  getGuild,
  touch,
  save,
  normalizeConfig,
  recordCatch,
  caughtToday,
  caughtThisWeek,
};
