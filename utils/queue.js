'use strict';

function sleep(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, Number(milliseconds) || 0));
  });
}

/**
 * Runs tasks one after another, optionally waiting between tasks. Used so a
 * raid of hundreds of spam bots is processed in sequence instead of hammering
 * the REST API in parallel.
 */
class SerialQueue {
  constructor({ delayMs = 0, name = 'queue' } = {}) {
    this.delayMs = Math.max(0, Number(delayMs) || 0);
    this.name = name;
    this.tasks = [];
    this.running = false;
  }

  get pending() {
    return this.tasks.length + (this.running ? 1 : 0);
  }

  /**
   * @template T
   * @param {() => Promise<T>} task
   * @returns {Promise<T>}
   */
  enqueue(task) {
    return new Promise((resolve, reject) => {
      this.tasks.push({ task, resolve, reject });
      this._pump();
    });
  }

  async _pump() {
    if (this.running) return;
    this.running = true;

    try {
      while (this.tasks.length > 0) {
        const { task, resolve, reject } = this.tasks.shift();
        try {
          resolve(await task());
        } catch (err) {
          reject(err);
        }
        if (this.tasks.length > 0 && this.delayMs > 0) await sleep(this.delayMs);
      }
    } finally {
      this.running = false;
    }
  }
}

module.exports = { SerialQueue, sleep };
