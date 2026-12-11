'use strict';

const {
  SlashCommandBuilder,
  InteractionContextType,
  PermissionFlagsBits,
  ButtonStyle,
} = require('discord.js');
const { getGuild, touch, save } = require('../utils/config');
const { getTier } = require('../utils/tiers');
const { confirmPrompt } = require('../utils/confirm');
const automod = require('../utils/automod');
const ui = require('../utils/ui');

const MODULES = [
  ['anti_spam', 'Anti-spam'],
  ['anti_link', 'Anti-link'],
  ['bad_words', 'Bad words'],
  ['caps', 'Caps'],
  ['emoji', 'Emoji spam'],
  ['zalgo', 'Zalgo spam'],
  ['mentions', 'Mass mentions'],
  ['scam', 'Scam detection'],
  ['raid', 'Anti-raid'],
];
const moduleChoices = MODULES.map(([value, name]) => ({ name, value }));

function isAuthorized(interaction) {
  const tier = getTier(interaction.user?.id);
  if (tier === 'super' || tier === 'owner') return true;
  const permissions = interaction.memberPermissions ?? interaction.member?.permissions;
  return Boolean(permissions?.has?.(PermissionFlagsBits.Administrator)
    || permissions?.has?.(PermissionFlagsBits.ManageGuild));
}

function privateReply(interaction, panel) {
  return interaction.reply(ui.message(panel, { ephemeral: true }));
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('automod')
    .setDescription('Configure Victus Guard AutoMod')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((subcommand) => subcommand
      .setName('status')
      .setDescription('Show every AutoMod module and its current state'))
    .addSubcommand((subcommand) => subcommand
      .setName('toggle')
      .setDescription('Toggle a module or the master switch')
      .addStringOption((option) => option.setName('module').setDescription('Module or master switch').setRequired(true)
        .addChoices({ name: 'Master switch', value: 'all' }, ...moduleChoices))
      .addStringOption((option) => option.setName('state').setDescription('Turn on or off').setRequired(true)
        .addChoices({ name: 'on', value: 'on' }, { name: 'off', value: 'off' })))
    .addSubcommand((subcommand) => subcommand
      .setName('config')
      .setDescription('Open a module panel or set one module value')
      .addStringOption((option) => option.setName('module').setDescription('Module to configure').setRequired(true).addChoices(...moduleChoices))
      .addStringOption((option) => option.setName('setting').setDescription('Setting name (for example messages, seconds, action)'))
      .addStringOption((option) => option.setName('value').setDescription('New setting value')))
    .addSubcommandGroup((group) => group
      .setName('words')
      .setDescription('Manage the custom bad-word list')
      .addSubcommand((subcommand) => subcommand
        .setName('add').setDescription('Add a word or wildcard pattern')
        .addStringOption((option) => option.setName('word').setDescription('Word or pattern (use * as wildcard)').setRequired(true)))
      .addSubcommand((subcommand) => subcommand
        .setName('remove').setDescription('Remove a word or wildcard pattern')
        .addStringOption((option) => option.setName('word').setDescription('Word or pattern').setRequired(true)))
      .addSubcommand((subcommand) => subcommand.setName('list').setDescription('View configured words'))
      .addSubcommand((subcommand) => subcommand.setName('clear').setDescription('Clear the entire word list')))
    .addSubcommandGroup((group) => group
      .setName('domains')
      .setDescription('Manage allowed link domains')
      .addSubcommand((subcommand) => subcommand
        .setName('add').setDescription('Allow a domain and its subdomains')
        .addStringOption((option) => option.setName('domain').setDescription('Domain such as example.com').setRequired(true)))
      .addSubcommand((subcommand) => subcommand
        .setName('remove').setDescription('Remove a domain from the allowlist')
        .addStringOption((option) => option.setName('domain').setDescription('Domain to remove').setRequired(true)))
      .addSubcommand((subcommand) => subcommand.setName('list').setDescription('View allowed domains')))
    .addSubcommandGroup((group) => group
      .setName('strikes')
      .setDescription('View or clear a member strike record')
      .addSubcommand((subcommand) => subcommand
        .setName('view').setDescription('View active strikes')
        .addUserOption((option) => option.setName('user').setDescription('Member').setRequired(true)))
      .addSubcommand((subcommand) => subcommand
        .setName('clear').setDescription('Clear strikes after confirmation')
        .addUserOption((option) => option.setName('user').setDescription('Member').setRequired(true))))
    .addSubcommand((subcommand) => subcommand
      .setName('logs')
      .setDescription('Set the AutoMod log channel (uses the existing log channel)')
      .addChannelOption((option) => option.setName('channel').setDescription('Channel for AutoMod action logs').setRequired(true))),

  required: () => 'owner',
  allowGuildAdmins: true,

  async execute(interaction) {
    try {
      if (!isAuthorized(interaction)) {
        await privateReply(interaction, ui.automodErrorPanel('You need Manage Server or Administrator permission to configure AutoMod.', 'Permission denied'));
        return;
      }

      const guild = interaction.guild;
      const config = getGuild(guild.id);
      const automodConfig = config.automod;
      const group = interaction.options.getSubcommandGroup(false);
      const subcommand = interaction.options.getSubcommand();

      if (group === 'words') {
        if (subcommand === 'add' || subcommand === 'remove') {
          const result = await automod.changeWord(guild.id, interaction.options.getString('word', true), subcommand === 'remove');
          await privateReply(interaction, ui.automodResultPanel(result));
          return;
        }
        if (subcommand === 'list') {
          const words = automodConfig.modules.bad_words.words;
          await privateReply(interaction, ui.automodInfoPanel(
            'Bad-word list',
            `${words.length} configured word(s).`,
            words.length ? words.map((word) => ui.field('Word', word)) : ['No words are configured.'],
          ));
          return;
        }
        const words = automodConfig.modules.bad_words.words;
        const confirmed = await confirmPrompt(interaction, {
          title: 'Clear the bad-word list?',
          description: `This permanently removes all ${words.length} configured word(s).`,
          confirmLabel: 'Clear word list',
          confirmStyle: ButtonStyle.Secondary,
          automodCard: true,
        });
        if (!confirmed) return;
        const count = await automod.clearWords(guild.id);
        await interaction.editReply(ui.message(ui.automodSuccessPanel(`Cleared ${count} configured word(s).`)));
        return;
      }

      if (group === 'domains') {
        if (subcommand === 'list') {
          const domains = automodConfig.allowedDomains;
          await privateReply(interaction, ui.automodInfoPanel(
            'Allowed domains',
            `${domains.length} allowed domain(s).`,
            domains.length ? domains.map((domain) => ui.field('Domain', domain)) : ['No domains are allowed yet.'],
          ));
          return;
        }
        const result = subcommand === 'add'
          ? await automod.addDomain(guild.id, interaction.options.getString('domain', true))
          : await automod.removeDomain(guild.id, interaction.options.getString('domain', true));
        await privateReply(interaction, ui.automodResultPanel(result));
        return;
      }

      if (group === 'strikes') {
        const target = interaction.options.getUser('user', true);
        if (subcommand === 'view') {
          const strikes = automod.viewStrikes(guild.id, target.id);
          const lines = strikes.length
            ? strikes.map((strike, index) => `${index + 1}. ${strike.module} · <t:${Math.floor(strike.at / 1000)}:R>`).join('\n')
            : 'No active strikes.';
          await privateReply(interaction, ui.automodInfoPanel(
            `Strikes · ${target.username}`,
            `${strikes.length} active strike(s), expiring after ${automodConfig.strikeExpiryHours} hour(s).`,
            strikes.length
              ? strikes.map((strike, index) => ui.field(
                `Strike ${index + 1}`,
                `${strike.module} · <t:${Math.floor(strike.at / 1000)}:R>`,
              ))
              : [lines],
          ));
          return;
        }
        const confirmed = await confirmPrompt(interaction, {
          title: `Clear ${target.username}'s strikes?`,
          description: 'This permanently resets the selected member’s strike record.',
          confirmLabel: 'Clear strikes',
          confirmStyle: ButtonStyle.Secondary,
          automodCard: true,
        });
        if (!confirmed) return;
        await automod.clearStrikes(guild.id, target.id);
        await interaction.editReply(ui.message(ui.automodSuccessPanel(`Cleared ${target.username}'s strike record.`)));
        return;
      }

      if (subcommand === 'status') {
        const rows = MODULES.map(([name, label]) => {
          const module = automodConfig.modules[name];
          return ui.field(label, `${module.enabled ? 'ON' : 'OFF'} · action ${module.action} · ${automodConfig.stats.actionedByModule[name]} actioned`);
        });
        await privateReply(interaction, ui.automodInfoPanel(
          `AutoMod · ${automodConfig.enabled ? 'ON' : 'OFF'}`,
          `Master switch: ${automodConfig.enabled ? 'ON' : 'OFF'}.`,
          rows,
        ));
        return;
      }

      if (subcommand === 'toggle') {
        const name = interaction.options.getString('module', true);
        const enabled = interaction.options.getString('state', true) === 'on';
        if (name === 'all') {
          await automod.setEnabled(guild.id, enabled, interaction.client);
          await privateReply(interaction, ui.automodSuccessPanel(`AutoMod master switch is now ${enabled ? 'ON' : 'OFF'}.`, 'AutoMod updated'));
          return;
        }
        if (!await automod.setModuleEnabled(guild.id, name, enabled)) {
          await privateReply(interaction, ui.automodErrorPanel('Could not save this module state to persistent config.'));
          return;
        }
        await privateReply(interaction, ui.automodSuccessPanel(`${automod.LABELS[name]} is now ${enabled ? 'ON' : 'OFF'}.`, 'Module updated'));
        return;
      }

      if (subcommand === 'config') {
        const name = interaction.options.getString('module', true);
        const setting = interaction.options.getString('setting');
        const value = interaction.options.getString('value');
        if (setting || value) {
          if (!setting || value === null) {
            await privateReply(interaction, ui.automodErrorPanel('Provide both `setting` and `value`.'));
            return;
          }
          const result = await automod.setModuleSetting(guild.id, name, setting, value);
          await privateReply(interaction, ui.automodResultPanel(result));
          return;
        }
        await privateReply(interaction, ui.automodPanel(
          automodConfig,
          guild.id,
          interaction.user.id,
          name,
          { showExemptionSelectors: !interaction.dmMode },
        ));
        return;
      }

      if (subcommand === 'logs') {
        const channel = interaction.options.getChannel('channel', true);
        if (!channel.isTextBased?.()) {
          await privateReply(interaction, ui.automodErrorPanel('Choose a text-based channel.'));
          return;
        }
        config.logChannelId = channel.id;
        touch(config);
        if (!await save()) throw new Error('The log channel could not be saved.');
        await privateReply(interaction, ui.automodSuccessPanel(`AutoMod action logs will use <#${channel.id}>. Trap logs continue to use this same channel.`));
      }
    } catch (err) {
      console.error(`[automod command] ${err?.stack ?? err}`);
      const panel = ui.automodErrorPanel('AutoMod command failed. Details were recorded in the bot log.');
      if (interaction.replied || interaction.deferred) await interaction.followUp(ui.message(panel, { ephemeral: true })).catch(() => {});
      else await privateReply(interaction, panel).catch(() => {});
    }
  },
};
