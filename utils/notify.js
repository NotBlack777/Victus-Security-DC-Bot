'use strict';

/**
 * Send a DM to the Super Owner. Warnings are never posted to a server channel;
 * if the DM cannot be delivered the message is written to the console instead.
 *
 * @param {import('discord.js').Client} client
 * @param {object} payload A Components V2 message payload (see utils/ui.js)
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

function toJson(component) {
  if (!component) return null;
  return typeof component.toJSON === 'function' ? component.toJSON() : component;
}

/** Collect readable text from a Components V2 tree (text displays and button labels). */
function componentsToText(components, out = []) {
  for (const raw of components || []) {
    const component = toJson(raw);
    if (!component) continue;
    if (typeof component.content === 'string' && component.content.length > 0) {
      out.push(component.content);
    } else if (typeof component.label === 'string' && component.label.length > 0) {
      out.push(`[${component.label}]`);
    }
    if (Array.isArray(component.components)) componentsToText(component.components, out);
  }
  return out;
}

function describeToConsole(payload) {
  if (!payload) return;
  if (payload.content) console.log(`[notify] ${String(payload.content).slice(0, 2000)}`);
  const text = componentsToText(payload.components).join('\n');
  if (text) console.log(`[notify] ${text.slice(0, 4000)}`);
  // Backwards compatibility: print any legacy embeds that might still be passed.
  for (const embed of payload.embeds || []) {
    const data = toJson(embed);
    if (!data) continue;
    const title = data.title ? ` | ${data.title}` : '';
    const description = data.description ? `\n${data.description}` : '';
    console.log(`[notify] Embed${title}${description}`);
  }
}

module.exports = { dmSuperOwner, componentsToText };
