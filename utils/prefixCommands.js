'use strict';

/**
 * Text prefix commands inside a server.
 *
 * When a guild has a prefix (for example `vg!`), a message that starts with it
 * runs the same command module as the slash command. A small adapter gives the
 * modules the interaction methods they expect, so there is one implementation
 * per command and no duplicated logic.
 *
 * Prefix output is private: every reply goes to the author's DMs. Nothing this
 * module produces is ever posted in a server channel, including errors and
 * permission warnings.
 */

const { MessageFlags, PermissionFlagsBits } = require('discord.js');
const { getGuild } = require('./config');
const { getTier, hasTier } = require('./tiers');
const { cleanId } = require('./resolve');
const ui = require('./ui');
const { truncate } = require('./format');

const SUB_COMMAND = 1;
const SUB_COMMAND_GROUP = 2;
const OPTION = {
  STRING: 3,
  INTEGER: 4,
  BOOLEAN: 5,
  USER: 6,
  CHANNEL: 7,
  ROLE: 8,
  NUMBER: 10,
};

function findRole(guild, token) {
  const id = cleanId(token);
  if (id) {
    const cached = guild.roles?.cache?.get(id);
    if (cached) return cached;
  }
  const name = token.replace(/^@&?/, '').toLowerCase();
  const found = [...(guild.roles?.cache?.values?.() ?? [])]
    .find((role) => (role.name || '').toLowerCase() === name);
  if (found) return found;
  return id ? { id } : null;
}

function findChannel(guild, token) {
  const id = cleanId(token);
  if (id) {
    const cached = guild.channels?.cache?.get(id);
    if (cached) return cached;
  }
  const name = token.replace(/^#/, '').toLowerCase();
  const found = [...(guild.channels?.cache?.values?.() ?? [])]
    .find((channel) => {
      const channelName = (channel.name || '').toLowerCase();
      return channelName === name || channelName === name.replace(/\s+/g, '-');
    });
  if (found) return found;
  return id ? { id } : null;
}

function findUser(guild, token) {
  const id = cleanId(token);
  if (!id) return null;
  const member = guild.members?.cache?.get(id);
  return member?.user ?? { id };
}

function readOption(guild, def, token) {
  switch (def.type) {
    case OPTION.STRING: return token;
    case OPTION.INTEGER: {
      const value = Number.parseInt(token, 10);
      return Number.isFinite(value) ? value : undefined;
    }
    case OPTION.NUMBER: {
      const value = Number(token);
      return Number.isFinite(value) ? value : undefined;
    }
    case OPTION.BOOLEAN: return /^(true|yes|on|1)$/i.test(token);
    case OPTION.USER: return findUser(guild, token) ?? undefined;
    case OPTION.CHANNEL: return findChannel(guild, token) ?? undefined;
    case OPTION.ROLE: return findRole(guild, token) ?? undefined;
    default: return token;
  }
}

/**
 * Build a discord.js-like options object from the words after the command name.
 * Mentions (`<@id>`, `<#id>`, `<@&id>`), raw IDs and names all work.
 */
function buildOptions(guild, definitions, tokens) {
  let rest = [...tokens];
  let subcommand = null;
  let subcommandGroup = null;
  let defs = Array.isArray(definitions) ? definitions : [];

  if (defs.some((def) => def.type === SUB_COMMAND || def.type === SUB_COMMAND_GROUP)) {
    const wanted = (rest[0] || '').toLowerCase();
    let match = defs.find((def) => def.name === wanted);
    if (match) {
      rest = rest.slice(1);
      if (match.type === SUB_COMMAND_GROUP) {
        subcommandGroup = match.name;
        const selected = (rest[0] || '').toLowerCase();
        match = (match.options ?? []).find((def) => def.name === selected);
        if (match) {
          subcommand = match.name;
          rest = rest.slice(1);
          defs = match.options ?? [];
        } else defs = [];
      } else {
        subcommand = match.name;
        defs = match.options ?? [];
      }
    } else {
      defs = [];
    }
  }

  const values = new Map();
  for (const def of defs) {
    const token = rest.shift();
    if (token === undefined) continue;
    const value = readOption(guild, def, token);
    if (value !== undefined) values.set(def.name, value);
  }

  const get = (name) => (values.has(name) ? values.get(name) : null);
  const options = {
    subcommand,
    getSubcommand: () => subcommand,
    getSubcommandGroup: () => subcommandGroup,
    getString: get,
    getNumber: get,
    getInteger: get,
    getBoolean: get,
    getRole: get,
    getChannel: get,
    getUser: get,
    getMember: get,
    getAttachment: () => null,
    has: (name) => values.has(name),
  };

  return { options, defs, subcommand, subcommandGroup };
}

function usageLine(prefix, name, subcommand, defs, subcommandGroup = null) {
  const parts = [`${prefix}${name}`];
  if (subcommandGroup) parts.push(subcommandGroup);
  if (subcommand) parts.push(subcommand);
  for (const def of defs) {
    parts.push(def.required ? `<${def.name}>` : `[${def.name}]`);
  }
  return parts.join(' ');
}

/** Remove reply-only flags that a normal channel message does not accept. */
function cleanPayload(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const { flags, ephemeral, ...rest } = payload;
  if (flags === undefined) return rest;
  // Keep the Components V2 flag; drop Ephemeral, which channel messages reject.
  const cleaned = flags & ~MessageFlags.Ephemeral;
  return cleaned ? { ...rest, flags: cleaned } : rest;
}

/**
 * Interaction-shaped adapter so slash command modules run unchanged from text.
 */
function createAdapter(client, message, commandName, options) {
  const state = { sent: null, replied: false };

  const deliver = async (payload) => {
    try {
      return await message.author.send(cleanPayload(payload));
    } catch (err) {
      console.warn(`[prefix] Could not DM ${message.author.id}: ${err.message}`);
      return null;
    }
  };

  const adapter = {
    client,
    commandName,
    guild: message.guild,
    guildId: message.guild?.id,
    channel: message.channel,
    member: message.member ?? null,
    dmMode: true,
    user: message.author,
    createdTimestamp: Date.now(),
    deferred: false,
    inGuild: () => true,
    inCachedGuild: () => true,
    isChatInputCommand: () => true,
    isButton: () => false,
    isRepliable: () => true,
    options,
    get replied() {
      return state.replied;
    },
    async deferReply() {
      adapter.deferred = true;
    },
    async reply(payload) {
      state.replied = true;
      state.sent = await deliver(payload);
      return state.sent;
    },
    async editReply(payload) {
      state.replied = true;
      state.sent = await deliver(payload);
      return state.sent;
    },
    async followUp(payload) {
      state.replied = true;
      return deliver(payload);
    },
    async fetchReply() {
      return state.sent;
    },
    async deferUpdate() {},
    async update(payload) {
      if (state.sent && typeof state.sent.edit === 'function') {
        await state.sent.edit(cleanPayload(payload));
      }
    },
    async deleteReply() {},
  };
  return adapter;
}

/** Send one private panel to the author. Never posts in the server. */
async function replyPrivate(message, panel) {
  try {
    await message.author.send(cleanPayload(ui.message(panel)));
  } catch (err) {
    console.warn(`[prefix] Could not DM ${message.author.id}: ${err.message}`);
  }
}

/**
 * Run a prefix command when the message starts with the guild prefix.
 * @returns {Promise<boolean>} true when the message was a prefix command
 */
async function handlePrefixMessage(client, message) {
  if (!message?.guild || !message.author || message.author.bot) return false;
  if (!client?.user || message.author.id === client.user.id) return false;
  if (!message.content) return false;

  const config = getGuild(message.guild.id);
  const configuredPrefix = config.prefix;
  const autoModPrefix = /^vg!automod(?:\s|$)/i.test(message.content) ? 'vg!' : null;
  const prefix = configuredPrefix && message.content.startsWith(configuredPrefix)
    ? configuredPrefix
    : autoModPrefix;
  if (!prefix) return false;

  const body = message.content.slice(prefix.length).trim();
  if (!body) return false;

  const tokens = body.split(/\s+/).filter(Boolean);
  const name = (tokens.shift() || '').toLowerCase();
  if (!name) return false;

  const command = client.commands?.get(name);
  if (!command || typeof command.execute !== 'function') {
    await replyPrivate(message, ui.errorPanel(
      `Unknown command \`${prefix}${name}\`. Use \`/help\` to see every command.`,
    ));
    return true;
  }

  const meta = command.data.toJSON();
  const { options, defs, subcommand, subcommandGroup } = buildOptions(message.guild, meta.options, tokens);
  const adapter = createAdapter(client, message, meta.name, options);

  try {
    const tier = getTier(message.author.id);
    const required = typeof command.required === 'function' ? command.required(adapter) : 'owner';
    const permissions = message.member?.permissions;
    const isGuildAdmin = command.allowGuildAdmins && (
      permissions?.has?.(PermissionFlagsBits.Administrator)
      || permissions?.has?.(PermissionFlagsBits.ManageGuild)
    );
    if (!hasTier(tier, required) && !isGuildAdmin) {
      await replyPrivate(message, ui.noPermissionPanel());
      return true;
    }

    const missing = defs.filter((def) => def.required && !options.has(def.name));
    if (missing.length > 0) {
      await replyPrivate(message, ui.errorPanel(
        `Usage: \`${usageLine(prefix, meta.name, subcommand, defs, subcommandGroup)}\``,
      ));
      return true;
    }

    if (subcommand === null && Array.isArray(meta.options)
      && meta.options.some((option) => option.type === SUB_COMMAND || option.type === SUB_COMMAND_GROUP)) {
      await replyPrivate(message, ui.errorPanel(
        `Usage: \`${usageLine(prefix, meta.name, null, meta.options.map((def) => ({ name: def.name, required: true })))}\``,
      ));
      return true;
    }

    await command.execute(adapter, { client, tier });
    return true;
  } catch (err) {
    console.error(`[prefix] !${name} failed: ${err?.stack ?? err}`);
    await replyPrivate(message, ui.errorPanel(
      `The command failed: ${truncate(err.message, 300)}`,
    ));
    return true;
  }
}

module.exports = { handlePrefixMessage, buildOptions, createAdapter };
