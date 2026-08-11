'use strict';
/**
 * 四板块分析编排（需求 F3-2 / F3-6 / F3-9）
 *
 * 编排顺序：
 *   数据采集 → 指标计算 + 规则扫描 →②③④ 三板块并行调用模型 → ① 总览汇总
 * 展示顺序与生成顺序不同：总览最后生成、最先展示（前端骨架占位回填）
 */
const crypto = require('crypto');
const config = require('../config');
const logger = require('../utils/logger');
const db = require('../db');
const datasource = require('../datasource');
const { findByCode, codeOf } = require('../datasource/symbols');
const { buildFacts, businessSlice, priceSlice, riskSlice } = require('../compute');
const client = require('./client');
const prompts = require('./prompts');
const validate = require('./validate');
const fallback = require('./fallback');
const compliance = require('./compliance');
const { isNum } = require('../utils/num');

const QUADRANT_THRESHOLD = Number(process.env.QUADRANT_THRESHOLD || 60);

const SECTION_META = {
  good_business: { title: '是不是一门好生意', order: 2 },
  good_price: { title: '是不是个好价格', order: 3 },
  risk_scan: { title: '风险排雷', order: 4 },
};

function reportId() {
  return `r_${crypto.randomBytes(12).toString('hex')}`; // 不可枚举（S-6）
}

/** 象限定位（需求 E-2） */
function quadrantOf(business, price) {
  if (!isNum(business) || !isNum(price)) {
    return {
      quadrant: 'insufficient',
      quadrantLabel: '数据不足，无法完成象限定位',
    };
  }
  const goodBiz = business >= QUADRANT_THRESHOLD;
  const goodPrice = price >= QUADRANT_THRESHOLD;
  if (goodBiz && goodPrice)
    return { quadrant: 'good_business_good_price', quadrantLabel: '质地与价位皆在合理区间' };
  if (goodBiz && !goodPrice)
    return { quadrant: 'good_business_high_price', quadrantLabel: '公司优秀，但当前价位已反映较多预期' };
  if (!goodBiz && goodPrice)
    return { quadrant: 'weak_business_low_price', quadrantLabel: '便宜有便宜的原因，需分辨是错杀还是陷阱' };
  return { quadrant: 'weak_business_high_price', quadrantLabel: '基本面与价位均缺乏支撑' };
}

function tagFor(kind, score) {
  if (!isNum(score)) return '数据不足';
  if (kind === 'business') {
    if (score >= 75) return '优秀';
    if (score >= 60) return '良好';
    if (score >= 45) return '一般';
    return '较弱';
  }
  if (score >= 75) return '便宜';
  if (score >= 60) return '合理';
  if (score >= 45) return '偏贵';
  return '昂贵';
}

/**
 * 单板块执行：模型优先，失败重试，最终降级为规则版
 */
async function runSection({ key, slice, buildPrompt, normalize, fallbackFn, symbol }) {
  const started = Date.now();
  const usage = { promptTokens: 0, outputTokens: 0, calls: 0 };
  const SECTION_TIMEOUT = config.analyze.sectionTimeoutMs || 50000;

  if (config.ai.enabled && !client.budgetExceeded()) {
    const maxAttempt = 1 + Math.max(0, config.ai.maxRetry);
    for (let attempt = 1; attempt <= maxAttempt; attempt += 1) {
      try {
        const result = await Promise.race([
          _callModel({ buildPrompt, slice }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('板块调用超时（兜底）')), SECTION_TIMEOUT)),
        ]);
        usage.calls += 1;
        usage.promptTokens += result.usage.promptTokens || 0;
        usage.outputTokens += result.usage.outputTokens || 0;

        const parsed = validate.extractJson(result.content);
        const normalized = normalize(parsed);

        // 数字回校验：丢弃无法在事实中核验的结论
        const verified = validate.verifySection(normalized, slice, key);
        // 合规过滤
        const safe = compliance.sanitizeSection(key, verified.section, symbol);

        return {
          payload: safe.value,
          generatedBy: 'model',
          ms: Date.now() - started,
          usage,
          droppedCount: verified.dropped.length,
          complianceHits: safe.hitCount,
        };
      } catch (e) {
        logger.warn('板块模型调用失败', { key, attempt, error: e.message });
        if (attempt >= maxAttempt) break;
      }
    }
  }

  // 降级：规则版
  const payload = fallbackFn(slice);
  const safe = compliance.sanitizeSection(key, payload, symbol);
  return {
    payload: safe.value,
    generatedBy: 'rules',
    ms: Date.now() - started,
    usage,
    droppedCount: 0,
    complianceHits: safe.hitCount,
    degradedReason: config.ai.enabled ? '模型调用失败或超时，已降级为规则版' : '未配置模型密钥，本次使用规则版分析',
  };
}

/** 单次模型调用封装 */
async function _callModel({ buildPrompt, slice }) {
  const { system, user } = buildPrompt(slice);
  const res = await client.chatJson({ system, user });
  return { content: res.content, usage: res.usage };
}

/** 合并「好生意 / 好价格」板块：计算层分数 + 模型文案 */
function assembleAnalysisSection(key, score, kind, modelPayload, computedModules, dataCompleteness, meta) {
  const byKey = new Map((modelPayload.modules || []).map((m) => [m.key || m.title, m]));
  const modules = Object.entries(computedModules).map(([mKey, m]) => {
    const text = byKey.get(mKey) || byKey.get(m.title) || {};
    return {
      key: mKey,
      title: m.title,
      score: m.score,
      status: m.status,
      summary: text.summary || null,
      points: text.points || [],
      evidence: m.evidence || [],
      missing: m.missing || [],
      note: m.note || null,
    };
  });

  return {
    key,
    title: SECTION_META[key].title,
    score,
    level: null,
    tag: tagFor(kind, score),
    summary: modelPayload.summary,
    strengths: modelPayload.strengths || [],
    weaknesses: modelPayload.weaknesses || [],
    dataCompleteness,
    generatedBy: meta.generatedBy,
    degradedReason: meta.degradedReason || null,
    modules,
  };
}

/**
 * 主流程
 * @param {string} symbol
 * @param {{depth:'quick'|'deep', onEvent?:Function}} opts
 */
async function analyze(symbol, { depth = 'quick', onEvent = () => {} } = {}) {
  const t0 = Date.now();
  const deep = depth === 'deep';
  const emit = (type, data) => {
    try {
      onEvent(type, data);
    } catch (e) {
      logger.warn('事件推送失败', { error: e.message });
    }
  };

  /* ---------- 1. 数据采集 ---------- */
  emit('progress', { stage: 'fetch', message: '正在获取行情、财务与公告数据…', percent: 10 });
  const fetched = await datasource.fetchBundle(symbol, { deep });
  const quote = fetched.bundle.quote?.ok ? fetched.bundle.quote.data : null;
  const dictItem = findByCode(symbol);
  const profile = {
    symbol,
    code: codeOf(symbol),
    name: quote?.name || dictItem?.name || codeOf(symbol),
    industry: quote?.industry || dictItem?.industry || null,
  };
  emit('meta', {
    symbol,
    name: profile.name,
    industry: profile.industry,
    quote,
    dataCompleteness: fetched.meta.dataCompleteness,
    mocked: fetched.meta.mocked,
    unavailable: fetched.meta.unavailable,
  });

  /* ---------- 2. 指标计算 + 风险规则扫描 ---------- */
  emit('progress', { stage: 'compute', message: '正在计算财务与技术指标、执行风险规则扫描…', percent: 25 });
  const facts = buildFacts(fetched);
  const slices = {
    good_business: businessSlice(facts, profile),
    good_price: priceSlice(facts, profile),
    risk_scan: riskSlice(facts, profile),
  };

  /* ---------- 3. 三板块并行 ---------- */
  emit('progress', { stage: 'model', message: '正在生成三个详情板块（并行）…', percent: 40 });
  const modelStart = Date.now();

  const runners = [
    runSection({
      key: 'good_business',
      slice: slices.good_business,
      buildPrompt: prompts.goodBusinessPrompt,
      normalize: validate.normalizeAnalysisSection,
      fallbackFn: fallback.businessFallback,
      symbol,
    }),
    runSection({
      key: 'good_price',
      slice: slices.good_price,
      buildPrompt: prompts.goodPricePrompt,
      normalize: validate.normalizeAnalysisSection,
      fallbackFn: fallback.priceFallback,
      symbol,
    }),
    runSection({
      key: 'risk_scan',
      slice: slices.risk_scan,
      buildPrompt: prompts.riskScanPrompt,
      normalize: validate.normalizeRiskSection,
      fallbackFn: fallback.riskFallback,
      symbol,
    }),
  ];

  const [bizRes, priceRes, riskRes] = await Promise.all(runners);

  const dataCompleteness = fetched.meta.dataCompleteness;

  /* -------- 板块② 组装 -------- */
  const businessSection = assembleAnalysisSection(
    'good_business',
    facts.scores.business,
    'business',
    bizRes.payload,
    facts.fundamental.available ? facts.fundamental.modules : {},
    dataCompleteness,
    bizRes
  );
  businessSection.peerCompare = facts.fundamental.peerCompare || null;
  businessSection.charts = facts.fundamental.available
    ? {
        annualTrend: facts.fundamental.metrics.annualTrend,
        roeSeries: facts.fundamental.metrics.roeSeries,
      }
    : null;
  emit('section', businessSection);

  /* -------- 板块③ 组装 -------- */
  const priceSection = assembleAnalysisSection(
    'good_price',
    facts.scores.price,
    'price',
    priceRes.payload,
    facts.price.modules,
    dataCompleteness,
    priceRes
  );
  priceSection.valuation = facts.valuation?.available
    ? {
        method: facts.valuation.method,
        pe: facts.valuation.pe,
        pb: facts.valuation.pb,
        primary: facts.applicability?.primary,
        notes: facts.applicability?.notes || [],
        crossCheckNotes: facts.valuation.crossCheckNotes || [],
      }
    : { available: false, reason: facts.valuation?.reason };
  priceSection.charts = {
    kline: facts.technical?.available
      ? (fetched.bundle.klineDaily?.data || []).slice(-120).map((b) => ({
          date: b.date,
          open: b.open,
          close: b.close,
          low: b.low,
          high: b.high,
          volume: b.volume,
        }))
      : null,
    ma: facts.technical?.available ? facts.technical.ma : null,
    fundFlowDaily: facts.fundFlow?.available ? facts.fundFlow.daily : null,
    valuationSeries: facts.valuation?.available
      ? { pe: facts.valuation.pe.series, pb: facts.valuation.pb.series }
      : null,
  };
  priceSection.sentimentItems = facts.sentiment?.available ? facts.sentiment.items : [];
  emit('section', priceSection);

  /* -------- 板块④ 组装 -------- */
  const modelFindings = new Map((riskRes.payload.findings || []).map((f) => [f.key, f]));
  const riskFindings = facts.risk.findings.map((f) => {
    const m = modelFindings.get(f.key) || {};
    return {
      key: f.key,
      category: f.category,
      categoryLabel: f.categoryLabel,
      title: f.title,
      severity: f.severity,
      hardRedLine: f.hardRedLine,
      trigger: f.trigger,
      explain: m.explain || f.explain,
      watch: m.watch || f.watch,
    };
  });
  const riskSection = {
    key: 'risk_scan',
    title: SECTION_META.risk_scan.title,
    score: null,
    level: facts.risk.level,
    tag: { red: '高风险', yellow: '中等风险', green: '低风险' }[facts.risk.level],
    summary: riskRes.payload.summary,
    dataCompleteness,
    generatedBy: riskRes.generatedBy,
    degradedReason: riskRes.degradedReason || null,
    counts: facts.risk.counts,
    checkedRiskItems: facts.risk.checkedCount,
    totalRules: facts.risk.totalRules,
    skipped: facts.risk.skipped,
    categoriesChecked: facts.risk.categoriesChecked,
    findings: riskFindings,
    marketEnvironment: facts.market,
  };
  emit('section', riskSection);

  /* ---------- 4. 总览（依赖前三块） ---------- */
  emit('progress', { stage: 'overview', message: '正在汇总生成总览…', percent: 80 });
  const quad = quadrantOf(facts.scores.business, facts.scores.price);
  const overviewInput = {
    name: profile.name,
    code: profile.code,
    industry: profile.industry,
    scores: facts.scores,
    riskLevel: facts.risk.level,
    riskFindingCount: riskFindings.length,
    hardRedLineCount: facts.risk.counts.hardRedLine,
    ...quad,
    sections: [
      { key: 'good_business', tag: businessSection.tag, summary: businessSection.summary, strengths: businessSection.strengths, weaknesses: businessSection.weaknesses },
      { key: 'good_price', tag: priceSection.tag, summary: priceSection.summary, strengths: priceSection.strengths, weaknesses: priceSection.weaknesses },
      { key: 'risk_scan', tag: riskSection.tag, summary: riskSection.summary, topFindings: riskFindings.slice(0, 5).map((f) => ({ title: f.title, severity: f.severity, value: f.trigger?.value })) },
    ],
    missingSections: [businessSection, priceSection, riskSection]
      .filter((s) => s.generatedBy === 'rules')
      .map((s) => s.title),
  };

  const overviewRes = await runSection({
    key: 'overview',
    slice: overviewInput,
    buildPrompt: prompts.overviewPrompt,
    normalize: validate.normalizeOverviewSection,
    fallbackFn: fallback.overviewFallback,
    symbol,
  });

  const overview = {
    oneLiner: overviewRes.payload.oneLiner,
    quadrant: quad.quadrant,
    quadrantLabel: quad.quadrantLabel,
    quadrantThreshold: QUADRANT_THRESHOLD,
    scores: facts.scores,
    tags: { business: businessSection.tag, price: priceSection.tag },
    riskLevel: facts.risk.level,
    riskTag: riskSection.tag,
    hardRedLines: facts.risk.findings.filter((f) => f.hardRedLine).map((f) => ({ title: f.title, value: f.trigger?.value })),
    keyPoints: overviewRes.payload.keyPoints,
    conflictNote: overviewRes.payload.conflictNote,
    generatedBy: overviewRes.generatedBy,
    degradedReason: overviewRes.degradedReason || null,
    degradedSections: overviewInput.missingSections,
  };
  emit('overview', overview);

  /* ---------- 5. 组装报告并落库 ---------- */
  const modelMs = Date.now() - modelStart;
  const report = {
    id: reportId(),
    symbol,
    code: profile.code,
    name: profile.name,
    industry: profile.industry,
    depth,
    createdAt: new Date().toISOString(),
    dataAsOf: fetched.meta.asOf,
    dataMode: fetched.meta.mode,
    mocked: fetched.meta.mocked,
    quote,
    overview,
    sections: [businessSection, priceSection, riskSection],
    riskFindings,
    checkedRiskItems: facts.risk.checkedCount,
    dataCompleteness,
    unavailableData: fetched.meta.unavailable,
    sources: fetched.meta.sources,
    disclaimer:
      '本报告由 AI 基于公开数据自动生成，仅供学习、研究与娱乐参考，不构成任何投资建议、要约或承诺。数据可能存在延迟或错误，请以交易所与公司公告为准。投资有风险，决策请独立判断，风险自负。',
    timing: {
      totalMs: Date.now() - t0,
      fetchMs: fetched.meta.fetchMs,
      computeMs: facts.computeMs,
      modelMs,
    },
  };

  try {
    db.saveReport(report);
  } catch (e) {
    logger.error('报告落库失败', { error: e.message });
  }

  const usageAll = [bizRes, priceRes, riskRes, overviewRes].reduce(
    (acc, r) => ({
      calls: acc.calls + r.usage.calls,
      promptTokens: acc.promptTokens + r.usage.promptTokens,
      outputTokens: acc.outputTokens + r.usage.outputTokens,
    }),
    { calls: 0, promptTokens: 0, outputTokens: 0 }
  );

  db.logAnalysis({
    symbol,
    depth,
    ok: true,
    totalMs: report.timing.totalMs,
    fetchMs: report.timing.fetchMs,
    computeMs: report.timing.computeMs,
    modelMs,
    modelCalls: usageAll.calls,
    promptTokens: usageAll.promptTokens,
    outputTokens: usageAll.outputTokens,
    degraded: overviewInput.missingSections.length ? overviewInput.missingSections : null,
  });

  emit('done', { reportId: report.id, timing: report.timing });
  return report;
}

module.exports = { analyze, quadrantOf, QUADRANT_THRESHOLD, tagFor };
