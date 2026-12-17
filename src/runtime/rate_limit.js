"use strict";

class RateLimiter {
  constructor({ windowMs = 10_000, maxCommands = 5, blockMs = 30_000 } = {}) {
    this.windowMs = windowMs;
    this.maxCommands = maxCommands;
    this.blockMs = blockMs;
    this.hits = new Map();
    this.blockedUntil = new Map();
    this.cooldowns = new Map();
    this.warnedUntil = new Map();
  }

  // Peringatan hanya sekali per masa tunggu, supaya penolakan tidak diam
  // tetapi juga tidak membalas spam dengan spam.
  warnOnce(key, until, now) {
    if ((this.warnedUntil.get(key) || 0) > now) return false;
    this.warnedUntil.set(key, until);
    return true;
  }

  check(userJid, command, cooldownMs = 3_000, now = Date.now()) {
    const blockedUntil = this.blockedUntil.get(userJid) || 0;
    if (blockedUntil > now) {
      return {
        allowed: false,
        reason: "blocked",
        retryAfterMs: blockedUntil - now,
        warn: this.warnOnce(`${userJid}:blocked`, blockedUntil, now),
      };
    }

    const cooldownKey = `${userJid}:${command}`;
    const cooldownUntil = this.cooldowns.get(cooldownKey) || 0;
    if (cooldownUntil > now) {
      return {
        allowed: false,
        reason: "cooldown",
        retryAfterMs: cooldownUntil - now,
        warn: this.warnOnce(cooldownKey, cooldownUntil, now),
      };
    }

    const recent = (this.hits.get(userJid) || []).filter(
      (time) => now - time < this.windowMs,
    );
    recent.push(now);
    this.hits.set(userJid, recent);

    if (recent.length > this.maxCommands) {
      this.blockedUntil.set(userJid, now + this.blockMs);
      this.warnedUntil.set(`${userJid}:blocked`, now + this.blockMs);
      this.hits.delete(userJid);
      return { allowed: false, reason: "spam", retryAfterMs: this.blockMs, warn: true };
    }

    if (cooldownMs > 0) this.cooldowns.set(cooldownKey, now + cooldownMs);
    return { allowed: true };
  }
}

module.exports = { RateLimiter };
