'use strict';

const os = require('node:os');
const { version: discordVersion } = require('discord.js');
const { sleep } = require('./queue');

async function sampleCpu(durationMs = 150) {
  const startUsage = process.cpuUsage();
  const startTime = process.hrtime.bigint();
  await sleep(durationMs);
  const diff = process.cpuUsage(startUsage);
  const elapsedMicros = Number(process.hrtime.bigint() - startTime) / 1000;
  if (elapsedMicros <= 0) return 0;
  return ((diff.user + diff.system) / elapsedMicros) * 100;
}

/**
 * Collect system and library statistics for /ping and !ping.
 * @param {import('discord.js').Client} client
 * @param {{ apiLatency?: number|null }} options
 */
async function collectPingData(client, { apiLatency = null } = {}) {
  const cpuPercent = await sampleCpu();
  const memory = process.memoryUsage();

  return {
    apiLatency,
    wsLatency: Math.max(0, Math.round(client.ws?.ping ?? 0)),
    rss: memory.rss,
    heapUsed: memory.heapUsed,
    heapTotal: memory.heapTotal,
    cpuPercent,
    clientUptime: client.uptime ?? 0,
    processUptime: process.uptime() * 1000,
    nodeVersion: process.version,
    djsVersion: discordVersion,
    guildCount: client.guilds.cache.size,
    platform: `${process.platform}/${os.arch()}`,
    shardCount: client.shard?.count ?? 1,
  };
}

module.exports = { collectPingData };
