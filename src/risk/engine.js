'use strict';
/**
 * 风险规则引擎（需求 D-2：规则先扫，模型只解释）
 *
 * 每条规则：
 *   - evaluate(ctx) 返回 undefined  => 数据不足，无法评估（不计入已检查项）
 *   - 返回 null                => 已检查，未命中
 *   - 返回 { ... }                  => 命中，携带触发依据
 *
 * 命中结果必须包含四要素（D-1）：风险描述 / 触发依据 / 严重程度 / 关注建议
 */
const { thresholds: T, CATEGORY_LABELS } = require('../config/riskRules');
const { isNum, round, humanMoney } = require('../utils/num');

/** 有息负债合计 */
function interestDebt(bal) {
  if (!bal) return null;
  const parts = [bal.shortLoan, bal.longLoan, bal.nonCurrentDueOneYear].filter(isNum);
  if (!parts.length) return null;
  return parts.reduce((s, x) => s + x, 0);
}

function shortInterestDebt(bal) {
  if (!bal) return null;
  const parts = [bal.shortLoan, bal.nonCurrentDueOneYear].filter(isNum);
  if (!parts.length) return null;
  return parts.reduce((s, x) => s + x, 0);
}

const RULES = [
  /* ========================== 财务风险 ========================== */
  {
    key: 'goodwill',
    category: 'financial',
    title: '商誉占净资产比例偏高',
    evaluate: ({ balance }) => {
      const bal = balance?.[0];
      if (!bal || !isNum(bal.goodwill) || !isNum(bal.parentEquity) || bal.parentEquity <= 0) return undefined;
      const ratio = round((bal.goodwill / bal.parentEquity) * 100, 2);
      if (ratio < T.goodwillToEquityWarn) return null;
      const red = ratio >= T.goodwillToEquityRed;
      return {
        severity: red ? 'high' : 'medium',
        hardRedLine: red,
        trigger: {
          label: '商誉/净资产',
          value: `${ratio}%`,
          threshold: `> ${red ? T.goodwillToEquityRed : T.goodwillToEquityWarn}%`,
          extra: `商誉 ${humanMoney(bal.goodwill)}元，净资产 ${humanMoney(bal.parentEquity)}元（${bal.reportDate}）`,
        },
        explain:
          '商誉来自过去的并购溢价，本身不产生现金流。若被并购标的业绩不达预期，需要计提商誉减值，会直接冲减当期利润，且往往一次性金额巨大。',
        watch: '关注下一期年报的商誉减值测试结果，以及被并购子公司的业绩承诺完成情况。',
      };
    },
  },
  {
    key: 'receivable_ratio',
    category: 'financial',
    title: '应收账款占营收比例偏高',
    evaluate: ({ fundamental }) => {
      const v = fundamental?.metrics?.receivableToRevenue;
      if (!isNum(v)) return undefined;
      if (v < T.receivableToRevenueWarn) return null;
      return {
        severity: v >= T.receivableToRevenueWarn * 1.6 ? 'high' : 'medium',
        trigger: { label: '应收账款/营业收入', value: `${v}%`, threshold: `> ${T.receivableToRevenueWarn}%` },
        explain:
          '营收中较大部分尚未收到现金，说明对下游议价能力偏弱或放宽了信用政策。一旦客户经营恶化，可能形成坏账损失。',
        watch: '关注应收账款周转天数变化与坏账准备计提比例是否上升。',
      };
    },
  },
  {
    key: 'receivable_growth_gap',
    category: 'financial',
    title: '应收账款增速显著快于营收增速',
    evaluate: ({ balance, fundamental }) => {
      const b0 = (balance || [])[0];
      if (!b0 || !isNum(b0.accountsReceivable)) return undefined;

      // 基数保护：应收占营收比例过低时（如先款后货的商业模式），百分比变化会严重失真，不做判断
      const arRatio = fundamental?.metrics?.receivableToRevenue;
      if (isNum(arRatio) && arRatio < 5) return null;

      // 必须与「去年同期」对比（同月同日、年份-1），不能用上一报告期，否则季节性会造成严重失真
      const md = String(b0.reportDate).slice(5);
      const year = Number(String(b0.reportDate).slice(0, 4));
      const yoyRow = (balance || []).find((b) => b.reportDate === `${year - 1}-${md}`);
      if (!yoyRow || !isNum(yoyRow.accountsReceivable) || yoyRow.accountsReceivable <= 0) return undefined;

      // 营收同比取同一报告期的同比值
      const revRow = (fundamental?.metrics?.revenueQuarterYoY || []).find((r) => r.reportDate === b0.reportDate);
      const revYoY = revRow?.revenueYoY;
      if (!isNum(revYoY)) return undefined;

      const arGrowth = round(((b0.accountsReceivable - yoyRow.accountsReceivable) / yoyRow.accountsReceivable) * 100, 2);
      const gap = round(arGrowth - revYoY, 2);
      if (gap < T.receivableGrowthGapWarn) return null;
      return {
        severity: gap >= T.receivableGrowthGapWarn * 3 ? 'high' : 'medium',
        trigger: {
          label: '应收增速 - 营收增速',
          value: `${gap} 个百分点`,
          threshold: `> ${T.receivableGrowthGapWarn} 个百分点`,
          extra: `应收同比 ${arGrowth}%（${yoyRow.reportDate} → ${b0.reportDate}），营收同比 ${revYoY}%`,
        },
        explain: '应收增长远快于营收，可能存在放宽信用换取收入、甚至提前确认收入的情况，收入质量存疑。',
        watch: '关注下一期应收账款回款情况与经营活动现金流是否同步改善。',
      };
    },
  },
  {
    key: 'inventory_days',
    category: 'financial',
    title: '存货周转偏慢',
    evaluate: ({ fundamental, industryFlags }) => {
      const v = fundamental?.metrics?.inventoryTurnoverDays;
      if (!isNum(v)) return undefined;
      // 白酒、房地产、种植养殖等行业存货周期天然极长（如基酒需窖藏数年），豁免以避免误报（D-6）
      if (industryFlags?.isLongInventory) return null;
      if (v < T.inventoryDaysWarn) return null;
      return {
        severity: 'medium',
        trigger: { label: '存货周转天数', value: `${v} 天`, threshold: `> ${T.inventoryDaysWarn} 天` },
        explain: '存货占用资金且面临跌价风险，周转过慢可能意味着产品滞销或主动囤货，需结合行业特性判断。',
        watch: '关注存货跌价准备计提金额与存货结构（原材料/在产品/成品）变化。',
      };
    },
  },
  {
    key: 'short_debt_vs_cash',
    category: 'financial',
    title: '短期偿债压力大（短期有息负债远超货币资金）',
    evaluate: ({ balance }) => {
      const bal = balance?.[0];
      const sd = shortInterestDebt(bal);
      if (!bal || !isNum(sd) || !isNum(bal.monetaryFunds) || bal.monetaryFunds <= 0) return undefined;
      const ratio = round(sd / bal.monetaryFunds, 2);
      if (ratio < T.shortDebtToCashWarn) return null;
      const red = ratio >= T.shortDebtToCashRed;
      return {
        severity: red ? 'high' : 'medium',
        hardRedLine: red,
        trigger: {
          label: '短期有息负债/货币资金',
          value: `${ratio} 倍`,
          threshold: `> ${red ? T.shortDebtToCashRed : T.shortDebtToCashWarn} 倍`,
          extra: `短期有息负债 ${humanMoney(sd)}元，货币资金 ${humanMoney(bal.monetaryFunds)}元（${bal.reportDate}）`,
        },
        explain: '一年内到期的债务显著超过手上现金，公司需依赖持续再融资或资产处置来偿债，融资环境收紧时压力会集中爆发。',
        watch: '关注货币资金是否受限、银行授信额度余额，以及利息费用对利润的侵蚀。',
      };
    },
  },
  {
    key: 'debt_ratio',
    category: 'financial',
    title: '资产负债率偏高',
    evaluate: ({ fundamental, industryFlags }) => {
      const v = fundamental?.metrics?.debtRatio;
      if (!isNum(v)) return undefined;
      // 金融与地产行业负债率天然较高，豁免以避免误报（D-6）
      if (industryFlags?.isFinancial || industryFlags?.isRealEstate) return null;
      if (v < T.debtRatioWarn) return null;
      return {
        severity: v >= 85 ? 'high' : 'medium',
        trigger: { label: '资产负债率', value: `${v}%`, threshold: `> ${T.debtRatioWarn}%（金融/地产行业除外）` },
        explain: '杠杆水平较高会放大经营波动，利率上行或行业下行时利息负担与再融资难度都会上升。',
        watch: '关注有息负债规模变化、融资成本，以及是否有大额债务集中到期。',
      };
    },
  },
  {
    key: 'cash_profit_mismatch',
    category: 'financial',
    title: '经营现金流与净利润背离',
    evaluate: ({ fundamental }) => {
      const v = fundamental?.metrics?.cashToProfit;
      if (!isNum(v)) return undefined;
      if (v >= T.cashToProfitWarn) return null;
      return {
        severity: v < 0 ? 'high' : 'medium',
        trigger: {
          label: '经营现金流/净利润',
          value: `${v}`,
          threshold: `< ${T.cashToProfitWarn}`,
          extra: `报告期 ${fundamental.latestReportDate}，经营现金流约 ${humanMoney(fundamental.metrics.opCashFlow)}元；单季数据存在季节性，需结合连续期次观察`,
        },
        explain:
          '账面赚到的利润没有转化为现金，可能来自应收账款堆积、存货积压或非现金收益。长期背离是财务质量的重要预警信号。',
        watch: '连续观察 2–3 个报告期该比值是否修复；同时核对应收与存货变动。',
      };
    },
  },
  {
    key: 'non_recurring',
    category: 'financial',
    title: '非经常性损益对利润贡献偏大',
    evaluate: ({ fundamental }) => {
      const v = fundamental?.metrics?.deductedRatio;
      if (!isNum(v)) return undefined;
      if (v >= T.deductedRatioWarn) return null;
      return {
        severity: 'medium',
        trigger: { label: '扣非净利润/净利润', value: `${v}%`, threshold: `< ${T.deductedRatioWarn}%` },
        explain:
          '利润中较大比例来自资产处置、政府补助、投资收益等非经常项目，这部分收益不可持续，主业真实盈利能力被高估。',
        watch: '关注扣非净利润的同比趋势，而非表观净利润。',
      };
    },
  },
  {
    key: 'consecutive_loss',
    category: 'financial',
    title: '连续年度亏损',
    evaluate: ({ fundamental }) => {
      const trend = fundamental?.metrics?.annualTrend;
      if (!Array.isArray(trend) || trend.length < 2) return undefined;
      const last2 = trend.slice(0, 2);
      if (!last2.every((x) => isNum(x.netProfit))) return undefined;
      if (!last2.every((x) => x.netProfit < 0)) return null;
      return {
        severity: 'high',
        hardRedLine: true,
        trigger: {
          label: '近两年净利润',
          value: last2.map((x) => `${x.year}年 ${humanMoney(x.netProfit)}元`).join('，'),
          threshold: '连续两年为负',
        },
        explain: '连续亏损将触发交易所的风险警示相关规则，且持续经营能力需要重点验证。',
        watch: '关注最新季度是否扭亏、现金储备可支撑的经营时长，以及是否有退市风险警示公告。',
      };
    },
  },
  {
    key: 'negative_op_cash',
    category: 'financial',
    title: '经营活动现金流为负',
    evaluate: ({ fundamental }) => {
      const v = fundamental?.metrics?.opCashFlow;
      if (!isNum(v)) return undefined;
      if (v >= 0) return null;
      return {
        severity: 'medium',
        trigger: { label: '经营活动现金流', value: `${humanMoney(v)}元`, threshold: '< 0' },
        explain: '主营经营本身在净流出现金，需依赖融资维持运转，属于现金流层面的实质压力。',
        watch: '关注下一报告期是否转正，以及筹资活动现金流的依赖程度。',
      };
    },
  },
  {
    key: 'minority_equity',
    category: 'financial',
    title: '少数股东权益占比偏高',
    evaluate: ({ balance }) => {
      const bal = balance?.[0];
      if (!bal || !isNum(bal.minorityEquity) || !isNum(bal.parentEquity) || bal.parentEquity <= 0) return undefined;
      const ratio = round((bal.minorityEquity / bal.parentEquity) * 100, 2);
      if (ratio < T.minorityEquityWarn) return null;
      return {
        severity: 'low',
        trigger: { label: '少数股东权益/母公司净资产', value: `${ratio}%`, threshold: `> ${T.minorityEquityWarn}%` },
        explain: '合并报表中较大比例利润归属于少数股东，上市公司股东实际能享有的部分低于表观规模。',
        watch: '关注归母净利润与合并净利润的差额趋势。',
      };
    },
  },
  {
    key: 'roe_decline',
    category: 'financial',
    title: 'ROE 连续下滑',
    evaluate: ({ fundamental }) => {
      const s = fundamental?.metrics?.roeSeries;
      if (!Array.isArray(s) || s.length < T.roeDeclineYears) return undefined;
      const vals = s.slice(0, T.roeDeclineYears).map((x) => x.roe);
      if (!vals.every(isNum)) return undefined;
      let declining = true;
      for (let i = 0; i < vals.length - 1; i += 1) if (vals[i] >= vals[i + 1]) declining = false;
      if (!declining) return null;
      return {
        severity: 'low',
        trigger: {
          label: 'ROE 走势',
          value: s.slice(0, T.roeDeclineYears).map((x) => `${x.year}年 ${x.roe}%`).join(' → '),
          threshold: `连续 ${T.roeDeclineYears} 年下降`,
        },
        explain: '股东回报率持续走低，可能来自竞争加剧、产能利用率下降或资本开支尚未产生回报。',
        watch: '拆解杜邦三因子，判断是净利率、周转率还是杠杆变化导致。',
      };
    },
  },

  /* ======================= 系统性 / 大盘风险 ======================= */
  {
    key: 'market_downtrend',
    category: 'systemic',
    title: '大盘处于年线下方',
    evaluate: ({ market }) => {
      if (!market?.available) return undefined;
      if (!isNum(market.shIndexPoint) || !isNum(market.shIndexMA250)) return undefined;
      if (market.shIndexPoint >= market.shIndexMA250) return null;
      return {
        severity: 'medium',
        trigger: {
          label: '上证指数 / 年线(MA250)',
          value: `${market.shIndexPoint} / ${market.shIndexMA250}`,
          threshold: '指数低于年线',
        },
        explain: '市场整体处于中长期偏弱状态时，个股即使基本面无恙也容易受系统性资金流出影响而承压。',
        watch: '关注指数能否重新站上年线，以及市场成交额是否持续回升。',
      };
    },
  },
  {
    key: 'market_position_high',
    category: 'systemic',
    title: '大盘处于年内高位',
    evaluate: ({ market }) => {
      if (!market?.available || !isNum(market.shIndexYearPosition)) return undefined;
      if (market.shIndexYearPosition < T.marketPositionHighWarn) return null;
      return {
        severity: 'low',
        trigger: {
          label: '上证指数年内位置',
          value: `${market.shIndexYearPosition}%`,
          threshold: `> ${T.marketPositionHighWarn}%`,
        },
        explain: '市场整体位置偏高时，回撤敏感度上升，个股承受的系统性波动更大。',
        watch: '关注市场成交额与两融余额是否出现背离。',
      };
    },
  },
  {
    key: 'high_volatility',
    category: 'systemic',
    title: '个股波动率偏高',
    evaluate: ({ technical }) => {
      const v = technical?.volatility60;
      if (!isNum(v)) return undefined;
      if (v < T.volatilityWarn) return null;
      return {
        severity: 'low',
        trigger: { label: '年化波动率(近60 日)', value: `${v}%`, threshold: `> ${T.volatilityWarn}%` },
        explain: '波动率高意味着同样的持仓金额会带来更大的账面起伏，对持有体验与风险承受能力要求更高。',
        watch: '关注波动率是否随成交量放大而进一步上升。',
      };
    },
  },
  {
    key: 'max_drawdown',
    category: 'systemic',
    title: '近一年最大回撤较深',
    evaluate: ({ technical }) => {
      const v = technical?.maxDrawdown250;
      if (!isNum(v)) return undefined;
      if (v < 40) return null;
      return {
        severity: v >= 60 ? 'medium' : 'low',
        trigger: { label: '近一年最大回撤', value: `${v}%`, threshold: '> 40%' },
        explain: '历史回撤幅度反映了该标的在不利环境下的价格弹性，可作为风险承受能力的参照。',
        watch: '关注回撤后的成交量与筹码结构是否稳定。',
      };
    },
  },

  /* ======================== 舆论与事件风险 ======================== */
  {
    key: 'regulatory',
    category: 'sentiment',
    title: '存在监管处罚/问询类公告',
    evaluate: ({ sentiment }) => {
      if (!sentiment?.available) return undefined;
      const hits = sentiment.items.filter((x) => x.type === '监管处罚');
      if (!hits.length) return null;
      return {
        severity: 'high',
        trigger: {
          label: '监管类公告',
          value: `${hits.length} 条`,
          threshold: '出现即预警',
          extra: hits.slice(0, 3).map((h) => `${h.date} ${h.title}`).join('；'),
        },
        explain: '监管处罚或问询往往指向信息披露、财务规范或内控问题，可能引发后续更大范围的核查与整改成本。',
        watch: '查阅公告全文确认问题性质与整改进展，关注是否涉及立案调查。',
      };
    },
  },
  {
    key: 'delist_risk',
    category: 'sentiment',
    title: '存在退市风险警示相关公告',
    evaluate: ({ sentiment }) => {
      if (!sentiment?.available) return undefined;
      const hits = sentiment.items.filter((x) => x.type === '退市风险');
      if (!hits.length) return null;
      return {
        severity: 'high',
        hardRedLine: true,
        trigger: {
          label: '退市/风险警示类公告',
          value: `${hits.length} 条`,
          threshold: '出现即红线',
          extra: hits.slice(0, 2).map((h) => `${h.date} ${h.title}`).join('；'),
        },
        explain: '触及交易所风险警示或退市相关条款，流动性与估值体系将发生根本变化。',
        watch: '以交易所公告与公司说明为准，确认具体触发条款与整改期限。',
      };
    },
  },
  {
    key: 'audit_non_standard',
    category: 'sentiment',
    title: '可能存在非标准审计意见',
    evaluate: ({ sentiment }) => {
      if (!sentiment?.available) return undefined;
      const hits = sentiment.items.filter((x) => /(保留意见|无法表示意见|否定意见|带强调事项)/.test(x.title));
      if (!hits.length) return null;
      return {
        severity: 'high',
        hardRedLine: true,
        trigger: {
          label: '审计意见相关公告',
          value: `${hits.length} 条`,
          threshold: '非标意见即红线',
          extra: hits.slice(0, 2).map((h) => `${h.date} ${h.title}`).join('；'),
        },
        explain: '会计师出具非标准审计意见，意味着财务报表的可靠性本身存在争议，所有基于财报的分析都需打折。',
        watch: '查阅审计报告中「形成非标意见的基础」段落，确认具体事项。',
      };
    },
  },
  {
    key: 'performance_warning',
    category: 'sentiment',
    title: '存在业绩预警/预减类公告',
    evaluate: ({ sentiment }) => {
      if (!sentiment?.available) return undefined;
      const hits = sentiment.items.filter((x) => x.type === '业绩预警');
      if (!hits.length) return null;
      return {
        severity: 'high',
        trigger: {
          label: '业绩预警公告',
          value: `${hits.length} 条`,
          threshold: '出现即预警',
          extra: hits.slice(0, 3).map((h) => `${h.date} ${h.title}`).join('；'),
        },
        explain: '业绩低于预期会同时压制盈利预测与估值水平，是股价下修最直接的触发因素之一。',
        watch: '关注预告区间下限与去年同期对比，以及管理层对下滑原因的说明。',
      };
    },
  },
  {
    key: 'shareholder_reduction',
    category: 'sentiment',
    title: '存在股东减持相关公告',
    evaluate: ({ sentiment }) => {
      if (!sentiment?.available) return undefined;
      const hits = sentiment.items.filter((x) => x.type === '股东减持');
      if (!hits.length) return null;
      return {
        severity: 'medium',
        trigger: {
          label: '减持类公告',
          value: `${hits.length} 条`,
          threshold: '出现即提示',
          extra: hits.slice(0, 3).map((h) => `${h.date} ${h.title}`).join('；'),
        },
        explain: '重要股东减持会带来直接的抛压，也可能反映内部人对当前估值的态度。',
        watch: '关注减持主体身份、减持比例上限与执行进度。',
      };
    },
  },
  {
    key: 'pledge',
    category: 'sentiment',
    title: '存在股权质押相关公告',
    evaluate: ({ sentiment }) => {
      if (!sentiment?.available) return undefined;
      const hits = sentiment.items.filter((x) => x.type === '股权质押');
      if (!hits.length) return null;
      return {
        severity: 'medium',
        trigger: {
          label: '质押类公告',
          value: `${hits.length} 条`,
          threshold: '出现即提示',
          extra: hits.slice(0, 2).map((h) => `${h.date} ${h.title}`).join('；'),
        },
        explain: '控股股东高比例质押在股价下跌时可能面临平仓压力，进而放大跌幅并影响控制权稳定性。',
        watch: `查询最新质押比例，超过 ${T.pledgeRatioRed}% 需高度警惕；同时关注补充质押公告频率。`,
      };
    },
  },
  {
    key: 'lockup',
    category: 'sentiment',
    title: '存在限售解禁相关公告',
    evaluate: ({ sentiment }) => {
      if (!sentiment?.available) return undefined;
      const hits = sentiment.items.filter((x) => x.type === '限售解禁');
      if (!hits.length) return null;
      return {
        severity: 'low',
        trigger: {
          label: '解禁类公告',
          value: `${hits.length} 条`,
          threshold: '出现即提示',
          extra: hits.slice(0, 2).map((h) => `${h.date} ${h.title}`).join('；'),
        },
        explain: '解禁本身不代表股东一定会减少持股，但会增加潜在可流通股份，短期内可能形成情绪压力。',
        watch: '关注解禁股份数量占流通股比例与解禁股东的历史行为。',
      };
    },
  },
  {
    key: 'negative_density',
    category: 'sentiment',
    title: '近期负面公告密度上升',
    evaluate: ({ sentiment }) => {
      if (!sentiment?.available) return undefined;
      const recent = sentiment.items.filter(
        (x) => x.tone === 'negative' && x.date && Date.now() - new Date(x.date).getTime() <= 30 * 86400000
      );
      if (recent.length < T.negativeAnnouncementWarn) return null;
      return {
        severity: 'medium',
        trigger: {
          label: '近 30 天负面公告数',
          value: `${recent.length} 条`,
          threshold: `≥ ${T.negativeAnnouncementWarn} 条`,
          extra: recent.slice(0, 3).map((h) => `${h.date} ${h.title}`).join('；'),
        },
        explain: '短期内负面事件集中出现，通常反映公司正处于经营或治理的压力期，需警惕问题的连锁性。',
        watch: '梳理这些事件是否指向同一根源（如资金链、内控或行业政策）。',
      };
    },
  },

  /* ====================== 交易与流动性风险 ====================== */
  {
    key: 'st_flag',
    category: 'liquidity',
    title: '标的为 ST / *ST 股票',
    evaluate: ({ quote }) => {
      if (!quote) return undefined;
      if (!quote.isST) return null;
      return {
        severity: 'high',
        hardRedLine: true,
        trigger: { label: '证券简称', value: quote.name, threshold: '含 ST 标记' },
        explain:
          'ST/*ST 表示已被实施风险警示，通常对应连续亏损、财务异常或规范性问题，同时涨跌幅限制为 5%，流动性与波动特征都与普通股票不同。',
        watch: '确认被实施风险警示的具体原因与撤销条件，以及是否存在退市时间表。',
      };
    },
  },
  {
    key: 'suspended',
    category: 'liquidity',
    title: '标的处于停牌或无有效报价状态',
    evaluate: ({ quote }) => {
      if (!quote) return undefined;
      if (!quote.suspended) return null;
      return {
        severity: 'high',
        trigger: { label: '最新价', value: String(quote.price), threshold: '无有效报价' },
        explain: '停牌期间无法交易，复牌后价格可能一次性反映停牌期间的所有信息。',
        watch: '关注停牌原因公告与预计复牌时间。',
      };
    },
  },
  {
    key: 'small_float_cap',
    category: 'liquidity',
    title: '流通市值偏小',
    evaluate: ({ quote }) => {
      if (!quote || !isNum(quote.floatCap)) return undefined;
      const yi = round(quote.floatCap / 1e8, 2);
      if (yi >= T.floatCapWarnYi) return null;
      return {
        severity: 'medium',
        trigger: { label: '流通市值', value: `${yi} 亿元`, threshold: `< ${T.floatCapWarnYi} 亿元` },
        explain: '小流通市值标的容易被资金推动而剧烈波动，且较大金额进出时冲击成本明显。',
        watch: '关注日均成交额是否足以支撑计划的交易规模。',
      };
    },
  },
  {
    key: 'low_liquidity',
    category: 'liquidity',
    title: '成交额偏低，流动性不足',
    evaluate: ({ quote, klineDaily }) => {
      if (!Array.isArray(klineDaily) || klineDaily.length < 20) return undefined;
      const recent = klineDaily.slice(-20).map((b) => b.amount).filter(isNum);
      if (!recent.length) return undefined;
      const avgWan = round(recent.reduce((s, x) => s + x, 0) / recent.length / 1e4, 0);
      if (avgWan >= T.avgAmountWarnWan) return null;
      return {
        severity: 'medium',
        trigger: {
          label: '近 20 日日均成交额',
          value: `${avgWan} 万元`,
          threshold: `< ${T.avgAmountWarnWan} 万元`,
        },
        explain: '成交清淡时买卖价差扩大，较大金额的进出会明显影响成交价格，形成隐性成本。',
        watch: '关注成交额是否持续萎缩，以及是否出现流动性进一步恶化的迹象。',
      };
    },
  },

  /* ========================= 估值透支风险 ========================= */
  {
    key: 'extreme_valuation',
    category: 'valuation',
    title: '估值处于历史极端高位',
    evaluate: ({ valuation, applicability }) => {
      if (!valuation?.available) return undefined;
      const pct = applicability?.primary === 'PB' ? valuation.pb.percentile : valuation.pe.percentile;
      if (!isNum(pct)) return undefined;
      if (pct < T.valuationPercentileWarn) return null;
      return {
        severity: 'medium',
        trigger: {
          label: `${applicability?.primary === 'PB' ? 'PB' : 'PE'} 历史分位`,
          value: `${pct}%`,
          threshold: `> ${T.valuationPercentileWarn}%`,
        },
        explain:
          '估值处于自身历史极高位置时，价格已包含较高的增长预期，一旦业绩不达预期，估值与盈利可能同时下修。',
        watch: '关注业绩增速能否持续匹配当前估值水平。',
      };
    },
  },
  {
    key: 'sharp_rise',
    category: 'valuation',
    title: '短期涨幅过大',
    evaluate: ({ technical }) => {
      const v = technical?.changes?.d20;
      if (!isNum(v)) return undefined;
      if (v < T.rise20DaysWarn) return null;
      return {
        severity: 'medium',
        trigger: { label: '近 20 个交易日涨幅', value: `${v}%`, threshold: `> ${T.rise20DaysWarn}%` },
        explain: '短期急涨往往伴随情绪与资金的集中涌入，价格对负面消息的敏感度显著上升。',
        watch: '关注放量滞涨或高位巨量换手等特征。',
      };
    },
  },
  {
    key: 'crowded_trading',
    category: 'valuation',
    title: '换手率异常偏高，交易拥挤',
    evaluate: ({ quote }) => {
      const v = quote?.turnoverRate;
      if (!isNum(v)) return undefined;
      if (v < T.turnoverRateWarn) return null;
      return {
        severity: 'low',
        trigger: { label: '换手率', value: `${v}%`, threshold: `> ${T.turnoverRateWarn}%` },
        explain: '极高换手意味着筹码快速换手、短线资金占比高，价格稳定性较差。',
        watch: '关注换手率能否回落到常态区间。',
      };
    },
  },

  /* ========================= 公司治理风险 ========================= */
  {
    key: 'pledge_plus_goodwill',
    category: 'governance',
    title: '高质押与高商誉风险叠加',
    evaluate: ({ sentiment, balance }) => {
      const bal = balance?.[0];
      if (!sentiment?.available || !bal) return undefined;
      const hasPledge = sentiment.items.some((x) => x.type === '股权质押');
      if (!isNum(bal.goodwill) || !isNum(bal.parentEquity) || bal.parentEquity <= 0) return undefined;
      const gw = (bal.goodwill / bal.parentEquity) * 100;
      if (!hasPledge || gw < T.goodwillToEquityWarn) return null;
      return {
        severity: 'high',
        trigger: {
          label: '质押公告 + 商誉占净资产',
          value: `存在质押公告，商誉占净资产 ${round(gw, 2)}%`,
          threshold: `质押 且 商誉占比 > ${T.goodwillToEquityWarn}%`,
        },
        explain:
          '两类风险互相放大：商誉减值会打击股价，股价下跌又加剧质押平仓压力，容易形成负向循环。',
        watch: '同时跟踪质押比例变化与商誉减值测试进度。',
      };
    },
  },
  {
    key: 'frequent_auditor_change',
    category: 'governance',
    title: '关键人员或会计师事务所变更',
    evaluate: ({ sentiment }) => {
      if (!sentiment?.available) return undefined;
      const hits = sentiment.items.filter((x) =>
        /(变更.*会计师|聘任.*会计师|财务总监.*(辞职|变更)|董事长.*辞职|实际控制人.*变更)/.test(x.title)
      );
      if (!hits.length) return null;
      return {
        severity: 'medium',
        trigger: {
          label: '治理相关公告',
          value: `${hits.length} 条`,
          threshold: '出现即提示',
          extra: hits.slice(0, 2).map((h) => `${h.date} ${h.title}`).join('；'),
        },
        explain: '会计师事务所或财务负责人频繁更换，有时是财务分歧的外部信号，需要结合审计意见一并观察。',
        watch: '关注变更原因说明，以及新任审计机构的审计意见类型。',
      };
    },
  },
];

/**
 * 执行全部规则
 * @returns {{findings:Array, level:string, checkedCount:number, skipped:Array, byCategory:Object}}
 */
function runRiskRules(ctx) {
  const findings = [];
  const skipped = [];
  let checkedCount = 0;

  for (const rule of RULES) {
    let result;
    try {
      result = rule.evaluate(ctx);
    } catch (e) {
      skipped.push({ key: rule.key, title: rule.title, reason: `规则执行异常: ${e.message}` });
      continue;
    }
    if (result === undefined) {
      skipped.push({ key: rule.key, title: rule.title, reason: '相关数据不可用' });
      continue;
    }
    checkedCount += 1;
    if (result === null) continue;
    findings.push({
      key: rule.key,
      category: rule.category,
      categoryLabel: CATEGORY_LABELS[rule.category],
      title: rule.title,
      severity: result.severity || 'low',
      hardRedLine: Boolean(result.hardRedLine),
      trigger: result.trigger,
      explain: result.explain,
      watch: result.watch,
    });
  }

  const order = { high: 0, medium: 1, low: 2 };
  findings.sort((a, b) => {
    if (a.hardRedLine !== b.hardRedLine) return a.hardRedLine ? -1 : 1;
    return order[a.severity] - order[b.severity];
  });

  const hasRed = findings.some((f) => f.hardRedLine || f.severity === 'high');
  const hasMedium = findings.some((f) => f.severity === 'medium');
  const level = hasRed ? 'red' : hasMedium ? 'yellow' : 'green';

  const byCategory = {};
  for (const f of findings) {
    byCategory[f.category] = (byCategory[f.category] || 0) + 1;
  }

  return {
    findings,
    level,
    checkedCount,
    totalRules: RULES.length,
    skipped,
    byCategory,
    categoriesChecked: [...new Set(RULES.map((r) => CATEGORY_LABELS[r.category]))],
    counts: {
      high: findings.filter((f) => f.severity === 'high').length,
      medium: findings.filter((f) => f.severity === 'medium').length,
      low: findings.filter((f) => f.severity === 'low').length,
      hardRedLine: findings.filter((f) => f.hardRedLine).length,
    },
  };
}

module.exports = { runRiskRules, RULES, CATEGORY_LABELS };
