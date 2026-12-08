'use strict';

const SNOWFLAKE = /^\d{17,20}$/;

function cleanId(value) {
  const id = String(value ?? '').trim();
  // Accept raw IDs and <#123>, <@123>, <@&123> mentions.
  const match = id.match(/\d{17,20}/);
  return match ? match[0] : null;
}

async function fetchTextChannel(guild, channelId) {
  const id = cleanId(channelId);
  if (!id || !guild) return null;
  let channel = guild.channels.cache.get(id);
  if (!channel) channel = await guild.channels.fetch(id).catch(() => null);
  if (!channel || typeof channel.isTextBased !== 'function' || !channel.isTextBased()) return null;
  return channel;
}

async function fetchRole(guild, roleId) {
  const id = cleanId(roleId);
  if (!id || !guild) return null;
  let role = guild.roles.cache.get(id);
  if (!role) role = await guild.roles.fetch(id).catch(() => null);
  return role || null;
}

async function fetchUser(client, userId) {
  const id = cleanId(userId);
  if (!id) return null;
  const cached = client.users.cache.get(id);
  if (cached) return cached;
  return client.users.fetch(id).catch(() => null);
}

module.exports = { cleanId, fetchTextChannel, fetchRole, fetchUser };
