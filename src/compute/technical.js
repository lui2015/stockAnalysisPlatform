'use strict';
/**
 * 技术指标计算（确定性代码，服务「好价格」板块）
 * 需求依据 F2-12 / F3-1：所有数字必须由本层产出，模型只负责解读
 */
const { isNum, round, mean, stdev, percentileRank } = require('../utils/num');

function closes(bars) {
  return bars.map((b) => b.close).filter(isNum);
}

function sma(arr, n) {
  if (arr.length < n) return null;
  return round(arr.slice(-n).reduce((s, x) => s + x, 0) / n, 2);
}

function smaSeries(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += 1) {
    if (i + 1 < n) out.push(null);
    else out.push(round(arr.slice(i + 1 - n, i + 1).reduce((s, x) => s + x, 0) / n, 2));
  }
  return out;
}

function emaSeries(arr, n) {
  const k = 2 / (n + 1);
  const out = [];
  let prev = null;
  for (let i = 0; i < arr.length; i += 1) {
    prev = prev === null ? arr[i] : arr[i] * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

function macd(arr, fast = 12, slow = 26, signal = 9) {
  if (arr.length < slow + signal) return null;
  const ef = emaSeries(arr, fast);
  const es = emaSeries(arr, slow);
  const dif = arr.map((_, i) => ef[i] - es[i]);
  const dea = emaSeries(dif, signal);
  const i = arr.length - 1;
  return {
    dif: round(dif[i], 3),
    dea: round(dea[i], 3),
    macd: round((dif[i] - dea[i]) * 2, 3),
    // 金叉/死叉判定：本根与上一根 DIF-DEA 符号变化
    cross:
      dif[i] - dea[i] > 0 && dif[i - 1] - dea[i - 1] <= 0
        ? 'golden'
        : dif[i] - dea[i] < 0 && dif[i - 1] - dea[i - 1] >= 0
          ? 'dead'
          : 'none',
    above: dif[i] > dea[i],
  };
}

function rsi(arr, n = 14) {
  if (arr.length < n + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = arr.length - n; i < arr.length; i += 1) {
    const d = arr[i] - arr[i - 1];
    if (d >= 0) gain += d;
    else loss -= d;
  }
  if (loss === 0) return 100;
  const rs = gain / loss;
  return round(100 - 100 / (1 + rs), 1);
}

function boll(arr, n = 20, k = 2) {
  if (arr.length < n) return null;
  const window = arr.slice(-n);
  const mid = mean(window);
  const sd = stdev(window);
  if (!isNum(mid) || !isNum(sd)) return null;
  const price = arr[arr.length - 1];
  return {
    mid: round(mid, 2),
    upper: round(mid + k * sd, 2),
    lower: round(mid - k * sd, 2),
    // 价格在布林带中的相对位置 0-100
    position: round(((price - (mid - k * sd)) / (2 * k * sd)) * 100, 1),
  };
}

/** 年化波动率(%) */
function volatility(arr, n = 60) {
  if (arr.length < n + 1) return null;
  const rets = [];
  for (let i = arr.length - n; i < arr.length; i += 1) {
    rets.push(Math.log(arr[i] / arr[i - 1]));
  }
  const sd = stdev(rets);
  if (!isNum(sd)) return null;
  return round(sd * Math.sqrt(244) * 100, 2);
}

/** 最大回撤(%) */
function maxDrawdown(arr) {
  if (arr.length < 2) return null;
  let peak = arr[0];
  let mdd = 0;
  for (const p of arr) {
    if (p > peak) peak = p;
    const dd = (peak - p) / peak;
    if (dd > mdd) mdd = dd;
  }
  return round(mdd * 100, 2);
}

/**
 * 支撑与压力：取近 N 日的分形高低点聚类，回退为区间高低点
 */
function supportResistance(bars, lookback = 120) {
  const seg = bars.slice(-lookback);
  if (seg.length < 20) return null;
  const price = seg[seg.length - 1].close;
  const highs = seg.map((b) => b.high).filter(isNum);
  const lows = seg.map((b) => b.low).filter(isNum);
  const below = lows.filter((l) => l < price).sort((a, b) => b - a);
  const above = highs.filter((h) => h > price).sort((a, b) => a - b);
  // 取靠近当前价的低点/高点密集区（前 20% 分位）
  const support = below.length ? round(below[Math.floor(below.length * 0.1)], 2) : round(Math.min(...lows), 2);
  const resistance = above.length
    ? round(above[Math.floor(above.length * 0.1)], 2)
    : round(Math.max(...highs), 2);
  return {
    support,
    resistance,
    lookbackDays: seg.length,
    distanceToSupportPct: round(((price - support) / price) * 100, 2),
    distanceToResistancePct: round(((resistance - price) / price) * 100, 2),
  };
}

/** 均线排列与趋势阶段判定 */
function trendStage({ price, ma5, ma20, ma60, ma120 }) {
  const vals = [ma5, ma20, ma60].filter(isNum);
  if (vals.length < 3 || !isNum(price)) return { stage: '数据不足', arrangement: '未知' };
  const bullArranged = ma5 > ma20 && ma20 > ma60;
  const bearArranged = ma5 < ma20 && ma20 < ma60;
  const aboveLong = isNum(ma120) ? price > ma120 : price > ma60;

  let stage;
  if (bullArranged && aboveLong) stage = '上升趋势';
  else if (bearArranged && !aboveLong) stage = '下降趋势';
  else if (bullArranged) stage = '反弹修复';
  else if (bearArranged) stage = '高位回落';
  else stage = '震荡整理';

  return {
    stage,
    arrangement: bullArranged ? '多头排列' : bearArranged ? '空头排列' : '均线交织',
    aboveMA20: isNum(ma20) ? price > ma20 : null,
    aboveMA60: isNum(ma60) ? price > ma60 : null,
  };
}

/** 量价配合：近 5日均量 vs 近 60 日均量，结合价格方向 */
function volumePrice(bars) {
  if (bars.length < 60) return null;
  const vols = bars.map((b) => b.volume).filter(isNum);
  const v5 = mean(vols.slice(-5));
  const v60 = mean(vols.slice(-60));
  const c = closes(bars);
  const priceChange5 = round(((c[c.length - 1] - c[c.length - 6]) / c[c.length - 6]) * 100, 2);
  const ratio = isNum(v5) && isNum(v60) && v60 > 0 ? round(v5 / v60, 2) : null;
  let pattern = '量价平稳';
  if (isNum(ratio) && isNum(priceChange5)) {
    if (ratio > 1.3 && priceChange5 > 2) pattern = '放量上涨';
    else if (ratio > 1.3 && priceChange5 < -2) pattern = '放量下跌';
    else if (ratio < 0.8 && priceChange5 > 2) pattern = '缩量上涨';
    else if (ratio < 0.8 && priceChange5 < -2) pattern = '缩量下跌';
  }
  return { vol5Avg: v5, vol60Avg: v60, volRatio5v60: ratio, priceChange5, pattern };
}

/**
 * 主入口：由日 K 线计算全部技术指标
 */
function computeTechnical(bars) {
  if (!Array.isArray(bars) || bars.length < 20) {
    return { available: false, reason: 'K 线数据不足（少于 20 个交易日）' };
  }
  const c = closes(bars);
  const price = c[c.length - 1];
  const ma5 = sma(c, 5);
  const ma10 = sma(c, 10);
  const ma20 = sma(c, 20);
  const ma60 = sma(c, 60);
  const ma120 = sma(c, 120);
  const ma250 = sma(c, 250);

  const yearSeg = c.slice(-250);
  const yearHigh = round(Math.max(...yearSeg), 2);
  const yearLow = round(Math.min(...yearSeg), 2);
  const yearPosition =
    yearHigh > yearLow ? round(((price - yearLow) / (yearHigh - yearLow)) * 100, 1) : null;

  const changes = {
    d5: c.length > 5 ? round(((price - c[c.length - 6]) / c[c.length - 6]) * 100, 2) : null,
    d20: c.length > 20 ? round(((price - c[c.length - 21]) / c[c.length - 21]) * 100, 2) : null,
    d60: c.length > 60 ? round(((price - c[c.length - 61]) / c[c.length - 61]) * 100, 2) : null,
    d250: c.length > 250 ? round(((price - c[c.length - 251]) / c[c.length - 251]) * 100, 2) : null,
  };

  return {
    available: true,
    barCount: bars.length,
    lastDate: bars[bars.length - 1].date,
    price,
    ma: { ma5, ma10, ma20, ma60, ma120, ma250 },
    maDeviation: {
      vsMA20: isNum(ma20) ? round(((price - ma20) / ma20) * 100, 2) : null,
      vsMA60: isNum(ma60) ? round(((price - ma60) / ma60) * 100, 2) : null,
    },
    trend: trendStage({ price, ma5, ma20, ma60, ma120 }),
    macd: macd(c),
    rsi14: rsi(c, 14),
    boll: boll(c),
    volatility60: volatility(c, 60),
    maxDrawdown250: maxDrawdown(yearSeg),
    yearHigh,
    yearLow,
    yearPosition,
    pricePercentile250: percentileRank(yearSeg, price),
    changes,
    supportResistance: supportResistance(bars),
    volumePrice: volumePrice(bars),
  };
}

module.exports = { computeTechnical, smaSeries, sma, macd, rsi, boll, volatility, maxDrawdown };
