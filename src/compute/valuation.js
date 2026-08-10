'use strict';
/**
 * 估值 / 资金 / 情绪计算（服务「好价格」板块）
 *
 * 估值历史分位说明（诚实标注口径）：
 *   历史 PE 序列 = 每个交易日收盘价 ÷ 该日可获得的最近一期 TTM 每股收益
 *   历史 PB 序列 = 每个交易日收盘价 ÷ 该日可获得的最近一期每股净资产
 *   财报按「报告期+ 45 天」视为已披露生效，避免使用未来信息。
 */
const { isNum, round, percentileRank, scoreLinear, clamp, mean } = require('../utils/num');
const { quarterly } = require('./fundamental');

/** 构造报告期 -> {epsTTM, bps} 映射（含 45天披露延迟） */
function buildFundamentalTimeline(finRows, totalShares) {
  const rows = [...(finRows || [])].sort((a, b) =>
    String(a.reportDate).localeCompare(String(b.reportDate))
  );
  if (!rows.length) return [];
  const qs = quarterly(rows, 'netProfit').reverse(); // 升序单季
  const timeline = [];
  for (let i = 3; i < qs.length; i += 1) {
    const window = qs.slice(i - 3, i + 1);
    const ttmProfit = window.reduce((s, x) => s + x.value, 0);
    const reportDate = qs[i].reportDate;
    const row = rows.find((r) => r.reportDate === reportDate);
    const effective = new Date(reportDate);
    effective.setDate(effective.getDate() + 45);
    timeline.push({
      reportDate,
      effectiveFrom: effective.toISOString().slice(0, 10),
      ttmProfit,
      epsTTM: isNum(totalShares) && totalShares > 0 ? ttmProfit / totalShares : null,
      bps: row?.bps ?? null,
    });
  }
  return timeline;
}

function pickEffective(timeline, date) {
  let found = null;
  for (const t of timeline) {
    if (t.effectiveFrom <= date) found = t;
    else break;
  }
  return found;
}

/** 历史 PE / PB 序列与当前分位 */
function valuationPercentile(bars, finRows, totalShares, current) {
  const timeline = buildFundamentalTimeline(finRows, totalShares);
  if (!bars?.length || !timeline.length) {
    return { available: false, reason: '缺少财务或 K 线数据，无法计算估值历史分位' };
  }
  const peSeries = [];
  const pbSeries = [];
  for (const b of bars) {
    const t = pickEffective(timeline, b.date);
    if (!t) continue;
    if (isNum(t.epsTTM) && t.epsTTM > 0) peSeries.push({ date: b.date, value: round(b.close / t.epsTTM, 2) });
    if (isNum(t.bps) && t.bps > 0) pbSeries.push({ date: b.date, value: round(b.close / t.bps, 2) });
  }
  const peVals = peSeries.map((x) => x.value);
  const pbVals = pbSeries.map((x) => x.value);

  /**
   * 分位必须用「与序列同源」的当前值，否则口径不一致会让分位失真。
   * 因此当前值优先取序列末值（自算），并与数据源公布值做交叉校验，差异较大时透明标注。
   */
  const selfPe = peVals.length ? peVals[peVals.length - 1] : null;
  const selfPb = pbVals.length ? pbVals[pbVals.length - 1] : null;
  const srcPe = current.peTTM ?? current.peDynamic ?? null;
  const srcPb = current.pb ?? null;

  const diffNote = [];
  const gap = (a, b) => (isNum(a) && isNum(b) && b !== 0 ? Math.abs(a - b) / Math.abs(b) : null);
  const peGap = gap(selfPe, srcPe);
  const pbGap = gap(selfPb, srcPb);
  if (peGap !== null && peGap > 0.15) {
    diffNote.push(`自算 PE ${selfPe} 与数据源公布值 ${srcPe} 存在差异（口径不同，分位以自算序列为准）`);
  }
  if (pbGap !== null && pbGap > 0.15) {
    diffNote.push(`自算 PB ${selfPb} 与数据源公布值 ${srcPb} 存在差异（口径不同，分位以自算序列为准）`);
  }

  const stats = (vals) => {
    if (!vals.length) return { min: null, max: null, median: null };
    const sorted = vals.slice().sort((a, b) => a - b);
    return {
      min: round(sorted[0], 2),
      max: round(sorted[sorted.length - 1], 2),
      median: round(sorted[Math.floor(sorted.length / 2)], 2),
    };
  };

  return {
    available: peVals.length >= 60 || pbVals.length >= 60,
    coverageDays: Math.max(peVals.length, pbVals.length),
    method: '收盘价 ÷ 同期 TTM 每股收益（财报按报告期+45 天生效），当前值取同一序列末值以保证口径一致',
    crossCheckNotes: diffNote,
    pe: {
      current: selfPe,
      sourceValue: srcPe,
      percentile: percentileRank(peVals, selfPe),
      ...stats(peVals),
      series: sample(peSeries, 120),
    },
    pb: {
      current: selfPb,
      sourceValue: srcPb,
      percentile: percentileRank(pbVals, selfPb),
      ...stats(pbVals),
      series: sample(pbSeries, 120),
    },
  };
}

/** 序列降采样，控制传输体积（移动端首屏预算 M-6） */
function sample(series, maxPoints) {
  if (series.length <= maxPoints) return series;
  const step = Math.ceil(series.length / maxPoints);
  return series.filter((_, i) => i % step === 0);
}

/**
 * 估值口径适用性（C-5）：亏损公司不展示 PE
 */
function valuationApplicability(quote, fundamental) {
  const netProfitTTM = fundamental?.metrics?.netProfitTTM;
  const lossMaking = isNum(netProfitTTM) ? netProfitTTM<= 0 : isNum(quote.netProfit) ? quote.netProfit <= 0 : false;
  const industry = quote.industry || '';
  const isFinancial = /银行|保险|证券|多元金融/.test(industry);
  const isRealEstate = /房地产/.test(industry);
  const primary = lossMaking ? 'PB' : isFinancial || isRealEstate ? 'PB' : 'PE';
  const notes = [];
  if (lossMaking) notes.push('公司当期为亏损状态，市盈率无意义，改用市净率与市销率口径');
  if (isFinancial) notes.push('金融行业以市净率为主要估值口径');
  if (isRealEstate) notes.push('房地产行业盈利波动大，以市净率为主要估值口径');
  return { primary, lossMaking, isFinancial, isRealEstate, notes };
}

/** 资金流向汇总 */
function computeFundFlow(rows) {
  if (!Array.isArray(rows) || !rows.length) {
    return { available: false, reason: '未获取到资金流向数据' };
  }
  const desc = [...rows].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const sumN = (n) => round(desc.slice(0, n).reduce((s, x) => s + (x.mainNet || 0), 0), 0);
  const net5 = sumN(5);
  const net10 = sumN(10);
  const net20 = sumN(20);
  const inflowDays5 = desc.slice(0, 5).filter((x) => (x.mainNet || 0) > 0).length;
  const inflowDays20 = desc.slice(0, 20).filter((x) => (x.mainNet || 0) > 0).length;
  return {
    available: true,
    lastDate: desc[0].date,
    mainNet5: net5,
    mainNet10: net10,
    mainNet20: net20,
    inflowDays5,
    inflowDays20,
    // 连续性：20日内净流入天数占比
    continuity: round((inflowDays20 / Math.min(20, desc.length)) * 100, 0),
    daily: desc.slice(0, 20).reverse(),
    direction: net5 > 0 && net20 > 0 ? '持续净流入' : net5 < 0 && net20 < 0 ? '持续净流出' : '进出反复',
  };
}

/* ===================== 公告 / 消息面归类 ===================== */
const EVENT_RULES = [
  { type: '业绩预喜', tone: 'positive', re: /(业绩预增|预盈|净利润.*增长|业绩快报.*增)/ },
  { type: '业绩预警', tone: 'negative', re: /(业绩预减|预亏|业绩变脸|净利润.*下降|亏损)/ },
  { type: '股份回购', tone: 'positive', re: /(回购|增持)/ },
  { type: '股东减持', tone: 'negative', re: /(减持|清仓|转让股份)/ },
  { type: '监管处罚', tone: 'negative', re: /(处罚|警示函|问询|立案|调查|监管工作函|整改)/ },
  { type: '诉讼仲裁', tone: 'negative', re: /(诉讼|仲裁|判决|执行)/ },
  { type: '资产减值', tone: 'negative', re: /(减值|计提|坏账)/ },
  { type: '股权质押', tone: 'negative', re: /(质押)/ },
  { type: '限售解禁', tone: 'negative', re: /(解禁|限售股.*流通)/ },
  { type: '重大合同', tone: 'positive', re: /(中标|重大合同|框架协议|战略合作)/ },
  { type: '分红派息', tone: 'positive', re: /(分红|派息|利润分配)/ },
  { type: '并购重组', tone: 'neutral', re: /(收购|重组|合并|吸收|资产出售)/ },
  { type: '对外投资', tone: 'neutral', re: /(对外投资|设立|增资)/ },
  { type: '定期报告', tone: 'neutral', re: /(季度报告|半年度报告|年度报告|年报|季报)/ },
  { type: '人事变动', tone: 'neutral', re: /(辞职|聘任|换届|变更.*(董事|监事|高级管理人员|会计师))/ },
  { type: '退市风险', tone: 'negative', re: /(退市|风险警示|其他风险)/ },
];

function classifyAnnouncements(rows) {
  if (!Array.isArray(rows) || !rows.length) {
    return { available: false, reason: '未获取到公告数据' };
  }
  const items = rows.map((r) => {
    const hit = EVENT_RULES.find((x) => x.re.test(r.title || ''));
    return {
      title: r.title,
      date: r.date,
      column: r.column,
      type: hit?.type || '其他',
      tone: hit?.tone || 'neutral',
    };
  });
  const positive = items.filter((x) => x.tone === 'positive').length;
  const negative = items.filter((x) => x.tone === 'negative').length;
  const neutral = items.length - positive - negative;
  const recent30 = items.filter((x) => {
    if (!x.date) return false;
    return Date.now() - new Date(x.date).getTime() <= 30 * 86400000;
  });
  const score = items.length
    ? Math.round(clamp(50 + ((positive - negative) / items.length) * 100, 0, 100))
    : null;
  return {
    available: true,
    total: items.length,
    positive,
    negative,
    neutral,
    recent30Count: recent30.length,
    sentimentScore: score,
    tone: score === null ? '未知' : score >= 60 ? '偏正面' : score <= 40 ? '偏负面' : '中性',
    items,
  };
}

/* ======================= 好价格评分 ======================= */
function computePrice({ quote, technical, valuation, fundFlow, sentiment, peerCompare, applicability }) {
  const modules = {};
  const evi = (label, value) => (isNum(value) ? { label, value } : null);

  // 估值贵贱（绝对）：分位越低分越高
  const pePct = valuation?.available ? valuation.pe.percentile : null;
  const pbPct = valuation?.available ? valuation.pb.percentile : null;
  const usedPct = applicability?.primary === 'PB' ? pbPct : pePct ?? pbPct;
  modules.valuationAbsolute = {
    title: '估值贵贱（对比自身历史）',
    score: isNum(usedPct) ? Math.round(100 - usedPct) : null,
    status: isNum(usedPct) ? 'ok' : 'unavailable',
    evidence: [
      evi('PE(TTM)', valuation?.pe?.current),
      evi('PE 历史分位(%)', pePct),
      evi('PB', valuation?.pb?.current),
      evi('PB 历史分位(%)', pbPct),
    ].filter(Boolean),
    note: valuation?.available ? valuation.method : valuation?.reason,
  };

  // 估值贵贱（相对同业）
  let relScore = null;
  const peerPe = peerCompare?.peerPeMedian;
  const curPe = valuation?.pe?.current;
  let premium = null;
  if (isNum(peerPe) && isNum(curPe) && peerPe > 0) {
    premium = round(((curPe - peerPe) / peerPe) * 100, 1);
    relScore = scoreLinear(premium, 80, -40);
  }
  modules.valuationRelative = {
    title: '估值贵贱（对比同业）',
    score: relScore,
    status: isNum(relScore) ? 'ok' : 'unavailable',
    evidence: [
      evi('本股PE', curPe),
      evi('同业 PE 中位数', peerPe),
      evi('相对同业溢价(%)', premium),
    ].filter(Boolean),
  };

  // 技术面位置
  let techScore = null;
  if (technical?.available) {
    const stageScore =
      {上升趋势: 78, 反弹修复: 62, 震荡整理: 50, 高位回落: 34, 下降趋势: 22 }[technical.trend.stage] ?? 50;
    // 年内位置过高反而不利（追高风险），做倒U处理
    const posScore = isNum(technical.yearPosition)
      ? Math.round(100 - Math.abs(technical.yearPosition - 40) * 1.2)
      : null;
    const rsiScore = isNum(technical.rsi14)
      ? Math.round(100 - Math.abs(technical.rsi14 - 45) * 1.6)
      : null;
    const parts = [stageScore, posScore, rsiScore].filter(isNum);
    techScore = parts.length ? Math.round(clamp(mean(parts), 0, 100)) : null;
  }
  modules.technical = {
    title: '技术面位置',
    score: techScore,
    status: technical?.available ? 'ok' : 'unavailable',
    evidence: technical?.available
      ? [
          { label: '趋势阶段', value: technical.trend.stage },
          { label: '均线排列', value: technical.trend.arrangement },
          evi('相对 MA20 偏离(%)', technical.maDeviation.vsMA20),
          evi('年内价格位置(%)', technical.yearPosition),
          evi('RSI(14)', technical.rsi14),
          evi('年化波动率(%)', technical.volatility60),
          technical.supportResistance
            ? { label: '支撑/压力', value: `${technical.supportResistance.support} / ${technical.supportResistance.resistance}` }
            : null,
          technical.volumePrice ? { label: '量价形态', value: technical.volumePrice.pattern } : null,
        ].filter(Boolean)
      : [],
    note: technical?.available ? null : technical?.reason,
  };

  // 资金态度
  let flowScore = null;
  if (fundFlow?.available) {
    const netScore = scoreLinear(fundFlow.mainNet20, -5e8, 5e8);
    const contScore = isNum(fundFlow.continuity) ? Math.round(fundFlow.continuity) : null;
    const parts = [netScore, contScore].filter(isNum);
    flowScore = parts.length ? Math.round(mean(parts)) : null;
  }
  modules.fundFlow = {
    title: '资金态度',
    score: flowScore,
    status: fundFlow?.available ? 'ok' : 'unavailable',
    evidence: fundFlow?.available
      ? [
          evi('主力净流入 5 日(元)', fundFlow.mainNet5),
          evi('主力净流入 20 日(元)', fundFlow.mainNet20),
          evi('20 日净流入天数', fundFlow.inflowDays20),
          { label: '资金方向', value: fundFlow.direction },
        ].filter(Boolean)
      : [],
    note: fundFlow?.available ? null : fundFlow?.reason,
  };

  // 市场情绪与消息面
  modules.sentiment = {
    title: '市场情绪与消息面',
    score: sentiment?.available ? sentiment.sentimentScore : null,
    status: sentiment?.available ? 'ok' : 'unavailable',
    evidence: sentiment?.available
      ? [
          { label: '公告统计', value: `正面 ${sentiment.positive} / 负面 ${sentiment.negative} / 中性 ${sentiment.neutral}` },
          { label: '整体倾向', value: sentiment.tone },
          evi('近 30 天公告数', sentiment.recent30Count),
        ].filter(Boolean)
      : [],
    note: sentiment?.available ? null : sentiment?.reason,
  };

  // 交易拥挤度
  const turnover = quote?.turnoverRate;
  modules.crowding = {
    title: '交易拥挤度',
    score: isNum(turnover) ? scoreLinear(turnover, 15, 1) : null,
    status: isNum(turnover) ? 'ok' : 'unavailable',
    evidence: [evi('换手率(%)', turnover), evi('量比', quote?.volumeRatio)].filter(Boolean),
  };

  const weights = {
    valuationAbsolute: 0.3,
    valuationRelative: 0.12,
    technical: 0.25,
    fundFlow: 0.15,
    sentiment: 0.1,
    crowding: 0.08,
  };
  let sum = 0;
  let wsum = 0;
  for (const [k, w] of Object.entries(weights)) {
    if (isNum(modules[k]?.score)) {
      sum += modules[k].score * w;
      wsum += w;
    }
  }
  const priceScore = wsum ? Math.round(clamp(sum / wsum, 0, 100)) : null;

  return { modules, priceScore, weights };
}

module.exports = {
  valuationPercentile,
  valuationApplicability,
  computeFundFlow,
  classifyAnnouncements,
  computePrice,
  buildFundamentalTimeline,
};
