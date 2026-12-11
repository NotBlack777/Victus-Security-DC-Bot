'use strict';

/**
 * Offline self-check (no Discord connection required).
 * Run with: npm run check
 */

process.env.SUPER_OWNER_ID = process.env.SUPER_OWNER_ID || '100000000000000001';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
let failures = 0;

async function check(name, fn) {
  try {
    await fn();
    console.log(`PASS  ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`FAIL  ${name}\n      ${err?.stack ?? err}`);
  }
}

const config = require('../utils/config');
const ui = require('../utils/ui');
const presenceUtil = require('../utils/presence');
const actions = require('../utils/actions');
const { SerialQueue } = require('../utils/queue');
const automod = require('../utils/automod');
const { getTier, hasTier } = require('../utils/tiers');
const { runTrap, queueTrapMessage, messageMatchesTrigger } = require('../utils/trap');
const { handleDirectMessage } = require('../utils/dmCommands');
const { handlePrefixMessage } = require('../utils/prefixCommands');
const interactionEvent = require('../events/interactionCreate');
const { ChannelType, Routes } = require('discord.js');
const { registerCommands } = require('../utils/register');

const CONFIG_FILES = [config.CONFIG_PATH, config.BACKUP_PATH];
const REGISTER_STATE = path.join(ROOT, 'registration.check.json');

/** Flatten the readable text from a Components V2 panel for assertions. */
function textOf(panel) {
  const out = [];
  const walk = (components) => {
    for (const raw of components || []) {
      const component = typeof raw?.toJSON === 'function' ? raw.toJSON() : raw;
      if (typeof component?.content === 'string') out.push(component.content);
      if (typeof component?.label === 'string') out.push(component.label);
      if (Array.isArray(component?.components)) walk(component.components);
    }
  };
  walk(panel.components);
  return out.join('\n');
}

function containerOf(panel) {
  const first = panel.components[0];
  return typeof first.toJSON === 'function' ? first.toJSON() : first;
}

function isPng(buffer) {
  return Boolean(buffer) && buffer.length > 8
    && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
}

/** Assert that one message payload is a valid Components V2 payload. */
function assertV2(payload, label) {
  const problems = ui.validatePayload(payload);
  assert.deepStrictEqual(
    problems,
    [],
    `${label} is not a valid Components V2 payload: ${problems.join('; ')}`,
  );
  assert.ok((payload.flags & 32768) === 32768, `${label} is missing the Components V2 flag`);
}

/** Assert that a panel leads with a rendered canvas card and keeps the footer. */
function assertCardPanel(panel, label) {
  const names = (panel.files ?? []).map((file) => String(file.name ?? ''));
  assert.ok(
    names.some((name) => name.startsWith('victus-card-')),
    `${label} must attach a rendered card (${names.join(', ') || 'no files'})`,
  );
  assert.strictEqual(containerOf(panel).type, 17, `${label} must be a Components V2 container`);
  assert.ok(textOf(panel).includes('Victus Security'), `${label} must keep the footer`);
}

// The self-check needs a clean config to exercise defaults and corruption
// handling. Snapshot any real config first and restore it afterwards so running
// `npm run check` never destroys a live configuration.
let PRESERVED = [];

function snapshotConfigFiles() {
  PRESERVED = CONFIG_FILES.map((file) => ({
    file,
    data: fs.existsSync(file) ? fs.readFileSync(file) : null,
  }));
}

function restoreConfigFiles() {
  for (const { file, data } of PRESERVED) {
    try {
      if (data !== null) fs.writeFileSync(file, data);
      else if (fs.existsSync(file)) fs.unlinkSync(file);
    } catch (err) {
      console.error(`Could not restore ${file}: ${err.message}`);
    }
  }
}

function removeConfigFiles() {
  for (const file of [...CONFIG_FILES, REGISTER_STATE]) {
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
}

async function main() {
  snapshotConfigFiles();
  removeConfigFiles();

  const fakeClient = {
    user: {
      id: '999999999999999999',
      username: 'SecurityBot',
      displayAvatarURL: () => null,
      setPresence: () => {},
    },
    uptime: 12345,
    ws: { ping: 42 },
    rest: {
      get: async () => ({ description: '🔴 Status: OFF' }),
      patch: async () => ({}),
    },
    users: {
      cache: new Map(),
      fetch: async (id) => ({ id, username: `user-${id}`, send: async () => {} }),
    },
    guilds: { cache: new Map([['111111111111111111', { id: '111111111111111111', name: 'Test Guild', memberCount: 12 }]]) },
    shard: null,
  };

  /* ---------------------------------------------------------------- */
  /* Module loading                                                    */
  /* ---------------------------------------------------------------- */

  const commands = new Map();
  for (const file of fs.readdirSync(path.join(ROOT, 'commands')).filter((name) => name.endsWith('.js')).sort()) {
    await check(`command module loads: commands/${file}`, () => {
      const command = require(path.join(ROOT, 'commands', file));
      assert.ok(command.data, 'missing data');
      const json = command.data.toJSON();
      assert.ok(json.name, 'missing command name');
      assert.ok(Array.isArray(json.options), 'missing options array');
      assert.strictEqual(typeof command.execute, 'function', 'missing execute');
      assert.strictEqual(typeof command.required, 'function', 'missing required');
      commands.set(json.name, command);
    });
  }

  const expectedCommands = ['help', 'setup', 'whitelist', 'banchannel', 'embed', 'toggle', 'status', 'ping', 'stats', 'resetstats', 'prefix', 'logchannel', 'owner', 'junior', 'permcheck', 'triggermode', 'automod'];
  await check('all expected slash commands exist', () => {
    for (const name of expectedCommands) assert.ok(commands.has(name), `missing /${name}`);
    assert.strictEqual(commands.size, expectedCommands.length, 'unexpected extra command');
  });

  const eventFiles = fs.readdirSync(path.join(ROOT, 'events')).filter((name) => name.endsWith('.js')).sort();
  for (const file of eventFiles) {
    await check(`event module loads: events/${file}`, () => {
      const event = require(path.join(ROOT, 'events', file));
      assert.ok(event.name, 'missing event name');
      assert.strictEqual(typeof event.execute, 'function', 'missing execute');
    });
  }

  /* ---------------------------------------------------------------- */
  /* Config                                                            */
  /* ---------------------------------------------------------------- */

  await check('config starts with safe defaults', () => {
    const result = config.initConfig();
    assert.strictEqual(result.fresh, true, 'expected a fresh config');
    assert.deepStrictEqual(config.getConfig().guilds, {});
    const guildConfig = config.getGuild('111111111111111111');
    assert.strictEqual(guildConfig.enabled, false, 'trap must default to OFF');
    assert.deepStrictEqual(guildConfig.banChannels, []);
    assert.strictEqual(guildConfig.embedMessageId, null);
    assert.strictEqual(guildConfig.triggerMode, 'all');
    assert.strictEqual(guildConfig.prefix, null);
    assert.strictEqual(guildConfig.automod.enabled, false);
    assert.strictEqual(guildConfig.automod.modules.anti_spam.enabled, false);
  });

  await check('corrupt config normalizes to safe defaults', () => {
    const normalized = config.normalizeConfig({
      global: { owners: ['123'], juniors: 'bad' },
      guilds: {
        '111111111111111111': {
          enabled: 'yes',
          whitelistRoles: ['222222222222222222', '222222222222222222', 'bad'],
          embedMessageId: 42,
        },
      },
    });
    const guild = normalized.guilds['111111111111111111'];
    assert.strictEqual(guild.enabled, false);
    assert.deepStrictEqual(guild.whitelistRoles, ['222222222222222222']);
    assert.strictEqual(guild.embedMessageId, null);
    assert.deepStrictEqual(normalized.global.owners, []);
    assert.deepStrictEqual(normalized.global.juniors, []);
  });

  await check('trigger modes normalize and reject unknown values', () => {
    const normalized = config.normalizeConfig({
      guilds: {
        '111111111111111111': { triggerMode: 'links' },
        '222222222222222222': { triggerMode: 'media' },
        '333333333333333333': { triggerMode: 'not-a-mode' },
      },
    });
    assert.strictEqual(normalized.guilds['111111111111111111'].triggerMode, 'links');
    assert.strictEqual(normalized.guilds['222222222222222222'].triggerMode, 'media');
    assert.strictEqual(normalized.guilds['333333333333333333'].triggerMode, 'all');
  });

  await check('AutoMod config persists safe module defaults and validates strikes', () => {
    const normalized = config.normalizeConfig({
      guilds: {
        '111111111111111111': {
          automod: {
            enabled: true,
            modules: { anti_spam: { enabled: true, messages: 999999, action: 'invalid' } },
            allowedDomains: ['Example.com', 'invalid domain'],
            strikeThresholds: [{ count: 3, action: 'timeout', durationMinutes: 30 }],
            strikes: { '222222222222222222': [{ at: Date.now(), module: 'anti_spam' }] },
            stats: { actionedByModule: { anti_spam: 4 } },
            raidResponse: {
              action: 'lockdown',
              expiresAt: Date.now() + 60_000,
              channels: [{ channelId: '333333333333333333', allow: '1', deny: '2', existed: true }],
            },
          },
        },
      },
    }).guilds['111111111111111111'].automod;
    assert.strictEqual(normalized.enabled, true);
    assert.strictEqual(normalized.modules.anti_spam.messages, 100);
    assert.strictEqual(normalized.modules.anti_spam.action, 'delete');
    assert.deepStrictEqual(normalized.allowedDomains, ['example.com']);
    assert.strictEqual(normalized.strikeThresholds[0].durationMinutes, 30);
    assert.strictEqual(normalized.strikes['222222222222222222'].length, 1);
    assert.strictEqual(normalized.stats.actionedByModule.anti_spam, 4);
    assert.strictEqual(normalized.raidResponse.channels[0].deny, '2');
  });

  await check('AutoMod detects bypassed words and only allows configured domains', () => {
    const guildConfig = config.getGuild('111111111111111111');
    const anti = guildConfig.automod;
    const previous = JSON.parse(JSON.stringify(anti));
    try {
      anti.enabled = true;
      anti.modules.bad_words.enabled = true;
      anti.modules.bad_words.words = ['test*'];
      anti.modules.anti_link.enabled = true;
      anti.modules.anti_link.mode = 'allowlist';
      anti.allowedDomains = ['good.example'];
      const base = {
        guildId: '111111111111111111',
        author: { id: '222222222222222222', bot: false },
        mentions: { users: { size: 0 }, everyone: false },
        channelId: '333333333333333333',
      };
      const wordViolations = automod.buildViolations({ ...base, content: 't.e.s.t-ing' }, anti);
      assert.ok(wordViolations.some((entry) => entry.module === 'bad_words'));
      const linkViolations = automod.buildViolations({ ...base, content: 'https://bad.example/path' }, anti);
      assert.ok(linkViolations.some((entry) => entry.module === 'anti_link'));
      const allowed = automod.buildViolations({ ...base, content: 'https://good.example/path' }, anti);
      assert.ok(!allowed.some((entry) => entry.module === 'anti_link'));
    } finally {
      guildConfig.automod = previous;
    }
  });

  await check('AutoMod deletes a flagged message, records the action and writes a V2 log', async () => {
    const guildConfig = config.getGuild('111111111111111111');
    const previous = JSON.parse(JSON.stringify(guildConfig.automod));
    const previousLogChannel = guildConfig.logChannelId;
    const logChannelId = '333333333333333333';
    const logs = [];
    let deleted = 0;
    const targetUser = {
      id: '222222222222222222',
      username: 'flagged-member',
      bot: false,
      send: async () => {},
    };
    const member = {
      id: targetUser.id,
      user: targetUser,
      roles: { cache: new Map(), highest: {} },
    };
    const logChannel = {
      isTextBased: () => true,
      send: async (payload) => { logs.push(payload); },
    };
    const testGuild = {
      id: '111111111111111111',
      ownerId: '888888888888888888',
      name: 'Test Guild',
      client: fakeClient,
      channels: { cache: new Map([[logChannelId, logChannel]]), fetch: async () => logChannel },
      members: {
        me: {
          roles: { highest: { comparePositionTo: () => 1 } },
          permissions: { has: () => true },
        },
      },
    };
    try {
      guildConfig.automod.enabled = true;
      guildConfig.automod.modules.bad_words.enabled = true;
      guildConfig.automod.modules.bad_words.words = ['blockedword'];
      guildConfig.automod.modules.bad_words.action = 'delete';
      guildConfig.logChannelId = logChannelId;
      const message = {
        id: '555555555555555555',
        guild: testGuild,
        guildId: testGuild.id,
        author: targetUser,
        member,
        channelId: logChannelId,
        channel: { permissionsFor: () => ({ has: () => true }) },
        content: 'blockedword',
        mentions: { users: { size: 0 }, roles: { size: 0 }, everyone: false },
        deletable: true,
        delete: async () => { deleted += 1; },
      };
      await automod.handleMessage(message);
      assert.strictEqual(deleted, 1);
      assert.strictEqual(guildConfig.automod.stats.actionedByModule.bad_words, 1);
      assert.strictEqual(logs.length, 1);
      assertV2(logs[0], 'AutoMod action log');
    } finally {
      guildConfig.automod = previous;
      guildConfig.logChannelId = previousLogChannel;
      await config.save();
    }
  });

  await check('trigger modes pick the right messages', () => {
    const image = { id: '1', name: 'photo.PNG', contentType: 'image/png', url: 'https://example.test/photo.png' };
    const pdf = { id: '2', name: 'file.pdf', contentType: 'application/pdf', url: 'https://example.test/file.pdf' };
    const linkMessage = { content: 'join https://scam.example now', attachments: new Map(), embeds: [] };
    const inviteMessage = { content: 'discord.gg/abcd', attachments: new Map(), embeds: [] };
    const imageMessage = { content: '', attachments: new Map([[image.id, image]]), embeds: [] };
    const fileMessage = { content: '', attachments: new Map([[pdf.id, pdf]]), embeds: [] };
    const plainMessage = { content: 'hello there', attachments: new Map(), embeds: [] };

    assert.strictEqual(messageMatchesTrigger('all', plainMessage), true);
    assert.strictEqual(messageMatchesTrigger('links', linkMessage), true);
    assert.strictEqual(messageMatchesTrigger('links', inviteMessage), true);
    assert.strictEqual(messageMatchesTrigger('links', plainMessage), false);
    assert.strictEqual(messageMatchesTrigger('links', imageMessage), false);
    assert.strictEqual(messageMatchesTrigger('media', imageMessage), true);
    assert.strictEqual(messageMatchesTrigger('media', fileMessage), false);
    assert.strictEqual(messageMatchesTrigger('media', linkMessage), false);
    assert.strictEqual(messageMatchesTrigger('links_media', linkMessage), true);
    assert.strictEqual(messageMatchesTrigger('links_media', imageMessage), true);
    assert.strictEqual(messageMatchesTrigger('links_media', plainMessage), false);
  });

  await check('atomic save writes config.json and backup', async () => {
    const guildConfig = config.getGuild('111111111111111111');
    guildConfig.banChannels = [];
    await config.save();
    assert.ok(fs.existsSync(config.CONFIG_PATH), 'config.json missing after save');
    await config.save();
    assert.ok(fs.existsSync(config.BACKUP_PATH), 'backup missing after second save');
    const parsed = JSON.parse(fs.readFileSync(config.CONFIG_PATH, 'utf8'));
    assert.ok(parsed.guilds['111111111111111111']);
  });

  /* ---------------------------------------------------------------- */
  /* Command registration                                              */
  /* ---------------------------------------------------------------- */

  const REGISTER_GUILD = '111111111111111111';
  const OTHER_GUILD = '222222222222222222';
  const APPLICATION_ID = '999999999999999999';
  const guildRoute = Routes.applicationGuildCommands(APPLICATION_ID, REGISTER_GUILD);
  const otherGuildRoute = Routes.applicationGuildCommands(APPLICATION_ID, OTHER_GUILD);
  const globalRoute = Routes.applicationCommands(APPLICATION_ID);
  const registerEnv = { GUILD_ID: REGISTER_GUILD };

  function registerClient(rest, extraCommands = []) {
    const map = new Map(commands);
    for (const command of extraCommands) map.set(command.data.name, command);
    return {
      user: { id: APPLICATION_ID },
      commands: map,
      rest,
      guilds: {
        cache: new Map([
          [REGISTER_GUILD, { id: REGISTER_GUILD }],
          [OTHER_GUILD, { id: OTHER_GUILD }],
        ]),
      },
    };
  }

  function recordingRest() {
    const calls = [];
    return {
      calls,
      async get(route) {
        calls.push({ method: 'GET', route });
        return [];
      },
      async put(route, payload) {
        calls.push({ method: 'PUT', route, body: payload?.body });
        return [];
      },
    };
  }

  await check('command registration sends one bulk PUT and clears scopes in parallel', async () => {
    if (fs.existsSync(REGISTER_STATE)) fs.unlinkSync(REGISTER_STATE);

    const calls = [];
    let inFlight = 0;
    let peak = 0;
    let getCount = 0;
    let release = () => {};
    const gate = new Promise((resolve) => { release = resolve; });
    const rest = {
      async get(route) {
        calls.push({ method: 'GET', route });
        getCount += 1;
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        if (getCount >= 2) release();
        await gate;
        inFlight -= 1;
        return [];
      },
      async put(route, payload) {
        calls.push({ method: 'PUT', route, body: payload?.body });
        return [];
      },
    };

    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('duplicate scopes are cleared one by one, not in parallel')), 2000);
    });
    const summary = await Promise.race([
      registerCommands(registerClient(rest), { statePath: REGISTER_STATE, env: registerEnv, force: true }),
      timeout,
    ]);
    clearTimeout(timer);

    const puts = calls.filter((call) => call.method === 'PUT');
    assert.strictEqual(puts.length, 1, 'the command set must be sent in one bulk PUT');
    assert.strictEqual(puts[0].route, guildRoute);
    assert.strictEqual(puts[0].body.length, commands.size);
    assert.strictEqual(peak, 2, 'both duplicate scopes must be read at the same time');
    const gets = calls.filter((call) => call.method === 'GET').map((call) => call.route).sort();
    assert.deepStrictEqual(gets, [globalRoute, otherGuildRoute].sort());
    assert.strictEqual(summary.skipped, false);
    assert.strictEqual(summary.requests, 3);
    assert.ok(summary.elapsedMs >= 0 && summary.sinceBootMs >= summary.elapsedMs - 1000);
    assert.ok(fs.existsSync(REGISTER_STATE), 'the registration state file must be saved');
  });

  await check('an unchanged boot sends no Discord request', async () => {
    const rest = recordingRest();
    const summary = await registerCommands(registerClient(rest), { statePath: REGISTER_STATE, env: registerEnv, force: false });
    assert.deepStrictEqual(rest.calls, []);
    assert.strictEqual(summary.skipped, true);
    assert.strictEqual(summary.requests, 0);
  });

  await check('FORCE_REGISTER ignores the saved state', async () => {
    const rest = recordingRest();
    const summary = await registerCommands(registerClient(rest), {
      statePath: REGISTER_STATE,
      env: { ...registerEnv, FORCE_REGISTER: 'true' },
    });
    assert.strictEqual(summary.skipped, false);
    const puts = rest.calls.filter((call) => call.method === 'PUT');
    assert.strictEqual(puts.length, 1);
    assert.strictEqual(puts[0].route, guildRoute);
    assert.strictEqual(rest.calls.filter((call) => call.method === 'GET').length, 2);
    assert.strictEqual(summary.requests, 3);
  });

  await check('a changed command set registers again and skips clean scopes', async () => {
    const probe = {
      data: {
        name: 'zz-probe',
        toJSON: () => ({ name: 'zz-probe', description: 'probe', type: 1, options: [] }),
      },
    };
    const rest = recordingRest();
    const summary = await registerCommands(registerClient(rest, [probe]), {
      statePath: REGISTER_STATE,
      env: { ...registerEnv, FORCE_REGISTER: '' },
    });
    assert.strictEqual(summary.skipped, false);
    const puts = rest.calls.filter((call) => call.method === 'PUT');
    assert.strictEqual(puts.length, 1);
    assert.ok(puts[0].body.some((command) => command.name === 'zz-probe'));
    assert.strictEqual(rest.calls.filter((call) => call.method === 'GET').length, 0, 'scopes already recorded as clean must not be read again');
  });

  await check('global registration clears every guild copy', async () => {
    if (fs.existsSync(REGISTER_STATE)) fs.unlinkSync(REGISTER_STATE);
    const rest = recordingRest();
    const summary = await registerCommands(registerClient(rest), { statePath: REGISTER_STATE, env: {}, force: true });
    assert.strictEqual(summary.scope, 'global');
    assert.strictEqual(rest.calls.filter((call) => call.method === 'PUT')[0].route, globalRoute);
    const gets = rest.calls.filter((call) => call.method === 'GET').map((call) => call.route).sort();
    assert.deepStrictEqual(gets, [guildRoute, otherGuildRoute].sort());
    assert.strictEqual(summary.requests, 3);
    if (fs.existsSync(REGISTER_STATE)) fs.unlinkSync(REGISTER_STATE);
  });

  /* ---------------------------------------------------------------- */
  /* Actions                                                           */
  /* ---------------------------------------------------------------- */

  const roleId = '222222222222222222';
  const channelId = '333333333333333333';
  const role = { id: roleId, name: 'Member', managed: false };
  const roleCache = new Map([[roleId, role]]);
  const channel = {
    id: channelId,
    name: 'trap',
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    messages: { fetch: async () => null },
    send: async () => ({ id: '444444444444444444' }),
    delete: async () => {},
  };
  const channelCache = new Map([[channelId, channel]]);

  const me = {
    id: '999999999999999999',
    permissions: { has: () => true },
    roles: { highest: { name: 'Bot', position: 10 } },
  };

  const guild = {
    id: '111111111111111111',
    name: 'Test Guild',
    ownerId: '888888888888888888',
    memberCount: 12,
    roles: { cache: roleCache, fetch: async (id) => roleCache.get(id) ?? null },
    channels: { cache: channelCache, fetch: async (id) => channelCache.get(id) ?? null },
    members: { me, fetchMe: async () => me, fetch: async () => new Map() },
  };

  fakeClient.commands = commands;
  fakeClient.guilds.cache.set(guild.id, guild);

  /* ---------------------------------------------------------------- */
  /* Fake interaction harness                                          */
  /* ---------------------------------------------------------------- */

  function makeInteraction({ commandName = 'status', subcommand = null, options = {}, user = null } = {}) {
    const sent = [];
    const interaction = {
      commandName,
      user: user ?? { id: process.env.SUPER_OWNER_ID, username: 'owner', send: async () => {} },
      guild,
      guildId: guild.id,
      customId: '',
      createdTimestamp: Date.now(),
      deferred: false,
      replied: false,
      inGuild: () => true,
      isChatInputCommand: () => true,
      isButton: () => false,
      isStringSelectMenu: () => false,
      values: [],
      isRepliable: () => true,
      options: {
        getSubcommand: () => subcommand,
        getString: (name) => options[name] ?? null,
        getChannel: (name) => options[name] ?? null,
        getRole: (name) => options[name] ?? null,
        getUser: (name) => options[name] ?? null,
        getBoolean: (name) => (typeof options[name] === 'boolean' ? options[name] : null),
      },
      reply: async (payload) => { sent.push(payload); interaction.replied = true; return payload; },
      deferReply: async () => { interaction.deferred = true; },
      deferUpdate: async () => { interaction.deferred = true; },
      editReply: async (payload) => { sent.push(payload); interaction.replied = true; return payload; },
      followUp: async (payload) => { sent.push(payload); return payload; },
      fetchReply: async () => null,
      update: async () => {},
    };
    return { interaction, sent };
  }

  async function runCommand(name, config = {}) {
    const command = commands.get(name);
    assert.ok(command, `missing /${name}`);
    const { interaction, sent } = makeInteraction({ commandName: name, ...config });
    await command.execute(interaction, { client: fakeClient, tier: 'super' });
    assert.ok(sent.length > 0, `/${name} returned no reply`);
    for (const payload of sent) assertV2(payload, `/${name}`);
    return sent;
  }

  await check('whitelist add rejects duplicates and missing roles', async () => {
    const added = await actions.whitelistAdd(guild, roleId);
    assert.strictEqual(added.ok, true, added.message);
    const duplicate = await actions.whitelistAdd(guild, roleId);
    assert.strictEqual(duplicate.ok, false);
    const missing = await actions.whitelistAdd(guild, '555555555555555555');
    assert.strictEqual(missing.ok, false);
  });

  await check('whitelist view lists roles', async () => {
    const view = await actions.whitelistView(guild);
    assert.deepStrictEqual(view.roles, [roleId]);
  });

  await check('removing the last whitelist role requires confirmation', async () => {
    const result = await actions.whitelistRemove(guild, roleId);
    assert.strictEqual(result.needsConfirm, true);
    const forced = await actions.whitelistRemove(guild, roleId, { force: true });
    assert.strictEqual(forced.ok, true);
    const view = await actions.whitelistView(guild);
    assert.deepStrictEqual(view.roles, []);
  });

  await check('ban channel add/view/remove with confirm on last', async () => {
    const added = await actions.banChannelSet(guild, channelId);
    assert.strictEqual(added.ok, true, added.message);
    const duplicate = await actions.banChannelSet(guild, channelId);
    assert.strictEqual(duplicate.ok, false);
    const view = await actions.banChannelView(guild);
    assert.deepStrictEqual(view.channels, [channelId]);
    const removed = await actions.banChannelRemove(guild, channelId);
    assert.strictEqual(removed.needsConfirm, true);
    const forced = await actions.banChannelRemove(guild, channelId, { force: true });
    assert.strictEqual(forced.ok, true);
  });

  await check('log channel set/view/remove', async () => {
    assert.strictEqual((await actions.logChannelSet(guild, channelId)).ok, true);
    assert.strictEqual((await actions.logChannelView(guild)).channelId, channelId);
    assert.strictEqual((await actions.logChannelRemove(guild)).ok, true);
  });

  await check('junior and owner management guards', async () => {
    const client = { users: { cache: new Map(), fetch: async (id) => ({ id, username: `user-${id}` }) } };
    const added = await actions.addPerson(client, 'junior', '777777777777777777');
    assert.strictEqual(added.ok, true, added.message);
    assert.strictEqual((await actions.addPerson(client, 'junior', '777777777777777777')).ok, false);
    assert.strictEqual((await actions.removePerson('junior', '777777777777777777')).ok, true);
    assert.strictEqual((await actions.addPerson(client, 'owner', '777777777777777777')).ok, true);
    assert.strictEqual((await actions.addPerson(client, 'owner', process.env.SUPER_OWNER_ID)).ok, false);
    assert.strictEqual((await actions.removePerson('owner', '777777777777777777')).ok, true);
    const listed = await actions.listPeople(client, 'owner');
    assert.deepStrictEqual(listed.people, []);
  });

  /* ---------------------------------------------------------------- */
  /* Stats + trap                                                      */
  /* ---------------------------------------------------------------- */

  await check('counters track today, week and recent catches', () => {
    config.recordCatch(guild.id, { userId: '1', username: 'one', channelId, channelName: 'trap' });
    config.recordCatch(guild.id, { userId: '2', username: 'two', channelId, channelName: 'trap' });
    assert.strictEqual(config.getGuild(guild.id).stats.totalCaught, 2);
    assert.strictEqual(config.caughtToday(guild.id), 2);
    assert.strictEqual(config.caughtThisWeek(guild.id), 2);
    assert.strictEqual(config.getGuild(guild.id).stats.recent.length, 2);
    assert.strictEqual(config.getGuild(guild.id).stats.recent[0].userId, '2');
  });

  await check('stats report reflects counters', async () => {
    const report = await actions.buildStatsReport(guild);
    assert.strictEqual(report.total, 2);
    assert.strictEqual(report.recent.length, 2);
    const panel = ui.statsPanel(report);
    assertCardPanel(panel, 'stats panel');
  });

  await check('trap soft bans, DMs, unbans and logs', async () => {
    const guildConfig = config.getGuild(guild.id);
    guildConfig.enabled = true;
    guildConfig.banChannels = [channelId];
    guildConfig.logChannelId = null;
    guildConfig.embedChannelId = null;
    config.touch(guildConfig);

    const banCalls = [];
    const unbanCalls = [];
    const botRole = { name: 'Bot', position: 10, comparePositionTo: (other) => 10 - other.position };
    const memberRole = { name: 'Member', position: 1, comparePositionTo: (other) => 1 - other.position };
    const target = {
      id: '666666666666666666',
      bannable: true,
      joinedTimestamp: Date.now(),
      user: { bot: false, username: 'spammer' },
                roles: { highest: memberRole, cache: new Map([[roleId, role]]) },
    };

    const trapGuild = {
      id: guild.id,
      name: guild.name,
      ownerId: guild.ownerId,
      members: {
        me: { id: '999999999999999999', roles: { highest: botRole } },
        fetchMe: async () => ({ id: '999999999999999999', roles: { highest: botRole } }),
        fetch: async () => target,
        ban: async (id, options) => { banCalls.push({ id, options }); },
        unban: async (id) => { unbanCalls.push(id); },
      },
      channels: { cache: new Map(), fetch: async () => null },
      roles: { cache: new Map(), fetch: async () => null },
    };

    let dmSent = false;
    const message = {
      id: 'aaaaaaaaaaaaaaaaaa',
      guild: trapGuild,
      channel: { id: channelId, name: 'trap' },
      author: {
        id: target.id,
        bot: false,
        username: 'spammer',
        createdTimestamp: Date.now() - 86400000,
        send: async () => { dmSent = true; },
      },
      content: 'free crypto https://scam.example',
      attachments: new Map(),
      createdTimestamp: Date.now(),
    };

    const result = await runTrap(fakeClient, message);
    assert.strictEqual(result.banned, true, 'expected a ban');
    assert.strictEqual(result.unbanned, true, 'expected an unban');
    assert.strictEqual(result.dmDelivered, true, 'expected a DM');
    assert.strictEqual(dmSent, true);
    assert.strictEqual(banCalls.length, 1);
    assert.strictEqual(banCalls[0].options.deleteMessageSeconds, 604800);
    assert.deepStrictEqual(unbanCalls, [target.id]);
    assert.strictEqual(config.getGuild(guild.id).stats.totalCaught, 3);
  });

  await check('trap skips the server owner', async () => {
    const trapGuild = {
      id: guild.id,
      name: guild.name,
      ownerId: '888888888888888888',
      members: {
        me: { id: '999999999999999999', roles: { highest: { name: 'Bot', position: 10 } } },
        fetchMe: async () => ({ id: '999999999999999999', roles: { highest: { name: 'Bot', position: 10 } } }),
        fetch: async () => ({ id: '888888888888888888', bannable: true, roles: { highest: { name: 'Owner', position: 50 }, cache: new Map() } }),
        ban: async () => { throw new Error('must not ban the owner'); },
        unban: async () => {},
      },
      channels: { cache: new Map(), fetch: async () => null },
    };

    const message = {
      id: 'bbbbbbbbbbbbbbbbbb',
      guild: trapGuild,
      channel: { id: channelId, name: 'trap' },
      author: { id: '888888888888888888', bot: false, username: 'owner', createdTimestamp: Date.now(), send: async () => {} },
      content: 'hello',
      attachments: new Map(),
      createdTimestamp: Date.now(),
    };

    const result = await runTrap(fakeClient, message);
    assert.ok(result.skipped, 'owner catch must be skipped');
  });

  await check('trap ignores whitelisted roles', async () => {
    const guildConfig = config.getGuild(guild.id);
    guildConfig.enabled = true;
    guildConfig.banChannels = [channelId];
    guildConfig.whitelistRoles = [roleId];
    config.touch(guildConfig);

    const trapGuild = {
      id: guild.id,
      name: guild.name,
      ownerId: guild.ownerId,
      members: {
        me: { id: '999999999999999999', roles: { highest: { name: 'Bot', position: 10 } } },
        fetchMe: async () => ({ id: '999999999999999999', roles: { highest: { name: 'Bot', position: 10 } } }),
        fetch: async () => ({
          id: '666666666666666666',
          bannable: true,
          user: { bot: false, username: 'staff' },
          roles: { highest: { name: 'Member', position: 1 }, cache: new Map([[roleId, { id: roleId }]]) },
        }),
        ban: async () => { throw new Error('must not ban a whitelisted member'); },
        unban: async () => {},
      },
      channels: { cache: new Map(), fetch: async () => null },
    };

    const message = {
      id: 'dddddddddddddddddd',
      guild: trapGuild,
      channel: { id: channelId, name: 'trap' },
      author: { id: '666666666666666666', bot: false, username: 'staff', createdTimestamp: Date.now(), send: async () => {} },
      content: 'staff test',
      attachments: new Map(),
      createdTimestamp: Date.now(),
    };

    const result = await runTrap(fakeClient, message);
    assert.strictEqual(result, null, 'whitelisted role must be exempt');

    guildConfig.whitelistRoles = [];
    config.touch(guildConfig);
  });

  await check('a plain message is ignored when the mode is links only', async () => {
    const guildConfig = config.getGuild(guild.id);
    guildConfig.enabled = true;
    guildConfig.banChannels = [channelId];
    guildConfig.triggerMode = 'links';
    config.touch(guildConfig);

    const plain = {
      id: 'ffffffffffffffffff',
      guild: { id: guild.id },
      channelId,
      channel: { id: channelId, name: 'trap' },
      author: { id: '123456789012345678', bot: false },
      content: 'hello',
      attachments: new Map(),
      embeds: [],
    };
    assert.strictEqual(await queueTrapMessage(fakeClient, plain), null, 'a plain message must not reach the trap');

    guildConfig.triggerMode = 'all';
    config.touch(guildConfig);
  });

  await check('trap does nothing while disabled', async () => {
    const guildConfig = config.getGuild(guild.id);
    guildConfig.enabled = false;
    const message = {
      id: 'cccccccccccccccccc',
      guild: { id: guild.id, members: { fetch: async () => { throw new Error('must not fetch'); } } },
      channel: { id: channelId, name: 'trap' },
      author: { id: '1234', bot: false, username: 'x', send: async () => {} },
      content: 'hi',
      attachments: new Map(),
      createdTimestamp: Date.now(),
    };
    const result = await runTrap(fakeClient, message);
    assert.strictEqual(result, null);
  });

  await check('counter reset sets every counter back to zero', async () => {
    assert.ok(config.getGuild(guild.id).stats.totalCaught > 0, 'test needs catches first');
    const reset = await actions.resetStats(fakeClient, guild);
    assert.strictEqual(reset.ok, true, reset.message);
    const stats = config.getGuild(guild.id).stats;
    assert.strictEqual(stats.totalCaught, 0);
    assert.deepStrictEqual(stats.daily, {});
    assert.deepStrictEqual(stats.recent, []);
    assert.strictEqual(config.caughtToday(guild.id), 0);
    assert.strictEqual(config.caughtThisWeek(guild.id), 0);
    const report = await actions.buildStatsReport(guild);
    assert.strictEqual(report.total, 0);
  });

  await check('prefix set, view and remove validate the input', async () => {
    assert.strictEqual((await actions.prefixSet(guild, 'vg!')).ok, true);
    assert.strictEqual(config.getGuild(guild.id).prefix, 'vg!');
    assert.strictEqual((await actions.prefixView(guild)).prefix, 'vg!');
    assert.strictEqual((await actions.prefixSet(guild, 'has space')).ok, false);
    assert.strictEqual((await actions.prefixSet(guild, '/')).ok, false);
    assert.strictEqual((await actions.prefixSet(guild, 'waytoolongprefix')).ok, false);
    assert.strictEqual((await actions.prefixRemove(guild)).ok, true);
    assert.strictEqual(config.getGuild(guild.id).prefix, null);
    assert.strictEqual((await actions.prefixRemove(guild)).ok, false);
  });

  await check('a stored prefix cannot start with a slash', () => {
    const normalized = config.normalizeConfig({
      guilds: {
        '111111111111111111': { prefix: '/slash' },
        '222222222222222222': { prefix: 'vg!' },
      },
    });
    assert.strictEqual(normalized.guilds['111111111111111111'].prefix, null);
    assert.strictEqual(normalized.guilds['222222222222222222'].prefix, 'vg!');
  });

  await check('the logger redacts bot tokens', () => {
    const log = require('../utils/log');
    const previous = process.env.DISCORD_TOKEN;
    process.env.DISCORD_TOKEN = 'aaaaaaaaaaaaaaaaaaaaaaaa.bbbbbb.cccccccccccccccccccccccccc';
    const text = log.redact(`login failed for ${process.env.DISCORD_TOKEN}`);
    if (previous === undefined) delete process.env.DISCORD_TOKEN;
    else process.env.DISCORD_TOKEN = previous;
    assert.ok(!text.includes('aaaaaaaaaaaaaaaaaaaaaaaa.bbbbbb'), 'token leaked into the log line');
    assert.ok(text.includes('[redacted token]'), 'expected a redaction marker');
    assert.ok(log.createLogger('check'), 'createLogger must return a logger');
  });

  await check('a prefix command answers in DMs and never in the channel', async () => {
    await actions.prefixSet(guild, 'vg!');

    const dms = [];
    const channelPosts = [];
    const prefixChannel = {
      id: channelId,
      type: ChannelType.GuildText,
      sendTyping: async () => {},
      send: async (payload) => { channelPosts.push(payload); return { id: '121212121212121212' }; },
      messages: { fetch: async () => null },
    };
    const makeMessage = (content, authorId = process.env.SUPER_OWNER_ID) => ({
      id: 'eeeeeeeeeeeeeeeeee',
      guild,
      channel: prefixChannel,
      member: { id: authorId },
      author: {
        id: authorId,
        bot: false,
        send: async (payload) => {
          dms.push(payload);
          return { id: '131313131313131313', edit: async () => ({}), delete: async () => {}, awaitMessageComponent: async () => null };
        },
      },
      content,
      mentions: { channels: { first: () => null }, roles: { first: () => null }, users: { first: () => null } },
      reply: async (payload) => {
        channelPosts.push(payload);
        return { id: '141414141414141414', edit: async () => ({}), delete: async () => {}, awaitMessageComponent: async () => null };
      },
    });

    assert.strictEqual(await handlePrefixMessage(fakeClient, makeMessage('vg!stats')), true);
    assert.ok(dms.length > 0, 'the prefix command must answer in DMs');
    for (const payload of dms) assertV2(payload, 'prefix DM reply');
    assert.strictEqual(channelPosts.length, 0, 'a prefix command must never post in the channel');

    // A member without a tier only gets a private warning, never a channel reply.
    const beforeStranger = dms.length;
    assert.strictEqual(await handlePrefixMessage(fakeClient, makeMessage('vg!stats', '123456789012345678')), true);
    assert.ok(dms.length > beforeStranger, 'the permission warning must be sent by DM');
    assert.strictEqual(channelPosts.length, 0, 'a permission warning must never reach the channel');

    // An unknown command is private too.
    assert.strictEqual(await handlePrefixMessage(fakeClient, makeMessage('vg!nope')), true);
    assert.strictEqual(channelPosts.length, 0, 'an unknown prefix command must never reach the channel');

    const before = dms.length;
    assert.strictEqual(await handlePrefixMessage(fakeClient, makeMessage('plain text')), false);
    assert.strictEqual(dms.length, before, 'a message without the prefix must be ignored');

    await actions.prefixRemove(guild);
    const beforeAutoMod = dms.length;
    assert.strictEqual(await handlePrefixMessage(fakeClient, makeMessage('vg!automod status')), true);
    assert.ok(dms.length > beforeAutoMod, 'vg!automod must work without enabling all prefix commands');
    assertV2(dms[dms.length - 1], 'vg!automod status');
    assert.strictEqual(await handlePrefixMessage(fakeClient, makeMessage('vg!stats')), false);
  });

  await check('sticky helpers are exported for reposts', () => {
    const sticky = require('../utils/sticky');
    assert.strictEqual(typeof sticky.scheduleSticky, 'function');
    assert.strictEqual(typeof sticky.consumeExpectedDelete, 'function');
    assert.strictEqual(sticky.consumeExpectedDelete('000000000000000000'), false);
  });

  await check('sticky reposts on every message, even in a trap channel', async () => {
    const messageCreate = require('../events/messageCreate');
    const OLD_ID = '555555555555555555';
    const guildConfig = config.getGuild(guild.id);
    guildConfig.enabled = true;
    guildConfig.banChannels = [channelId];
    guildConfig.triggerMode = 'links';
    guildConfig.embedChannelId = channelId;
    guildConfig.embedMessageId = OLD_ID;
    config.touch(guildConfig);

    let deleted = 0;
    const sent = [];
    const embedChannel = {
      id: channelId,
      type: ChannelType.GuildText,
      guildId: guild.id,
      isTextBased: () => true,
      messages: {
        fetch: async (id) => ({ id, delete: async () => { deleted += 1; } }),
      },
      send: async () => {
        const post = { id: `70000000000000000${sent.length + 1}` };
        sent.push(post.id);
        return post;
      },
    };

    const stickyGuild = {
      id: guild.id,
      name: guild.name,
      ownerId: guild.ownerId,
      channels: { cache: new Map([[channelId, embedChannel]]), fetch: async () => embedChannel },
      members: { me: { id: '999999999999999999', roles: { highest: { name: 'Bot', position: 10 } } }, fetch: async () => null },
    };

    // A plain message in a trap channel with links-only mode: no ban, but the
    // embed must still move to the bottom straight away.
    const plainMessage = {
      id: '880000000000000001',
      guild: stickyGuild,
      guildId: guild.id,
      channel: embedChannel,
      channelId,
      author: { id: '880000000000000002', bot: false, username: 'member', send: async () => {} },
      member: null,
      content: 'hello there',
      attachments: new Map(),
      embeds: [],
      createdTimestamp: Date.now(),
      inGuild: () => true,
    };

    await messageCreate.execute(fakeClient, plainMessage);
    assert.strictEqual(deleted, 1, 'the old embed must be deleted on the first message');
    assert.strictEqual(sent.length, 1, 'a fresh embed must be posted on the first message');
    assert.strictEqual(config.getGuild(guild.id).embedMessageId, sent[0]);

    // A burst: three messages at once must not produce one repost each.
    const deletesBefore = deleted;
    const postsBefore = sent.length;
    await Promise.all([0, 1, 2].map((index) => messageCreate.execute(fakeClient, {
      ...plainMessage,
      id: `88000000000000001${index}`,
    })));
    // Three messages must not give three reposts; superseded ones are skipped.
    const burstDeletes = deleted - deletesBefore;
    const burstPosts = sent.length - postsBefore;
    assert.ok(burstDeletes >= 1 && burstDeletes <= 2, `a burst must coalesce (${burstDeletes} deletes)`);
    assert.strictEqual(burstPosts, burstDeletes, 'every repost deletes once and posts once');
    assert.strictEqual(config.getGuild(guild.id).embedMessageId, sent[sent.length - 1]);

    // A purge (bulk delete) must bring the embed back.
    const bulkDelete = require('../events/messageBulkDelete');
    const purgedId = config.getGuild(guild.id).embedMessageId;
    const deletesBeforePurge = deleted;
    const postsBeforePurge = sent.length;
    const stickyClient = {
      guilds: { cache: new Map([[guild.id, stickyGuild]]), fetch: async () => stickyGuild },
    };
    await bulkDelete.execute(stickyClient, new Map([[purgedId, { id: purgedId, guildId: guild.id }]]), embedChannel);
    assert.strictEqual(deleted - deletesBeforePurge, 0, 'the purged embed must not be deleted twice');
    assert.strictEqual(sent.length - postsBeforePurge, 1, 'a purge must post a fresh embed');
    assert.strictEqual(config.getGuild(guild.id).embedMessageId, sent[sent.length - 1]);

    guildConfig.enabled = false;
    guildConfig.triggerMode = 'all';
    guildConfig.embedChannelId = null;
    guildConfig.embedMessageId = null;
    config.touch(guildConfig);
  });

  /* ---------------------------------------------------------------- */
  /* Slash commands                                                    */
  /* ---------------------------------------------------------------- */

  await check('whitelist, banchannel, logchannel commands reply', async () => {
    await runCommand('whitelist', { subcommand: 'add', options: { role } });
    await runCommand('whitelist', { subcommand: 'view' });
    // Removing the last role opens the confirm prompt (no button is pressed here).
    await runCommand('whitelist', { subcommand: 'remove', options: { role } });
    await actions.whitelistRemove(guild, roleId, { force: true });

    const guildConfig = config.getGuild(guild.id);
    guildConfig.banChannels = [];
    await runCommand('banchannel', { subcommand: 'set', options: { channel } });
    await runCommand('banchannel', { subcommand: 'view' });

    await runCommand('triggermode', { subcommand: 'view' });
    await runCommand('triggermode', { subcommand: 'set', options: { mode: 'links' } });
    assert.strictEqual(config.getGuild(guild.id).triggerMode, 'links');
    await runCommand('triggermode', { subcommand: 'set', options: { mode: 'all' } });
    assert.strictEqual(config.getGuild(guild.id).triggerMode, 'all');

    await runCommand('logchannel', { subcommand: 'set', options: { channel } });
    await runCommand('logchannel', { subcommand: 'view' });
    await runCommand('logchannel', { subcommand: 'remove' });
    assert.strictEqual(config.getGuild(guild.id).logChannelId, null);

    await runCommand('embed', { subcommand: 'send', options: { channel } });
    await runCommand('embed', { subcommand: 'view' });
    await runCommand('embed', { subcommand: 'remove' });
    await actions.embedRemove(guild);
    assert.strictEqual(config.getGuild(guild.id).embedMessageId, null);
  });

  await check('/setup configures the server in one command and shows a final check', async () => {
    const guildConfig = config.getGuild(guild.id);
    guildConfig.banChannels = [];
    guildConfig.whitelistRoles = [];
    guildConfig.logChannelId = null;
    guildConfig.embedChannelId = null;
    guildConfig.embedMessageId = null;
    guildConfig.enabled = false;
    config.touch(guildConfig);

    const sent = await runCommand('setup', {
      options: { trap_channel: channel, staff_role: role, log_channel: channel, arm: true },
    });

    const after = config.getGuild(guild.id);
    assert.deepStrictEqual(after.banChannels, [channelId], 'setup must add the trap channel');
    assert.deepStrictEqual(after.whitelistRoles, [roleId], 'setup must whitelist the staff role');
    assert.strictEqual(after.logChannelId, channelId, 'setup must set the log channel');
    assert.ok(after.embedMessageId, 'setup must post the sticky panel');
    assert.strictEqual(after.enabled, true, 'setup must arm the trap by default');

    const text = textOf(sent[sent.length - 1]);
    assert.ok(text.includes('SETUP'), 'the setup panel must have a title');
    assert.ok(text.includes('Final check'), 'the setup panel must show the final check');
    assert.ok(text.includes('Done'), 'a finished step must say Done');

    // The optional steps can be left out, and the last step can be skipped.
    config.getGuild(guild.id).enabled = false;
    const second = await runCommand('setup', { options: { trap_channel: channel, arm: false } });
    assert.strictEqual(config.getGuild(guild.id).enabled, false, 'arm:false must leave the trap OFF');
    const secondText = textOf(second[second.length - 1]);
    assert.ok(secondText.includes('Skipped'), 'a skipped step must say Skipped');
  });

  await check('help lists every command and the group menu switches views', async () => {
    const overview = await runCommand('help');
    const overviewText = textOf(overview[overview.length - 1]);
    assert.ok(overviewText.includes('COMMAND GUIDE'), 'the help panel needs a title');
    assert.ok(overviewText.includes('/setup'), 'the help panel must list /setup');
    assert.ok(overviewText.includes('/triggermode'), 'the help panel must list every command');
    assert.ok(overviewText.includes('Start here'), 'the help panel must group the commands');

    const detail = await runCommand('help', { options: { command: 'setup' } });
    const detailText = textOf(detail[detail.length - 1]);
    assert.ok(detailText.includes('/setup'), 'the command panel must name the command');
    assert.ok(detailText.includes('Usage'), 'the command panel must show the usage');
    assert.ok(detailText.includes('<trap_channel>'), 'the usage must come from the real options');

    // Picking a group from the menu updates the same message.
    const select = makeInteraction({ commandName: 'help' });
    select.interaction.isChatInputCommand = () => false;
    select.interaction.isStringSelectMenu = () => true;
    select.interaction.customId = 'help:group';
    select.interaction.values = ['trap'];
    await interactionEvent.execute(fakeClient, select.interaction);
    assert.ok(select.sent.length > 0, 'the group menu did not reply');
    assert.ok(textOf(select.sent[select.sent.length - 1]).includes('Trap control'));

    // The home button returns to the overview.
    const home = makeInteraction({ commandName: 'help' });
    home.interaction.isChatInputCommand = () => false;
    home.interaction.isButton = () => true;
    home.interaction.customId = 'help:home';
    await interactionEvent.execute(fakeClient, home.interaction);
    assert.ok(home.sent.length > 0, 'the home button did not reply');
    assert.ok(textOf(home.sent[home.sent.length - 1]).includes('COMMAND GUIDE'));
  });

  await check('toggle, status, stats, ping and people commands reply', async () => {
    await runCommand('toggle', { options: { state: 'on' } });
    assert.strictEqual(config.getGuild(guild.id).enabled, true);
    await runCommand('toggle', { options: { state: 'off' } });
    assert.strictEqual(config.getGuild(guild.id).enabled, false);

    await runCommand('status');
    await runCommand('stats');
    await runCommand('prefix', { subcommand: 'view' });
    await runCommand('resetstats');
    await runCommand('ping');
    await runCommand('owner', { subcommand: 'list' });
    await runCommand('junior', { subcommand: 'list' });
    await runCommand('permcheck');
  });

  await check('Super Owner DM commands reply and strangers are ignored', async () => {
    const sent = [];
    const channel = { type: ChannelType.DM, awaitMessages: async () => new Map() };
    const dm = (content, authorId = process.env.SUPER_OWNER_ID) => ({
      author: { id: authorId, bot: false },
      channel,
      content,
      reply: async (payload) => {
        sent.push(payload);
        return { id: '1', createdTimestamp: Date.now(), edit: async () => {} };
      },
    });

    const commandsToRun = [
      '!help', '!servers', '!status', '!stats', '!ping',
      '!prefix view', '!owner list', '!junior list', '!whitelist view', '!banchannel view',
      '!embed view', '!logchannel view', '!resync', '!config export', '!nope',
    ];
    for (const content of commandsToRun) {
      const before = sent.length;
      await handleDirectMessage(fakeClient, dm(content));
      assert.ok(sent.length > before, `${content} returned no reply`);
      for (const payload of sent.slice(before)) assertV2(payload, content);
    }

    const before = sent.length;
    await handleDirectMessage(fakeClient, dm('!help', '123456789012345678'));
    assert.strictEqual(sent.length, before, 'unknown DM authors must be ignored');
  });

  await check('!preview sends every canvas art panel to an Added Owner', async () => {
    const ownerId = '333333333333333333';
    const added = await actions.addPerson(fakeClient, 'owner', ownerId);
    assert.strictEqual(added.ok, true, 'could not add a test owner');

    try {
      const panels = ui.artPreviewPanels();
      // One overview, one card, then one panel per banner and per badge.
      const expected = 2 + ui.BANNER_VARIANTS.length + ui.BADGE_VARIANTS.length;
      assert.strictEqual(panels.length, expected, 'one panel per variant plus the overview');
      for (const panel of panels) assertV2(ui.message(panel), 'preview panel');

      // Every variant gets its own panel, so no art can be missing.
      const titles = panels.map((panel) => textOf(panel));
      for (const variant of ui.BANNER_VARIANTS) {
        assert.ok(titles.some((entry) => entry.includes(`Banner: ${variant}`)), `no panel for the ${variant} banner`);
      }
      for (const variant of ui.BADGE_VARIANTS) {
        assert.ok(titles.some((entry) => entry.includes(`Badge: ${variant}`)), `no panel for the ${variant} badge`);
      }

      const cardPreview = ui.previewPanel({ kind: 'card', variant: 'card' });
      const bannerPanel = ui.previewPanel({ kind: 'banner', variant: 'trap' });
      const badgePanel = ui.previewPanel({ kind: 'badge', variant: 'info' });
      assert.ok(cardPreview.files.length > 0, 'a card preview must attach an image');
      assert.ok(bannerPanel.files.length > 0, 'a banner preview must attach an image');
      assert.ok(badgePanel.files.length > 0, 'a badge preview must attach an image');

      const sent = [];
      const channel = { type: ChannelType.DM };
      const dm = {
        author: { id: ownerId, bot: false },
        channel,
        content: '!preview',
        reply: async (payload) => {
          sent.push(payload);
          return { id: String(sent.length) };
        },
      };

      assert.strictEqual(getTier(ownerId), 'owner', 'the test user must be an Added Owner');
      await handleDirectMessage(fakeClient, dm);
      assert.strictEqual(sent.length, expected, 'every preview panel must be sent');
      for (const payload of sent) assertV2(payload, '!preview');

      // A stranger still cannot see the art.
      const strangerBefore = sent.length;
      await handleDirectMessage(fakeClient, { ...dm, author: { id: '123456789012345678', bot: false } });
      assert.strictEqual(sent.length, strangerBefore, 'a member without a tier must be ignored');
    } finally {
      await actions.removePerson('owner', ownerId);
    }
  });

  await check('interaction event routes commands, permissions and the resync button', async () => {
    const allowed = makeInteraction({ commandName: 'status' });
    await interactionEvent.execute(fakeClient, allowed.interaction);
    assert.ok(allowed.sent.length > 0, '/status through the event did not reply');
    for (const payload of allowed.sent) assertV2(payload, '/status');

    const stranger = makeInteraction({
      commandName: 'status',
      user: { id: '123456789012345678', username: 'stranger', send: async () => {} },
    });
    await interactionEvent.execute(fakeClient, stranger.interaction);
    assert.ok(stranger.sent.length > 0, 'a member without a tier must get a reply');
    for (const payload of stranger.sent) assertV2(payload, 'no-permission reply');

    const unknown = makeInteraction({ commandName: 'does-not-exist' });
    await interactionEvent.execute(fakeClient, unknown.interaction);
    assert.ok(unknown.sent.length > 0, 'an unknown command must get a reply');
    for (const payload of unknown.sent) assertV2(payload, 'unknown-command reply');

    const button = makeInteraction();
    button.interaction.isChatInputCommand = () => false;
    button.interaction.isButton = () => true;
    button.interaction.customId = `status:resync:${guild.id}`;
    await interactionEvent.execute(fakeClient, button.interaction);
    assert.ok(button.sent.length > 0, 'the resync button did not reply');
    for (const payload of button.sent) assertV2(payload, 'resync reply');
  });

  /* ---------------------------------------------------------------- */
  /* Tiers, presence, embeds, queue                                    */
  /* ---------------------------------------------------------------- */

  await check('tier resolution enforces the hierarchy', () => {
    assert.strictEqual(getTier(process.env.SUPER_OWNER_ID), 'super');
    assert.strictEqual(getTier('123456789012345678'), 'none');
    assert.strictEqual(hasTier('junior', 'view'), true);
    assert.strictEqual(hasTier('junior', 'owner'), false);
    assert.strictEqual(hasTier('owner', 'owner'), true);
    assert.strictEqual(hasTier('owner', 'super'), false);
  });

  await check('presence labels and descriptions match the spec', () => {
    assert.strictEqual(presenceUtil.desiredDescription(true), 'Status: ON');
    assert.strictEqual(presenceUtil.desiredDescription(false), 'Status: OFF');
    assert.ok(presenceUtil.presenceText(true).includes('ON'));
    assert.ok(presenceUtil.presenceText(false).includes('OFF'));
    assert.strictEqual(presenceUtil.presenceBadge('ON'), 'ON');
    assert.strictEqual(presenceUtil.presenceBadge('OFF'), 'OFF');
    const anyEnabled = Object.values(config.getConfig().guilds).some((entry) => entry.enabled === true);
    assert.strictEqual(presenceUtil.globalLabel(), anyEnabled ? 'ON' : 'OFF');
  });

  await check('trap panel shows the live counter and hides every setting', () => {
    const panel = ui.trapPanel(fakeClient, 7, 'links_media');
    assert.strictEqual(containerOf(panel).type, 17, 'trap panel must be a Components V2 container');
    const text = textOf(panel);
    assert.ok(text.includes('This channel is a dead end.'), 'the trap panel needs its own title');
    assert.ok(text.includes('Threats neutralized · 7'), 'the counter pill must show the live count');
    assert.ok(text.includes('soft-banned'), 'the copy must describe a soft ban');
    assert.ok(text.includes('Victus Security'), 'the footer line must be Victus Security');
    // The public panel must never leak configuration.
    assert.ok(!text.includes('links'), 'the public panel must not reveal the trigger mode');
    assert.ok(!text.includes('Log channel'), 'the public panel must not reveal the log channel');
    assert.ok(!/\d{17,20}/.test(text), 'the public panel must not reveal an ID');
    assert.ok(panel.files.some((file) => file.name.startsWith('victus-banner-')), 'trap panel should attach a banner');
  });

  await check('status, ping, help, permission and log panels render', () => {
    const status = ui.statusPanel({
      guildName: 'Test Guild',
      enabled: true,
      expectedPresence: 'ON',
      actualPresence: 'ON',
      presenceIcon: 'ON',
      presenceMatches: true,
      description: 'Status: ON',
      desiredDescription: 'Status: ON',
      descriptionMatches: true,
      uptimeMs: 1000,
      banChannelCount: 1,
      whitelistCount: 1,
      logChannelId: channelId,
      embedChannelId: channelId,
      embedMessageId: '444444444444444444',
      triggerMode: 'links',
    });
    assertCardPanel(status, 'status panel');

    assertCardPanel(ui.pingPanel({
      apiLatency: 12,
      wsLatency: 30,
      rss: 100000000,
      heapUsed: 50000000,
      heapTotal: 80000000,
      cpuPercent: 1.5,
      clientUptime: 10000,
      processUptime: 20000,
      nodeVersion: process.version,
      djsVersion: '14.0.0',
      guildCount: 1,
      platform: 'linux/x64',
      shardCount: 1,
    }), 'ping panel');

    assert.ok(textOf(ui.helpPanel(fakeClient)).includes('SUPER OWNER DMS'));
    assertCardPanel(ui.serversPanel(fakeClient), 'servers panel');
    assertCardPanel(ui.permissionPanel({
      guildId: guild.id,
      guildName: 'Test Guild',
      ok: true,
      admin: true,
      botTopRole: 'Bot',
      issues: [],
      warnings: [],
    }), 'permission panel');
    assertCardPanel(ui.automodInfoPanel('AutoMod status', 'Master switch: ON.', [
      { label: 'Anti-spam', value: 'ON · action timeout · 2 actioned' },
    ]), 'AutoMod status panel');
    assertCardPanel(ui.automodPanel(config.getGuild(guild.id).automod, guild.id, '100000000000000001'), 'AutoMod control panel');
    assert.ok(textOf(ui.trapLogPanel({
      guild: { name: 'Test Guild' },
      author: { id: '1', username: 'spammer', createdTimestamp: Date.now() },
      member: { joinedTimestamp: Date.now() },
      snapshot: { messageId: '2', content: 'spam', attachments: [], channelId },
      banned: true,
      banError: null,
      unbanned: true,
      unbanError: null,
      dmDelivered: false,
    })).includes('TRAP LOG'));
  });

  await check('every panel renders as one valid Components V2 payload', () => {
    const row = ui.buttonRow([
      ui.button({ customId: 'check:yes', label: 'Yes' }),
      ui.button({ customId: 'check:no', label: 'No' }),
    ]);
    const permissionReport = {
      guildId: guild.id,
      guildName: 'Test Guild',
      ok: false,
      admin: false,
      botTopRole: 'Bot',
      deep: true,
      issues: ['Missing Ban Members.'],
      warnings: ['Role hierarchy warning.'],
    };
    const statusReport = {
      guildName: 'Test Guild',
      enabled: true,
      expectedPresence: 'ON',
      actualPresence: 'ON',
      presenceIcon: 'ON',
      presenceMatches: true,
      description: 'Status: ON',
      desiredDescription: 'Status: ON',
      descriptionMatches: true,
      uptimeMs: 1000,
      banChannelCount: 1,
      whitelistCount: 1,
      logChannelId: channelId,
      embedChannelId: channelId,
      embedMessageId: '444444444444444444',
      triggerMode: 'all',
    };
    const setupReport = {
      guildName: 'Test Guild',
      steps: [
        { label: 'Trap channel', state: 'ok', detail: `Set <#${channelId}>.` },
        { label: 'Staff role', state: 'skip', detail: 'No role given.' },
        { label: 'Arm the trap', state: 'fail', detail: 'The earlier step failed.' },
      ],
      report: statusReport,
      permission: permissionReport,
    };
    const logEntry = {
      guild: { name: 'Test Guild' },
      author: { id: '1', username: 'spammer', createdTimestamp: Date.now() },
      member: { joinedTimestamp: Date.now() },
      snapshot: { messageId: '2', content: 'spam', attachments: [], channelId },
      banned: true,
      unbanned: true,
      dmDelivered: false,
    };

    const panels = [
      ['success panel', ui.successPanel('Done.')],
      ['error panel', ui.errorPanel('Failed.')],
      ['warning panel', ui.warningPanel('Careful.')],
      ['info panel', ui.infoPanel('Info', 'Details.', [{ label: 'One', value: 'Two' }])],
      ['AutoMod info card', ui.automodInfoPanel('AutoMod status', 'Master switch: ON.', [{ label: 'Anti-spam', value: 'ON' }])],
      ['AutoMod success card', ui.automodSuccessPanel('Module updated.', 'Module updated')],
      ['AutoMod error card', ui.automodErrorPanel('Could not save settings.')],
      ['AutoMod result card', ui.automodResultPanel({ ok: true, message: 'Added example.com.' })],
      ['AutoMod confirmation card', ui.automodConfirmPanel('Clear list?', 'This cannot be undone.', row)],
      ['note panel', ui.notePanel('Note.')],
      ['note panel danger', ui.notePanel('Danger note.', 'danger')],
      ['confirm panel', ui.confirmPanel('Confirm?', 'Choose.', row, true)],
      ['confirm panel without row', ui.confirmPanel('Confirm?', 'Choose.', null, false)],
      ['cancelled panel', ui.cancelledPanel()],
      ['expired panel', ui.expiredPanel()],
      ['no permission panel', ui.noPermissionPanel()],
      ['startup panel', ui.startupPanel(['First warning.', 'Second warning.'])],
      ['trap panel', ui.trapPanel(fakeClient, 7, 'links_media')],
      ['removal DM panel', ui.removalDmPanel({ name: 'Test Guild' }, 'https://discord.gg/test')],
      ['alert panel', ui.alertPanel('Unban failed', 'Details.')],
      ['permission panel', ui.permissionPanel(permissionReport)],
      ['status panel', ui.statusPanel(statusReport)],
      ['ping panel', ui.pingPanel({
        apiLatency: 12, wsLatency: 30, rss: 100000000, heapUsed: 50000000, heapTotal: 80000000,
        cpuPercent: 1.5, clientUptime: 10000, processUptime: 20000, nodeVersion: process.version,
        djsVersion: '14.0.0', guildCount: 1, platform: 'linux/x64', shardCount: 1,
      })],
      ['card panel', ui.cardPanel({
        card: { eyebrow: 'Card', title: 'Card', rows: [{ label: 'One', value: 'Two' }] },
        fallback: () => ui.notePanel('Text fallback.'),
      })],
      ['setup panel', ui.setupPanel(setupReport)],
      ['stats panel', ui.statsPanel({ guildName: 'Test Guild', total: 2, today: 1, week: 2, recent: [] })],
      ['DM help panel', ui.helpPanel(fakeClient)],
      ['help overview', ui.helpMenuPanel(fakeClient)],
      ['help group', ui.helpMenuPanel(fakeClient, { selected: 'trap' })],
      ['help command', ui.helpCommandPanel(fakeClient, 'setup')],
      ['help unknown command', ui.helpCommandPanel(fakeClient, 'no-such-command')],
      ['servers panel', ui.serversPanel(fakeClient)],
      ['trap log panel', ui.trapLogPanel(logEntry)],
      ['people panel', ui.peoplePanel({ title: 'Added Owners', people: [{ id: '1', username: 'owner' }], empty: 'None.' })],
      ['people panel empty', ui.peoplePanel({ title: 'Added Owners', people: [], empty: 'None.' })],
      ['config export panel', ui.configExportPanel(path.join(ROOT, 'package.json'))],
      ['long note panel', ui.notePanel('x'.repeat(12000))],
    ];

    for (const [name, panel] of panels) {
      assert.ok(textOf(panel).length > 0, `${name} has no readable text`);
      assertV2(ui.message(panel), name);
      assertV2(ui.message(panel, { ephemeral: true }), `${name} (ephemeral)`);
    }

    // The validator itself must reject a bad payload.
    assert.ok(ui.validatePayload({ components: [], flags: 0 }).length > 0, 'the validator must catch a bad payload');
    assert.ok(ui.validatePayload(ui.message(ui.errorPanel('x'), { ephemeral: true })).length === 0);
    assert.ok(
      ui.validatePayload({ flags: 0, components: [{ type: 10, content: 'x' }] })
        .some((problem) => problem.includes('IsComponentsV2')),
      'the validator must catch a missing V2 flag',
    );
    assert.ok(
      ui.validatePayload({
        flags: 32768,
        components: [
          { type: 17, accent_color: 0xff0000, components: [{ type: 10, content: 'Colour' }] },
          { type: 10, content: 'Emoji \u{1F600}' },
        ],
      }).some((problem) => problem.includes('colour')),
      'the validator must catch an accent colour',
    );
    assert.ok(
      ui.validatePayload({ flags: 32768, components: [{ type: 10, content: 'Emoji \u{1F600}' }] })
        .some((problem) => problem.includes('emoji')),
      'the validator must catch emoji',
    );
    assert.ok(
      ui.validatePayload({
        flags: 32768,
        components: [{
          type: 17,
          components: [{
            type: 1,
            components: [{ type: 2, style: 2, label: 'x'.repeat(81), custom_id: 'a' }],
          }],
        }],
      }).some((problem) => problem.includes('80')),
      'the validator must catch an over-long button label',
    );
  });

  await check('every exported panel builder is audited and never throws', () => {
    const row = ui.buttonRow([ui.button({ customId: 'audit:yes', label: 'Yes' })]);
    const permissionReport = {
      guildId: guild.id,
      guildName: 'Test Guild',
      ok: false,
      admin: false,
      botTopRole: 'Bot',
      deep: true,
      issues: ['Missing Ban Members.'],
      warnings: ['Role hierarchy warning.'],
    };
    const statusReport = {
      guildName: 'Test Guild',
      enabled: false,
      expectedPresence: 'OFF',
      actualPresence: 'OFF',
      presenceMatches: true,
      description: 'Status: OFF',
      desiredDescription: 'Status: OFF',
      descriptionMatches: true,
      uptimeMs: 1000,
      banChannelCount: 0,
      whitelistCount: 0,
      logChannelId: null,
      embedChannelId: null,
      embedMessageId: null,
      triggerMode: 'all',
      prefix: null,
    };
    const builders = {
      basePanel: () => ui.basePanel({ title: 'Base', description: 'Panel.' }),
      successPanel: () => ui.successPanel('Done.'),
      errorPanel: () => ui.errorPanel('Failed.'),
      warningPanel: () => ui.warningPanel('Careful.'),
      infoPanel: () => ui.infoPanel('Info', 'Details.', [{ label: 'One', value: 'Two' }]),
      automodCardPanel: () => ui.automodCardPanel({ title: 'AutoMod', description: 'Details.' }),
      automodStatusPanel: () => ui.automodStatusPanel(config.getGuild(guild.id).automod, [['anti_spam', 'Anti-spam'], ['anti_link', 'Anti-link']]),
      automodInfoPanel: () => ui.automodInfoPanel('AutoMod', 'Details.'),
      automodSuccessPanel: () => ui.automodSuccessPanel('Done.'),
      automodErrorPanel: () => ui.automodErrorPanel('Failed.'),
      automodResultPanel: () => ui.automodResultPanel({ ok: true, message: 'Done.' }),
      automodConfirmPanel: () => ui.automodConfirmPanel('Confirm?', 'Choose.', row),
      notePanel: () => ui.notePanel('Note.'),
      confirmPanel: () => ui.confirmPanel('Confirm?', 'Choose.', row, true),
      cancelledPanel: () => ui.cancelledPanel(),
      expiredPanel: () => ui.expiredPanel(),
      noPermissionPanel: () => ui.noPermissionPanel(),
      startupPanel: () => ui.startupPanel(['First warning.', 'Second warning.']),
      trapPanel: () => ui.trapPanel(fakeClient, 7),
      removalDmPanel: () => ui.removalDmPanel({ name: 'Test Guild' }, null),
      alertPanel: () => ui.alertPanel('Unban failed', 'Details.'),
      permissionPanel: () => ui.permissionPanel(permissionReport),
      statusPanel: () => ui.statusPanel(statusReport, row),
      pingPanel: () => ui.pingPanel({
        apiLatency: 12, wsLatency: 30, rss: 100000000, heapUsed: 50000000, heapTotal: 80000000,
        cpuPercent: 1.5, clientUptime: 10000, processUptime: 20000, nodeVersion: process.version,
        djsVersion: '14.0.0', guildCount: 1, platform: 'linux/x64', shardCount: 1,
      }),
      cardPanel: () => ui.cardPanel({
        card: { eyebrow: 'Card', title: 'Card', rows: [{ label: 'One', value: 'Two' }] },
        fallback: () => ui.notePanel('Text fallback.'),
      }),
      setupPanel: () => ui.setupPanel({
        guildName: 'Test Guild',
        steps: [{ label: 'Trap channel', state: 'ok', detail: `Set <#${channelId}>.` }],
        report: statusReport,
        permission: permissionReport,
      }),
      statsPanel: () => ui.statsPanel({ guildName: 'Test Guild', total: 2, today: 1, week: 2, recent: [] }),
      automodPanel: () => ui.automodPanel(config.getGuild(guild.id).automod, guild.id, '100000000000000001'),
      automodLogPanel: () => ui.automodLogPanel({
        user: { id: '222222222222222222', username: 'member' },
        module: 'Anti-spam',
        reason: 'burst detected',
        action: 'delete',
        snippet: 'repeated message',
        channelId,
      }),
      helpPanel: () => ui.helpPanel(fakeClient),
      helpMenuPanel: () => ui.helpMenuPanel(fakeClient),
      helpCommandPanel: () => ui.helpCommandPanel(fakeClient, 'setup'),
      serversPanel: () => ui.serversPanel(fakeClient),
      trapLogPanel: () => ui.trapLogPanel({
        guild: { name: 'Test Guild' },
        author: { id: '1', username: 'spammer', createdTimestamp: Date.now() },
        member: { joinedTimestamp: Date.now() },
        snapshot: { messageId: '2', content: 'spam', attachments: [], channelId },
        banned: true,
        unbanned: true,
        dmDelivered: false,
      }),
      peoplePanel: () => ui.peoplePanel({ title: 'Owners', people: [], empty: 'None.' }),
      configExportPanel: () => ui.configExportPanel(path.join(ROOT, 'package.json')),
      previewPanel: () => ui.previewPanel({ kind: 'badge', variant: 'neutral' }),
      resultPanel: () => ui.resultPanel({ ok: true, message: 'Done.' }),
    };

    const exported = Object.keys(ui)
      .filter((key) => key.endsWith('Panel') && typeof ui[key] === 'function')
      .sort();
    assert.deepStrictEqual(
      exported,
      Object.keys(builders).sort(),
      'every exported panel builder must be audited in scripts/check.js',
    );

    for (const [name, build] of Object.entries(builders)) {
      let panel;
      assert.doesNotThrow(() => { panel = build(); }, `${name} threw instead of building a panel`);
      assert.ok(panel && Array.isArray(panel.components) && panel.components.length > 0, `${name} built no components`);
      assertV2(ui.message(panel), name);
      assertV2(ui.message(panel, { ephemeral: true }), `${name} (ephemeral)`);
    }
  });

  await check('the sticky edit path builds a valid trap panel', async () => {
    const sticky = require('../utils/sticky');
    const guildConfig = config.getGuild(guild.id);
    guildConfig.enabled = true;
    guildConfig.embedChannelId = channelId;
    guildConfig.embedMessageId = '777777777777777777';
    config.touch(guildConfig);

    let edited = null;
    const panelMessage = {
      id: '777777777777777777',
      edit: async (payload) => { edited = payload; return {}; },
      delete: async () => {},
    };
    const editChannel = {
      id: channelId,
      type: ChannelType.GuildText,
      isTextBased: () => true,
      messages: { fetch: async () => panelMessage },
      send: async () => ({ id: '888888888888888888' }),
    };
    const editGuild = {
      id: guild.id,
      name: guild.name,
      channels: { cache: new Map([[channelId, editChannel]]), fetch: async () => editChannel },
    };

    try {
      await sticky.refreshSticky(fakeClient, editGuild, { force: true });
      assert.ok(edited, 'the sticky panel was not edited');
      assertV2(edited, 'sticky trap edit');
      assert.ok(textOf(edited).includes('Threats neutralized'), 'the sticky panel must show the live counter');
      assert.ok(textOf(edited).includes('Victus Security'), 'the sticky panel must keep its footer');
    } finally {
      guildConfig.enabled = false;
      guildConfig.embedChannelId = null;
      guildConfig.embedMessageId = null;
      config.touch(guildConfig);
    }
  });

  await check('the banner draws its wordmark without any font', async () => {
    const { renderBanner } = require('../utils/banner');
    const banner = renderBanner('brand');

    const source = fs.readFileSync(path.join(ROOT, 'utils/banner.js'), 'utf8');
    for (const marker of ['GlobalFonts', 'resolveFont', 'font =']) {
      assert.ok(!source.includes(marker), `the banner must not depend on a font (${marker})`);
    }

    let lib = null;
    try {
      lib = require('@napi-rs/canvas');
    } catch {
      lib = null;
    }
    if (!lib) {
      assert.strictEqual(banner, null, 'without canvas the banner must be null, never a broken image');
      return;
    }

    assert.ok(banner, 'the banner must render when canvas is available');
    assert.strictEqual(banner.name, 'victus-banner-brand.png');
    assert.ok(isPng(banner.buffer), 'banner is not a PNG');

    // The wordmark sits in the upper left. Count ink there to prove it is drawn.
    const image = await lib.loadImage(banner.buffer);
    const canvas = lib.createCanvas(image.width, image.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(60, 60, 380, 120);
    let ink = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] < 80) ink += 1;
    assert.ok(ink > 800, `the wordmark is missing (${ink} ink pixels)`);
  });

  await check('canvas art degrades to no attachment', () => {
    const Module = require('node:module');
    const bannerPath = require.resolve('../utils/banner');
    const originalLoad = Module._load;
    delete require.cache[bannerPath];
    Module._load = function patchedLoad(request, ...rest) {
      if (request === '@napi-rs/canvas') throw new Error('blocked for the check');
      return originalLoad.call(this, request, ...rest);
    };
    let blocked;
    let banner;
    let badge;
    try {
      blocked = require(bannerPath);
      // Rendering is lazy, so it must run while canvas is still blocked.
      banner = blocked.renderBanner('brand');
      badge = blocked.renderBadge('success');
    } finally {
      Module._load = originalLoad;
      delete require.cache[bannerPath];
      require('../utils/banner');
    }

    assert.strictEqual(banner, null, 'a missing canvas must give no banner');
    assert.strictEqual(badge, null, 'a missing canvas must give no badge');
  });

  await check('the interface has no accent colours and no emoji', () => {
    const roots = ['commands', 'events', 'utils'];
    const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{2B50}]/u;
    // Catch real accent usage, not the validator's own list of forbidden keys.
    const accentUse = /\b(setAccentColor|accent_?colou?r\s*:)/;
    const walk = (target) => {
      const full = path.join(ROOT, target);
      if (fs.statSync(full).isDirectory()) {
        for (const entry of fs.readdirSync(full)) walk(path.join(target, entry));
        return;
      }
      if (!full.endsWith('.js')) return;
      const source = fs.readFileSync(full, 'utf8');
      assert.ok(!accentUse.test(source), `${target} still sets an accent colour`);
      assert.ok(!source.includes('COLORS['), `${target} still uses the old colour tokens`);
      assert.ok(!emoji.test(source), `${target} still contains emoji in user-facing text`);
    };
    for (const root of roots) walk(root);
  });

  await check('no legacy embed or content UI is left in the source', () => {
    const roots = ['commands', 'events', 'utils'];
    const walk = (target) => {
      const full = path.join(ROOT, target);
      if (fs.statSync(full).isDirectory()) {
        for (const entry of fs.readdirSync(full)) walk(path.join(target, entry));
        return;
      }
      if (!full.endsWith('.js')) return;
      const source = fs.readFileSync(full, 'utf8');
      for (const marker of ['EmbedBuilder', 'MessageEmbed', 'embeds:', 'ephemeral: true,']) {
        assert.ok(!source.includes(marker), `${target} still contains ${marker}`);
      }
      // A reply may only be built through the shared builder.
      const rawReply = /\.(reply|editReply|followUp|send|edit)\(\s*(?:'|`|")/.exec(source);
      assert.ok(!rawReply, `${target} sends a plain string instead of a Components V2 panel`);
    };
    for (const root of roots) walk(root);
  });

  await check('every message payload carries the Components V2 flag and no embeds', () => {
    const payload = ui.message(ui.successPanel('ok'), { ephemeral: true });
    assert.ok((payload.flags & 32768) === 32768, 'IsComponentsV2 flag missing');
    assert.ok(Array.isArray(payload.components) && payload.components.length > 0);
    assert.ok(!('embeds' in payload), 'message payloads must not use embeds');
    const plain = ui.message(ui.notePanel('plain text'));
    assert.ok((plain.flags & 32768) === 32768);
  });

  await check('canvas banners and badges render as PNG', () => {
    const { renderBanner, renderBadge } = require('../utils/banner');
    const banner = renderBanner('brand');
    const badge = renderBadge('success');
    // Canvas is optional: when it loads the output must be a real PNG.
    if (banner) {
      assert.ok(isPng(banner.buffer), 'banner is not a PNG');
      assert.ok(banner.name === 'victus-banner-brand.png');
    }
    if (badge) assert.ok(isPng(badge.buffer), 'badge is not a PNG');
  });

  await check('canvas cards render as PNG and fall back to text', async () => {
    const cardPath = require.resolve('../utils/card');
    const card = require(cardPath);
    const spec = {
      eyebrow: 'System',
      title: 'Ping',
      subtitle: 'Latency and load',
      rows: [{ label: 'API latency', value: '12 ms' }],
      pills: ['API 12 ms'],
      mark: 'brand',
    };

    assert.strictEqual(card.renderCard(null), null, 'no spec means no card');
    assert.strictEqual(card.renderCard({ rows: [] }), null, 'a card needs a title or an eyebrow');

    let lib = null;
    try {
      lib = require('@napi-rs/canvas');
    } catch {
      lib = null;
    }

    if (lib) {
      const image = card.renderCard(spec);
      assert.ok(image, 'a card must render when canvas and the bundled font are present');
      assert.ok(isPng(image.buffer), 'card is not a PNG');
      assert.ok(image.name.startsWith('victus-card-'), 'the card needs its own file name');
      assert.strictEqual(card.renderCard(spec), image, 'an unchanged card must come from the cache');
      assert.ok(image.buffer.length > 3000, 'the card is too small to hold text');

      // The title sits right of the mark, so ink there proves text was drawn.
      const loaded = await lib.loadImage(image.buffer);
      const canvas = lib.createCanvas(loaded.width, loaded.height);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(loaded, 0, 0);
      const { data } = ctx.getImageData(250, 40, 600, 120);
      let ink = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] < 80) ink += 1;
      assert.ok(ink > 400, `the card title is missing (${ink} ink pixels)`);
    }

    // Without canvas the card is null, so every panel keeps its text version.
    const Module = require('node:module');
    const originalLoad = Module._load;
    const uiPath = require.resolve('../utils/ui');
    const originalUi = require.cache[uiPath];
    delete require.cache[cardPath];
    Module._load = function patchedLoad(request, ...rest) {
      if (request === '@napi-rs/canvas') throw new Error('blocked for the check');
      return originalLoad.call(this, request, ...rest);
    };
    try {
      const blockedCard = require(cardPath);
      assert.strictEqual(blockedCard.renderCard(spec), null, 'a missing canvas must give no card');
      delete require.cache[uiPath];
      const blockedUi = require(uiPath);
      const fallback = blockedUi.automodInfoPanel('AutoMod status', 'Master switch: ON.', [
        { label: 'Anti-spam', value: 'ON' },
      ]);
      assert.strictEqual(fallback.files.length, 0, 'AutoMod fallback must not attach an image');
      assert.ok(textOf(fallback).includes('Anti-spam'), 'AutoMod fallback must retain its details');
    } finally {
      Module._load = originalLoad;
      delete require.cache[cardPath];
      require(cardPath);
      delete require.cache[uiPath];
      if (originalUi) require.cache[uiPath] = originalUi;
    }
  });

  await check('serial queue preserves order and spacing', async () => {
    const queue = new SerialQueue({ delayMs: 5 });
    const order = [];
    await Promise.all([
      queue.enqueue(async () => { order.push(1); }),
      queue.enqueue(async () => { order.push(2); }),
      queue.enqueue(async () => { order.push(3); }),
    ]);
    assert.deepStrictEqual(order, [1, 2, 3]);
  });

  await check('no placeholders or TODOs in source files', () => {
    const roots = ['index.js', 'commands', 'events', 'utils'];
    const walk = (target) => {
      const full = path.join(ROOT, target);
      if (fs.statSync(full).isDirectory()) {
        for (const entry of fs.readdirSync(full)) walk(path.join(target, entry));
        return;
      }
      if (!full.endsWith('.js')) return;
      const source = fs.readFileSync(full, 'utf8');
      for (const marker of ['TODO', 'FIXME', 'PLACEHOLDER', 'your code here']) {
        assert.ok(!source.includes(marker), `${target} contains ${marker}`);
      }
    };
    for (const root of roots) walk(root);
  });

  /* ---------------------------------------------------------------- */
  /* Cleanup: put any real config back                                 */
  /* ---------------------------------------------------------------- */

  restoreConfigFiles();

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('\nAll checks passed.');
}

main().catch((err) => {
  console.error(err);
  restoreConfigFiles();
  process.exit(1);
});
