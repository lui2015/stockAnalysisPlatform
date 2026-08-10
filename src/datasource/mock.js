'use strict';
/**
 * 离线演示 / 兜底数据源（DATA_MODE=mock，或线上数据源全部不可用时用于自检）
 *
 * 特点：以标的代码为随机种子，同一标的每次生成完全相同的数据，
 * 保证「同一标的重复分析结果可复现」（验收标准第9 条）。
 */
const { findByCode, codeOf, marketLabel } = require('./symbols');

function seedOf(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 确定性伪随机 */
function rngOf(seed) {
  let s = seed || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

function ok(data) {
  return { ok: true, data, source: '内置演示数据', asOf: new Date().toISOString() };
}

function profileOf(symbol) {
  const code = codeOf(symbol);
  const dict = findByCode(code);
  const rnd = rngOf(seedOf(code));
  // 用种子决定这只股票的"体质"，让不同标的呈现出差异化结论
  const quality = rnd(); // 0-1，公司质地
  const valuation = rnd(); // 0-1，估值高低
  const riskiness = rnd(); // 0-1，风险程度
  return {
    code,
    name: dict?.name || `演示股票${code}`,
    industry: dict?.industry || '综合',
    market: marketLabel(code),
    quality,
    valuation,
    riskiness,
    rnd,
  };
}

function mockQuote(symbol) {
  const p = profileOf(symbol);
  const base = 8 + Math.round(p.quality * 1600) / 10;
  const changePct = Math.round((p.rnd() * 8 - 4) * 100) / 100;
  const price = Math.round(base * 100) / 100;
  const shares = Math.round((2e8 + p.rnd() * 3e9) / 1e4) * 1e4;
  const revenue = Math.round(price * shares * (0.2 + p.quality * 0.6));
  return ok({
    code: p.code,
    name: p.name,
    price,
    high: Math.round(price * 1.02 * 100) / 100,
    low: Math.round(price * 0.98 * 100) / 100,
    open: Math.round(price * 0.995 * 100) / 100,
    preClose: Math.round((price / (1 + changePct / 100)) * 100) / 100,
    volume: Math.round(1e5 + p.rnd() * 5e6),
    amount: Math.round(price * (1e5 + p.rnd() * 5e6) * 100),
    volumeRatio: Math.round((0.6 + p.rnd() * 1.8) * 100) / 100,
    change: Math.round(price * (changePct / 100) * 100) / 100,
    changePct,
    amplitude: Math.round((1 + p.rnd() * 5) * 100) / 100,
    turnoverRate: Math.round((0.3 + p.rnd() * 4) * 100) / 100,
    totalShares: shares,
    floatShares: Math.round(shares * (0.5 + p.rnd() * 0.5)),
    marketCap: Math.round(price * shares),
    floatCap: Math.round(price * shares * 0.7),
    industry: p.industry,
    peDynamic: Math.round((8 + p.valuation * 70) * 100) / 100,
    peStatic: Math.round((9 + p.valuation * 75) * 100) / 100,
    peTTM: Math.round((8.5 + p.valuation * 72) * 100) / 100,
    pb: Math.round((0.8 + p.valuation * 9) * 100) / 100,
    ps: Math.round((1 + p.valuation * 8) * 100) / 100,
    roe: Math.round((2 + p.quality * 28) * 100) / 100,
    revenue,
    revenueYoY: Math.round((p.quality * 40 - 8) * 100) / 100,
    netProfit: Math.round(revenue * (0.03 + p.quality * 0.3)),
    netProfitYoY: Math.round((p.quality * 45 - 12) * 100) / 100,
    grossMargin: Math.round((12 + p.quality * 70) * 100) / 100,
    debtRatio: Math.round((15 + (1 - p.quality) * 60) * 100) / 100,
    isST: /^(600|000)999/.test(p.code),
    suspended: false,
  });
}

function mockKline(symbol, { limit = 250 } = {}) {
  const p = profileOf(symbol);
  const q = mockQuote(symbol).data;
  const bars = [];
  // 从当前价倒推，最后一根收盘价等于快照价，保证数据自洽
  const trend = (p.quality - 0.5) * 0.0012 + (p.valuation - 0.5) * 0.0008;
  let price = q.price / (1 + trend) ** limit;
  const start = new Date();
  start.setDate(start.getDate() - Math.round(limit * 1.45));
  for (let i = 0; i < limit; i += 1) {
    const d = new Date(start.getTime() + i * 1.45 * 86400000);
    const day = d.getDay();
    if (day === 0 || day === 6) continue;
    const shock = (p.rnd() - 0.5) * 0.045;
    const prev = price;
    price = Math.max(1, price * (1 + trend + shock));
    const open = Math.round(prev * (1 + (p.rnd() - 0.5) * 0.01) * 100) / 100;
    const close = Math.round(price * 100) / 100;
    bars.push({
      date: d.toISOString().slice(0, 10),
      open,
      close,
      high: Math.round(Math.max(open, close) * (1 + p.rnd() * 0.02) * 100) / 100,
      low: Math.round(Math.min(open, close) * (1 - p.rnd() * 0.02) * 100) / 100,
      volume: Math.round(2e5 + p.rnd() * 3e6),
      amount: Math.round(close * (2e5 + p.rnd() * 3e6) * 100),
      amplitude: Math.round(p.rnd() * 5 * 100) / 100,
      changePct: Math.round(((close - open) / open) * 10000) / 100,
      change: Math.round((close - open) * 100) / 100,
      turnoverRate: Math.round(p.rnd() * 4 * 100) / 100,
    });
  }
  if (bars.length) bars[bars.length - 1].close = q.price;
  return ok(bars);
}

function mockMainFinance(symbol) {
  const p = profileOf(symbol);
  const rows = [];
  const baseRevenue = 5e9 + p.quality * 2e11;
  const growth = 0.02 + p.quality * 0.22;
  const year = new Date().getFullYear();
  for (let i = 0; i < 20; i += 1) {
    const back = i;
    const y = year - Math.floor(back / 4) - 1;
    const q = 4 - (back % 4);
    const factor = (1 + growth) ** -Math.floor(back / 4);
    const revenue = Math.round(baseRevenue * factor * (q / 4));
    const netMargin = 3 + p.quality * 35 + (p.rnd() - 0.5) * 2;
    rows.push({
      reportDate: `${y}-${String(q * 3).padStart(2, '0')}-${q === 1 || q === 4 ? '31' : '30'}`,
      reportType: q === 4 ? '年报' : `${q}季报`,
      eps: Math.round(((revenue * netMargin) / 100 / 1e9) * 100) / 100,
      bps: Math.round((3 + p.quality * 40) * 100) / 100,
      revenue,
      revenueYoY: Math.round((growth * 100 + (p.rnd() - 0.5) * 8) * 100) / 100,
      netProfit: Math.round((revenue * netMargin) / 100),
      netProfitYoY: Math.round((growth * 110 + (p.rnd() - 0.5) * 12) * 100) / 100,
      deductedProfit: Math.round((revenue * netMargin * 0.93) / 100),
      deductedProfitYoY: Math.round((growth * 105 + (p.rnd() - 0.5) * 12) * 100) / 100,
      roeWeighted: Math.round((2 + p.quality * 28) * 100) / 100,
      roeDeducted: Math.round((1.6 + p.quality * 26) * 100) / 100,
      roa: Math.round((1 + p.quality * 15) * 100) / 100,
      grossMargin: Math.round((12 + p.quality * 70) * 100) / 100,
      netMargin: Math.round(netMargin * 100) / 100,
      debtRatio: Math.round((15 + (1 - p.quality) * 60) * 100) / 100,
      currentRatio: Math.round((0.8 + p.quality * 3) * 100) / 100,
      quickRatio: Math.round((0.5 + p.quality * 2.5) * 100) / 100,
      cashFlowPerShare: Math.round((0.2 + p.quality * 8) * 100) / 100,
      // 经营现金流/营收，倍数口径（与真实数据源保持一致）
      opCashToRevenueRatio: Math.round((0.05 + p.quality * 0.45) * 1000) / 1000,
      receivableTurnoverDays: Math.round(10 + (1 - p.quality) * 160),
      inventoryTurnoverDays: Math.round(20 + (1 - p.quality) * 300),
      assetTurnover: Math.round((0.2 + p.quality * 1.2) * 100) / 100,
      equityMultiplier: Math.round((1.2 + (1 - p.quality) * 3) * 100) / 100,
    });
  }
  return ok(rows);
}

function mockBalance(symbol) {
  const p = profileOf(symbol);
  const q = mockQuote(symbol).data;
  const equity = Math.round(q.marketCap / (q.pb || 2));
  const rows = [];
  // 按真实披露节奏生成最近 6 个半年度报告期（倒序），保证「去年同期」可比
  const now = new Date();
  let py = now.getFullYear();
  let pm = now.getMonth() + 1 >= 7 ? 6 : 12;
  if (pm === 12) py -= 1;
  for (let i = 0; i < 6; i += 1) {
    const f = 1 - i * 0.08;
    rows.push({
      reportDate: `${py}-${pm === 6 ? '06-30' : '12-31'}`,
      monetaryFunds: Math.round(equity * (0.1 + p.quality * 0.35) * f),
      accountsReceivable: Math.round(equity * (0.05 + (1 - p.quality) * 0.4) * f),
      inventory: Math.round(equity * (0.05 + (1 - p.quality) * 0.35) * f),
      goodwill: Math.round(equity * p.riskiness * 0.55 * f),
      shortLoan: Math.round(equity * p.riskiness * 0.5 * f),
      longLoan: Math.round(equity * p.riskiness * 0.3 * f),
      nonCurrentDueOneYear: Math.round(equity * p.riskiness * 0.06 * f),
      totalAssets: Math.round(equity * (1.5 + p.riskiness * 2.5) * f),
      totalLiab: Math.round(equity * (0.5 + p.riskiness * 2.5) * f),
      parentEquity: Math.round(equity * f),
      minorityEquity: Math.round(equity * 0.05 * f),
    });
    if (pm === 6) {
      pm = 12;
      py -= 1;
    } else {
      pm = 6;
    }
  }
  return ok(rows);
}

function mockFundFlow(symbol, limit = 20) {
  const p = profileOf(symbol);
  const rows = [];
  const bias = (p.quality - 0.45) * 6e7;
  for (let i = limit - 1; i >= 0; i -= 1) {
    const d = new Date(Date.now() - i * 86400000);
    if (d.getDay() === 0 || d.getDay() === 6) continue;
    const main = Math.round(bias + (p.rnd() - 0.5) * 1.6e8);
    rows.push({
      date: d.toISOString().slice(0, 10),
      mainNet: main,
      smallNet: Math.round(-main * 0.4),
      mediumNet: Math.round(-main * 0.3),
      largeNet: Math.round(main * 0.55),
      superNet: Math.round(main * 0.45),
    });
  }
  return ok(rows);
}

function mockAnnouncements(symbol) {
  const p = profileOf(symbol);
  const pool = [
    ['关于 2026年半年度业绩预告的公告', '业绩预告'],
    ['关于回购公司股份的进展公告', '股份回购'],
    ['关于股东减持股份计划的公告', '股东减持'],
    ['关于收到监管工作函的公告', '监管'],
    ['关于部分限售股上市流通的公告', '股本变动'],
    ['2026 年第一季度报告', '定期报告'],
    ['关于对外投资设立子公司的公告', '对外投资'],
    ['关于计提资产减值准备的公告', '资产减值'],
    ['关于控股股东股份质押的公告', '股权质押'],
    ['关于签订重大合同的公告', '重大合同'],
  ];
  const n = 5 + Math.floor(p.rnd() * 5);
  const rows = [];
  for (let i = 0; i < n; i += 1) {
    const item = pool[Math.floor(p.rnd() * pool.length)];
    const d = new Date(Date.now() - Math.floor(p.rnd() * 80) * 86400000);
    rows.push({ title: item[0], date: d.toISOString().slice(0, 10), column: item[1] });
  }
  rows.sort((a, b) => b.date.localeCompare(a.date));
  return ok(rows);
}

function mockPeers(symbol, limit = 5) {
  const p = profileOf(symbol);
  const sameIndustry = require('./symbols')
    .DICT.filter((d) => d.industry === p.industry && d.code !== p.code)
    .slice(0, limit);
  const list = (sameIndustry.length ? sameIndustry : require('./symbols').DICT.slice(0, limit)).map(
    (d) => {
      const q = mockQuote(d.symbol).data;
      return {
        code: d.code,
        name: d.name,
        price: q.price,
        changePct: q.changePct,
        pe: q.peTTM,
        pb: q.pb,
        marketCap: q.marketCap,
        roe: q.roe,
        revenueYoY: q.revenueYoY,
        netProfitYoY: q.netProfitYoY,
      };
    }
  );
  return ok(list);
}

function mockMarketOverview() {
  const rnd = rngOf(seedOf(new Date().toISOString().slice(0, 10)));
  const bars = [];
  let point = 3000 + rnd() * 400;
  for (let i = 250; i >= 0; i -= 1) {
    const d = new Date(Date.now() - i * 86400000);
    if (d.getDay() === 0 || d.getDay() === 6) continue;
    point *= 1 + (rnd() - 0.5) * 0.018;
    bars.push({
      date: d.toISOString().slice(0, 10),
      open: Math.round(point * 100) / 100,
      close: Math.round(point * 100) / 100,
      high: Math.round(point * 1.005 * 100) / 100,
      low: Math.round(point * 0.995 * 100) / 100,
      volume: Math.round(2e8 + rnd() * 3e8),
      amount: Math.round(4e11 + rnd() * 4e11),
      changePct: Math.round((rnd() - 0.5) * 200) / 100,
    });
  }
  const last = bars[bars.length - 1];
  return ok({
    indexes: [
      { name: '上证指数', point: last.close, changePct: last.changePct, amount: last.amount },
      {
        name: '深证成指',
        point: Math.round(last.close * 3.2 * 100) / 100,
        changePct: Math.round(last.changePct * 1.2 * 100) / 100,
        amount: Math.round(last.amount * 1.1),
      },
      {
        name: '创业板指',
        point: Math.round(last.close * 0.65 * 100) / 100,
        changePct: Math.round(last.changePct * 1.5 * 100) / 100,
        amount: Math.round(last.amount * 0.5),
      },
    ],
    shIndexBars: bars,
  });
}

function mockSearch(query, limit = 8) {
  return ok(
    require('./symbols')
      .searchLocal(query, limit)
      .map((d) => ({ ...d, isST: false }))
  );
}

function mockHotStocks(limit = 12) {
  return ok(
    require('./symbols')
      .DICT.slice(0, limit)
      .map((d) => {
        const q = mockQuote(d.symbol).data;
        return { code: d.code, name: d.name, price: q.price, changePct: q.changePct };
      })
  );
}

module.exports = {
  search: (q, l) => mockSearch(q, l),
  quote: (s) => mockQuote(s),
  kline: (s, o) => mockKline(s, o),
  mainFinance: (s) => mockMainFinance(s),
  balanceSheet: (s) => mockBalance(s),
  fundFlow: (s, l) => mockFundFlow(s, l),
  announcements: (s) => mockAnnouncements(s),
  marketOverview: () => mockMarketOverview(),
  peers: (s, l) => mockPeers(s, l),
  hotStocks: (l) => mockHotStocks(l),
  healthProbe: async () => ({ ok: true, error: null }),
};
