'use strict';

const { Events } = require('discord.js');
const { getGuild, save } = require('../utils/config');
const { runPermissionCheck, sendPermissionReport } = require('../utils/permissions');

module.exports = {
  name: Events.GuildCreate,
  async execute(client, guild) {
    try {
      getGuild(guild.id);
      await save();
      console.log(`[guild] Joined ${guild.name} (${guild.id}) with ${guild.memberCount ?? '?'} member(s).`);

      const report = await runPermissionCheck(guild);
      await sendPermissionReport(client, report);
    } catch (err) {
      console.error(`[guildCreate] ${err?.stack ?? err}`);
    }
  },
};
