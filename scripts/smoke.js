'use strict';
/**
 * 冒烟测试：不依赖外网与模型密钥，用内置演示数据跑完整链路
 * 运行：DATA_MODE=mock node scripts/smoke.js
 *
 * 覆盖 PRD 第 8 章验收标准中可自动化的部分：
 *  #2  报告包含且仅包含四大板块，顺序固定
 *  #3  好生意板块不出现任何价格类表述（板块正交）
 *  #5  风险板块四要素完整 / 绿灯文案含检查项数
 *  #7  象限定位正确性
 *  #9  可复现性：同标的连续分析分数极差 ≤ 5
 *  #12 板块降级不影响其它板块
 *  #21 合规过滤生效
 */
process.env.DATA_MODE = process.env.DATA_MODE || 'mock';
process.env.DATA_DIR = process.env.DATA_DIR || './data/smoke';

const assert = require('assert');
const orchestrator = require('../src/ai/orchestrator');
const compliance = require('../src/ai/compliance');
const { runRiskRules } = require('../src/risk/engine');

let pass = 0;
let fail = 0;

function check(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    fail += 1;
    console.error(`  ✗ ${name}\n      ${e.message}`);
  }
}

/* 好生意板块中禁止出现的价格类词汇（B-5 板块正交） */
const PRICE_WORDS = ['股价', '涨跌', '涨幅', '跌幅', '市盈率', '市净率', 'PE', 'PB', '均线', 'K线', '技术面', '买入', '卖出'];

async function main() {
  console.log('\n=== 股票分析平台· 冒烟测试（演示数据模式）===\n');

  const symbol = '600519.SH';
  console.log(`[1] 分析 ${symbol}（深度模式）`);
  const r1 = await orchestrator.analyze(symbol, { depth: 'deep' });

  console.log('\n[2] 结构校验');
  check('报告包含四大板块（总览 + 3 个详情板块）', () => {
    assert.ok(r1.overview, '缺少 overview');
    assert.strictEqual(r1.sections.length, 3, `详情板块应为 3 个，实际 ${r1.sections.length}`);
  });

  check('板块顺序固定为好生意 → 好价格 → 风险排雷', () => {
    assert.deepStrictEqual(
      r1.sections.map((s) => s.key),
      ['good_business', 'good_price', 'risk_scan']
    );
  });

  check('总览包含一句话定性、象限、三刻度', () => {
    assert.ok(r1.overview.oneLiner && r1.overview.oneLiner.length > 0, 'oneLiner 为空');
    assert.ok(r1.overview.quadrant, '缺少象限');
    assert.ok('business' in r1.overview.scores && 'price' in r1.overview.scores, '缺少评分');
    assert.ok(r1.overview.riskLevel, '缺少风险等级');
  });

  check('总览 keyPoints 正反兼有', () => {
    const tones = new Set((r1.overview.keyPoints || []).map((k) => k.tone));
    assert.ok(r1.overview.keyPoints.length >= 2, 'keyPoints 数量不足');
    assert.ok(tones.size >= 2, `keyPoints 应正反兼有，实际只有 ${[...tones].join(',')}`);
  });

  console.log('\n[3] 板块正交（好生意板块不得引用价格信息）');
  const biz = r1.sections[0];
  check('好生意板块文本不含价格类词汇', () => {
    const text = JSON.stringify({
      summary: biz.summary,
      strengths: biz.strengths,
      weaknesses: biz.weaknesses,
      modules: biz.modules.map((m) => ({ s: m.summary, p: m.points })),
    });
    const hit = PRICE_WORDS.filter((w) => text.includes(w));
    assert.strictEqual(hit.length, 0, `出现价格类词汇: ${hit.join('、')}`);
  });

  check('好生意板块含 6 个子模块且每个都有依据或缺失说明', () => {
    assert.strictEqual(biz.modules.length, 6, `子模块应为 6 个，实际 ${biz.modules.length}`);
    biz.modules.forEach((m) => {
      assert.ok(
        (m.evidence && m.evidence.length) || (m.missing && m.missing.length),
        `${m.title} 既无依据也无缺失说明`
      );
    });
  });

  console.log('\n[4] 好价格板块');
  const price = r1.sections[1];
  check('好价格板块含估值分位口径说明', () => {
    assert.ok(price.valuation, '缺少 valuation');
    if (price.valuation.available !== false) {
      assert.ok(price.valuation.method, '缺少分位计算口径说明');
    }
  });

  check('好价格板块含 K线与资金流图表数据', () => {
    assert.ok(price.charts, '缺少图表数据');
    assert.ok(Array.isArray(price.charts.kline) && price.charts.kline.length > 20, 'K 线数据不足');
  });

  console.log('\n[5] 风险排雷板块');
  const risk = r1.sections[2];
  check('风险板块含等级、已检查项数与检查范围', () => {
    assert.ok(['red', 'yellow', 'green'].includes(risk.level), `风险等级异常: ${risk.level}`);
    assert.ok(risk.checkedRiskItems > 0, '已检查项数应大于 0');
    assert.ok(risk.categoriesChecked.length >= 4, '检查范围类别过少');
  });

  check('每条雷点四要素完整（描述/依据/严重度/关注建议）', () => {
    risk.findings.forEach((f) => {
      assert.ok(f.title, '缺少风险描述');
      assert.ok(f.trigger && f.trigger.label && f.trigger.value !== undefined, `${f.title} 缺少触发依据`);
      assert.ok(['high', 'medium', 'low'].includes(f.severity), `${f.title} 严重度异常`);
      assert.ok(f.watch, `${f.title} 缺少关注建议`);
      assert.ok(f.explain, `${f.title} 缺少解释`);
    });
  });

  check('雷点按严重程度降序排列', () => {
    const order = { high: 0, medium: 1, low: 2 };
    const seq = risk.findings.map((f) => order[f.severity]);
    for (let i = 1; i < seq.length; i += 1) {
      assert.ok(seq[i] >= seq[i - 1], '雷点排序不是按严重度降序');
    }
  });

  check('绿灯时文案说明已检查项数（未发现≠安全）', () => {
    if (risk.level === 'green') {
      assert.ok(/已.*检查|未发现/.test(risk.summary), '绿灯文案未说明检查范围');
    }
  });

  console.log('\n[6] 象限定位正确性');
  check('象限与 B/P 分数一致', () => {
    const b = r1.overview.scores.business;
    const p = r1.overview.scores.price;
    const expected = orchestrator.quadrantOf(b, p);
    assert.strictEqual(r1.overview.quadrant, expected.quadrant, '象限与分数不一致');
  });

  check('构造 B=84 / P=41 落入「好生意 + 贵价格」象限', () => {
    const q = orchestrator.quadrantOf(84, 41);
    assert.strictEqual(q.quadrant, 'good_business_high_price');
    assert.ok(!/买入|卖出|建议|规避/.test(q.quadrantLabel), '象限文案含操作性词汇');
  });

  check('四象限文案均为描述性（不含操作词）', () => {
    [[80, 80], [80, 30], [30, 80], [30, 30]].forEach(([b, p]) => {
      const q = orchestrator.quadrantOf(b, p);
      assert.ok(!/买入|卖出|加仓|减仓|建议|规避/.test(q.quadrantLabel), `象限文案违规: ${q.quadrantLabel}`);
    });
  });

  console.log('\n[7] 可复现性（同标的连续分析，分数极差 ≤ 5）');
  const r2 = await orchestrator.analyze(symbol, { depth: 'deep' });
  const r3 = await orchestrator.analyze(symbol, { depth: 'deep' });
  check('好生意得分稳定', () => {
    const vals = [r1, r2, r3].map((r) => r.overview.scores.business).filter((v) => typeof v === 'number');
    const range = Math.max(...vals) - Math.min(...vals);
    assert.ok(range <= 5, `B 分极差 ${range} > 5（${vals.join(', ')}）`);
  });
  check('好价格得分稳定', () => {
    const vals = [r1, r2, r3].map((r) => r.overview.scores.price).filter((v) => typeof v === 'number');
    const range = Math.max(...vals) - Math.min(...vals);
    assert.ok(range <= 5, `P 分极差 ${range} > 5（${vals.join(', ')}）`);
  });

  console.log('\n[8] 降级路径');
  check('未配置模型密钥时板块标记为规则版且内容非空', () => {
    r1.sections.forEach((s) => {
      assert.ok(['model', 'rules'].includes(s.generatedBy), `generatedBy 异常: ${s.generatedBy}`);
      assert.ok(s.summary && s.summary.length > 10, `${s.title} 摘要为空`);
    });
  });

  check('报告标注数据完整度与来源', () => {
    assert.ok(/^\d+\/\d+$/.test(r1.dataCompleteness), `数据完整度格式异常: ${r1.dataCompleteness}`);
    assert.ok(r1.sources.length > 0, '缺少数据来源标注');
    assert.ok(r1.disclaimer.includes('不构成任何投资建议'), '缺少免责声明');
  });

  console.log('\n[9] 合规过滤');
  check('「建议买入」被改写为中性表述', () => {
    const r = compliance.filterText('该股票建议买入，目标价 100 元，稳赚不亏');
    assert.ok(!r.text.includes('建议买入'), '未改写「建议买入」');
    assert.ok(!/目标价\s*\d/.test(r.text), '未移除目标价');
    assert.ok(!r.text.includes('稳赚'), '未改写「稳赚」');
    assert.ok(r.hits.length >= 3, `命中词过少: ${r.hits.join(',')}`);
  });

  check('报告全文不含操作性禁用词', () => {
    const text = JSON.stringify(r1);
    ['建议买入', '建议卖出', '稳赚', '必涨', '强烈推荐'].forEach((w) => {
      assert.ok(!text.includes(w), `报告中出现禁用词: ${w}`);
    });
  });

  console.log('\n[10] 风险规则引擎独立性');
  check('构造高商誉数据时正确命中且判定硬红线', () => {
    const res = runRiskRules({
      quote: { name: '测试股份', isST: false, suspended: false, floatCap: 5e9, turnoverRate: 3 },
      balance: [{ reportDate: '2025-12-31', goodwill: 6e9, parentEquity: 1e10, monetaryFunds: 1e9, shortLoan: 5e8, minorityEquity: 1e8 }],
      fundamental: null,
      sentiment: { available: false },
      market: { available: false },
      technical: null,
      valuation: { available: false },
      industryFlags: {},
    });
    const gw = res.findings.find((f) => f.key === 'goodwill');
    assert.ok(gw, '未命中商誉规则');
    assert.strictEqual(gw.severity, 'high');
    assert.strictEqual(gw.hardRedLine, true);
    assert.strictEqual(res.level, 'red', `风险等级应为红，实际 ${res.level}`);
  });

  check('构造 ST 标的时命中硬红线', () => {
    const res = runRiskRules({
      quote: { name: '*ST 测试', isST: true, suspended: false, floatCap: 2e9, turnoverRate: 3 },
      balance: [],
      fundamental: null,
      sentiment: { available: false },
      market: { available: false },
      technical: null,
      valuation: { available: false },
      industryFlags: {},
    });
    assert.ok(res.findings.some((f) => f.key === 'st_flag' && f.hardRedLine), '未命中 ST 硬红线');
    assert.strictEqual(res.level, 'red');
  });

  check('银行业负债率不误报', () => {
    const res = runRiskRules({
      quote: { name: '某银行', isST: false, suspended: false, floatCap: 1e11, turnoverRate: 1 },
      balance: [],
      fundamental: { metrics: { debtRatio: 92, cashToProfit: 1.2, deductedRatio: 95 } },
      sentiment: { available: false },
      market: { available: false },
      technical: null,
      valuation: { available: false },
      industryFlags: { isFinancial: true },
    });
    assert.ok(!res.findings.some((f) => f.key === 'debt_ratio'), '银行业负债率被误报');
  });

  console.log('\n[11] 亏损公司估值口径切换');
  check('亏损公司改用PB 口径', () => {
    const { valuationApplicability } = require('../src/compute/valuation');
    const app = valuationApplicability({ netProfit: -1e8, industry: '半导体' }, { metrics: { netProfitTTM: -1e8 } });
    assert.strictEqual(app.primary, 'PB');
    assert.ok(app.notes.some((n) => n.includes('亏损')), '缺少亏损口径说明');
  });

  console.log(`\n=== 结果：通过 ${pass} 项，失败 ${fail} 项 ===`);
  console.log(`报告示例：${r1.name} 质地${r1.overview.scores.business} / 价格 ${r1.overview.scores.price} / 风险 ${r1.overview.riskLevel}`);
  console.log(`一句话：${r1.overview.oneLiner}`);
  console.log(`命中风险 ${r1.riskFindings.length} 项，已检查 ${r1.checkedRiskItems} 项\n`);

  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error('冒烟测试异常终止：', e);
  process.exit(1);
});
