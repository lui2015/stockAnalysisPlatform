'use strict';
/**
 * HTML 深度分析报告生成服务（基于 STOCK_ANALYSIS_SKILL）
 *
 * 混合生成策略：
 *  - 所有"数据表格"（行情快照、5年股价中位数、5年净利润变化、技术指标、资金面、宏观指数）
 *    由服务端用真实数据精确渲染，保证数字 100% 准确、绝不缺失。
 *  - "四派圆桌分析 / 总结 / 操作路线图 / 风险提示"等文字段落，调用混元 AI 生成（传入全部真实数据），
 *    并严格遵守「数据铁律」：未覆盖的数据严禁编造。
 *  - 最终用模板组装为自包含 HTML（深色主题 + Canvas 图表）。
 */

const path = require('path');
const fs = require('fs');
const db = require('../db');
const { chatJson } = require('../ai/client');
const logger = require('../utils/logger');
const config = require('../config');
const { uploadToCos } = require('./cosUpload');

const eastmoney = require('../datasource/eastmoney');
const sinaTencent = require('../datasource/sinaTencent');

const SKILL_MD_PATH = path.join(__dirname, '../../vendor/STOCK_ANALYSIS_SKILL/stock-analysis/SKILL.md');
const REPORTS_DIR = path.join(config.dataDir, 'reports', 'html');

function ensureDir() {
  fs.mkdirSync(REPORTS_DIR, { recursive: true });
}

const memo = new Map();
function cacheWrap(key, ttlMs, fn) {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.t < ttlMs) return hit.v;
  const v = fn();
  memo.set(key, { t: Date.now(), v });
  return v;
}

/* ----------------------------- 工具函数 ----------------------------- */

function inferMarket(sym) {
  if (/\.US$/i.test(sym)) return 200;
  if (/\.HK$/i.test(sym)) return 100;
  if (/\.SH$/i.test(sym)) return 1;
  return 2;
}
function currencyOf(market) {
  return market === 200 ? '$' : market === 100 ? 'HK$' : '¥';
}
function qv(q, names) {
  for (const n of names) if (q && q[n] != null && !Number.isNaN(q[n])) return q[n];
  return undefined;
}
function medianArr(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function toYi(v, cur) {
  if (v == null || Number.isNaN(v)) return '—';
  return (cur || '') + (v / 1e8).toFixed(2) + '亿';
}
function toWan(v, cur) {
  if (v == null || Number.isNaN(v)) return '—';
  return (cur || '') + (v / 1e4).toFixed(2) + '万';
}
function pct(v, digits = 2) {
  if (v == null || Number.isNaN(v)) return '—';
  return v.toFixed(digits) + '%';
}
function num(v, digits = 2) {
  if (v == null || Number.isNaN(v)) return '—';
  return Number(v).toLocaleString('zh-CN', { maximumFractionDigits: digits });
}

/**
 * 反转 JSON 字符串转义（chatJson 使用 json_object，AI 返回内容换行被转义为字面 \n）
 */
function unescapeJsonStr(s) {
  if (typeof s !== 'string') return s;
  return s
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\');
}

/** 把 AI 返回的文字（含换行）转为 HTML 段落 */
function toParagraphs(s) {
  if (!s) return '<p class="muted">（暂缺）</p>';
  return unescapeJsonStr(s)
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => `<p>${escapeHtml(l)}</p>`)
    .join('');
}
function escapeHtml(s) {
  return String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
}

/* ----------------------------- 数据准备 ----------------------------- */

async function fetchKlineData(symbol) {
  try {
    let kline = null;
    try { kline = await sinaTencent.kline(symbol, { klt: 101, limit: 1200 }); } catch (e) { logger.warn('sinaTencent K线失败', { symbol, error: e.message }); }
    if (!kline?.ok) { try { kline = await eastmoney.kline(symbol, { klt: 101, limit: 1200 }); } catch (e) { logger.warn('eastmoney K线失败', { symbol, error: e.message }); } }

    if (kline?.ok && kline.data?.length > 10) {
      const bars = kline.data
        .map((d) => ({
          date: String(d.date || ''),
          open: parseFloat(d.open),
          close: parseFloat(d.close),
          high: parseFloat(d.high),
          low: parseFloat(d.low),
          volume: parseFloat(d.volume) || 0,
        }))
        .filter((b) => !Number.isNaN(b.close) && b.close > 0 && b.date)
        .sort((a, b) => a.date.localeCompare(b.date));

      if (bars.length < 10) return { bars: [], yearStats: [], fiveYearMedian: null };

      const byYear = {};
      bars.forEach((b) => {
        const y = b.date.substring(0, 4);
        (byYear[y] = byYear[y] || []).push(b.close);
      });
      const yearStats = Object.entries(byYear)
        .map(([year, closes]) => ({
          year,
          median: medianArr(closes),
          high: Math.max(...closes),
          low: Math.min(...closes),
          count: closes.length,
        }))
        .sort((a, b) => a.year.localeCompare(b.year));

      const fiveYearMedian = medianArr(bars.map((b) => b.close));
      // 仅保留最近 6 个有数据的年份用于展示
      const displayYears = yearStats.slice(-6);
      return { bars, yearStats: displayYears, fiveYearMedian };
    }
  } catch (e) {
    logger.warn('补拉K线异常', { error: e.message });
  }
  return { bars: [], yearStats: [], fiveYearMedian: null };
}

/** 从 K 线计算技术指标（MA / MACD / KDJ / RSI / BOLL） */
function computeTechIndicators(bars) {
  if (!bars.length) return null;
  const closes = bars.map((b) => b.close);
  const highs = bars.map((b) => b.high);
  const lows = bars.map((b) => b.low);
  const n = closes.length;
  const ma = (p) => {
    const s = closes.slice(-p);
    return s.reduce((a, b) => a + b, 0) / s.length;
  };
  const ema = (arr, p) => {
    const k = 2 / (p + 1);
    let prev = arr[0];
    const res = [prev];
    for (let i = 1; i < arr.length; i++) { prev = arr[i] * k + prev * (1 - k); res.push(prev); }
    return res;
  };
  const ema12 = ema(closes, 12);
  const ema26 = ema(closes, 26);
  const difArr = closes.map((_, i) => ema12[i] - ema26[i]);
  const deaArr = ema(difArr, 9);
  const dif = difArr[n - 1];
  const dea = deaArr[n - 1];
  const macd = (dif - dea) * 2;

  // KDJ 迭代
  let K = 50, D = 50;
  const period = 9;
  for (let i = period - 1; i < n; i++) {
    const h = Math.max(...highs.slice(i - period + 1, i + 1));
    const l = Math.min(...lows.slice(i - period + 1, i + 1));
    const rsv = ((closes[i] - l) / (h - l || 1e-9)) * 100;
    K = (2 / 3) * K + (1 / 3) * rsv;
    D = (2 / 3) * D + (1 / 3) * K;
  }
  const J = 3 * K - 2 * D;

  // RSI(14)
  let gains = 0, losses = 0;
  for (let i = n - 14; i < n; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff; else losses -= diff;
  }
  const rsi = 100 - 100 / (1 + gains / (losses || 1e-9));

  // BOLL(20,2)
  const mb = ma(20);
  const slice = closes.slice(-20);
  const std = Math.sqrt(slice.reduce((s, v) => s + (v - mb) ** 2, 0) / 20);
  const up = mb + 2 * std;
  const dn = mb - 2 * std;

  return {
    MA5: ma(5), MA10: ma(10), MA20: ma(20), MA60: ma(60), MA120: ma(120), MA250: ma(250),
    dif, dea, macd, K, D, J, rsi, bollMid: mb, bollUp: up, bollDn: dn,
  };
}

async function fetchFinancials(symbol) {
  let mainFinance = [];
  try {
    const r = await eastmoney.mainFinance(symbol);
    if (r.ok && Array.isArray(r.data)) mainFinance = r.data;
  } catch (e) { logger.warn('mainFinance失败', { symbol, error: e.message }); }

  // 资金流：push2 在服务器上可能被 TLS 限制，多源尝试
  let fundFlow = [];
  for (const src of [eastmoney, sinaTencent]) {
    try {
      const r = await src.fundFlow(symbol, 30);
      if (r.ok && Array.isArray(r.data) && r.data.length) { fundFlow = r.data; break; }
    } catch (e) { logger.warn(`${src.name || 'src'} fundFlow 失败`, { symbol, error: e.message }); }
  }

  // 大盘指数：优先 eastmoney，fallback 到 sinaTencent（qt.gtimg.cn 可用）
  let market = null;
  for (const src of [eastmoney, sinaTencent]) {
    try {
      const r = await src.marketOverview();
      if (r.ok && r.data) { market = r.data; break; }
    } catch (e) { logger.warn(`${src.name || 'src'} marketOverview 失败`, { error: e.message }); }
  }

  return { mainFinance, fundFlow, market };
}

function buildProfitTable(mainFinance, cur) {
  const annual = mainFinance.filter(
    (f) => /-12-31$/.test(f.reportDate || '') || /年报/.test(f.reportType || '')
  );
  const sorted = annual.slice(-5).sort((a, b) => a.reportDate.localeCompare(b.reportDate));
  return sorted.map((f) => ({
    year: (f.reportDate || '').slice(0, 4),
    revenue: f.revenue,
    revenueYoY: f.revenueYoY,
    netProfit: f.netProfit,
    netProfitYoY: f.netProfitYoY,
    grossMargin: f.grossMargin,
    netMargin: f.netMargin,
    roe: f.roeWeighted,
    eps: f.eps,
    cur,
  }));
}

function buildFundFlowSummary(fundFlow) {
  if (!fundFlow || !fundFlow.length) return null;
  const sum = (arr) => arr.reduce((s, x) => s + (x.mainNet || 0), 0);
  const last = fundFlow[fundFlow.length - 1];
  return {
    lastDate: last.date,
    lastMainNet: last.mainNet,
    days5: sum(fundFlow.slice(-5)),
    days20: sum(fundFlow.slice(-20)),
    cur: currencyOf(inferMarketFromFlow(fundFlow)),
  };
}
function inferMarketFromFlow() { return 1; } // 资金流仅 A 股覆盖

/* ----------------------------- AI 文字生成 ----------------------------- */

function buildNarrativePrompt(ctx, data) {
  const L = [];
  L.push('请基于以下【真实数据】撰写个股深度分析的文字部分（结构化 JSON 输出）。');
  L.push('\n# 股票\n名称：' + ctx.stockName + '（' + ctx.symbol + '）  行业：' + (ctx.industry || '未知'));

  L.push('\n# 实时快照');
  L.push('现价 ' + num(ctx.price) + ctx.cur + '，涨跌幅 ' + pct(ctx.changePct) +
    '，总市值 ' + toYi(ctx.marketCap, ctx.cur) + '，PE(TTM) ' + num(ctx.peTTM) +
    '，PB ' + num(ctx.pb) + '，换手率 ' + pct(ctx.turnoverRate) + '，股息率 ' + pct(ctx.dividendYield));

  if (data.yearStats.length) {
    L.push('\n# 近五年股价中位数（已计算，单位：' + ctx.cur + '）');
    L.push('年份 | 中位数 | 最高 | 最低');
    data.yearStats.forEach((s) => L.push(s.year + ' | ' + s.median.toFixed(2) + ' | ' + s.high.toFixed(2) + ' | ' + s.low.toFixed(2)));
    L.push('五年整体中位数：' + (data.fiveYearMedian != null ? data.fiveYearMedian.toFixed(2) : 'N/A'));
  }

  if (data.profitTable.length) {
    L.push('\n# 近五年净利润变化（年度，单位：' + ctx.cur + '，金额为亿元）');
    L.push('年份 | 营收 | 营收同比 | 归母净利润 | 净利同比 | 毛利率 | 净利率 | ROE');
    data.profitTable.forEach((p) =>
      L.push(p.year + ' | ' + toYi(p.revenue) + ' | ' + pct(p.revenueYoY) + ' | ' + toYi(p.netProfit) +
        ' | ' + pct(p.netProfitYoY) + ' | ' + pct(p.grossMargin) + ' | ' + pct(p.netMargin) + ' | ' + pct(p.roe))
    );
  }

  if (data.tech) {
    const t = data.tech;
    L.push('\n# 技术指标（最新）');
    L.push('MA5/10/20/60/120/250：' + [t.MA5, t.MA10, t.MA20, t.MA60, t.MA120, t.MA250].map((x) => x.toFixed(2)).join(' / '));
    L.push('MACD：DIF ' + t.dif.toFixed(3) + '，DEA ' + t.dea.toFixed(3) + '，柱 ' + t.macd.toFixed(3));
    L.push('KDJ：K ' + t.K.toFixed(1) + '，D ' + t.D.toFixed(1) + '，J ' + t.J.toFixed(1));
    L.push('RSI(14)：' + t.rsi.toFixed(1));
    L.push('BOLL(20,2)：中轨 ' + t.bollMid.toFixed(2) + '，上轨 ' + t.bollUp.toFixed(2) + '，下轨 ' + t.bollDn.toFixed(2));
  }

  if (data.fundFlow) {
    const f = data.fundFlow;
    L.push('\n# 资金面（A股主力资金，单位：' + ctx.cur + '）');
    L.push('最近交易日 ' + f.lastDate + ' 主力净流入 ' + toWan(f.lastMainNet) +
      '；近5日 ' + toWan(f.days5) + '；近20日 ' + toWan(f.days20));
  } else {
    L.push('\n# 资金面：本平台暂未覆盖港股/美股资金流向数据。');
  }

  if (data.market && data.market.indexes && data.market.indexes.length) {
    L.push('\n# 大盘指数');
    data.market.indexes.forEach((idx) =>
      L.push(idx.name + '：' + num(idx.point) + '，涨跌幅 ' + pct(idx.changePct))
    );
  }

  if (ctx.businessSummary || ctx.businessStrengths.length || ctx.businessModules.length) {
    L.push('\n# 好生意分析（来自平台分析报告）');
    if (ctx.businessSummary) L.push('总体评价：' + ctx.businessSummary);
    if (ctx.businessStrengths.length) { L.push('优势：'); ctx.businessStrengths.forEach((s, i) => L.push('  ' + (i + 1) + '. ' + s)); }
    if (ctx.businessWeaknesses.length) { L.push('劣势：'); ctx.businessWeaknesses.forEach((w, i) => L.push('  ' + (i + 1) + '. ' + w)); }
    if (ctx.businessModules.length) {
      L.push('各维度评分与要点：');
      ctx.businessModules.forEach((m) => L.push('  - [' + m.title + '] 评分' + m.score + '分：' + m.summary + (m.points.length ? '（' + m.points.join('、') + '）' : '')));
    }
  }

  if (ctx.priceSummary || ctx.pePercentile != null) {
    L.push('\n# 好价格分析（来自平台分析报告）');
    if (ctx.priceSummary) L.push('总体评价：' + ctx.priceSummary);
    if (ctx.pePercentile != null) L.push('PE(TTM)历史分位：' + ctx.pePercentile.toFixed(1) + '%（中位数' + num(ctx.peMedian) + '，范围[' + num(ctx.peMin) + '-' + num(ctx.peMax) + ']）');
    if (ctx.priceSentiments.length) { L.push('消息面信号：'); ctx.priceSentiments.forEach((s, i) => L.push('  ' + (i + 1) + '. ' + (s.text || s.title || JSON.stringify(s)))); }
  }

  if (ctx.riskFindings.length) {
    L.push('\n# 风险排雷事件（已检查' + ctx.riskCheckedCount + '/' + ctx.riskTotalRules + '条规则）');
    ctx.riskFindings.forEach((f, i) => {
      const level = f.level || f.severity || '';
      const cat = f.category || f.type || '';
      const title = f.title || f.description || '';
      const detail = f.detail || f.content || '';
      L.push((i + 1) + '. [' + level + '] ' + cat + '：' + title + (detail ? ' - ' + detail : ''));
    });
  }

  L.push('\n\n# 输出要求（严格 JSON 对象，7 个字段缺一不可）');
  L.push('请仅输出一个 JSON 对象，不要包含 markdown 代码块标记（```json 或 ```），不要包含任何其他文字。');
  L.push('JSON 必须包含以下 7 个字段，每个字段的值必须是字符串（纯文字段落，可用 \\n 换行）：');
  L.push('{');
  L.push('  "industryTrend": "产业趋势派分析文字...",');
  L.push('  "valuation": "估值派分析文字...",');
  L.push('  "fundamental": "基本面派分析文字...",');
  L.push('  "signal": "信号派分析文字...",');
  L.push('  "summary": "综合总结文字...",');
  L.push('  "roadmap": "操作路线图文字...",');
  L.push('  "risk": "风险提示文字..."');
  L.push('}');
  L.push('');
  L.push('各字段内容要求：');
  L.push('industryTrend：产业趋势派分析（产业链拆解、驱动力、最受益环节、估值硬约束），200-400字。');
  L.push('valuation：估值派分析（宏观→仓位、行业景气、PE/分位/价格带、资金面校验），200-400字。');
  L.push('fundamental：基本面派分析（行业趋势、管理层、财报检查、估值分位、建仓建议），200-400字。');
  L.push('signal：信号派分析（政策/产业/资讯/资金 四层信号 ✅/⚠️/❌，组合判断与动作），200-400字。');
  L.push('summary：总结（每个派别一句话核心观点 + 给小白一句话 + 最值得验证的预测 + 最值得重视的风险），200-400字。');
  L.push('roadmap：操作路线图（不同情景下的策略与触发条件），150-300字。');
  L.push('risk：风险提示（明确、具体），100-200字。');
  L.push('\n# 数据铁律');
  L.push('1. 所有数字必须来自上方真实数据，严禁编造；2. 本平台未覆盖的数据（机构评级/目标价/南下资金/宏观新闻/港股美股资金）严禁捏造数字，可基于现有数据做定性分析并注明"数据局限"；3. 不使用专家个人名字，只用流派名称；4. 货币单位使用 ' + ctx.cur + '。');

  return L.join('\n');
}

/**
 * 从 AI 返回的 JSON 中提取各派文字内容
 * AI 可能返回字符串或嵌套对象（如 {title, content, points}），
 * 需要智能提取为纯文本段落。
 */
function extractAiJson(raw) {
  let obj = raw;
  try { obj = typeof raw === 'string' ? JSON.parse(raw) : raw; }
  catch (_) {
    const m = raw.match(/\{[\s\S]*\}/);
    if (m) { try { obj = JSON.parse(m[0]); } catch (__) {} }
  }
  if (typeof obj === 'string') return { raw: obj };
  const keys = ['industryTrend', 'valuation', 'fundamental', 'signal', 'summary', 'roadmap', 'risk'];
  const out = {};
  keys.forEach((k) => {
    let v = obj[k] || obj[k.toLowerCase()] || obj[k.charAt(0).toLowerCase() + k.slice(1)] || '';
    out[k] = extractText(v);
  });
  return out;
}

/**
 * 从任意值中提取文本：
 * - string → 直接返回（unescape）
 * - object → 按 title/content/text/summary/analysis/conclusion 优先级拼接
 * - array → 递归提取每项后用换行连接
 * - 其他 → String()
 */
function extractText(v) {
  if (typeof v === 'string') return unescapeJsonStr(v);
  if (Array.isArray(v)) return v.map((item) => extractText(item)).filter(Boolean).join('\n\n');
  if (v && typeof v === 'object') {
    // 按优先级尝试取字段
    const textFields = ['content', 'text', 'analysis', 'conclusion', 'summary', 'description', 'detail'];
    let parts = [];
    if (v.title) parts.push('**' + v.title + '**');
    for (const f of textFields) {
      if (v[f]) {
        const extracted = extractText(v[f]);
        if (extracted) parts.push(extracted);
      }
    }
    // 如果有 points/items 列表，也拼进去
    if (Array.isArray(v.points) && v.points.length) {
      parts.push(v.points.map((p) => {
        if (typeof p === 'string') return '- ' + p;
        if (p && typeof p === 'object') return '- ' + (p.text || p.content || p.title || JSON.stringify(p));
        return '';
      }).filter(Boolean).join('\n'));
    }
    if (Array.isArray(v.items) && v.items.length) {
      parts.push(v.items.map((item) => extractText(item)).filter(Boolean).join('\n'));
    }
    // 如果上面都没命中但对象有值，尝试把所有字符串字段拼起来
    if (!parts.length) {
      for (const [key, val] of Object.entries(v)) {
        if (typeof val === 'string' && val.length > 4) parts.push(val);
        else if (Array.isArray(val)) {
          const sub = extractText(val);
          if (sub) parts.push(sub);
        }
      }
    }
    return parts.filter(Boolean).join('\n\n');
  }
  return v != null ? String(v) : '';
}

async function generateNarrative(ctx, data) {
  let skillMd = '';
  try { skillMd = fs.readFileSync(SKILL_MD_PATH, 'utf-8'); } catch (_) {}
  const userPrompt = buildNarrativePrompt(ctx, data);
  const result = await chatJson({
    system: (skillMd ? skillMd + '\n\n' : '') +
      '你是一位资深股票分析师，请严格遵循 STOCK_ANALYSIS_SKILL 的流程与「数据铁律」，基于用户提供的真实数据输出结构化分析。',
    user: userPrompt,
    temperature: 0.6,
    maxTokens: 6000,
  });
  const rawContent = result.content || result;
  logger.info('AI 原始返回（前500字符）', { preview: typeof rawContent === 'string' ? rawContent.slice(0, 500) : JSON.stringify(rawContent).slice(0, 500) });
  const parsed = extractAiJson(rawContent);
  logger.info('AI 提取结果', { keys: Object.keys(parsed), hasIndustryTrend: !!parsed.industryTrend, hasValuation: !!parsed.valuation, hasFundamental: !!parsed.fundamental, hasSignal: !!parsed.signal, hasSummary: !!parsed.summary, hasRoadmap: !!parsed.roadmap, hasRisk: !!parsed.risk });
  return parsed;
}

/* ----------------------------- HTML 渲染 ----------------------------- */

function renderHtml(ctx, data, narrative) {
  const cur = ctx.cur;
  const now = new Date();
  const asOf = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  // 快照卡片（字段存在才显示）
  const snap = [];
  snap.push(['现价', num(ctx.price) + cur + ' <span class="' + (ctx.changePct >= 0 ? 'up' : 'down') + '">' + (ctx.changePct >= 0 ? '+' : '') + pct(ctx.changePct) + '</span>']);
  snap.push(['总市值', toYi(ctx.marketCap, cur)]);
  snap.push(['PE(TTM)', num(ctx.peTTM)]);
  if (ctx.peStatic != null) snap.push(['PE(静)', num(ctx.peStatic)]);
  if (ctx.pb != null) snap.push(['PB', num(ctx.pb)]);
  if (ctx.dividendYield != null) snap.push(['股息率', pct(ctx.dividendYield)]);
  if (ctx.turnoverRate != null) snap.push(['换手率', pct(ctx.turnoverRate)]);
  if (ctx.amount != null) snap.push(['成交额', toYi(ctx.amount, cur)]);
  if (ctx.high52w != null) snap.push(['52周高', num(ctx.high52w) + cur]);
  if (ctx.low52w != null) snap.push(['52周低', num(ctx.low52w) + cur]);
  // 额外财务快照
  if (ctx.roe != null) snap.push(['ROE', pct(ctx.roe)]);
  if (ctx.revenue != null) snap.push(['营收', toYi(ctx.revenue, cur)]);
  if (ctx.netProfit != null) snap.push(['净利润', toYi(ctx.netProfit, cur)]);
  if (ctx.grossMargin != null) snap.push(['毛利率', pct(ctx.grossMargin)]);
  if (ctx.debtRatio != null) snap.push(['负债率', pct(ctx.debtRatio)]);
  const snapHtml = snap.map(([k, v]) => `<div class="kv"><span class="k">${k}</span><span class="v">${v}</span></div>`).join('');

  // 中位数表
  const medianRows = data.yearStats.map((s) => {
    const pos = data.fiveYearMedian ? ((s.median / data.fiveYearMedian) * 100 - 100) : null;
    return `<tr><td>${s.year}</td><td>${num(s.median)}</td><td>${num(s.high)}</td><td>${num(s.low)}</td><td>${s.count}</td><td class="${pos >= 0 ? 'up' : 'down'}">${pos != null ? (pos >= 0 ? '+' : '') + pos.toFixed(1) + '%' : '—'}</td></tr>`;
  }).join('');
  const medianSection = data.yearStats.length
    ? `<table class="data"><thead><tr><th>年份</th><th>收盘价中位数</th><th>年度最高</th><th>年度最低</th><th>交易日</th><th>vs 5年中值</th></tr></thead><tbody>${medianRows}</tbody>
       <tfoot><tr><td>5年整体</td><td colspan="5">${num(data.fiveYearMedian)} ${cur}（当前价 ${num(ctx.price)}${cur} 位于 ${data.fiveYearMedian ? ((ctx.price / data.fiveYearMedian) * 100 - 100).toFixed(1) : '?'}% 分位）</td></tr></tfoot></table>`
    : '<p class="muted">K线数据暂不可用，无法计算股价中位数。</p>';

  // 净利润表
  const profitRows = data.profitTable.map((p) => `<tr>
    <td>${p.year}</td>
    <td>${toYi(p.revenue, cur)}</td>
    <td class="${p.revenueYoY >= 0 ? 'up' : 'down'}">${pct(p.revenueYoY)}</td>
    <td>${toYi(p.netProfit, cur)}</td>
    <td class="${p.netProfitYoY >= 0 ? 'up' : 'down'}">${pct(p.netProfitYoY)}</td>
    <td>${pct(p.grossMargin)}</td>
    <td>${pct(p.netMargin)}</td>
    <td>${pct(p.roe)}</td>
  </tr>`).join('');
  const profitSection = data.profitTable.length
    ? `<table class="data"><thead><tr><th>年度</th><th>营收</th><th>营收同比</th><th>归母净利润</th><th>净利同比</th><th>毛利率</th><th>净利率</th><th>ROE</th></tr></thead><tbody>${profitRows}</tbody></table>`
    : '<p class="muted">财报数据暂不可用。</p>';

  // 技术指标
  const tech = data.tech;
  const techHtml = tech ? `<div class="kv-grid">
    ${[['MA5', tech.MA5], ['MA10', tech.MA10], ['MA20', tech.MA20], ['MA60', tech.MA60], ['MA120', tech.MA120], ['MA250', tech.MA250]].map(([k, v]) => `<div class="kv"><span class="k">${k}</span><span class="v">${num(v)}</span></div>`).join('')}
    <div class="kv"><span class="k">MACD(DIF/DEA/柱)</span><span class="v">${tech.dif.toFixed(3)} / ${tech.dea.toFixed(3)} / ${tech.macd.toFixed(3)}</span></div>
    <div class="kv"><span class="k">KDJ(K/D/J)</span><span class="v">${tech.K.toFixed(1)} / ${tech.D.toFixed(1)} / ${tech.J.toFixed(1)}</span></div>
    <div class="kv"><span class="k">RSI(14)</span><span class="v">${tech.rsi.toFixed(1)}</span></div>
    <div class="kv"><span class="k">BOLL(中/上/下)</span><span class="v">${tech.bollMid.toFixed(2)} / ${tech.bollUp.toFixed(2)} / ${tech.bollDn.toFixed(2)}</span></div>
  </div>` : '<p class="muted">K线数据暂不可用，无法计算技术指标。</p>';

  // 资金面
  const fundHtml = data.fundFlow ? `<div class="kv-grid">
    <div class="kv"><span class="k">最近交易日</span><span class="v">${data.fundFlow.lastDate}</span></div>
    <div class="kv"><span class="k">当日主力净流入</span><span class="v ${data.fundFlow.lastMainNet >= 0 ? 'up' : 'down'}">${toWan(data.fundFlow.lastMainNet, cur)}</span></div>
    <div class="kv"><span class="k">近5日主力净流入</span><span class="v ${data.fundFlow.days5 >= 0 ? 'up' : 'down'}">${toWan(data.fundFlow.days5, cur)}</span></div>
    <div class="kv"><span class="k">近20日主力净流入</span><span class="v ${data.fundFlow.days20 >= 0 ? 'up' : 'down'}">${toWan(data.fundFlow.days20, cur)}</span></div>
  </div>` : '<p class="muted">本平台暂未覆盖港股/美股资金流向数据。</p>';

  // 宏观指数
  const macroHtml = data.market && data.market.indexes && data.market.indexes.length
    ? `<div class="kv-grid">${data.market.indexes.map((idx) => `<div class="kv"><span class="k">${idx.name}</span><span class="v ${idx.changePct >= 0 ? 'up' : 'down'}">${num(idx.point)} (${idx.changePct >= 0 ? '+' : ''}${pct(idx.changePct)})</span></div>`).join('')}</div>`
    : '<p class="muted">大盘指数数据暂不可用。</p>';

  const N = narrative || {};
  const panel = (title, color, body) => `<div class="panel panel-${color}"><div class="panel-bar"></div><div class="panel-body"><h3>${title}</h3>${body}</div></div>`;

  // Canvas 数据
  const medianYears = JSON.stringify(data.yearStats.map((s) => s.year));
  const medianVals = JSON.stringify(data.yearStats.map((s) => +s.median.toFixed(2)));
  const profitYears = JSON.stringify(data.profitTable.map((p) => p.year));
  const profitVals = JSON.stringify(data.profitTable.map((p) => +(p.netProfit / 1e8).toFixed(2)));
  const profitYoy = JSON.stringify(data.profitTable.map((p) => toPctSafe(p.netProfitYoY)));

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(ctx.stockName)} 深度分析报告</title>
<style>
  :root{ --bg:#0f1117; --card:#171a23; --card2:#1d212c; --border:#2a2f3a; --text:#e6e8ee; --text3:#9aa3b2; --brand:#4f8cff; --up:#ff4d4f; --down:#1bbf72; --c-ind:#4f8cff; --c-val:#ff9f43; --c-fun:#1bbf72; --c-sig:#b07cff; }
  *{box-sizing:border-box;margin:0;padding:0}
  body{background:var(--bg);color:var(--text);font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;line-height:1.7;padding:24px;max-width:1080px;margin:0 auto}
  h1{font-size:26px;margin-bottom:4px}
  .sub{color:var(--text3);font-size:13px;margin-bottom:20px}
  .section{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:18px 20px;margin-bottom:18px}
  .section h2{font-size:18px;margin-bottom:14px;padding-left:10px;border-left:4px solid var(--brand)}
  .kv-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px}
  .kv{background:var(--card2);border:1px solid var(--border);border-radius:8px;padding:10px 12px;display:flex;flex-direction:column}
  .kv .k{color:var(--text3);font-size:12px}
  .kv .v{font-size:17px;font-weight:600;margin-top:2px}
  table.data{width:100%;border-collapse:collapse;font-size:13px;margin-top:6px}
  table.data th,table.data td{border:1px solid var(--border);padding:7px 9px;text-align:right}
  table.data th{background:var(--card2);color:var(--text3);font-weight:600}
  table.data tfoot td{background:var(--card2);font-weight:600}
  .up{color:var(--up)} .down{color:var(--down)} .muted{color:var(--text3)}
  .panels{display:grid;grid-template-columns:1fr;gap:14px}
  @media(min-width:760px){.panels{grid-template-columns:1fr 1fr}}
  .panel{background:var(--card);border:1px solid var(--border);border-radius:12px;overflow:hidden;display:flex}
  .panel-bar{width:6px;flex:0 0 6px}
  .panel-ind .panel-bar{background:var(--c-ind)} .panel-val .panel-bar{background:var(--c-val)}
  .panel-fun .panel-bar{background:var(--c-fun)} .panel-sig .panel-bar{background:var(--c-sig)}
  .panel-body{padding:14px 16px;flex:1}
  .panel-body h3{font-size:15px;margin-bottom:8px}
  .panel-body p{font-size:13.5px;color:#d4d8e0;margin-bottom:6px}
  .chart-wrap{background:var(--card2);border-radius:8px;padding:10px;margin-top:8px}
  canvas{width:100%;display:block}
  .foot{color:var(--text3);font-size:12px;text-align:center;margin-top:24px;line-height:1.6}
  .tag{display:inline-block;padding:2px 8px;border-radius:6px;font-size:12px;background:var(--card2);border:1px solid var(--border);margin-right:6px}
</style>
</head>
<body>
  <h1>${escapeHtml(ctx.stockName)} <span class="muted" style="font-size:16px">${ctx.symbol}</span></h1>
  <div class="sub">个股深度可视化分析 · 数据截止 ${asOf} · 货币单位 ${cur}</div>

  <div class="section"><h2>实时快照</h2><div class="kv-grid">${snapHtml}</div></div>

  <div class="section"><h2>近五年股价中位数</h2>${medianSection}
    <div class="chart-wrap"><canvas id="medianChart" height="220"></canvas></div>
  </div>

  <div class="section"><h2>近五年净利润变化</h2>${profitSection}
    <div class="chart-wrap"><canvas id="profitChart" height="240"></canvas></div>
  </div>

  <div class="section"><h2>技术指标概览</h2>${techHtml}</div>

  <div class="section"><h2>资金面</h2>${fundHtml}</div>

  <div class="section"><h2>宏观环境快扫</h2>${macroHtml}
    <p class="muted" style="margin-top:8px">注：本平台聚焦个股数据，宏观新闻与南向/卖空资金暂未覆盖，相关判断请结合公开信息。</p>
  </div>

  <div class="section"><h2>四派圆桌分析</h2><div class="panels">
    ${panel('产业趋势派', 'ind', toParagraphs(N.industryTrend))}
    ${panel('估值派', 'val', toParagraphs(N.valuation))}
    ${panel('基本面派', 'fun', toParagraphs(N.fundamental))}
    ${panel('信号派', 'sig', toParagraphs(N.signal))}
  </div></div>

  <div class="section"><h2>总结与操作路线图</h2>
    <h3 style="font-size:15px;margin:6px 0">综合总结</h3>${toParagraphs(N.summary)}
    <h3 style="font-size:15px;margin:14px 0 6px">操作路线图</h3>${toParagraphs(N.roadmap)}
  </div>

  <div class="section"><h2>风险提示</h2>${toParagraphs(N.risk)}</div>

  <div class="foot">
    本报告由 AI 基于公开行情与财务数据自动生成，仅供学习研究，不构成任何投资建议。市场有风险，投资需谨慎。<br>
    数据来源：东方财富 / 新浪财经。机构评级、目标价、宏观新闻等未覆盖数据请勿据此推断。
  </div>

<script>
// roundRect polyfill
if (!CanvasRenderingContext2D.prototype.roundRect) {
  CanvasRenderingContext2D.prototype.roundRect = function(x,y,w,h,r){
    if (typeof r === 'number') r = {tl:r,tr:r,br:r,bl:r};
    this.beginPath();
    this.moveTo(x+r.tl,y); this.lineTo(x+w-r.tr,y); this.quadraticCurveTo(x+w,y,x+w,y+r.tr);
    this.lineTo(x+w,y+h-r.br); this.quadraticCurveTo(x+w,y+h,x+w-r.br,y+h);
    this.lineTo(x+r.bl,y+h); this.quadraticCurveTo(x,y+h,x,y+h-r.bl);
    this.lineTo(x,y+r.tl); this.quadraticCurveTo(x,y,x+r.tl,y); this.closePath(); return this;
  };
}
var MEDIAN_YEARS=${medianYears}, MEDIAN_VALS=${medianVals};
var PROFIT_YEARS=${profitYears}, PROFIT_VALS=${profitVals}, PROFIT_YOY=${profitYoy};

function drawBars(canvas, years, vals, color){
  var ctx=canvas.getContext('2d');
  var W=Math.max(canvas.offsetWidth,800), H=canvas.height;
  canvas.width=W; var pad=38;
  ctx.clearRect(0,0,W,H);
  var max=Math.max.apply(null,vals), min=Math.min.apply(null,vals);
  var top=max*1.15, bot=Math.min(0,min);
  var gh=H-pad-20, gw=W-pad-20;
  function y(v){ return pad + gh - (v-bot)/(top-bot)*gh; }
  // 轴线
  ctx.strokeStyle='#2a2f3a'; ctx.lineWidth=1;
  ctx.beginPath(); ctx.moveTo(pad,pad); ctx.lineTo(pad,pad+gh); ctx.lineTo(pad+gw,pad+gh); ctx.stroke();
  var bw=gw/vals.length*0.55;
  vals.forEach(function(v,i){
    var x=pad+gw*(i+0.5)/vals.length - bw/2;
    var yv=y(v);
    ctx.fillStyle=color; ctx.globalAlpha=0.85;
    ctx.beginPath(); ctx.roundRect(x,yv,bw,pad+gh-yv,4); ctx.fill(); ctx.globalAlpha=1;
    ctx.fillStyle='#9aa3b2'; ctx.font='11px sans-serif'; ctx.textAlign='center';
    ctx.fillText(v.toFixed(2), x+bw/2, yv-6);
    ctx.fillStyle='#e6e8ee'; ctx.fillText(years[i], x+bw/2, pad+gh+14);
  });
}
function drawCombo(canvas, years, bars, line){
  var ctx=canvas.getContext('2d');
  var W=Math.max(canvas.offsetWidth,800), H=canvas.height;
  canvas.width=W; var pad=44;
  ctx.clearRect(0,0,W,H);
  var gw=W-pad-30, gh=H-pad-20;
  var maxB=Math.max.apply(null,bars), minB=Math.min.apply(null,bars);
  var maxL=Math.max.apply(null,line), minL=Math.min.apply(null,line);
  var topB=maxB*1.15, botB=Math.min(0,minB);
  var topL=Math.max(maxL,0)*1.2, botL=Math.min(minL,0)*1.2;
  function yb(v){ return pad+gh-(v-botB)/(topB-botB)*gh; }
  function yl(v){ return pad+gh-(v-botL)/(topL-botL)*gh; }
  ctx.strokeStyle='#2a2f3a'; ctx.lineWidth=1;
  ctx.beginPath(); ctx.moveTo(pad,pad); ctx.lineTo(pad,pad+gh); ctx.lineTo(pad+gw,pad+gh); ctx.stroke();
  var bw=gw/bars.length*0.5;
  bars.forEach(function(v,i){
    var x=pad+gw*(i+0.5)/bars.length-bw/2; var yv=yb(v);
    ctx.fillStyle='#4f8cff'; ctx.globalAlpha=0.85;
    ctx.beginPath(); ctx.roundRect(x,yv,bw,pad+gh-yv,4); ctx.fill(); ctx.globalAlpha=1;
    ctx.fillStyle='#9aa3b2'; ctx.font='11px sans-serif'; ctx.textAlign='center';
    ctx.fillText(years[i], x+bw/2, pad+gh+14);
  });
  ctx.strokeStyle='#ff9f43'; ctx.lineWidth=2; ctx.beginPath();
  line.forEach(function(v,i){ var x=pad+gw*(i+0.5)/bars.length; var y=yl(v); i?ctx.lineTo(x,y):ctx.moveTo(x,y); });
  ctx.stroke();
  ctx.fillStyle='#ff9f43'; ctx.font='11px sans-serif';
  line.forEach(function(v,i){ var x=pad+gw*(i+0.5)/bars.length; ctx.fillText(v.toFixed(0)+'%', x, yl(v)-6); });
}

function drawAll(){
  if (MEDIAN_YEARS && MEDIAN_YEARS.length) drawBars(document.getElementById('medianChart'), MEDIAN_YEARS, MEDIAN_VALS, '#4f8cff');
  if (PROFIT_YEARS && PROFIT_YEARS.length) drawCombo(document.getElementById('profitChart'), PROFIT_YEARS, PROFIT_VALS, PROFIT_YOY);
}
window.addEventListener('load', drawAll);
setTimeout(drawAll, 500);
window.addEventListener('resize', drawAll);
</script>
</body>
</html>`;
}

function toPctSafe(v) { return (v == null || Number.isNaN(v)) ? 0 : +v.toFixed(1); }

/* ----------------------------- 主流程 ----------------------------- */

/**
 * @param {string} reportId 分析记录 ID
 * @returns {{ url: string, filePath: string }}
 */
async function generateHtmlReport(reportId) {
  ensureDir();

  const r = db.getReport(reportId);
  if (!r || !r.quote) throw new Error(`报告不存在: ${reportId}`);

  const symbol = r.symbol || (r.code ? r.code : null);
  if (!symbol) throw new Error('报告缺少标的代码');
  const market = inferMarket(symbol);
  const cur = currencyOf(market);

  const q = r.quote || {};
  const ctx = {
    stockName: r.name || q.name || '未知',
    symbol,
    industry: r.industry || q.industry || '',
    cur,
    price: qv(q, ['price']),
    changePct: qv(q, ['changePct', 'changePercent']),
    marketCap: qv(q, ['marketCap']),
    peTTM: qv(q, ['peTTM']),
    peStatic: qv(q, ['peStatic', 'peDynamic']),
    pb: qv(q, ['pb', 'pbMRQ']),
    dividendYield: qv(q, ['dividendYield', 'dividendRatio']),
    turnoverRate: qv(q, ['turnoverRate']),
    amount: qv(q, ['amount']),
    high52w: qv(q, ['high52w', 'week52High']),
    low52w: qv(q, ['low52w', 'week52Low']),
    // 额外从 quote 提取的财务快照
    roe: qv(q, ['roe']),
    revenue: qv(q, ['revenue']),
    revenueYoY: qv(q, ['revenueYoY']),
    netProfit: qv(q, ['netProfit']),
    netProfitYoY: qv(q, ['netProfitYoY']),
    grossMargin: qv(q, ['grossMargin']),
    debtRatio: qv(q, ['debtRatio']),
    ps: qv(q, ['ps']),
  };

  const sections = r.sections || [];

  // 好生意：从 modules / strengths / weaknesses / summary 提取
  const bizSec = sections[0] || {};
  const bizModules = Array.isArray(bizSec.modules) ? bizSec.modules : [];
  ctx.businessSummary = bizSec.summary || '';
  ctx.businessStrengths = Array.isArray(bizSec.strengths) ? bizSec.strengths : [];
  ctx.businessWeaknesses = Array.isArray(bizSec.weaknesses) ? bizSec.weaknesses : [];
  ctx.businessModules = bizModules.map((m) => ({
    title: m.title || m.key || '',
    score: m.score,
    summary: m.summary || '',
    points: Array.isArray(m.points) ? m.points : [],
  }));

  // 好价格：从 valuation / summary / sentimentItems 提取
  const priceSec = sections[1] || {};
  ctx.priceSummary = priceSec.summary || '';
  const priceVal = priceSec.valuation || {};
  ctx.pePercentile = priceVal.pe ? (priceVal.pe.percentile ?? null) : null;
  ctx.peMedian = priceVal.pe ? (priceVal.pe.median ?? null) : null;
  ctx.peMin = priceVal.pe ? (priceVal.pe.min ?? null) : null;
  ctx.peMax = priceVal.pe ? (priceVal.pe.max ?? null) : null;
  ctx.priceSentiments = Array.isArray(priceSec.sentimentItems) ? priceSec.sentimentItems : [];

  // 风险排雷：从 findings / checkedRiskItems 提取
  const riskSec = sections[2] || {};
  ctx.riskFindings = Array.isArray(riskSec.findings) ? riskSec.findings : [];
  ctx.riskCheckedCount = riskSec.checkedRiskItems ? riskSec.checkedRiskItems.length : 0;
  ctx.riskTotalRules = riskSec.totalRules || 0;

  logger.info('开始生成深度报告', { reportId, symbol, market, cur });

  // 并行拉取数据
  const [kline, fin] = await Promise.all([
    cacheWrap('kline:' + symbol, 10 * 60 * 1000, () => fetchKlineData(symbol)),
    cacheWrap('fin:' + symbol, 10 * 60 * 1000, () => fetchFinancials(symbol)),
  ]);

  const tech = kline.bars.length ? computeTechIndicators(kline.bars) : null;
  const profitTable = buildProfitTable(fin.mainFinance, cur);
  const fundFlow = buildFundFlowSummary(fin.fundFlow);

  const data = {
    yearStats: kline.yearStats,
    fiveYearMedian: kline.fiveYearMedian,
    tech,
    profitTable,
    fundFlow,
    market: fin.market,
  };

  // AI 生成文字段落（带超时保护）
  let narrative = {};
  try {
    narrative = await Promise.race([
      generateNarrative(ctx, data),
      new Promise((_, reject) => setTimeout(() => reject(new Error('AI叙述生成超时(60s)')), 60000)),
    ]);
  } catch (e) {
    logger.error('AI 文字生成失败，使用空段落', { error: e.message });
  }

  const htmlContent = renderHtml(ctx, data, narrative);

  const filename = `${reportId}_${Date.now()}.html`;
  const filePath = path.join(REPORTS_DIR, filename);
  fs.writeFileSync(filePath, htmlContent, 'utf-8');

  logger.info('HTML深度报告已生成', { reportId, symbol, filename, size: htmlContent.length });
  const cosUrl = uploadToCos(`stockanalysis/reports/html/${filename}`, Buffer.from(htmlContent, 'utf8'));
  return { url: cosUrl || `reports/html/${filename}`, filePath };
}

module.exports = { generateHtmlReport, REPORTS_DIR };
