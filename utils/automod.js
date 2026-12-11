'use strict';

const crypto = require('node:crypto');
const { PermissionFlagsBits, ChannelType } = require('discord.js');
const {
  getConfig, getGuild, save, touch, AUTOMOD_MODULES, AUTOMOD_ACTIONS,
} = require('./config');
const ui = require('./ui');
const presence = require('./presence');
const { SerialQueue, sleep } = require('./queue');

const LABELS = {
  anti_spam: 'Anti-spam',
  anti_link: 'Anti-link',
  bad_words: 'Bad words',
  caps: 'Caps',
  emoji: 'Emoji spam',
  zalgo: 'Zalgo',
  mentions: 'Mass mentions',
  scam: 'Scam detection',
  raid: 'Anti-raid',
};
const recentMessages = new Map();
const raidJoins = new Map();
const raidTimers = new Map();
const raidResponseUntil = new Map();
const actionQueues = new Map();
const lastFailureNotice = new Map();
const MAX_CACHE_ENTRIES = 20_000;

function getAutoMod(guildId) {
  return getGuild(guildId).automod;
}

function moduleEnabled(automod, name) {
  return automod.enabled && automod.modules[name]?.enabled === true;
}

function normalizeText(text) {
  return String(text || '')
    .normalize('NFKC')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '')
    .toLowerCase();
}

function compactText(text) {
  return normalizeText(text)
    .replace(/[0123456789@$!|]/g, (char) => ({
      0: 'o', 1: 'i', 2: 'z', 3: 'e', 4: 'a', 5: 's', 6: 'g', 7: 't', 8: 'b', 9: 'g',
      '@': 'a', '$': 's', '!': 'i', '|': 'i',
    })[char])
    .replace(/[^a-z0-9]/g, '');
}

function compactWord(text) {
  return normalizeText(text)
    .replace(/[0123456789@$!|]/g, (char) => ({
      0: 'o', 1: 'i', 2: 'z', 3: 'e', 4: 'a', 5: 's', 6: 'g', 7: 't', 8: 'b', 9: 'g',
      '@': 'a', '$': 's', '!': 'i', '|': 'i',
    })[char])
    .replace(/[^a-z0-9*]/g, '');
}

function escapedWildcard(word) {
  return word.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*');
}

function containsBadWord(text, words) {
  const normal = normalizeText(text);
  const compact = compactText(text);
  return words.find((word) => {
    const pattern = escapedWildcard(compactWord(word));
    if (!pattern) return false;
    try {
      return new RegExp(`(?:^|[^a-z0-9])${pattern}(?:$|[^a-z0-9])`, 'i').test(normal)
        || new RegExp(pattern, 'i').test(compact);
    } catch (err) {
      console.warn(`[automod] Ignoring invalid word pattern: ${err.message}`);
      return false;
    }
  }) ?? null;
}

function extractUrls(text) {
  const matches = String(text || '').match(/(?:https?:\/\/|www\.)[^\s<>()]+|(?<![@\w])(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s<>()]*)?/gi) || [];
  return matches.map((candidate) => {
    try {
      const clean = candidate.replace(/[.,!?;:]+$/, '');
      return new URL(clean.startsWith('www.') ? `https://${clean}` : clean.startsWith('http') ? clean : `https://${clean}`);
    } catch {
      return null;
    }
  }).filter(Boolean);
}

function domainAllowed(domain, allowedDomains) {
  return allowedDomains.some((allowed) => domain === allowed || domain.endsWith(`.${allowed}`));
}

function getExemption(message, config, module) {
  if (message.author.id === (process.env.SUPER_OWNER_ID || '').trim()) return 'super owner';
  if (message.guild.ownerId === message.author.id) return 'server owner';
  if (message.author.id === message.client?.user?.id || message.author.bot) return 'bot';
  if (config.whitelistRoles.some((id) => message.member?.roles?.cache?.has(id))) return 'whitelisted role';
  if (module.exemptChannels.includes(message.channelId)) return 'exempt channel';
  if (module.exemptRoles.some((id) => message.member?.roles?.cache?.has(id))) return 'exempt role';
  return null;
}

function buildViolations(message, automod) {
  const violations = [];
  const text = message.content || '';
  const normalized = normalizeText(text);
  const urls = extractUrls(text);
  const inviteMatch = text.match(/(?:discord(?:app)?\.com\/invite\/|discord\.gg\/)([a-zA-Z0-9-]+)/i);
  const mentions = (message.mentions?.users?.size ?? 0) + (message.mentions?.roles?.size ?? 0);
  const key = `${message.guildId}:${message.author.id}`;
  const contentHash = crypto.createHash('sha256').update(normalized).digest('hex');
  const stamp = Date.now();
  const state = recentMessages.get(key) || { times: [], duplicates: [], cross: [] };
  state.times = state.times.filter((at) => stamp - at < 120_000);
  state.duplicates = state.duplicates.filter((entry) => stamp - entry.at < 30_000);
  state.cross = state.cross.filter((entry) => stamp - entry.at < 30_000);
  const antiSpamActive = moduleEnabled(automod, 'anti_spam');
  if (antiSpamActive) {
    state.times.push(stamp);
    if (state.times.length > 100) state.times.splice(0, state.times.length - 100);
  }

  const add = (name, reason) => {
    if (moduleEnabled(automod, name) && !violations.some((entry) => entry.module === name)) {
      violations.push({ module: name, reason });
    }
  };
  const antiSpam = automod.modules.anti_spam;
  if (antiSpamActive) {
    const recent = state.times.filter((at) => stamp - at <= antiSpam.seconds * 1000).length;
    if (recent >= antiSpam.messages) add('anti_spam', `${recent} messages in ${antiSpam.seconds} seconds`);
    const same = state.duplicates.filter((entry) => entry.contentHash === contentHash).length;
    if (normalized && same >= antiSpam.duplicateCount - 1) add('anti_spam', 'repeated duplicate message');
    if (mentions > antiSpam.mentionLimit) add('anti_spam', `${mentions} user mentions in one message`);
    state.duplicates.push({ at: stamp, contentHash });
    if (state.duplicates.length > 20) state.duplicates.splice(0, state.duplicates.length - 20);
  }

  if (moduleEnabled(automod, 'anti_link') && (urls.length || inviteMatch)) {
    const settings = automod.modules.anti_link;
    const blockedInvite = inviteMatch && !(settings.allowInvites
      && automod.ownInviteCode && inviteMatch[1] === automod.ownInviteCode);
    const blockedUrl = urls.some((url) => settings.mode === 'block_all'
      || !domainAllowed(url.hostname.toLowerCase(), automod.allowedDomains));
    if (blockedInvite || blockedUrl) add('anti_link', blockedInvite ? 'Discord invite link' : 'link not on the allowlist');
  }

  if (moduleEnabled(automod, 'bad_words')) {
    const matched = containsBadWord(text, automod.modules.bad_words.words);
    if (matched) add('bad_words', `matched configured word: ${matched}`);
  }

  if (moduleEnabled(automod, 'caps')) {
    const letters = text.match(/[A-Za-z]/g) || [];
    const uppercase = text.match(/[A-Z]/g) || [];
    const settings = automod.modules.caps;
    if (letters.length >= settings.minLength && uppercase.length / letters.length >= settings.ratio) {
      add('caps', `${Math.round(uppercase.length / letters.length * 100)}% uppercase`);
    }
  }
  if (moduleEnabled(automod, 'emoji')) {
    const count = (text.match(/\p{Extended_Pictographic}/gu) || []).length;
    if (count > automod.modules.emoji.limit) add('emoji', `${count} emoji in one message`);
  }
  if (moduleEnabled(automod, 'zalgo')) {
    const count = (text.match(/\p{M}/gu) || []).length;
    if (count > automod.modules.zalgo.combiningLimit) add('zalgo', `${count} combining marks`);
  }
  if (moduleEnabled(automod, 'mentions')) {
    const settings = automod.modules.mentions;
    const everyone = message.mentions?.everyone && settings.everyone;
    if (everyone || mentions > settings.limit) add('mentions', everyone ? '@everyone or @here abuse' : `${mentions} user mentions`);
  }
  if (moduleEnabled(automod, 'scam')) {
    const scamText = compactText(text);
    const scamTerms = /(mrbeast|free nitro|freenitro|claimyourgift|claimyournitro|freebitcoin|freecrypto|doubleyourcrypto|cryptodoubler|claimcrypto|airdrop|giveaway|steamcommunityfree)/i;
    const fakeGift = /(?:discord\.gift|discordnitro|nitrofree|steamcommunit[y|i]\.com|bit\.ly\/.{0,20}(?:gift|nitro|crypto))/i.test(normalized);
    if ((scamTerms.test(normalized) || scamTerms.test(scamText) || fakeGift) && (urls.length > 0 || fakeGift)) {
      add('scam', 'suspected giveaway, free-Nitro, crypto, or fake-gift scam');
    }
    const crossSettings = automod.modules.scam;
    const crossMatch = state.cross.find((entry) => entry.contentHash === contentHash
      && entry.channelId !== message.channelId
      && stamp - entry.at <= crossSettings.crossChannelWindow * 1000);
    if (crossMatch) add('scam', `same message posted in <#${crossMatch.channelId}>`);
    state.cross.push({ at: stamp, contentHash, channelId: message.channelId });
    if (state.cross.length > 20) state.cross.splice(0, state.cross.length - 20);
  }

  if (antiSpamActive || moduleEnabled(automod, 'scam')) {
    recentMessages.delete(key);
    recentMessages.set(key, state);
  }
  if (recentMessages.size > MAX_CACHE_ENTRIES) {
    const cutoff = stamp - 120_000;
    for (const [cacheKey, entry] of recentMessages) {
      if (entry.times.length === 0 || entry.times[entry.times.length - 1] < cutoff) recentMessages.delete(cacheKey);
      if (recentMessages.size <= MAX_CACHE_ENTRIES) break;
    }
    while (recentMessages.size > MAX_CACHE_ENTRIES) {
      recentMessages.delete(recentMessages.keys().next().value);
    }
  }
  return violations;
}

function botCanAct(guild, member, action) {
  const me = guild.members.me;
  if (!targetAllowed(guild, member)) return false;
  const permission = action === 'timeout' ? PermissionFlagsBits.ModerateMembers
      : action === 'kick' ? PermissionFlagsBits.KickMembers
        : action === 'ban' || action === 'softban' ? PermissionFlagsBits.BanMembers
          : null;
  if (!permission) return true;
  return me.permissions.has(permission);
}

function targetAllowed(guild, member) {
  const me = guild.members.me;
  if (!me || !member || member.id === guild.client.user.id || member.id === guild.ownerId) return false;
  const superOwner = (process.env.SUPER_OWNER_ID || '').trim();
  return member.id !== superOwner && me.roles.highest.comparePositionTo(member.roles.highest) > 0;
}

async function notifyFailure(guild, detail) {
  const ownerId = (process.env.SUPER_OWNER_ID || '').trim();
  if (!ownerId) return;
  const key = `${guild.id}:${detail}`;
  if (Date.now() - (lastFailureNotice.get(key) || 0) < 300_000) return;
  lastFailureNotice.set(key, Date.now());
  try {
    const owner = await guild.client.users.fetch(ownerId);
    await safeDM(owner, `AutoMod could not complete an action in **${guild.name}**: ${detail}`);
  } catch {
    // The owner may have DMs closed or be unavailable.
  }
}

async function safeDM(user, text) {
  try {
    await user.send(ui.message(ui.basePanel({
      eyebrow: 'Victus Guard · AutoMod',
      title: 'Moderation notice',
      description: text,
    })));
    return true;
  } catch {
    // Closed DMs are expected; moderation continues without a notification.
    return false;
  }
}

async function writeActionLog(guild, message, result) {
  const channelId = getGuild(guild.id).logChannelId;
  if (!channelId) {
    await notifyFailure(guild, 'No log channel is configured, so AutoMod actions cannot be written to the server log.');
    return;
  }
  const channel = guild.channels.cache.get(channelId)
    ?? await guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased?.()) {
    await notifyFailure(guild, 'The configured AutoMod log channel is missing or is not text-based.');
    return;
  }
  await channel.send(ui.message(ui.automodLogPanel({
    user: message.author,
    module: LABELS[result.module] || result.module,
    reason: result.reason,
    action: result.action,
    snippet: message.content || '[no text content]',
    channelId: message.channelId,
  }))).catch(async (err) => {
    console.warn(`[automod] Could not write action log: ${err.message}`);
    await notifyFailure(guild, 'The bot needs Send Messages and View Channel in the configured log channel.');
  });
}

async function writeRaidLog(guild, user, reason, action) {
  const channelId = getGuild(guild.id).logChannelId;
  if (!channelId) {
    await notifyFailure(guild, 'No log channel is configured, so raid actions cannot be written to the server log.');
    return;
  }
  const channel = guild.channels.cache.get(channelId)
    ?? await guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased?.()) {
    await notifyFailure(guild, 'The configured AutoMod log channel is missing or is not text-based.');
    return;
  }
  const panel = ui.automodLogPanel({
    user,
    module: LABELS.raid,
    reason,
    action,
    snippet: '[raid response]',
    channelId,
  });
  await channel.send(ui.message(panel)).catch(async (err) => {
    console.warn(`[automod] Could not write raid log: ${err.message}`);
    await notifyFailure(guild, 'The bot needs Send Messages and View Channel in the configured log channel.');
  });
}

function strikeFor(guildId, userId, moduleName, automod) {
  const now = Date.now();
  const expireBefore = now - automod.strikeExpiryHours * 3_600_000;
  const strikes = (automod.strikes[userId] || []).filter((entry) => entry.at >= expireBefore);
  strikes.push({ at: now, module: moduleName });
  automod.strikes[userId] = strikes.slice(-100);
  const threshold = [...automod.strikeThresholds].reverse().find((entry) => strikes.length >= entry.count);
  return { count: strikes.length, threshold };
}

async function performAction(message, violation, automod) {
  const config = getGuild(message.guildId);
  const module = automod.modules[violation.module];
  if (!targetAllowed(message.guild, message.member)) return;
  const strike = strikeFor(message.guildId, message.author.id, violation.module, automod);
  let action = strike.threshold?.action || module.action;
  const durationMinutes = strike.threshold?.durationMinutes || module.durationMinutes;
  const reason = `Victus AutoMod: ${violation.reason}`;
  let succeeded = false;
  let logAction = action;

  if (action === 'delete') {
    if (message.deletable && message.channel.permissionsFor(message.guild.members.me)?.has(PermissionFlagsBits.ManageMessages)) {
      try {
        await message.delete();
        succeeded = true;
      } catch (err) {
        console.warn(`[automod] Could not delete message ${message.id}: ${err.message}`);
        await notifyFailure(message.guild, 'Manage Messages permission is missing or the message could not be deleted.');
        logAction = 'delete failed (missing permission or message unavailable)';
      }
    } else {
      logAction = 'delete unavailable (missing permission or hierarchy)';
      await notifyFailure(message.guild, 'Manage Messages permission is required to delete a flagged message.');
    }
  } else if (action === 'warn') {
    succeeded = await safeDM(message.author, `${reason}. Please follow the server rules.`);
    if (!succeeded) logAction = 'warn DM unavailable';
  } else if (['timeout', 'kick', 'softban', 'ban'].includes(action)) {
    const canAct = botCanAct(message.guild, message.member, action);
    if (!canAct) {
      logAction = `${action} unavailable (missing permission or hierarchy)`;
      await notifyFailure(message.guild, `${action} permission or a higher bot role is required for the selected action.`);
    } else {
      await safeDM(message.author, `${reason}. Action: ${action}${action === 'timeout' ? ` for ${durationMinutes} minutes` : ''}.`);
      try {
        if (action === 'timeout') await message.member.timeout(durationMinutes * 60_000, reason);
        else if (action === 'kick') await message.member.kick(reason);
        else {
          await message.guild.members.ban(message.author.id, {
            deleteMessageSeconds: action === 'softban' ? 604800 : 0,
            reason,
          });
          if (action === 'softban') {
            let unbanned = false;
            for (let attempt = 0; attempt < 3 && !unbanned; attempt += 1) {
              if (attempt > 0) await sleep(attempt * 500);
              try {
                await message.guild.members.unban(message.author.id, 'AutoMod soft ban complete');
                unbanned = true;
              } catch (err) {
                if (attempt === 2) throw new Error(`soft ban applied but unban failed: ${err.message}`);
              }
            }
          }
        }
        succeeded = true;
      } catch (err) {
        console.warn(`[automod] Could not ${action} ${message.author.id}: ${err.message}`);
        await notifyFailure(message.guild, `${action} failed for a flagged member: ${err.message}`);
        logAction = `${action} failed`;
      }
    }
    if (action !== 'delete' && message.deletable
      && message.channel.permissionsFor(message.guild.members.me)?.has(PermissionFlagsBits.ManageMessages)) {
      await message.delete().catch(() => {});
    }
  }

  if (succeeded) {
    config.automod.stats.actionedByModule[violation.module] += 1;
    touch(config);
  }
  if (!await save()) await notifyFailure(message.guild, 'The moderation result could not be saved to persistent config.');
  await writeActionLog(message.guild, message, {
    module: violation.module,
    reason: `${violation.reason} · strike ${strike.count}`,
    action: logAction,
  });
}

async function handleMessage(message) {
  try {
    if (!message?.guild || !message.author || message.author.bot || !message.content) return;
    const config = getGuild(message.guildId);
    const automod = config.automod;
    if (!automod.enabled) return;
    const enabled = AUTOMOD_MODULES.filter((name) => moduleEnabled(automod, name) && name !== 'raid');
    if (enabled.length === 0) return;

    const violations = buildViolations(message, automod);
    for (const violation of violations) {
      const module = automod.modules[violation.module];
      if (getExemption(message, config, module)) continue;
      let queue = actionQueues.get(message.guildId);
      if (!queue) {
        queue = new SerialQueue({ delayMs: 100, name: `automod:${message.guildId}` });
        actionQueues.set(message.guildId, queue);
      }
      if (queue.pending >= 1000) {
        console.warn(`[automod] Action queue full for guild ${message.guildId}; skipping a flagged message.`);
        return;
      }
      await queue.enqueue(() => performAction(message, violation, automod));
      break;
    }
  } catch (err) {
    console.error(`[automod] Message handler failed: ${err?.stack ?? err}`);
  }
}

async function setEnabled(guildId, enabled, client = null) {
  const config = getGuild(guildId);
  config.automod.enabled = Boolean(enabled);
  touch(config);
  if (!await save()) throw new Error('AutoMod settings could not be saved.');
  if (client) await presence.syncApplication(client);
}

async function setModuleEnabled(guildId, moduleName, enabled) {
  if (!AUTOMOD_MODULES.includes(moduleName)) throw new Error('Unknown AutoMod module.');
  const config = getGuild(guildId);
  config.automod.modules[moduleName].enabled = Boolean(enabled);
  touch(config);
  return save();
}

async function addDomain(guildId, domain) {
  const cleaned = String(domain || '').toLowerCase().trim().replace(/^\.+|\.+$/g, '');
  if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(cleaned)) return { ok: false, message: 'Enter a domain such as `example.com`.' };
  const config = getGuild(guildId);
  if (config.automod.allowedDomains.length >= 500) return { ok: false, message: 'The allowed-domain list is full (500 entries).' };
  if (config.automod.allowedDomains.includes(cleaned)) return { ok: false, message: 'That domain is already allowed.' };
  config.automod.allowedDomains.push(cleaned);
  touch(config);
  if (!await save()) return { ok: false, message: 'Could not save the domain list to persistent config.' };
  return { ok: true, message: `Added \`${cleaned}\` to the allowed-domain list.` };
}

async function removeDomain(guildId, domain) {
  const config = getGuild(guildId);
  const before = config.automod.allowedDomains.length;
  config.automod.allowedDomains = config.automod.allowedDomains.filter((entry) => entry !== String(domain || '').toLowerCase().trim());
  if (before === config.automod.allowedDomains.length) return { ok: false, message: 'That domain is not in the allowed-domain list.' };
  touch(config);
  if (!await save()) return { ok: false, message: 'Could not save the domain list to persistent config.' };
  return { ok: true, message: `Removed \`${domain}\` from the allowed-domain list.` };
}

async function changeWord(guildId, word, remove = false) {
  const cleaned = String(word || '').trim().toLowerCase();
  if (!cleaned || cleaned.length > 100 || !/^[\p{L}\p{N}* _.-]+$/u.test(cleaned)) {
    return { ok: false, message: 'Words may contain letters, numbers, spaces, `.`, `_`, `-` and `*` wildcards (100 characters max).' };
  }
  const config = getGuild(guildId);
  const words = config.automod.modules.bad_words.words;
  const existing = words.findIndex((entry) => entry.toLowerCase() === cleaned);
  if (remove) {
    if (existing < 0) return { ok: false, message: 'That word is not configured.' };
    words.splice(existing, 1);
  } else {
    if (existing >= 0) return { ok: false, message: 'That word is already configured.' };
    if (words.length >= 500) return { ok: false, message: 'The word list is full (500 entries).' };
    words.push(cleaned);
  }
  touch(config);
  if (!await save()) return { ok: false, message: 'Could not save the word list to persistent config.' };
  return { ok: true, message: remove ? `Removed \`${cleaned}\`.` : `Added \`${cleaned}\`.` };
}

async function setModuleSetting(guildId, moduleName, key, rawValue) {
  if (!AUTOMOD_MODULES.includes(moduleName)) return { ok: false, message: 'Unknown AutoMod module.' };
  const config = getGuild(guildId);
  const module = config.automod.modules[moduleName];
  const allowed = {
    anti_spam: ['messages', 'seconds', 'duplicateCount', 'mentionLimit', 'action', 'durationMinutes', 'exemptChannel', 'exemptRole', 'removeExemptChannel', 'removeExemptRole', 'strikeExpiryHours', 'strikeThresholds'],
    anti_link: ['mode', 'allowInvites', 'action', 'durationMinutes', 'exemptChannel', 'exemptRole', 'removeExemptChannel', 'removeExemptRole', 'ownInviteCode'],
    bad_words: ['action', 'durationMinutes', 'exemptChannel', 'exemptRole', 'removeExemptChannel', 'removeExemptRole'],
    caps: ['minLength', 'ratio', 'action', 'durationMinutes', 'exemptChannel', 'exemptRole', 'removeExemptChannel', 'removeExemptRole'],
    emoji: ['limit', 'action', 'durationMinutes', 'exemptChannel', 'exemptRole', 'removeExemptChannel', 'removeExemptRole'],
    zalgo: ['combiningLimit', 'action', 'durationMinutes', 'exemptChannel', 'exemptRole', 'removeExemptChannel', 'removeExemptRole'],
    mentions: ['limit', 'everyone', 'action', 'durationMinutes', 'exemptChannel', 'exemptRole', 'removeExemptChannel', 'removeExemptRole'],
    scam: ['crossChannelWindow', 'action', 'durationMinutes', 'exemptChannel', 'exemptRole', 'removeExemptChannel', 'removeExemptRole'],
    raid: ['joinCount', 'seconds', 'action', 'slowmodeSeconds', 'lockdownSeconds', 'newAccountDays'],
  }[moduleName];
  if (!allowed.includes(key)) return { ok: false, message: `Setting must be one of: ${allowed.join(', ')}.` };
  if (key === 'action' && moduleName === 'raid') {
    if (!['slowmode', 'lockdown'].includes(rawValue)) return { ok: false, message: 'Raid action must be `slowmode` or `lockdown`.' };
    module.action = rawValue;
  } else if (key === 'action') {
    if (!AUTOMOD_ACTIONS.includes(rawValue)) return { ok: false, message: `Action must be one of: ${AUTOMOD_ACTIONS.join(', ')}.` };
    module.action = rawValue;
  } else if (['exemptChannel', 'exemptRole', 'removeExemptChannel', 'removeExemptRole'].includes(key)) {
    const id = String(rawValue || '').match(/\d{17,20}/)?.[0];
    if (!id) return { ok: false, message: 'Provide a valid channel or role ID/mention.' };
    const channelSetting = key.endsWith('Channel');
    const list = channelSetting ? module.exemptChannels : module.exemptRoles;
    const removing = key.startsWith('remove');
    if (removing && !list.includes(id)) return { ok: false, message: 'That exemption is not configured.' };
    if (removing) list.splice(list.indexOf(id), 1);
    else {
      if (list.includes(id)) return { ok: false, message: 'That exemption is already set.' };
      list.push(id);
    }
  } else if (key === 'mode') {
    if (!['allowlist', 'block_all'].includes(rawValue)) return { ok: false, message: 'Link mode must be `allowlist` or `block_all`.' };
    module.mode = rawValue;
  } else if (['allowInvites', 'everyone'].includes(key)) {
    if (!/^(true|false|on|off)$/i.test(String(rawValue))) return { ok: false, message: 'Use `true` or `false`.' };
    module[key] = /^(true|on)$/i.test(String(rawValue));
  } else if (key === 'ownInviteCode') {
    const inviteCode = String(rawValue || '').trim();
    if (inviteCode.toLowerCase() === 'none') {
      config.automod.ownInviteCode = null;
    } else {
    if (inviteCode && !/^[a-zA-Z0-9-]{2,32}$/.test(inviteCode)) return { ok: false, message: 'Enter the server invite code only (not the full URL).' };
    config.automod.ownInviteCode = inviteCode || null;
    }
  } else if (key === 'strikeExpiryHours') {
    const number = Number(rawValue);
    if (!Number.isFinite(number) || number < 1 || number > 8760) return { ok: false, message: 'Strike expiry must be between 1 and 8760 hours.' };
    config.automod.strikeExpiryHours = number;
  } else if (key === 'strikeThresholds') {
    const parsed = String(rawValue).split(',').map((part) => {
      const [count, action, durationMinutes] = part.trim().split(':');
      return { count: Number(count), action, durationMinutes: Number(durationMinutes || 10) };
    });
    if (parsed.length > 10 || parsed.some((entry) => !Number.isInteger(entry.count) || entry.count < 1 || entry.count > 1000
      || !AUTOMOD_ACTIONS.includes(entry.action) || !Number.isInteger(entry.durationMinutes)
      || entry.durationMinutes < 1 || entry.durationMinutes > 40320)) {
      return { ok: false, message: 'Use `count:action:minutes` entries, e.g. `3:timeout:10,5:softban:60`.' };
    }
    config.automod.strikeThresholds = parsed.sort((a, b) => a.count - b.count).slice(0, 10);
  } else {
    const number = Number(rawValue);
    const min = key === 'ratio' ? 0.1 : 1;
    const max = key === 'ratio' ? 1
      : key === 'minLength' ? 2000
        : key === 'durationMinutes' ? 40320
          : key === 'seconds' ? 120
            : key === 'crossChannelWindow' ? 30
              : key === 'messages' || key === 'mentionLimit' || key === 'limit' ? 100
                : key === 'duplicateCount' ? 20
                  : key === 'joinCount' ? 500
                    : key === 'slowmodeSeconds' ? 21600
                      : key === 'combiningLimit' ? 500
                        : 100000;
    if (!Number.isFinite(number) || number < min || number > max) return { ok: false, message: `Enter a number between ${min} and ${max}.` };
    module[key] = number;
  }
  touch(config);
  if (!await save()) return { ok: false, message: 'Could not save this AutoMod setting to persistent config.' };
  return { ok: true, message: `Updated ${LABELS[moduleName]} setting \`${key}\` to \`${rawValue}\`.` };
}

function viewStrikes(guildId, userId) {
  const automod = getAutoMod(guildId);
  const expiry = Date.now() - automod.strikeExpiryHours * 3_600_000;
  const active = (automod.strikes[userId] || []).filter((entry) => entry.at >= expiry);
  return active;
}

async function clearStrikes(guildId, userId) {
  const automod = getAutoMod(guildId);
  delete automod.strikes[userId];
  touch(getGuild(guildId));
  if (!await save()) throw new Error('Strike record could not be saved.');
}

async function clearWords(guildId) {
  const config = getGuild(guildId);
  const count = config.automod.modules.bad_words.words.length;
  config.automod.modules.bad_words.words = [];
  touch(config);
  if (!await save()) throw new Error('Word list could not be saved.');
  return count;
}

async function handleJoin(member) {
  try {
    const config = getGuild(member.guild.id);
    const automod = config.automod;
    if (!moduleEnabled(automod, 'raid')) return;
    if (member.id === member.guild.ownerId || member.id === (process.env.SUPER_OWNER_ID || '').trim()) return;
    const settings = automod.modules.raid;
    const now = Date.now();
    if (automod.raidResponse && automod.raidResponse.expiresAt <= now) {
      await restoreRaidResponse(member.guild);
    }
    const joins = (raidJoins.get(member.guild.id) || []).filter((entry) => now - entry.at <= settings.seconds * 1000);
    joins.push({ at: now, member });
    if (joins.length > 500) joins.splice(0, joins.length - 500);
    raidJoins.set(member.guild.id, joins);
    if (joins.length < settings.joinCount) return;
    const responseActive = now < (raidResponseUntil.get(member.guild.id)
      || automod.raidResponse?.expiresAt || 0);
    if (!responseActive) {
      const applied = await enactRaidResponse(member.guild, settings);
      if (applied) {
        raidResponseUntil.set(member.guild.id, automod.raidResponse?.expiresAt || now + settings.lockdownSeconds * 1000);
        await writeRaidLog(member.guild, member.user, `${joins.length} joins in ${settings.seconds} seconds`, settings.action);
      }
    }
    const affected = responseActive ? [joins[joins.length - 1]] : joins;
    for (const entry of affected) {
      if (Date.now() - entry.member.user.createdTimestamp < settings.newAccountDays * 86_400_000) {
        const account = entry.member;
        if (botCanAct(member.guild, account, 'kick')) {
          await safeDM(account.user, 'Your new account joined during a server raid and was removed for safety.');
          try {
            await account.kick('Victus AutoMod: new account during detected raid');
            const guildConfig = getGuild(member.guild.id);
            guildConfig.automod.stats.actionedByModule.raid += 1;
            touch(guildConfig);
            await save();
            await writeRaidLog(member.guild, account.user, `Account is under ${settings.newAccountDays} days old during a raid`, 'kick');
          } catch (err) {
            console.warn(`[automod] Could not kick raid account ${account.id}: ${err.message}`);
            await notifyFailure(member.guild, 'Kick Members permission or a higher bot role is required to remove new raid accounts.');
            await writeRaidLog(member.guild, account.user, 'New account during detected raid', 'kick failed');
          }
        } else {
          await notifyFailure(member.guild, 'Kick Members permission or a higher bot role is required to remove new raid accounts.');
        }
      }
    }
  } catch (err) {
    console.error(`[automod] Raid handler failed: ${err?.stack ?? err}`);
  }
}

async function enactRaidResponse(guild, settings) {
  const requiredPermissions = settings.action === 'lockdown'
    ? [PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageRoles]
    : [PermissionFlagsBits.ManageChannels];
  if (!guild.members.me || requiredPermissions.some((permission) => !guild.members.me.permissions.has(permission))) {
    await notifyFailure(guild, `Auto-raid ${settings.action} requires Manage Channels${settings.action === 'lockdown' ? ' and Manage Roles' : ''}.`);
    return false;
  }
  const previous = raidTimers.get(guild.id);
  if (previous?.timer) clearTimeout(previous.timer);
  const expiresAt = Date.now() + settings.lockdownSeconds * 1000;
  if (settings.action === 'slowmode') {
    const channels = [...guild.channels.cache.values()].filter((channel) => channel.isTextBased?.() && 'rateLimitPerUser' in channel);
    const response = {
      action: 'slowmode',
      expiresAt,
      channels: channels.map((channel) => ({ channelId: channel.id, rateLimitPerUser: channel.rateLimitPerUser })),
    };
    const guildConfig = getGuild(guild.id);
    guildConfig.automod.raidResponse = response;
    touch(guildConfig);
    if (!await save()) {
      guildConfig.automod.raidResponse = null;
      await notifyFailure(guild, 'Raid response state could not be saved, so slowmode was not applied.');
      return false;
    }
    await Promise.allSettled(channels.map((channel) => channel.setRateLimitPerUser(
      settings.slowmodeSeconds, 'Victus AutoMod raid response',
    ).catch(async (err) => {
      console.warn(`[automod] Could not set slowmode for ${channel.id}: ${err.message}`);
      await notifyFailure(guild, 'The bot could not apply raid slowmode to every text channel.');
    })));
    scheduleRaidRestore(guild, response);
    return true;
  }

  const channels = [...guild.channels.cache.values()].filter((channel) => channel.isTextBased?.()
    && channel.type !== ChannelType.DM && channel.permissionOverwrites);
  const response = {
    action: 'lockdown',
    expiresAt,
    channels: channels.map((channel) => {
    const existing = channel.permissionOverwrites.cache.get(guild.roles.everyone.id);
      return {
        channelId: channel.id,
        allow: String(existing?.allow.bitfield ?? 0n),
        deny: String(existing?.deny.bitfield ?? 0n),
        existed: Boolean(existing),
      };
    }),
  };
  const guildConfig = getGuild(guild.id);
  guildConfig.automod.raidResponse = response;
  touch(guildConfig);
  if (!await save()) {
    guildConfig.automod.raidResponse = null;
    await notifyFailure(guild, 'Raid response state could not be saved, so lockdown was not applied.');
    return false;
  }
  await Promise.allSettled(response.channels.map(async (entry) => {
    const channel = guild.channels.cache.get(entry.channelId);
    if (!channel) return;
    try {
      await channel.permissionOverwrites.edit(guild.roles.everyone, { SendMessages: false }, { reason: 'Victus AutoMod raid lockdown' });
    } catch (err) {
      console.warn(`[automod] Could not lock channel ${channel.id}: ${err.message}`);
      await notifyFailure(guild, 'The bot could not lock every text channel for the raid response.');
    }
  }));
  scheduleRaidRestore(guild, response);
  return true;
}

function scheduleRaidRestore(guild, response) {
  const previous = raidTimers.get(guild.id);
  if (previous?.timer) clearTimeout(previous.timer);
  const delay = Math.max(0, response.expiresAt - Date.now());
  const timer = setTimeout(() => {
    void restoreRaidResponse(guild).catch((err) => {
      console.error(`[automod] Could not restore raid response in ${guild.id}: ${err?.stack ?? err}`);
    });
  }, delay);
  timer.unref?.();
  raidTimers.set(guild.id, { timer });
  raidResponseUntil.set(guild.id, response.expiresAt);
}

async function restoreRaidResponse(guild) {
  const automodConfig = getGuild(guild.id).automod;
  const response = automodConfig.raidResponse;
  if (!response) {
    raidTimers.delete(guild.id);
    raidResponseUntil.delete(guild.id);
    return;
  }
  const unresolved = [];
  for (const entry of response.channels) {
    const channel = guild.channels.cache.get(entry.channelId)
      ?? await guild.channels.fetch(entry.channelId).catch(() => null);
    if (!channel) continue;
    try {
      if (response.action === 'slowmode') {
        await channel.setRateLimitPerUser(entry.rateLimitPerUser, 'AutoMod raid response ended');
      } else if (entry.existed) {
        await channel.permissionOverwrites.edit(guild.roles.everyone, {
          allow: BigInt(entry.allow),
          deny: BigInt(entry.deny),
        }, { reason: 'AutoMod raid lockdown ended' });
      } else {
        await channel.permissionOverwrites.delete(guild.roles.everyone, 'AutoMod raid lockdown ended');
      }
    } catch (err) {
      unresolved.push(entry);
      console.warn(`[automod] Could not restore raid settings for ${channel.id}: ${err.message}`);
      await notifyFailure(guild, 'AutoMod could not restore one or more channels after the raid response.');
    }
  }
  const retry = unresolved.length
    ? { ...response, expiresAt: Date.now() + 30_000, channels: unresolved }
    : null;
  automodConfig.raidResponse = retry;
  touch(getGuild(guild.id));
  if (!await save()) await notifyFailure(guild, 'The restored raid response state could not be saved.');
  if (unresolved.length) {
    scheduleRaidRestore(guild, retry);
  } else {
    raidTimers.delete(guild.id);
    raidResponseUntil.delete(guild.id);
  }
}

async function recoverRaidResponses(client) {
  const savedGuilds = getConfig().guilds;
  for (const [guildId, saved] of Object.entries(savedGuilds)) {
    if (!saved.automod?.raidResponse) continue;
    const guild = client.guilds.cache.get(guildId)
      ?? await client.guilds.fetch(guildId).catch(() => null);
    if (!guild) continue;
    const response = saved.automod.raidResponse;
    if (response.expiresAt <= Date.now()) await restoreRaidResponse(guild);
    else scheduleRaidRestore(guild, response);
  }
}

function cleanCaches() {
  const cutoff = Date.now() - 120_000;
  for (const [key, state] of recentMessages) {
    if (!state.times.length || state.times[state.times.length - 1] < cutoff) recentMessages.delete(key);
  }
  for (const [guildId, joins] of raidJoins) {
    const active = joins.filter((entry) => Date.now() - entry.at <= 120_000);
    if (active.length) raidJoins.set(guildId, active);
    else raidJoins.delete(guildId);
  }
  for (const [guildId, expiry] of raidResponseUntil) {
    if (expiry < Date.now()) raidResponseUntil.delete(guildId);
  }
  for (const [key, at] of lastFailureNotice) {
    if (Date.now() - at > 3_600_000) lastFailureNotice.delete(key);
  }
}
const cleanupTimer = setInterval(cleanCaches, 60_000);
cleanupTimer.unref?.();

module.exports = {
  LABELS,
  getAutoMod,
  moduleEnabled,
  buildViolations,
  handleMessage,
  handleJoin,
  recoverRaidResponses,
  setEnabled,
  setModuleEnabled,
  addDomain,
  removeDomain,
  changeWord,
  setModuleSetting,
  viewStrikes,
  clearStrikes,
  clearWords,
};
