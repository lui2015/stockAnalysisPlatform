'use strict';
/**
 * 计算编排层：把原始数据加工成「结构化事实」，并按板块切片
 *
 * 板块正交的工程保障（需求 B-5 / C-6）：
 *   businessFacts 中不含任何价格、涨跌幅、估值倍数字段；
 *   priceFacts 中不含公司质地评价类字段。
 *   切片在此处完成，Prompt 只能看到自己那一份数据。
 */
const { computeTechnical, sma } = require('./technical');
const { computeFundamental } = require('./fundamental');
const {
  valuationPercentile,
  valuationApplicability,
  computeFundFlow,
  classifyAnnouncements,
  computePrice,
} = require('./valuation');
const { runRiskRules } = require('../risk/engine');
const { isNum, round, humanMoney } = require('../utils/num');

/** 大盘指标 */
function computeMarket(marketData) {
  if (!marketData) return { available: false, reason: '未获取到大盘数据' };
  const bars = marketData.shIndexBars;
  const indexes = marketData.indexes || [];
  if (!Array.isArray(bars) || bars.length < 60) {
    return { available: indexes.length > 0, indexes, reason: '指数历史数据不足，无法判断趋势' };
  }
  const closes = bars.map((b) => b.close).filter(isNum);
  const point = closes[closes.length - 1];
  const ma250 = sma(closes, Math.min(250, closes.length));
  const ma60 = sma(closes, 60);
  const yearSeg = closes.slice(-250);
  const high = Math.max(...yearSeg);
  const low = Math.min(...yearSeg);
  return {
    available: true,
    indexes,
    shIndexPoint: point,
    shIndexMA60: ma60,
    shIndexMA250: ma250,
    shIndexYearPosition: high > low ? round(((point - low) / (high - low)) * 100, 1) : null,
    shIndexYearHigh: round(high, 2),
    shIndexYearLow: round(low, 2),
    trend: isNum(ma250) ? (point >= ma250 ? '位于年线上方' : '位于年线下方') : '未知',
    amountTotal: indexes.reduce((s, i) => s + (i.amount || 0), 0) || null,
  };
}

/**
 * 主入口
 * @param {object} fetched fetchBundle 的返回
 */
function buildFacts(fetched) {
  const started = Date.now();
  const b = fetched.bundle;
  const quote = b.quote?.ok ? b.quote.data : null;
  const klineDaily = b.klineDaily?.ok ? b.klineDaily.data : null;
  const finRows = b.mainFinance?.ok ? b.mainFinance.data : [];
  const balRows = b.balance?.ok ? b.balance.data : [];
  const flowRows = b.fundFlow?.ok ? b.fundFlow.data : null;
  const annRows = b.announcements?.ok ? b.announcements.data : null;
  const peerRows = b.peers?.ok ? b.peers.data : null;
  const marketRaw = b.market?.ok ? b.market.data : null;

  const technical = klineDaily ? computeTechnical(klineDaily) : { available: false, reason: '未获取到 K 线数据' };
  const fundamental = computeFundamental(finRows, balRows, peerRows);
  const applicability = quote ? valuationApplicability(quote, fundamental) : null;
  const valuation =
    quote && klineDaily
      ? valuationPercentile(klineDaily, finRows, quote.totalShares, quote)
      : { available: false, reason: '缺少行情或财务数据' };
  const fundFlow = computeFundFlow(flowRows);
  const sentiment = classifyAnnouncements(annRows);
  const market = computeMarket(marketRaw);

  const industryName = quote?.industry || '';
  const industryFlags = {
    isFinancial: Boolean(applicability?.isFinancial),
    isRealEstate: Boolean(applicability?.isRealEstate),
    // 存货周期天然极长的行业（基酒窖藏、开发周期、生物资产），用于风险规则豁免（D-6）
    isLongInventory: /白酒|酿酒|葡萄酒|黄酒|房地产|种植|养殖|林业|中药|渔业/.test(industryName),
    industry: industryName || null,
  };

  const risk = runRiskRules({
    quote,
    klineDaily,
    technical: technical.available ? technical : null,
    fundamental: fundamental.available ? fundamental : null,
    balance: balRows,
    valuation,
    applicability,
    sentiment,
    market,
    industryFlags,
  });

  const price = computePrice({
    quote: quote || {},
    technical: technical.available ? technical : null,
    valuation,
    fundFlow,
    sentiment,
    peerCompare: fundamental.peerCompare,
    applicability,
  });

  return {
    computeMs: Date.now() - started,
    quote,
    technical,
    fundamental,
    valuation,
    applicability,
    fundFlow,
    sentiment,
    market,
    risk,
    price,
    scores: {
      business: fundamental.available ? fundamental.businessScore : null,
      price: price.priceScore,
    },
  };
}

/* ==================== 板块数据切片（正交隔离） ==================== */

/** ② 好生意：只含公司经营与财务，剔除一切价格类字段 */
function businessSlice(facts, profile) {
  const f = facts.fundamental;
  if (!f.available) return { available: false, reason: f.reason };
  const m = f.metrics;
  return {
    available: true,
    company: {
      name: profile.name,
      code: profile.code,
      industry: profile.industry || facts.quote?.industry || null,
      // 用营收规模而非市值描述体量，避免引入价格信息
      revenueScale: isNum(m.revenueTTM) ? `${humanMoney(m.revenueTTM)}元（TTM）` : null,
      latestReportDate: m ? f.latestReportDate : null,
    },
    profitability: {
      roeLatest: m.roeLatest,
      roeAvg5: m.roeAvg5,
      roeMin5: m.roeMin5,
      roeSeries: m.roeSeries,
      roa: f.modules.profitability?.evidence?.find((e) => e.label === '总资产收益率')?.value ?? null,
      dupont: m.dupont,
    },
    growth: {
      revenueCagr3: m.revenueCagr3,
      revenueCagr5: m.revenueCagr5,
      profitCagr3: m.profitCagr3,
      profitCagr5: m.profitCagr5,
      quarterYoY: m.revenueQuarterYoY,
      annualTrend: m.annualTrend,
    },
    earningsQuality: {
      opCashFlow: m.opCashFlow,
      cashToProfit: m.cashToProfit,
      deductedRatio: m.deductedRatio,
      receivableToRevenue: m.receivableToRevenue,
      receivableTurnoverDays: m.receivableTurnoverDays,
      inventoryTurnoverDays: m.inventoryTurnoverDays,
    },
    businessModel: {
      grossMarginLatest: m.grossMarginLatest,
      grossMarginAvg5: m.grossMarginAvg,
      grossMarginStd5: m.grossMarginStd,
      netMarginLatest: m.netMarginLatest,
    },
    solvency: {
      debtRatio: m.debtRatio,
      currentRatio: m.currentRatio,
    },
    peerCompare: f.peerCompare
      ? {
          // 仅保留经营类对比字段，剔除 price/changePct/pe/pb 等价格类
          peers: f.peerCompare.peers.map((p) => ({
            code: p.code,
            name: p.name,
            roe: p.roe,
            revenueYoY: p.revenueYoY,
            netProfitYoY: p.netProfitYoY,
          })),
          roePercentile: f.peerCompare.roePercentile,
          revenueYoYPercentile: f.peerCompare.revenueYoYPercentile,
          peerRoeMedian: f.peerCompare.peerRoeMedian,
        }
      : null,
    moduleScores: Object.fromEntries(
      Object.entries(f.modules).map(([k, v]) => [k, { title: v.title, score: v.score, status: v.status }])
    ),
    businessScore: f.businessScore,
  };
}

/** ③ 好价格：只含价格、估值、资金、情绪 */
function priceSlice(facts, profile) {
  return {
    available: Boolean(facts.quote),
    company: { name: profile.name, code: profile.code, industry: facts.quote?.industry || null },
    quote: facts.quote
      ? {
          price: facts.quote.price,
          changePct: facts.quote.changePct,
          turnoverRate: facts.quote.turnoverRate,
          volumeRatio: facts.quote.volumeRatio,
          marketCap: facts.quote.marketCap,
          floatCap: facts.quote.floatCap,
        }
      : null,
    valuationApplicability: facts.applicability,
    valuation: facts.valuation?.available
      ? {
          method: facts.valuation.method,
          coverageDays: facts.valuation.coverageDays,
          pe: {...facts.valuation.pe, series: undefined },
          pb: { ...facts.valuation.pb, series: undefined },
        }
      : { available: false, reason: facts.valuation?.reason },
    peerValuation: facts.fundamental?.peerCompare
      ? {
          peerPeMedian: facts.fundamental.peerCompare.peerPeMedian,
          peerPbMedian: facts.fundamental.peerCompare.peerPbMedian,
          peers: facts.fundamental.peerCompare.peers.map((p) => ({
            name: p.name,
            pe: p.pe,
            pb: p.pb,
          })),
        }
      : null,
    technical: facts.technical?.available
      ? {
          trend: facts.technical.trend,
          ma: facts.technical.ma,
          maDeviation: facts.technical.maDeviation,
          rsi14: facts.technical.rsi14,
          macd: facts.technical.macd,
          boll: facts.technical.boll,
          volatility60: facts.technical.volatility60,
          yearHigh: facts.technical.yearHigh,
          yearLow: facts.technical.yearLow,
          yearPosition: facts.technical.yearPosition,
          changes: facts.technical.changes,
          supportResistance: facts.technical.supportResistance,
          volumePrice: facts.technical.volumePrice,
        }
      : { available: false, reason: facts.technical?.reason },
    fundFlow: facts.fundFlow?.available
      ? {
          mainNet5: facts.fundFlow.mainNet5,
          mainNet10: facts.fundFlow.mainNet10,
          mainNet20: facts.fundFlow.mainNet20,
          inflowDays20: facts.fundFlow.inflowDays20,
          continuity: facts.fundFlow.continuity,
          direction: facts.fundFlow.direction,
        }
      : { available: false, reason: facts.fundFlow?.reason },
    sentiment: facts.sentiment?.available
      ? {
          total: facts.sentiment.total,
          positive: facts.sentiment.positive,
          negative: facts.sentiment.negative,
          neutral: facts.sentiment.neutral,
          tone: facts.sentiment.tone,
          items: facts.sentiment.items.slice(0, 12),
        }
      : { available: false, reason: facts.sentiment?.reason },
    moduleScores: Object.fromEntries(
      Object.entries(facts.price.modules).map(([k, v]) => [
        k,
        { title: v.title, score: v.score, status: v.status },
      ])
    ),
    priceScore: facts.price.priceScore,
  };
}

/** ④ 风险排雷：规则扫描结果 + 大盘环境 */
function riskSlice(facts, profile) {
  return {
    company: { name: profile.name, code: profile.code },
    level: facts.risk.level,
    counts: facts.risk.counts,
    checkedCount: facts.risk.checkedCount,
    totalRules: facts.risk.totalRules,
    categoriesChecked: facts.risk.categoriesChecked,
    skippedCount: facts.risk.skipped.length,
    findings: facts.risk.findings.map((f) => ({
      key: f.key,
      category: f.categoryLabel,
      title: f.title,
      severity: f.severity,
      hardRedLine: f.hardRedLine,
      trigger: f.trigger,
      ruleExplain: f.explain,
      ruleWatch: f.watch,
    })),
    marketEnvironment: facts.market?.available
      ? {
          shIndexPoint: facts.market.shIndexPoint,
          shIndexMA250: facts.market.shIndexMA250,
          trend: facts.market.trend,
          yearPosition: facts.market.shIndexYearPosition,
        }
      : { available: false, reason: facts.market?.reason },
  };
}

module.exports = { buildFacts, businessSlice, priceSlice, riskSlice, computeMarket };
