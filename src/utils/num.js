'use strict';
/** 数值与格式化工具 */

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function toNum(v) {
  if (v === null || v === undefined || v === '' || v === '-') return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

function round(v, d = 2) {
  if (!isNum(v)) return null;
  const p = 10 ** d;
  return Math.round(v * p) / p;
}

function pct(v, d = 2) {
  if (!isNum(v)) return '—';
  return `${round(v, d)}%`;
}

/** 大数字中文化：1.23亿 / 4567万 */
function humanMoney(v) {
  if (!isNum(v)) return '—';
  const abs = Math.abs(v);
  if (abs >= 1e12) return `${round(v / 1e12, 2)}万亿`;
  if (abs >= 1e8) return `${round(v / 1e8, 2)}亿`;
  if (abs >= 1e4) return `${round(v / 1e4, 2)}万`;
  return String(round(v, 2));
}

/** 序列在自身历史中的分位（0-100），用于估值分位 */
function percentileRank(series, value) {
  const arr = series.filter(isNum);
  if (!arr.length || !isNum(value)) return null;
  const below = arr.filter((x) => x <= value).length;
  return round((below / arr.length) * 100, 1);
}

/** 复合年均增长率 CAGR(%) */
function cagr(first, last, years) {
  if (!isNum(first) || !isNum(last) || !isNum(years) || years <= 0) return null;
  if (first <= 0) return null; // 起点为负/零时CAGR 无意义，交由上层说明
  const r = (last / first) ** (1 / years) - 1;
  return Number.isFinite(r) ? round(r * 100, 2) : null;
}

function mean(arr) {
  const a = arr.filter(isNum);
  if (!a.length) return null;
  return round(a.reduce((s, x) => s + x, 0) / a.length, 4);
}

function stdev(arr) {
  const a = arr.filter(isNum);
  if (a.length < 2) return null;
  const m = a.reduce((s, x) => s + x, 0) / a.length;
  const v = a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1);
  return round(Math.sqrt(v), 4);
}

function clamp(v, lo, hi) {
  if (!isNum(v)) return lo;
  return Math.min(hi, Math.max(lo, v));
}

/** 线性映射打分：把指标值映射到 0-100 */
function scoreLinear(value, worst, best) {
  if (!isNum(value)) return null;
  if (worst === best) return 50;
  const r = (value - worst) / (best - worst);
  return Math.round(clamp(r, 0, 1) * 100);
}

function safeDiv(a, b) {
  if (!isNum(a) || !isNum(b) || b === 0) return null;
  return a / b;
}

module.exports = {
  isNum,
  toNum,
  round,
  pct,
  humanMoney,
  percentileRank,
  cagr,
  mean,
  stdev,
  clamp,
  scoreLinear,
  safeDiv,
};
