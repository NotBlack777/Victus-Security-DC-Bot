'use strict';

/**
 * Minimal structured logger.
 *
 * Every line gets an ISO timestamp, a level and a tag:
 *   2026-12-09T10:00:00.000Z INFO  [trap] ...
 *
 * Secrets are redacted before anything reaches the console, so a token can
 * never leak into panel logs through an error message.
 *
 * Set LOG_LEVEL=debug|info|warn|error to change the threshold.
 */

const native = {
  log: console.log.bind(console),
  warn: console.warn.bind(console),
  error: console.error.bind(console),
};

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const threshold = LEVELS[String(process.env.LOG_LEVEL || 'info').toLowerCase()] ?? LEVELS.info;

// Discord bot token shape: <base64 id>.<timestamp>.<hmac>
const TOKEN_PATTERN = /[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{20,}/g;

function redact(value) {
  let text = typeof value === 'string' ? value : String(value ?? '');

  const secret = (process.env.DISCORD_TOKEN || '').trim();
  if (secret.length >= 10) text = text.split(secret).join('[redacted token]');

  return text.replace(TOKEN_PATTERN, '[redacted token]');
}

function stringify(value) {
  if (value instanceof Error) return redact(value.stack || `${value.name}: ${value.message}`);
  if (typeof value === 'string') return redact(value);
  if (value === null || value === undefined) return String(value);
  if (typeof value === 'object') {
    try {
      return redact(JSON.stringify(value));
    } catch {
      return redact(String(value));
    }
  }
  return redact(String(value));
}

function write(level, args, useNative = false) {
  if (LEVELS[level] < threshold) return;
  const method = level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'log';
  const target = native[method];
  const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)}`;
  target(line, ...args.map(stringify));
  void useNative;
}

function createLogger(tag) {
  return {
    debug: (...args) => write('debug', [`[${tag}]`, ...args]),
    info: (...args) => write('info', [`[${tag}]`, ...args]),
    warn: (...args) => write('warn', [`[${tag}]`, ...args]),
    error: (...args) => write('error', [`[${tag}]`, ...args]),
  };
}

let installed = false;

/**
 * Add timestamps and levels to existing console.* calls. Safe to call twice.
 * Existing `[tag]` prefixes keep working.
 */
function installConsoleLogging() {
  if (installed) return;
  installed = true;

  const methods = [
    ['log', 'info'],
    ['info', 'info'],
    ['warn', 'warn'],
    ['error', 'error'],
    ['debug', 'debug'],
  ];

  for (const [method, level] of methods) {
    console[method] = (...args) => write(level, args);
  }
}

module.exports = { createLogger, installConsoleLogging, redact };
