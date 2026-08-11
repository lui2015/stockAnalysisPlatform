'use strict';
/**
 * 数据聚合层（多源互备）
 *
 * DATA_MODE：
 *   live  - 仅使用真实数据源，全部失败即标记该项「数据暂不可用」
 *   mock  - 仅使用内置演示数据（离线开发 / 演示）
 *   auto  - 默认。真实数据源按优先级依次尝试，全部失败后回退演示数据并显著标注
 *
 * 每类数据都有自己的数据源优先级链，某一源不支持或失败会自动切换到下一源；
 * 优先级可通过环境变量 DS_PRIORITY_<方法名> 覆盖（逗号分隔，取值 eastmoney|sinaTencent）。
 */
const eastmoney = require('./eastmoney');
const sinaTencent = require('./sinaTencent');
const mock = require('./mock');
const logger = require('../utils/logger');
const { searchLocal } = require('./symbols');

const MODE = (process.env.DATA_MODE || 'auto').toLowerCase();

const PROVIDERS = { eastmoney, sinaTencent };

/**
 * 各类数据的默认数据源优先级
 * 说明：行情与K 线在部分网络环境下东财push2 域名不可达，故以腾讯/新浪优先；
 *      财务、资金流、公告仅东财提供。
 */
const DEFAULT_PRIORITY = {
  search: ['eastmoney', 'sinaTencent'],
  quote: ['sinaTencent', 'eastmoney'],
  kline: ['sinaTencent', 'eastmoney'],
  mainFinance: ['eastmoney'],
  balanceSheet: ['eastmoney'],
  fundFlow: ['eastmoney'],
  announcements: ['eastmoney'],
  marketOverview: ['sinaTencent', 'eastmoney'],
  peers: ['eastmoney', 'sinaTencent'],
  hotStocks: ['eastmoney', 'sinaTencent'],
};

function priorityOf(method) {
  const env = process.env[`DS_PRIORITY_${method.toUpperCase()}`];
  const list = (env ? env.split(',') : DEFAULT_PRIORITY[method] || ['eastmoney'])
    .map((s) => s.trim())
    .filter((s) => PROVIDERS[s]);
  return list.length ? list : ['eastmoney'];
}

/**
 * 单项取数：按优先级链尝试各数据源，必要时回退演示数据
 */
async function pick(method, args, { label }) {
  if (MODE === 'mock') {
    const r = await mock[method](...args);
    return { ...r, degraded: false, mocked: true, label };
  }

  const tried = [];
  for (const name of priorityOf(method)) {
    let r;
    try {
      r = await PROVIDERS[name][method](...args);
    } catch (e) {
      r = { ok: false, error: String(e.message || e) };
    }
    if (r.ok) {
      return { ...r, degraded: tried.length > 0, mocked: false, label, provider: name, tried };
    }
    tried.push({ provider: name, error: r.error });
  }

  if (MODE === 'auto') {
    logger.warn('全部数据源失败，回退演示数据', { label, method, tried });
    try {
      const m = await mock[method](...args);
      return { ...m, degraded: true, mocked: true, label, tried };
    } catch (e) {
      return { ok: false, data: null, error: String(e.message || e), degraded: true, label, tried };
    }
  }

  return {
    ok: false,
    data: null,
    error: tried.map((t) => `${t.provider}: ${t.error}`).join('; '),
    degraded: true,
    label,
    tried,
  };
}

async function search(query, limit = 8) {
  const r = await pick('search', [query, limit], { label: '标的搜索' });
  if (r.ok && r.data?.length) return r;
  // 最终兜底：本地字典（保证搜索永远可用）
  const local = searchLocal(query, limit).map((d) => ({ ...d, isST: false }));
  return {
    ok: true,
    data: local,
    source: '本地字典',
    mocked: true,
    degraded: true,
    label: '标的搜索',
  };
}

async function hotStocks(limit = 12) {
  return pick('hotStocks', [limit], { label: '热门股票' });
}

async function marketOverview() {
  return pick('marketOverview', [], { label: '大盘与指数' });
}

/**
 * 一次性拉取分析所需的全部数据
 * @param {string} symbol 形如 600519.SH
 * @param {{deep?:boolean}} opts deep=true 时额外拉取同业与周线
 */
async function fetchBundle(symbol, { deep = false } = {}) {
  const started = Date.now();
  const tasks = {
    quote: pick('quote', [symbol], { label: '行情快照' }),
    klineDaily: pick('kline', [symbol, { klt: 101, limit: 250 }], { label: '日 K 线' }),
    mainFinance: pick('mainFinance', [symbol], { label: '主要财务指标' }),
    balance: pick('balanceSheet', [symbol], { label: '资产负债表' }),
    fundFlow: pick('fundFlow', [symbol, 20], { label: '资金流向' }),
    announcements: pick('announcements', [symbol, 30], { label: '公司公告' }),
    market: pick('marketOverview', [], { label: '大盘与指数' }),
  };
  if (deep) {
    tasks.peers = pick('peers', [symbol, 5], { label: '同业对比' });
    tasks.klineWeekly = pick('kline', [symbol, { klt: 102, limit: 120 }], { label: '周 K 线' });
  }

  const keys = Object.keys(tasks);
  const settled = await Promise.all(keys.map((k) => tasks[k]));
  const bundle = {};
  keys.forEach((k, i) => {
    bundle[k] = settled[i];
  });

  const total = keys.length;
  const available = keys.filter((k) => bundle[k].ok).length;
  const anyMocked = keys.some((k) => bundle[k].mocked);
  const sources = [];
  const seen = new Set();
  for (const k of keys) {
    const name = bundle[k].source || '未知来源';
    if (!seen.has(name)) {
      seen.add(name);
      sources.push({ name, asOf: bundle[k].asOf || null });
    }
  }

  // 行情缺少财务快照字段时（腾讯源），用财务报表补齐，保证下游计算口径完整
  if (bundle.quote.ok && bundle.mainFinance.ok && bundle.mainFinance.data?.length) {
    const q = bundle.quote.data;
    const f = bundle.mainFinance.data[0];
    if (q.roe === null || q.roe === undefined) q.roe = f.roeWeighted;
    if (q.revenue === null || q.revenue === undefined) q.revenue = f.revenue;
    if (q.revenueYoY === null || q.revenueYoY === undefined) q.revenueYoY = f.revenueYoY;
    if (q.netProfit === null || q.netProfit === undefined) q.netProfit = f.netProfit;
    if (q.netProfitYoY === null || q.netProfitYoY === undefined) q.netProfitYoY = f.netProfitYoY;
    if (q.grossMargin === null || q.grossMargin === undefined) q.grossMargin = f.grossMargin;
    if (q.debtRatio === null || q.debtRatio === undefined) q.debtRatio = f.debtRatio;
    if ((q.ps === null || q.ps === undefined) && q.marketCap && f.revenue) q.ps = q.marketCap / f.revenue;
  }

  return {
    symbol,
    bundle,
    meta: {
      mode: MODE,
      mocked: anyMocked,
      dataCompleteness: `${available}/${total}`,
      availableCount: available,
      totalCount: total,
      unavailable: keys.filter((k) => !bundle[k].ok).map((k) => bundle[k].label),
      providers: Object.fromEntries(keys.map((k) => [bundle[k].label, bundle[k].provider || (bundle[k].mocked ? 'mock' : 'none')])),
      sources,
      fetchMs: Date.now() - started,
      asOf: new Date().toISOString(),
    },
  };
}

async function healthProbe() {
  if (MODE === 'mock') return { mode: MODE, ok: true, error: null, providers: {} };
  const results = {};
  for (const [name, p] of Object.entries(PROVIDERS)) {
    try {
      results[name] = await p.healthProbe();
    } catch (e) {
      results[name] = { ok: false, error: String(e.message || e) };
    }
  }
  const anyOk = Object.values(results).some((r) => r.ok);
  return {
    mode: MODE,
    ok: anyOk,
    error: anyOk ? null : '全部数据源不可用（auto 模式下将使用演示数据）',
    providers: results,
  };
}

module.exports = { MODE, search, hotStocks, marketOverview, fetchBundle, healthProbe, DEFAULT_PRIORITY };
