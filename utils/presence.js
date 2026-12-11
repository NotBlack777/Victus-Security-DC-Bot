'use strict';

const { ActivityType } = require('discord.js');
const { getConfig } = require('./config');

/**
 * Presence and application-description synchronisation.
 *
 * Presence is global (one bot user), so it shows ON when at least one guild
 * has the trap enabled. The application description is patched through
 * PATCH /applications/@me, which is rate limited: updates are coalesced and
 * throttled, and failures are logged without crashing the bot.
 *
 * Both use plain words, never emoji, to match the monochrome interface.
 */

const DESCRIPTION_COOLDOWN_MS = 60_000;
// PATCH /applications/@me is rate limited, so a GET is cached briefly as well.
const APPLICATION_TTL_MS = 30_000;
const state = {
  lastDescription: null,
  lastAttemptAt: 0,
  timer: null,
  application: null,
  applicationAt: 0,
};

function anyGuildEnabled() {
  const config = getConfig();
  return Object.values(config.guilds || {}).some((guild) => guild && (
    guild.enabled === true || guild.automod?.enabled === true
  ));
}

function globalLabel() {
  return anyGuildEnabled() ? 'ON' : 'OFF';
}

function presenceText(enabled) {
  return `Victus Security: ${enabled ? 'ON' : 'OFF'}`;
}

/** Display label for a presence state reported by applyPresence/readPresence. */
function presenceBadge(label) {
  if (label === 'ON') return 'ON';
  if (label === 'OFF') return 'OFF';
  return 'unknown';
}

/** One-line result of a description sync, for command replies. */
function describeSync(result) {
  if (!result) return 'unknown state';
  if (result.changed) return 'updated';
  if (result.scheduled) return `queued (cooldown ${Math.ceil((result.waitMs || 0) / 1000)}s)`;
  if (result.ok) return 'already current';
  return 'update failed (logged)';
}

function desiredDescription(enabled = anyGuildEnabled()) {
  return `Status: ${enabled ? 'ON' : 'OFF'}`;
}

/**
 * Apply the presence immediately. Returns the applied label.
 */
function applyPresence(client, enabled = anyGuildEnabled()) {
  if (!client?.user) return 'UNKNOWN';
  const text = presenceText(enabled);
  try {
    client.user.setPresence({
      status: 'online',
      activities: [{ name: text, state: text, type: ActivityType.Custom }],
    });
    return enabled ? 'ON' : 'OFF';
  } catch (err) {
    console.error(`[presence] Failed to update presence: ${err.message}`);
    return 'UNKNOWN';
  }
}

function readPresence(client) {
  const activities = client?.user?.presence?.activities ?? [];
  const activity = activities.find((entry) => entry.type === ActivityType.Custom) ?? activities[0];
  const text = `${activity?.state ?? ''} ${activity?.name ?? ''}`.toUpperCase();
  if (text.includes('OFF')) return 'OFF';
  if (text.includes('ON')) return 'ON';
  return 'UNKNOWN';
}

async function fetchApplication(client, { force = false } = {}) {
  const now = Date.now();
  if (!force && state.application && now - state.applicationAt < APPLICATION_TTL_MS) {
    return state.application;
  }
  try {
    const application = await client.rest.get('/applications/@me');
    state.application = application;
    state.applicationAt = now;
    return application;
  } catch (err) {
    console.warn(`[presence] Could not fetch application info: ${err.message}`);
    return state.application ?? null;
  }
}

/** Cache the current description so we do not patch when nothing changed. */
async function hydrateDescription(client) {
  const application = await fetchApplication(client, { force: true });
  if (application && typeof application.description === 'string') {
    state.lastDescription = application.description.trim();
  }
  return application;
}

function clearTimer() {
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
}

/**
 * Update the application description ("Status: ON" / "Status: OFF").
 * @param {import('discord.js').Client} client
 * @param {string} description
 * @param {{ force?: boolean }} options force bypasses the cooldown (but not the "unchanged" check)
 */
async function syncDescription(client, description, { force = false } = {}) {
  clearTimer();

  if (state.lastDescription === description) {
    return { ok: true, changed: false, scheduled: false, description };
  }

  const now = Date.now();
  const wait = force ? 0 : Math.max(0, DESCRIPTION_COOLDOWN_MS - (now - state.lastAttemptAt));

  if (wait > 0) {
    state.timer = setTimeout(() => {
      state.timer = null;
      void syncDescription(client, description, { force: false });
    }, wait);
    if (typeof state.timer.unref === 'function') state.timer.unref();
    return { ok: true, changed: false, scheduled: true, waitMs: wait, description };
  }

  state.lastAttemptAt = now;
  try {
    await client.rest.patch('/applications/@me', { body: { description } });
    state.lastDescription = description;
    state.application = { ...(state.application ?? {}), description };
    state.applicationAt = now;
    return { ok: true, changed: true, scheduled: false, description };
  } catch (err) {
    // Application description edits are heavily rate limited; ignore failures.
    console.warn(`[presence] Could not update application description: ${err.message}`);
    return { ok: false, changed: false, scheduled: false, error: err.message, description };
  }
}

/**
 * Re-apply presence and description.
 * @param {import('discord.js').Client} client
 * @param {{ force?: boolean }} options
 */
async function syncApplication(client, { force = false } = {}) {
  const enabled = anyGuildEnabled();
  const presenceLabel = applyPresence(client, enabled);
  const description = desiredDescription(enabled);
  const descriptionResult = await syncDescription(client, description, { force });
  return { enabled, presenceLabel, descriptionResult };
}

module.exports = {
  globalLabel,
  presenceText,
  presenceBadge,
  describeSync,
  desiredDescription,
  applyPresence,
  readPresence,
  fetchApplication,
  hydrateDescription,
  syncApplication,
};
