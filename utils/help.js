'use strict';

/**
 * The command catalog used by `/help`, the `!help` DM reply and the help menu.
 *
 * The descriptions and option names come from the command modules themselves,
 * so the help text can never drift away from the registered commands. Only the
 * grouping order and the access labels live here.
 */

const GROUPS = [
  {
    key: 'start',
    label: 'Start here',
    description: 'Configure the bot once, then check that it is healthy.',
    names: ['help', 'setup', 'status', 'ping'],
  },
  {
    key: 'trap',
    label: 'Trap control',
    description: 'Switch the trap, choose where it watches and see what it caught.',
    names: ['toggle', 'banchannel', 'embed', 'triggermode', 'logchannel', 'stats', 'resetstats'],
  },
  {
    key: 'access',
    label: 'Access',
    description: 'Choose who is exempt from the trap and who may run commands.',
    names: ['whitelist', 'owner', 'junior', 'permcheck'],
  },
  {
    key: 'settings',
    label: 'Settings',
    description: 'Optional per-server settings.',
    names: ['prefix'],
  },
  {
    key: 'automod',
    label: 'AutoMod',
    description: 'Tune AutoMod modules, thresholds, exemptions and strikes.',
    names: ['automod'],
  },
];

/** Short access label per command, matched to utils/tiers.js. */
const ACCESS = {
  help: 'Junior and above',
  status: 'Junior and above',
  ping: 'Junior and above',
  stats: 'Junior and above',
  setup: 'Owner and above',
  permcheck: 'Owner and above',
  toggle: 'Owner and above',
  banchannel: 'Owner and above (view: Junior and above)',
  embed: 'Owner and above',
  triggermode: 'Owner and above (view: Junior and above)',
  logchannel: 'Owner and above (view: Junior and above)',
  resetstats: 'Owner and above',
  prefix: 'Owner and above (view: Junior and above)',
  whitelist: 'Owner and above (view: Junior and above)',
  owner: 'Super Owner only',
  junior: 'Super Owner only',
  automod: 'Server owner/admin or bot owner',
};

/** Every slash command name in menu order. */
const NAMES = GROUPS.flatMap((group) => group.names);

const SUB_COMMAND = 1;
const SUB_COMMAND_GROUP = 2;

/** `<name>` when required, `[name]` otherwise; choices are shown inline. */
function optionToken(option) {
  const choices = Array.isArray(option.choices) && option.choices.length > 0
    ? `${option.name}: ${option.choices.map((choice) => choice.name).join('|')}`
    : option.name;
  return option.required ? `<${choices}>` : `[${choices}]`;
}

function optionsOf(definitions = []) {
  return definitions.map(optionToken).join(' ');
}

/**
 * Build one usage line per command or subcommand, from the registered options.
 * @param {object} json slash command JSON
 */
function usageLines(json) {
  const top = Array.isArray(json.options) ? json.options : [];
  if (top.some((option) => option.type === SUB_COMMAND || option.type === SUB_COMMAND_GROUP)) {
    return top.flatMap((entry) => {
      if (entry.type === SUB_COMMAND_GROUP) {
        return (entry.options || []).map((sub) => `/${json.name} ${entry.name} ${sub.name} ${optionsOf(sub.options)}`.trim());
      }
      return [`/${json.name} ${entry.name} ${optionsOf(entry.options)}`.trim()];
    });
  }
  return [`/${json.name} ${optionsOf(top)}`.trim()];
}

/**
 * Build the grouped catalog from the loaded commands.
 * @param {import('discord.js').Client} client
 * @returns {{ groups: Array<object>, entries: Array<object>, total: number }}
 */
function buildCatalog(client) {
  const commands = client?.commands;
  const groups = GROUPS.map((group) => ({ ...group, commands: [] }));
  const entries = [];

  if (!commands || typeof commands.get !== 'function') {
    return { groups, entries, total: 0 };
  }

  for (const group of groups) {
    for (const name of group.names) {
      const command = commands.get(name);
      if (!command?.data) continue;
      const json = command.data.toJSON();
      const entry = {
        name,
        description: json.description ?? '',
        usage: usageLines(json),
        access: ACCESS[name] ?? 'Owner and above',
        group: group.key,
      };
      group.commands.push(entry);
      entries.push(entry);
    }
  }

  return { groups, entries, total: entries.length };
}

module.exports = { GROUPS, ACCESS, NAMES, buildCatalog, usageLines };
