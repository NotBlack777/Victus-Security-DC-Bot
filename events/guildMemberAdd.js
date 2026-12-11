'use strict';

const { Events } = require('discord.js');
const automod = require('../utils/automod');

module.exports = {
  name: Events.GuildMemberAdd,
  async execute(client, member) {
    try {
      await automod.handleJoin(member);
    } catch (err) {
      console.error(`[guildMemberAdd] ${err?.stack ?? err}`);
    }
  },
};
