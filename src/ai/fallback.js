'use strict';
/**
 * 规则版板块生成（需求 F3-9 降级路径）
 *
 * 当模型不可用、超时、返回非法 JSON 或达到预算上限时，
 * 用确定性文案模板 + 计算层数字生成板块内容，保证页面不空白、不报错。
 * 所有由本模块产出的板块会带上 generatedBy = 'rules' 标记，前端显式提示。
 */
const { isNum, humanMoney } = require('../utils/num');

const fmt = (v, unit = '') => (isNum(v) ? `${v}${unit}` : '数据缺失');

function tagByScore(score, labels) {
  if (!isNum(score)) return '数据不足';
  if (score >= 75) return labels[0];
  if (score >= 60) return labels[1];
  if (score >= 45) return labels[2];
  return labels[3];
}

/* ============================ ② 好生意 ============================ */
function businessFallback(slice) {
  if (!slice?.available) {
    return {
      summary: `因缺少财务数据（${slice?.reason || '数据源不可用'}），本板块无法评估公司质地。`,
      tag: '数据不足',
      modules: [],
      strengths: [],
      weaknesses: [],
    };
  }
  const p = slice.profitability;
  const g = slice.growth;
  const q = slice.earningsQuality;
  const bm = slice.businessModel;
  const s = slice.solvency;

  const modules = [
    {
      key: 'businessModel',
      title: '生意模式',
      summary: `最新毛利率 ${fmt(bm.grossMarginLatest, '%')}，近 5 年均值 ${fmt(bm.grossMarginAvg5, '%')}，净利率 ${fmt(bm.netMarginLatest, '%')}。`,
      points: [
        `毛利率近 5 年波动（标准差）为 ${fmt(bm.grossMarginStd5)}，可用于判断定价权是否稳定。`,
        isNum(q.receivableToRevenue)
          ? `应收账款占营业收入 ${q.receivableToRevenue}%，反映对下游的收款强度。`
          : '因缺少应收账款数据，收款强度未做判断。',
      ],
    },
    {
      key: 'profitability',
      title: '赚钱能力',
      summary: `最新 ROE（净资产收益率，衡量股东每 1 元投入的年回报）为 ${fmt(p.roeLatest, '%')}，近 5 年均值 ${fmt(p.roeAvg5, '%')}，最低年份 ${fmt(p.roeMin5, '%')}。`,
      points: [
        isNum(p.dupont?.netMargin)
          ? `杜邦拆解：净利率 ${fmt(p.dupont.netMargin, '%')} × 资产周转 ${fmt(p.dupont.assetTurnover)} × 权益乘数 ${fmt(p.dupont.equityMultiplier)}。`
          : '因缺少杜邦拆解数据，回报来源未做判断。',
        isNum(p.roeMin5) && isNum(p.roeAvg5)
          ? `近 5 年 ROE 最低值与均值相差 ${Math.round((p.roeAvg5 - p.roeMin5) * 100) / 100} 个百分点，可据此看回报的稳定程度。`
          : '因年报期数不足，ROE 稳定性未做判断。',
      ],
    },
    {
      key: 'growth',
      title: '成长性',
      summary: `营收 3 年复合增速 ${fmt(g.revenueCagr3, '%')}，扣非净利润 3 年复合增速 ${fmt(g.profitCagr3, '%')}。`,
      points: [
        isNum(g.revenueCagr5) ? `营收 5 年复合增速 ${g.revenueCagr5}%，可与 3 年增速对比看趋势是加速还是放缓。` : '因年报期数不足，5 年增速未做判断。',
        g.quarterYoY?.[0]
          ? `最新报告期（${g.quarterYoY[0].reportDate}）营收同比 ${fmt(g.quarterYoY[0].revenueYoY, '%')}，净利润同比 ${fmt(g.quarterYoY[0].netProfitYoY, '%')}。`
          : '因缺少季度数据，近期增速未做判断。',
      ],
    },
    {
      key: 'earningsQuality',
      title: '盈利质量',
      summary: isNum(q.cashToProfit)
        ? `经营活动现金流约 ${humanMoney(q.opCashFlow)}元，与净利润的比值为 ${q.cashToProfit}（该比值长期低于 1 说明利润未充分转化为现金）。`
        : '因缺少现金流数据，利润的现金含量未做判断。',      points: [
        isNum(q.deductedRatio) ? `扣非净利润占净利润 ${q.deductedRatio}%，比例越高说明利润越依赖主业。` : '因缺少扣非数据，利润构成未做判断。',
        isNum(q.receivableTurnoverDays) ? `应收账款周转${q.receivableTurnoverDays} 天，存货周转 ${fmt(q.inventoryTurnoverDays, ' 天')}。` : '因缺少周转数据，营运效率未做判断。',
      ],
    },
    {
      key: 'moat',
      title: '竞争力与护城河',
      summary: slice.peerCompare
        ? `ROE 在同业中处于第 ${fmt(slice.peerCompare.roePercentile, '%')} 分位，同业 ROE 中位数为 ${fmt(slice.peerCompare.peerRoeMedian, '%')}。`
        : '因缺少同业对比数据，相对竞争力未做判断。',
      points: [
        isNum(bm.grossMarginStd5)
          ? `毛利率 5 年标准差 ${bm.grossMarginStd5}，数值越小说明议价能力越稳定。`
          : '因年报期数不足，毛利率稳定性未做判断。',
      ],
    },
    {
      key: 'solvency',
      title: '财务稳健',
      summary: `资产负债率 ${fmt(s.debtRatio, '%')}，流动比率 ${fmt(s.currentRatio)}。`,
      points: [
        isNum(s.debtRatio)
          ? `负债水平需结合行业特性判断，金融与地产行业的负债率天然高于制造业。`
          : '因缺少负债数据，杠杆水平未做判断。',
      ],
    },
  ];

  // 优点与瑕疵：按子模块得分排序，取两端且数量对称
  const scored = Object.entries(slice.moduleScores || {})
    .filter(([, v]) => isNum(v.score))
    .sort((a, b) => b[1].score - a[1].score);
  const n = Math.min(3, Math.floor(scored.length / 2));
  const strengths = scored.slice(0, n).map(([, v]) => `${v.title}表现相对突出，程序化评分 ${v.score} 分。`);
  const weaknesses = scored
    .slice(-n)
    .reverse()
    .map(([, v]) => `${v.title}相对偏弱，程序化评分 ${v.score} 分，是该公司的主要短板之一。`);

  return {
    summary: `综合财务数据，公司质地程序化评分 ${fmt(slice.businessScore)} 分。ROE 近 5 年均值 ${fmt(p.roeAvg5, '%')}，营收 3 年复合增速 ${fmt(g.revenueCagr3, '%')}，经营现金流与净利润比值 ${fmt(q.cashToProfit)}。本段由指标规则生成，未经模型润色。`,
    tag: tagByScore(slice.businessScore, ['优秀', '良好', '一般', '较弱']),
    modules,
    strengths,
    weaknesses,
  };
}

/* ============================ ③ 好价格 ============================ */
function priceFallback(slice) {
  if (!slice?.available) {
    return {
      summary: '因缺少行情数据，本板块无法评估当前价位。',
      tag: '数据不足',
      modules: [],
      strengths: [],
      weaknesses: [],
    };
  }
  const v = slice.valuation;
  const t = slice.technical;
  const f = slice.fundFlow;
  const s = slice.sentiment;
  const app = slice.valuationApplicability;
  const primary = app?.primary === 'PB' ? 'PB（市净率）' : 'PE（市盈率）';

  const modules = [
    {
      key: 'valuationAbsolute',
      title: '估值贵贱（对比自身历史）',
      summary: v?.available !== false && v?.pe
        ? `当前 PE(TTM) ${fmt(v.pe.current)}，处于自身历史 ${fmt(v.pe.percentile, '%')} 分位；PB ${fmt(v.pb.current)}，处于 ${fmt(v.pb.percentile, '%')} 分位。本次以 ${primary} 为主要口径。`
        : `因缺少估值历史数据（${v?.reason || '数据不足'}），估值分位未做判断。`,
      points: [
        v?.available !== false && v?.pe
          ? `历史区间：PE 最低 ${fmt(v.pe.min)}、中位 ${fmt(v.pe.median)}、最高 ${fmt(v.pe.max)}。`
          : '估值历史区间不可用。',
        ...(app?.notes || []),
      ].filter(Boolean),
    },
    {
      key: 'valuationRelative',
      title: '估值贵贱（对比同业）',
      summary: slice.peerValuation
        ? `同业 PE 中位数 ${fmt(slice.peerValuation.peerPeMedian)}，PB 中位数 ${fmt(slice.peerValuation.peerPbMedian)}。`
        : '因缺少同业数据，相对估值未做判断。',
      points: [],
    },
    {
      key: 'technical',
      title: '技术面位置',
      summary: t?.available !== false && t?.trend
        ? `当前处于${t.trend.stage}，均线呈${t.trend.arrangement}；价格相对 MA20 偏离 ${fmt(t.maDeviation?.vsMA20, '%')}，年内位置 ${fmt(t.yearPosition, '%')}。`
        : `因缺少 K 线数据（${t?.reason || '数据不足'}），技术位置未做判断。`,
      points: t?.available !== false && t?.trend
        ? [
            `RSI(14) 为 ${fmt(t.rsi14)}（衡量短期超买超卖，70 以上偏热、30 以下偏冷）。`,
            t.supportResistance
              ? `近${t.supportResistance.lookbackDays} 个交易日的密集成交区间给出参考支撑 ${t.supportResistance.support}、参考压力 ${t.supportResistance.resistance}。`
              : '支撑压力区间不可用。',
            t.volumePrice ? `近期量价形态为「${t.volumePrice.pattern}」，5 日均量与 60 日均量之比 ${fmt(t.volumePrice.volRatio5v60)}。` : '量价数据不可用。',
          ]
        : [],
    },
    {
      key: 'fundFlow',
      title: '资金态度',
      summary: f?.available !== false
        ? `近 20 个交易日主力资金净流入 ${humanMoney(f.mainNet20)}元，其中 ${fmt(f.inflowDays20)} 天为净流入，整体表现为「${f.direction}」。`
        : `因缺少资金流数据（${f?.reason || '数据不足'}），资金态度未做判断。`,
      points: f?.available !== false ? [`近 5 日主力净流入 ${humanMoney(f.mainNet5)}元。`] : [],
    },
    {
      key: 'sentiment',
      title: '市场情绪与消息面',
      summary: s?.available !== false
        ? `近期公告共 ${fmt(s.total)} 条，其中偏正面 ${fmt(s.positive)} 条、偏负面 ${fmt(s.negative)} 条，整体倾向${s.tone}。`
        : `因缺少公告数据（${s?.reason || '数据不足'}），消息面未做判断。`,
      points: s?.available !== false? (s.items || []).slice(0, 3).map((i) => `${i.date} ${i.title}（归类：${i.type}）`) : [],
    },
    {
      key: 'crowding',
      title: '交易拥挤度',
      summary: `换手率 ${fmt(slice.quote?.turnoverRate, '%')}，量比 ${fmt(slice.quote?.volumeRatio)}。`,
      points: [],
    },
  ];

  const scored = Object.entries(slice.moduleScores || {})
    .filter(([, x]) => isNum(x.score))
    .sort((a, b) => b[1].score - a[1].score);
  const n = Math.min(2, Math.floor(scored.length / 2));

  return {
    summary: `价格与时机程序化评分 ${fmt(slice.priceScore)} 分。${
      v?.available !== false && v?.pe ? `当前估值处于自身历史 ${fmt(app?.primary === 'PB' ? v.pb.percentile : v.pe.percentile, '%')} 分位` : '估值分位不可用'
    }，技术上处于${t?.trend?.stage || '未知阶段'}，资金面「${f?.direction || '不可用'}」。本段由指标规则生成，未经模型润色。`,
    tag: tagByScore(slice.priceScore, ['便宜', '合理', '偏贵', '昂贵']).replace('优秀', '便宜'),
    modules,
    strengths: scored.slice(0, n).map(([, x]) => `${x.title}相对有利，程序化评分 ${x.score} 分。`),
    weaknesses: scored.slice(-n).reverse().map(([, x]) => `${x.title}相对不利，程序化评分 ${x.score} 分。`),
  };
}

/* =========================== ④ 风险排雷 =========================== */
function riskFallback(slice) {
  const findings = (slice.findings || []).map((f) => ({
    key: f.key,
    explain: f.ruleExplain,
    watch: f.ruleWatch,
  }));
  const levelText = { red: '高风险', yellow: '中等风险', green: '低风险' }[slice.level] || '未知';
  const summary = findings.length
    ? `共扫描 ${slice.checkedCount} 项风险指标，命中 ${slice.findings.length} 项：高严重度 ${slice.counts.high} 项、中等 ${slice.counts.medium} 项、低 ${slice.counts.low} 项${
        slice.counts.hardRedLine ? `，其中 ${slice.counts.hardRedLine} 项触发硬红线` : ''
      }。风险等级判定为${levelText}。本段由规则引擎生成，未经模型润色。`
    : `基于已获取的公开数据，共完成 ${slice.checkedCount} 项风险指标检查（覆盖${slice.categoriesChecked.join('、')}），未发现显著异常。需要说明的是「未发现风险」不等于「安全」，本次有 ${slice.skippedCount} 项因数据不可用未能检查。`;

  return { summary, tag: levelText, findings };
}

/* ============================= ① 总览 ============================= */
function overviewFallback(input) {
  const b = input.scores?.business;
  const p = input.scores?.price;
  const keyPoints = [];

  if (isNum(b)) {
    keyPoints.push({
      text:
        b >= 60
          ? `公司质地程序化评分 ${b} 分，财务指标整体处于中上水平。`
          : `公司质地程序化评分 ${b} 分，财务指标存在明显短板。`,
      tone: b >= 60 ? 'positive' : 'negative',
      anchor: 'good_business',
    });
  }
  if (isNum(p)) {
    keyPoints.push({
      text:
        p >= 60
          ? `价格与时机程序化评分 ${p} 分，当前估值与位置相对不算苛刻。`
          : `价格与时机程序化评分 ${p} 分，当前估值或位置偏高。`,
      tone: p >= 60 ? 'positive' : 'negative',
      anchor: 'good_price',
    });
  }
  keyPoints.push({
    text:
      input.riskLevel === 'green'
        ? '风险扫描未发现显著异常，但仍需关注数据未覆盖的部分。'
        : `风险扫描命中 ${input.riskFindingCount || 0} 项风险，风险等级为${
            { red: '高', yellow: '中等', green: '低' }[input.riskLevel] || '未知'
          }。`,
    tone: input.riskLevel === 'green' ? 'positive' : 'negative',
    anchor: 'risk_scan',
  });

  let conflictNote = null;
  if (isNum(b) && isNum(p)) {
    if (b >= 60 && p < 45) conflictNote = '结论存在背离：公司质地评分较高，但当前价格与时机评分偏低，属于「好公司、贵价格」的组合。';
    else if (b < 45 && p >= 60) conflictNote = '结论存在背离：价格层面看似便宜，但公司质地评分偏低，需分辨是错杀还是价值陷阱。';
  }
  if (input.riskLevel === 'red' && isNum(b) && b >= 60) {
    conflictNote = `${conflictNote ? `${conflictNote} ` : ''}另需注意：财务指标整体尚可，但风险扫描已触发高严重度项，风险应优先于质地考量。`;
  }

  return {
    oneLiner: `${input.name}（${input.industry || '行业未知'}），质地评分 ${isNum(b) ? b : '—'}、价格评分 ${isNum(p) ? p : '—'}，风险等级${
      { red: '红', yellow: '黄', green: '绿' }[input.riskLevel] || '未知'
    }。`.slice(0, 60),
    keyPoints,
    conflictNote,
  };
}

module.exports = { businessFallback, priceFallback, riskFallback, overviewFallback };
