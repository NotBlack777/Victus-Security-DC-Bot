'use strict';

const { Events } = require('discord.js');

module.exports = {
  name: Events.Error,
  async execute(client, error) {
    console.error('[client] Gateway error:', error?.stack ?? error);
  },
};
