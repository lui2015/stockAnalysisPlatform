'use strict';
/**
 * 东方财富公开接口适配器
 *
 * 设计原则（对应 F2-15）：
 *  - 每个取数函数独立 try/catch，返回统一信封 { ok, data, source, asOf, error }
 *  - 任一接口失败不抛出到上层，由上层标注对应子模块「数据暂不可用」
 *  - 所有出网请求经utils/http 的白名单 + SSRF 校验
 */
const { safeGetJson } = require('../utils/http');
const cache = require('../utils/cache');
const { toSecid, codeOf, marketLabel } = require('./symbols');
const { toNum, round } = require('../utils/num');
const logger = require('../utils/logger');

const SOURCE = '东方财富';

function ok(data, extra = {}) {
  return { ok: true, data, source: SOURCE, asOf: new Date().toISOString(), ...extra };
}
function fail(error) {
  return { ok: false, data: null, source: SOURCE, error: String(error?.message || error) };
}

const REFERER = { Referer: 'https://quote.eastmoney.com/' };

/* ============================搜索 ============================ */
async function search(query, limit = 8) {
  try {
    const url =
      'https://searchapi.eastmoney.com/api/suggest/get' +
      `?input=${encodeURIComponent(query)}&type=14&token=D43BF722C8E33BDC906FB84D85E326E8&count=${limit}`;
    const json = await cache.wrap(`search:${query}:${limit}`, cache.TTL.SEARCH, () =>
      safeGetJson(url, { headers: REFERER })
    );
    const rows = json?.QuotationCodeTable?.Data || [];
    const items = rows
      // 仅保留 A 股（Classify: AStock），排除基金、债券、港美股
      .filter((r) => ['AStock', 'AStockST'].includes(r.Classify) || /^(0|3|6|8|4|9)\d{5}$/.test(r.Code))
      .filter((r) => /^\d{6}$/.test(r.Code))
      .slice(0, limit)
      .map((r) => ({
        code: r.Code,
        symbol: `${r.Code}.${r.MktNum === '1' ? 'SH' : r.MktNum === '0' ? 'SZ' : 'SH'}`,
        name: r.Name,
        market: marketLabel(r.Code),
        isST: /ST/i.test(r.Name || '') || r.Classify === 'AStockST',
      }));
    return ok(items);
  } catch (e) {
    return fail(e);
  }
}

/* ========================== 行情快照 ========================== */
const QUOTE_FIELDS = [
  'f43', 'f44', 'f45', 'f46', 'f47', 'f48', 'f50', 'f57', 'f58', 'f59', 'f60',
  'f84', 'f85', 'f116', 'f117', 'f127', 'f128', 'f162', 'f163', 'f164', 'f167',
  'f168', 'f169', 'f170', 'f171', 'f173', 'f177', 'f183', 'f184', 'f185', 'f186',
  'f187', 'f188', 'f189', 'f190', 'f191', 'f192',
].join(',');

async function quote(symbol) {
  try {
    const secid = toSecid(symbol);
    const url =
      'https://push2.eastmoney.com/api/qt/stock/get' +
      `?invt=2&fltt=2&secid=${secid}&fields=${QUOTE_FIELDS}`;
    const json = await cache.wrap(`quote:${secid}`, cache.TTL.QUOTE, () =>
      safeGetJson(url, { headers: REFERER })
    );
    const d = json?.data;
    if (!d || d.f57 === undefined) throw new Error('行情数据为空');

    const data = {
      code: String(d.f57),
      name: d.f58,
      price: toNum(d.f43),
      high: toNum(d.f44),
      low: toNum(d.f45),
      open: toNum(d.f46),
      preClose: toNum(d.f60),
      volume: toNum(d.f47), // 手
      amount: toNum(d.f48), // 元
      volumeRatio: toNum(d.f50),
      change: toNum(d.f169),
      changePct: toNum(d.f170),
      amplitude: toNum(d.f171),
      turnoverRate: toNum(d.f168),
      totalShares: toNum(d.f84),
      floatShares: toNum(d.f85),
      marketCap: toNum(d.f116),
      floatCap: toNum(d.f117),
      industry: d.f127 || null,
      peDynamic: toNum(d.f162),
      peStatic: toNum(d.f163),
      peTTM: toNum(d.f164),
      pb: toNum(d.f167),
      roe: toNum(d.f173),
      revenue: toNum(d.f183),
      revenueYoY: toNum(d.f184),
      netProfit: toNum(d.f185),
      netProfitYoY: toNum(d.f186),
      grossMargin: toNum(d.f187),
      debtRatio: toNum(d.f188),
      isST: /ST/i.test(d.f58 || ''),
      suspended: toNum(d.f43) === 0 || d.f43 === '-',
    };
    // PS 由市值/营收推算（营收为 TTM 口径近似）
    if (data.marketCap && data.revenue) data.ps = data.marketCap / data.revenue;
    return ok(data);
  } catch (e) {
    return fail(e);
  }
}

/* ============================ K 线 ============================ */
/** klt: 101=日 102=周 103=月 */
async function kline(symbol, { klt = 101, limit = 250 } = {}) {
  try {
    const secid = toSecid(symbol);
    const url =
      'https://push2his.eastmoney.com/api/qt/stock/kline/get' +
      `?secid=${secid}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61` +
      `&klt=${klt}&fqt=1&end=20500101&lmt=${limit}`;
    const json = await cache.wrap(`kline:${secid}:${klt}:${limit}`, cache.TTL.KLINE, () =>
      safeGetJson(url, { headers: REFERER })
    );
    const lines = json?.data?.klines || [];
    if (!lines.length) throw new Error('K 线为空');
    const bars = lines.map((s) => {
      const p = s.split(',');
      return {
        date: p[0],
        open: toNum(p[1]),
        close: toNum(p[2]),
        high: toNum(p[3]),
        low: toNum(p[4]),
        volume: toNum(p[5]),
        amount: toNum(p[6]),
        amplitude: toNum(p[7]),
        changePct: toNum(p[8]),
        change: toNum(p[9]),
        turnoverRate: toNum(p[10]),
      };
    });
    return ok(bars);
  } catch (e) {
    return fail(e);
  }
}

/*======================= 主要财务指标 ======================= */
function secucode(symbol) {
  const code = codeOf(symbol);
  const suffix = symbol.includes('.') ? symbol.split('.')[1] : null;
  return `${code}.${suffix || (/^(60|68)/.test(code) ? 'SH' : 'SZ')}`;
}

async function datacenter(reportName, symbol, { pageSize = 20, sortColumns = 'REPORT_DATE' } = {}) {
  const filter = `(SECUCODE="${secucode(symbol)}")`;
  const url =
    'https://datacenter-web.eastmoney.com/api/data/v1/get' +
    `?reportName=${encodeURIComponent(reportName)}&columns=ALL` +
    `&filter=${encodeURIComponent(filter)}` +
    `&pageNumber=1&pageSize=${pageSize}&sortColumns=${sortColumns}&sortTypes=-1&source=HSF10&client=PC`;
  const json = await safeGetJson(url, { headers: { Referer: 'https://emweb.securities.eastmoney.com/' } });
  const rows = json?.result?.data;
  if (!Array.isArray(rows) || !rows.length) throw new Error(`${reportName} 无数据`);
  return rows;
}

/** 主要财务指标：按报告期倒序
 *  字段语义已核对实际返回：
 *   XSMLL/XSJLL/ZCFZL/ROEJQ 为百分数；JYXJLYYSR（经营现金流/营收）为倍数；
 *   CHZZTS/YSZKZZTS 为天数；QYCS 为权益乘数；TOAZZL 为总资产周转率（报告期口径）
 */
async function mainFinance(symbol) {
  try {
    const rows = await cache.wrap(`fin:${symbol}`, cache.TTL.FINANCE, () =>
      datacenter('RPT_F10_FINANCE_MAINFINADATA', symbol, { pageSize: 24 })
    );
    const r2 = (v) => round(toNum(v), 2);
    const data = rows.map((r) => ({
      reportDate: (r.REPORT_DATE || '').slice(0, 10),
      reportType: r.REPORT_TYPE || null,
      eps: r2(r.EPSJB),
      bps: r2(r.BPS),
      revenue: toNum(r.TOTALOPERATEREVE),
      revenueYoY: r2(r.TOTALOPERATEREVETZ),
      netProfit: toNum(r.PARENTNETPROFIT),
      netProfitYoY: r2(r.PARENTNETPROFITTZ),
      deductedProfit: toNum(r.KCFJCXSYJLR),
      deductedProfitYoY: r2(r.KCFJCXSYJLRTZ),
      roeWeighted: r2(r.ROEJQ),
      roeDeducted: r2(r.ROEKCJQ),
      roa: r2(r.ZZCJLL),
      grossMargin: r2(r.XSMLL),
      netMargin: r2(r.XSJLL),
      debtRatio: r2(r.ZCFZL),
      currentRatio: r2(r.LD),
      quickRatio: r2(r.SD),
      cashFlowPerShare: r2(r.MGJYXJJE),
      // 经营现金流/营业收入，倍数口径（非百分比）
      opCashToRevenueRatio: toNum(r.JYXJLYYSR),
      receivableTurnoverDays: r2(r.YSZKZZTS),
      inventoryTurnoverDays: r2(r.CHZZTS),
      assetTurnover: toNum(r.TOAZZL),
      equityMultiplier: toNum(r.QYCS),
    }));
    return ok(data);
  } catch (e) {
    return fail(e);
  }
}

/** 资产负债表关键项（服务风险排雷） */
async function balanceSheet(symbol) {
  try {
    const rows = await cache.wrap(`bal:${symbol}`, cache.TTL.FINANCE, () =>
      datacenter('RPT_F10_FINANCE_GBALANCE', symbol, { pageSize: 8 })
    );
    const data = rows.map((r) => ({
      reportDate: (r.REPORT_DATE || '').slice(0, 10),
      monetaryFunds: toNum(r.MONETARYFUNDS),
      accountsReceivable: toNum(r.ACCOUNTS_RECE?? r.NOTE_ACCOUNTS_RECE),
      inventory: toNum(r.INVENTORY),
      goodwill: toNum(r.GOODWILL),
      shortLoan: toNum(r.SHORT_LOAN),
      longLoan: toNum(r.LONG_LOAN),
      nonCurrentDueOneYear: toNum(r.NONCURRENT_LIAB_1YEAR),
      totalAssets: toNum(r.TOTAL_ASSETS),
      totalLiab: toNum(r.TOTAL_LIABILITIES),
      parentEquity: toNum(r.TOTAL_PARENT_EQUITY),
      minorityEquity: toNum(r.MINORITY_EQUITY),
    }));
    return ok(data);
  } catch (e) {
    return fail(e);
  }
}

/* ========================== 资金流向 ========================== */
async function fundFlow(symbol, limit = 20) {
  try {
    const secid = toSecid(symbol);
    const url =
      'https://push2.eastmoney.com/api/qt/stock/fflow/daykline/get' +
      `?secid=${secid}&fields1=f1,f2,f3,f7&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f62,f63,f64,f65&klt=101&lmt=${limit}`;
    const json = await cache.wrap(`flow:${secid}:${limit}`, cache.TTL.FUNDFLOW, () =>
      safeGetJson(url, { headers: REFERER })
    );
    const lines = json?.data?.klines || [];
    if (!lines.length) throw new Error('资金流数据为空');
    const data = lines.map((s) => {
      const p = s.split(',');
      return {
        date: p[0],
        mainNet: toNum(p[1]), // 主力净流入（元）
        smallNet: toNum(p[2]),
        mediumNet: toNum(p[3]),
        largeNet: toNum(p[4]),
        superNet: toNum(p[5]),
      };
    });
    return ok(data);
  } catch (e) {
    return fail(e);
  }
}

/* =========================== 公告 =========================== */
async function announcements(symbol, limit = 30) {
  try {
    const code = codeOf(symbol);
    const url =
      'https://np-anotice-stock.eastmoney.com/api/security/ann' +
      `?sr=-1&page_size=${limit}&page_index=1&ann_type=A&client_source=web&stock_list=${code}&f_node=0&s_node=0`;
    const json = await cache.wrap(`ann:${code}:${limit}`, cache.TTL.NEWS, () =>
      safeGetJson(url, { headers: { Referer: 'https://data.eastmoney.com/' } })
    );
    const list = json?.data?.list || [];
    const data = list.map((r) => ({
      title: r.title || '',
      date: (r.notice_date || r.display_time || '').slice(0, 10),
      column: r.columns?.[0]?.column_name || null,
    }));
    return ok(data);
  } catch (e) {
    return fail(e);
  }
}

/* ========================= 大盘与指数 ========================= */
const INDEXES = [
  { secid: '1.000001', name: '上证指数' },
  { secid: '0.399001', name: '深证成指' },
  { secid: '0.399006', name: '创业板指' },
];

async function marketOverview() {
  try {
    const results = await Promise.all(
      INDEXES.map(async (idx) => {
        const url =
          'https://push2.eastmoney.com/api/qt/stock/get' +
          `?invt=2&fltt=2&secid=${idx.secid}&fields=f43,f58,f169,f170,f47,f48`;
        const json = await cache.wrap(`idx:${idx.secid}`, cache.TTL.INDEX, () =>
          safeGetJson(url, { headers: REFERER })
        );
        const d = json?.data || {};
        return {
          name: d.f58 || idx.name,
          point: toNum(d.f43),
          changePct: toNum(d.f170),
          amount: toNum(d.f48),
        };
      })
    );
    // 上证指数近一年走势用于判断大盘趋势
    const hist = await kline('000001.SH', { klt: 101, limit: 250 });
    return ok({
      indexes: results.filter((r) => r.point !== null),
      shIndexBars: hist.ok ? hist.data : null,
    });
  } catch (e) {
    return fail(e);
  }
}

/* ========================== 同业列表 ========================== */
async function peers(symbol, limit = 6) {
  try {
    const secid = toSecid(symbol);
    const url =
      'https://push2.eastmoney.com/api/qt/slist/get' +
      `?spt=3&secid=${secid}&fields=f12,f13,f14,f2,f3,f9,f23,f20,f21,f37,f40,f41&po=1&pn=1&pz=${limit + 1}&fid=f20&invt=2`;
    const json = await cache.wrap(`peers:${secid}:${limit}`, cache.TTL.PEERS, () =>
      safeGetJson(url, { headers: REFERER })
    );
    const rows = json?.data?.diff || [];
    const arr = Array.isArray(rows) ? rows : Object.values(rows);
    const data = arr
      .map((r) => ({
        code: String(r.f12),
        name: r.f14,
        price: toNum(r.f2),
        changePct: toNum(r.f3),
        pe: toNum(r.f9),
        pb: toNum(r.f23),
        marketCap: toNum(r.f20),
        roe: toNum(r.f37),
        revenueYoY: toNum(r.f40),
        netProfitYoY: toNum(r.f41),
      }))
      .filter((r) => r.code && r.code !== codeOf(symbol))
      .slice(0, limit);
    if (!data.length) throw new Error('同业数据为空');
    return ok(data);
  } catch (e) {
    return fail(e);
  }
}

/* ======================= 热门股票（首页） ======================= */
async function hotStocks(limit = 12) {
  try {
    const url =
      'https://push2.eastmoney.com/api/qt/clist/get' +
      `?pn=1&pz=${limit}&po=1&np=1&fltt=2&invt=2&fid=f6&fs=m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23` +
      '&fields=f2,f3,f12,f14';
    const json = await cache.wrap(`hot:${limit}`, cache.TTL.QUOTE, () =>
      safeGetJson(url, { headers: REFERER })
    );
    const rows = json?.data?.diff || [];
    const arr = Array.isArray(rows) ? rows : Object.values(rows);
    const data = arr.map((r) => ({
      code: String(r.f12),
      name: r.f14,
      price: toNum(r.f2),
      changePct: toNum(r.f3),
    }));
    if (!data.length) throw new Error('热门列表为空');
    return ok(data);
  } catch (e) {
    return fail(e);
  }
}

/** 数据源可用性探测（O-1） */
async function healthProbe() {
  const r = await quote('600519.SH');
  if (!r.ok) logger.warn('数据源探测失败', { error: r.error });
  return { ok: r.ok, error: r.error || null };
}

module.exports = {
  search,
  quote,
  kline,
  mainFinance,
  balanceSheet,
  fundFlow,
  announcements,
  marketOverview,
  peers,
  hotStocks,
  healthProbe,
};
