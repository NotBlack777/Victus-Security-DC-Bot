'use strict';

const { getGlobal } = require('./config');

const RANK = { none: 0, junior: 1, owner: 2, super: 3 };

/**
 * @param {string} userId
 * @returns {'super'|'owner'|'junior'|'none'}
 */
function getTier(userId) {
  if (!userId) return 'none';
  const id = String(userId);
  const superOwnerId = (process.env.SUPER_OWNER_ID || '').trim();
  if (superOwnerId && id === superOwnerId) return 'super';

  const global = getGlobal();
  if (global.owners.includes(id)) return 'owner';
  if (global.juniors.includes(id)) return 'junior';
  return 'none';
}

/**
 * @param {'super'|'owner'|'junior'|'none'} actual
 * @param {'super'|'owner'|'junior'|'view'} required
 */
function hasTier(actual, required = 'owner') {
  const needed = required === 'view' ? RANK.junior : RANK[required] ?? RANK.owner;
  return (RANK[actual] ?? 0) >= needed;
}

module.exports = { getTier, hasTier };
