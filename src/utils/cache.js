'use strict';
/**
 * 内存 TTL 缓存（F2-14数据缓存策略）
 * 一期数据量小，进程内缓存即可；重启后自动回源。
 */
const store = new Map();

function set(key, value, ttlMs) {
  store.set(key, { value, expireAt: Date.now() + ttlMs });
}

function get(key) {
  const hit = store.get(key);
  if (!hit) return undefined;
  if (Date.now() > hit.expireAt) {
    store.delete(key);
    return undefined;
  }
  return hit.value;
}

/**
 * 包裹式缓存：命中直接返回，未命中执行 loader 并写入
 */
async function wrap(key, ttlMs, loader) {
  const hit = get(key);
  if (hit !== undefined) return hit;
  const value = await loader();
  if (value !== undefined && value !== null) set(key, value, ttlMs);
  return value;
}

function stats() {
  let alive = 0;
  const now = Date.now();
  for (const v of store.values()) if (v.expireAt > now) alive += 1;
  return { total: store.size, alive };
}

function clear() {
  store.clear();
}

/** 定期清理过期项，避免无限增长 */
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of store.entries()) if (v.expireAt <= now) store.delete(k);
}, 60 * 1000).unref();

// 常用 TTL（毫秒）
const TTL = {
  QUOTE: 60 * 1000, // 盘中快照 ≤60s
  SEARCH: 10 * 60 * 1000,
  KLINE: 30 * 60 * 1000, // 当日内复用
  FINANCE: 6 * 60 * 60 * 1000, // 按公告期变化，长缓存
  FUNDFLOW: 10 * 60 * 1000,
  NEWS: 30 * 60 * 1000, // 新闻 ≤30min
  HOLDER: 6 * 60 * 60 * 1000,
  INDEX: 5 * 60 * 1000,
  PEERS: 60 * 60 * 1000,
};

module.exports = { set, get, wrap, stats, clear, TTL };
