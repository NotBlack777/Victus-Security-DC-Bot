'use strict';

/**
 * Send a DM to the Super Owner. Warnings are never posted to a server channel;
 * if the DM cannot be delivered the message is written to the console instead.
 *
 * @param {import('discord.js').Client} client
 * @param {{ content?: string, embeds?: import('discord.js').EmbedBuilder[] }} payload
 * @returns {Promise<boolean>} true when the DM was delivered
 */
async function dmSuperOwner(client, payload) {
  const superOwnerId = (process.env.SUPER_OWNER_ID || '').trim();
  if (!superOwnerId) {
    console.warn('[notify] SUPER_OWNER_ID is not configured; message not delivered.');
    describeToConsole(payload);
    return false;
  }

  try {
    const user = client.users.cache.get(superOwnerId)
      || await client.users.fetch(superOwnerId).catch(() => null);
    if (!user) throw new Error('Super Owner user could not be fetched');
    await user.send(payload);
    return true;
  } catch (err) {
    console.warn(`[notify] Could not DM the Super Owner: ${err.message}`);
    describeToConsole(payload);
    return false;
  }
}

function describeToConsole(payload) {
  if (!payload) return;
  if (payload.content) console.log(`[notify] ${String(payload.content).slice(0, 2000)}`);
  for (const embed of payload.embeds || []) {
    const data = typeof embed.toJSON === 'function' ? embed.toJSON() : embed;
    if (!data) continue;
    const title = data.title ? ` | ${data.title}` : '';
    const description = data.description ? `\n${data.description}` : '';
    console.log(`[notify] Embed${title}${description}`);
    for (const field of data.fields || []) {
      console.log(`[notify] ${field.name}: ${field.value}`);
    }
  }
}

module.exports = { dmSuperOwner };
