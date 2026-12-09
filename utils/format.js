'use strict';

/** Truncate text safely for text components and log lines. */
function truncate(value, max = 500) {
  const text = typeof value === 'string' ? value : String(value ?? '');
  if (max <= 3) return text.slice(0, Math.max(0, max));
  if (text.length <= max) return text;
  return `${text.slice(0, max - 3)}...`;
}

/** Discord relative/full timestamp markup from milliseconds. */
function discordTimestamp(milliseconds, style = 'f') {
  if (!Number.isFinite(milliseconds)) return 'unknown';
  return `<t:${Math.floor(milliseconds / 1000)}:${style}>`;
}

function formatDuration(milliseconds) {
  const total = Math.max(0, Math.floor(Number(milliseconds) || 0));
  const seconds = Math.floor((total / 1000) % 60);
  const minutes = Math.floor((total / (1000 * 60)) % 60);
  const hours = Math.floor((total / (1000 * 60 * 60)) % 24);
  const days = Math.floor(total / (1000 * 60 * 60 * 24));

  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  if (!days && !hours) parts.push(`${seconds}s`);
  return parts.join(' ');
}

function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '0 MB';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
  const size = value / 1024 ** index;
  return `${size.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

module.exports = {
  truncate,
  discordTimestamp,
  formatDuration,
  formatBytes,
};
