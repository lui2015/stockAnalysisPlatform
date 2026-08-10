'use strict';
/**
 * 基本面与财务计算（服务「好生意」板块）
 * 严格禁止引入任何价格/行情类数据（需求 B-5：板块正交）
 */
const { isNum, round, mean, stdev, cagr, safeDiv, scoreLinear, clamp } = require('../utils/num');

/** 从财报序列中挑出年报（12-31 报告期） */
function annualRows(rows) {
  return rows.filter((r) => /12-31$/.test(r.reportDate || '')).sort((a, b) => b.reportDate.localeCompare(a.reportDate));
}

/** 全部报告期按时间倒序 */
function sortedRows(rows) {
  return [...rows].sort((a, b) => String(b.reportDate).localeCompare(String(a.reportDate)));
}

/** 由累计数据还原单季数据（Q1 累计即单季；其余为相邻累计之差） */
function quarterly(rows, field) {
  const asc = [...rows].sort((a, b) => String(a.reportDate).localeCompare(String(b.reportDate)));
  const out = [];
  for (let i = 0; i < asc.length; i += 1) {
    const r = asc[i];
    const month = Number(String(r.reportDate).slice(5, 7));
    const q = Math.round(month / 3);
    const cur = r[field];
    if (!isNum(cur)) continue;
    if (q === 1) {
      out.push({ reportDate: r.reportDate, q, value: cur });
    } else {
      const prev = asc[i - 1];
      const prevMonth = prev ? Number(String(prev.reportDate).slice(5, 7)) : null;
      if (prev && isNum(prev[field]) && prevMonth === month - 3) {
        out.push({ reportDate: r.reportDate, q, value: round(cur - prev[field], 2) });
      }
    }
  }
  return out.reverse(); // 倒序：最近在前
}

/** TTM：最近四个单季之和 */
function ttm(rows, field) {
  const qs = quarterly(rows, field).slice(0, 4);
  if (qs.length < 4) return null;
  return round(qs.reduce((s, x) => s + x.value, 0), 2);
}

/**
 * 主入口：计算基本面指标 + 各子模块得分
 * @param {Array} finRows 主要财务指标（可为空数组）
 * @param {Array} balRows 资产负债表（可为空数组）
 * @param {Array|null} peerRows 同业列表
 */
function computeFundamental(finRows = [], balRows = [], peerRows = null) {
  const rows = sortedRows(finRows || []);
  const annual = annualRows(rows);
  const latest = rows[0] || null;

  if (!latest) {
    return { available: false, reason: '未获取到财务数据' };
  }

  /* -------- 赚钱能力 -------- */
  const roeSeries = annual.slice(0, 5).map((r) => r.roeWeighted).filter(isNum);
  const roeAvg5 = mean(roeSeries);
  const roeMin5 = roeSeries.length ? round(Math.min(...roeSeries), 2) : null;
  const roeLatest = latest.roeWeighted;
  const roeStability = roeSeries.length >= 3 ? stdev(roeSeries) : null;

  /* -------- 成长性 -------- */
  const revAnnual = annual.map((r) => r.revenue).filter(isNum);
  const profitAnnual = annual.map((r) => r.deductedProfit ?? r.netProfit).filter(isNum);
  const revenueCagr3 = revAnnual.length >= 4 ? cagr(revAnnual[3], revAnnual[0], 3) : null;
  const revenueCagr5 = revAnnual.length >= 6 ? cagr(revAnnual[5], revAnnual[0], 5) : null;
  const profitCagr3 = profitAnnual.length >= 4 ? cagr(profitAnnual[3], profitAnnual[0], 3) : null;
  const profitCagr5 = profitAnnual.length >= 6 ? cagr(profitAnnual[5], profitAnnual[0], 5) : null;

  const revenueQuarterYoY = rows.slice(0, 8).map((r) => ({
    reportDate: r.reportDate,
    revenueYoY: r.revenueYoY,
    netProfitYoY: r.netProfitYoY,
    deductedProfitYoY: r.deductedProfitYoY,
  }));

  /* -------- 盈利质量 -------- */
  // TTM 口径优先，避免用单季累计数与资产负债表存量数做比值时口径不一致
  const revenueTTM = ttm(rows, 'revenue');
  const netProfitTTM = ttm(rows, 'netProfit');

  // 经营现金流 = (经营现金流/营收倍数) × 营收；该字段为倍数口径，不是百分比
  const opCash =
    isNum(latest.opCashToRevenueRatio) && isNum(latest.revenue)
      ? Math.round(latest.opCashToRevenueRatio * latest.revenue)
      : null;
  const cashToProfit =
    isNum(opCash) && isNum(latest.netProfit) && latest.netProfit !== 0
      ? round(safeDiv(opCash, latest.netProfit), 2)
      : null;
  const deductedRatio =
    isNum(latest.deductedProfit) && isNum(latest.netProfit) && latest.netProfit !== 0
      ? round((latest.deductedProfit / latest.netProfit) * 100, 2)
      : null;

  /* -------- 生意模式 -------- */
  const grossMarginSeries = annual.slice(0, 5).map((r) => r.grossMargin).filter(isNum);
  const grossMarginAvg = mean(grossMarginSeries);
  const grossMarginStd = grossMarginSeries.length >= 3 ? stdev(grossMarginSeries) : null;
  const bal = (balRows || [])[0] || null;
  // 应收占比用 TTM 营收（存量 ÷ 流量必须用同一年化口径），TTM 不可用时退回最近年报营收
  const revenueForRatio = isNum(revenueTTM) ? revenueTTM : revAnnual.length ? revAnnual[0] : null;
  const receivableToRevenue =
    bal && isNum(bal.accountsReceivable) && isNum(revenueForRatio) && revenueForRatio > 0
      ? round((bal.accountsReceivable / revenueForRatio) * 100, 2)
      : null;

  /* -------- 杜邦拆解 -------- */
  const dupont = {
    netMargin: latest.netMargin,
    assetTurnover: latest.assetTurnover,
    equityMultiplier: latest.equityMultiplier,
    // 交叉验证：净利率 × 资产周转 × 权益乘数 ≈ ROE
    impliedRoe:
      isNum(latest.netMargin) && isNum(latest.assetTurnover) && isNum(latest.equityMultiplier)
        ? round((latest.netMargin / 100) * latest.assetTurnover * latest.equityMultiplier * 100, 2)
        : null,
  };

  /* -------- 同业对比分位 -------- */
  let peerCompare = null;
  if (Array.isArray(peerRows) && peerRows.length) {
    const rank = (field, value, higherBetter = true) => {
      const vals = peerRows.map((p) => p[field]).filter(isNum);
      if (!vals.length || !isNum(value)) return null;
      const all = [...vals, value];
      const sorted = [...all].sort((a, b) => (higherBetter ? a - b : b - a));
      return round(((sorted.indexOf(value) + 1) / all.length) * 100, 0);
    };
    peerCompare = {
      peers: peerRows,
      roePercentile: rank('roe', roeLatest, true),
      revenueYoYPercentile: rank('revenueYoY', latest.revenueYoY, true),
      peerRoeMedian: median(peerRows.map((p) => p.roe)),
      peerPeMedian: median(peerRows.map((p) => p.pe)),
      peerPbMedian: median(peerRows.map((p) => p.pb)),
    };
  }

  /* ======================= 子模块打分 ======================= */
  const modules = {};

  // 生意模式：毛利率水平 + 应收占比（越低越好）
  modules.businessModel = buildModule('生意模式', [
    ['毛利率(近5年均值)', grossMarginAvg, scoreLinear(grossMarginAvg, 10, 70)],
    ['应收账款/营收', receivableToRevenue, receivableToRevenue === null ? null : scoreLinear(receivableToRevenue, 80, 5)],
  ]);

  // 赚钱能力：ROE 均值、最低值
  modules.profitability = buildModule('赚钱能力', [
    ['ROE(近5年均值)', roeAvg5, scoreLinear(roeAvg5, 3, 25)],
    ['ROE(近5年最低)', roeMin5, scoreLinear(roeMin5, 0, 20)],
    ['总资产收益率', latest.roa, scoreLinear(latest.roa, 1, 15)],
  ]);

  // 成长性
  modules.growth = buildModule('成长性', [
    ['营收CAGR(3年)', revenueCagr3, scoreLinear(revenueCagr3, -10, 30)],
    ['扣非利润CAGR(3年)', profitCagr3, scoreLinear(profitCagr3, -15, 35)],
    ['最新营收同比', latest.revenueYoY, scoreLinear(latest.revenueYoY, -20, 40)],
  ]);

  // 盈利质量
  modules.earningsQuality = buildModule('盈利质量', [
    ['经营现金流/净利润', cashToProfit, cashToProfit === null ? null : scoreLinear(cashToProfit, 0.2, 1.3)],
    ['扣非净利润占比', deductedRatio, scoreLinear(deductedRatio, 50, 100)],
    ['应收账款周转天数', latest.receivableTurnoverDays, latest.receivableTurnoverDays === null ? null : scoreLinear(latest.receivableTurnoverDays, 180, 15)],
  ]);

  // 护城河：毛利率稳定性+ 同业 ROE 分位
  modules.moat = buildModule('竞争力与护城河', [
    ['毛利率波动(标准差)', grossMarginStd, grossMarginStd === null ? null : scoreLinear(grossMarginStd, 12, 1)],
    ['ROE 同业分位', peerCompare?.roePercentile ?? null, peerCompare?.roePercentile ?? null],
  ]);

  // 财务稳健（作为好生意的一部分：低杠杆更可持续）
  modules.solvency = buildModule('财务稳健', [
    ['资产负债率', latest.debtRatio, latest.debtRatio === null ? null : scoreLinear(latest.debtRatio, 85, 25)],
    ['流动比率', latest.currentRatio, scoreLinear(latest.currentRatio, 0.6, 2.5)],
  ]);

  // 加权总分
  const weights = {
    businessModel: 0.15,
    profitability: 0.25,
    growth: 0.2,
    earningsQuality: 0.2,
    moat: 0.1,
    solvency: 0.1,
  };
  const businessScore = weightedScore(modules, weights);

  return {
    available: true,
    latestReportDate: latest.reportDate,
    annualCount: annual.length,
    metrics: {
      roeLatest,
      roeAvg5,
      roeMin5,
      roeStability,
      roeSeries: annual.slice(0, 5).map((r) => ({ year: r.reportDate.slice(0, 4), roe: r.roeWeighted })),
      revenueCagr3,
      revenueCagr5,
      profitCagr3,
      profitCagr5,
      revenueQuarterYoY,
      annualTrend: annual.slice(0, 5).map((r) => ({
        year: r.reportDate.slice(0, 4),
        revenue: r.revenue,
        netProfit: r.netProfit,
        deductedProfit: r.deductedProfit,
        grossMargin: r.grossMargin,
        netMargin: r.netMargin,
      })),
      grossMarginAvg,
      grossMarginStd,
      grossMarginLatest: latest.grossMargin,
      netMarginLatest: latest.netMargin,
      opCashFlow: opCash,
      cashToProfit,
      deductedRatio,
      receivableToRevenue,
      receivableTurnoverDays: latest.receivableTurnoverDays,
      inventoryTurnoverDays: latest.inventoryTurnoverDays,
      debtRatio: latest.debtRatio,
      currentRatio: latest.currentRatio,
      dupont,
      revenueTTM,
      netProfitTTM,
      epsTTM: null, // 由 valuation 层结合股本计算
    },
    peerCompare,
    modules,
    businessScore,
  };
}

function median(arr) {
  const a = arr.filter(isNum).sort((x, y) => x - y);
  if (!a.length) return null;
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? round(a[mid], 2) : round((a[mid - 1] + a[mid]) / 2, 2);
}

/**
 * 构造子模块：items 为 [标签, 数值, 得分] 三元组
 * 得分为 null 的条目视为数据缺失，不参与均分
 */
function buildModule(title, items) {
  const evidence = items
    .filter(([, value]) => isNum(value))
    .map(([label, value]) => ({ label, value }));
  const scores = items.map(([, , s]) => s).filter(isNum);
  const score = scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null;
  return {
    title,
    score,
    status: scores.length === 0 ? 'unavailable' : scores.length < items.length ? 'degraded' : 'ok',
    evidence,
    missing: items.filter(([, , s]) => !isNum(s)).map(([label]) => label),
  };
}

function weightedScore(modules, weights) {
  let sum = 0;
  let wsum = 0;
  for (const [key, w] of Object.entries(weights)) {
    const m = modules[key];
    if (m && isNum(m.score)) {
      sum += m.score * w;
      wsum += w;
    }
  }
  if (!wsum) return null;
  return Math.round(clamp(sum / wsum, 0, 100));
}

module.exports = { computeFundamental, quarterly, ttm, annualRows, median, buildModule, weightedScore };
