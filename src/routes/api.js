'use strict';
/**
 * API 路由
 * 安全要点：所有入参做白名单校验（S-5）；报告 ID 不可枚举（S-6）；查询走参数绑定（S-3，见 db 层）
 */
const express = require('express');
const config = require('../config');
const logger = require('../utils/logger');
const db = require('../db');
const cache = require('../utils/cache');
const datasource = require('../datasource');
const { sanitizeQuery, normalizeSymbol } = require('../datasource/symbols');
const rateLimit = require('../middleware/rateLimit');
const taskManager = require('../services/taskManager');
const orchestrator = require('../ai/orchestrator');
const client = require('../ai/client');
const { RULES, CATEGORY_LABELS } = require('../risk/engine');
const { thresholds } = require('../config/riskRules');
const htmlReportService = require('../services/htmlReport');
const financialReportService = require('../services/financialReport');
const path = require('path');
const fs = require('fs');

const router = express.Router();

/* ============================ 自选（watchlist） ============================ */
router.get('/watchlist', (req, res) => {
  try {
    if (req.query.symbol) {
      // 查询单只是否已加自选
      const symbol = normalizeSymbol(req.query.symbol);
      const watched = db.watchCheck(symbol);
      return res.json({ ok: true, watched });
    }
    // 返回全部自选列表
    const list = db.watchList();
    res.json({ ok: true, data: list.map((r) => ({ symbol: r.symbol, name: r.name, addedAt: r.added_at })) });
  } catch (e) {
    logger.error('watchlist查询失败', { error: e.message });
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post('/watchlist', (req, res) => {
  try {
    const { symbol, name } = req.body;
    if (!symbol) return res.status(400).json({ ok: false, error: '缺少symbol' });
    const sym = normalizeSymbol(symbol);
    db.watchAdd(sym, name || '');
    logger.info('自选添加', { symbol: sym, name });
    res.json({ ok: true, added: true });
  } catch (e) {
    logger.error('watchlist添加失败', { error: e.message });
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.delete('/watchlist', (req, res) => {
  try {
    const { symbol } = req.body;
    if (!symbol) return res.status(400).json({ ok: false, error: '缺少symbol' });
    const sym = normalizeSymbol(symbol);
    db.watchRemove(sym);
    logger.info('自选移除', { symbol: sym });
    res.json({ ok: true, removed: true });
  } catch (e) {
    logger.error('watchlist移除失败', { error: e.message });
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* ============================ 搜索 ============================ */
router.get('/search', async (req, res) => {
  const q = sanitizeQuery(req.query.q);
  if (!q) return res.json({ ok: true, data: [] });
  const limit = Math.min(10, Math.max(1, parseInt(req.query.limit, 10) || 8));
  try {
    const r = await datasource.search(q, limit);
    res.json({ ok: true, data: r.data || [], source: r.source, degraded: Boolean(r.degraded) });
  } catch (e) {
    logger.warn('搜索失败', { error: e.message });
    res.json({ ok: true, data: [], error: '搜索服务暂不可用' });
  }
});

/* ========================== 热门股票 ========================== */
router.get('/hot', async (req, res) => {
  const limit = Math.min(20, Math.max(1, parseInt(req.query.limit, 10) || 12));
  const r = await datasource.hotStocks(limit);
  res.json({ ok: true, data: r.data || [], source: r.source, degraded: Boolean(r.degraded) });
});

/* ========================== 大盘指数 ========================== */
router.get('/market', async (req, res) => {
  try {
    const r = await datasource.marketOverview();
    const groups = (r.data && r.data.groups) || {};
    // 兼容旧格式：若后端仍返回扁平数组则包装
    const flat = (r.data && r.data.indexes) || null;
    res.json({
      ok: true,
      data: Object.keys(groups).length > 0 ? groups : (flat ? { A股: flat } : {}),
      source: r.source,
      degraded: Boolean(r.degraded || r.mocked),
    });
  } catch (e) {
    logger.warn('大盘指数获取失败', { error: e.message });
    res.json({ ok: true, data: {}, error: '大盘指数暂不可用' });
  }
});

/* =========================== 行情 =========================== */
router.get('/quote/:symbol', async (req, res) => {
  const symbol = normalizeSymbol(req.params.symbol);
  if (!symbol) return res.status(400).json({ ok: false, error: '股票代码格式不正确' });
  const fetched = await datasource.fetchBundle(symbol, { deep: false });
  const q = fetched.bundle.quote;
  if (!q?.ok) return res.status(502).json({ ok: false, error: '行情数据暂不可用' });
  res.json({ ok: true, data: q.data, source: q.source, asOf: q.asOf, mocked: Boolean(q.mocked) });
});

/* ========================= 分析任务 ========================= */
router.post('/analyze', async (req, res) => {
  const symbol = normalizeSymbol(req.body?.symbol);
  const depth = req.body?.depth === 'deep' ? 'deep' : 'quick';
  if (!symbol) return res.status(400).json({ ok: false, error: '股票代码格式不正确' });

  //缓存复用：同标的短时间内的报告直接返回，不消耗配额（F6-3）
  try {
    const latest = db.getLatestBySymbol?.(symbol);
    if (
      latest &&
      latest.depth === depth &&
      Date.now() - new Date(latest.createdAt).getTime() < config.analyze.reportReuseMs
    ) {
      return res.json({ ok: true, cached: true, reportId: latest.id, quotaConsumed: false });
    }
  } catch (e) {
    logger.warn('报告复用检查失败', { error: e.message });
  }

  const gate = rateLimit.check(req);
  if (!gate.allowed) {
    return res.status(429).json({ ok: false, error: gate.reason, retryAfterSec: gate.retryAfterSec });
  }
  const remaining = rateLimit.consume(req);

  const task = taskManager.create({ symbol, depth });
  res.json({ ok: true, taskId: task.id, quotaConsumed: true, remaining });

  // 后台执行
  orchestrator
    .analyze(symbol, {
      depth,
      onEvent: (type, data) => taskManager.push(task, type, data),
    })
    .then((report) => taskManager.finish(task, { reportId: report.id }))
    .catch((err) => {
      logger.error('分析任务失败', { symbol, error: err.message });
      db.logAnalysis({ symbol, depth, ok: false, err: err.message });
      taskManager.finish(task, { error: err });
    });
});
/** SSE 流式推送（F3-6） */
router.get('/analyze/:taskId/stream', (req, res) => {
  const task = taskManager.get(req.params.taskId);
  if (!task) return res.status(404).json({ ok: false, error: '任务不存在或已过期' });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');

  // ended 标记必不可少：任务可能在订阅前就已完成，回放历史事件时会遇到终止事件，
  // 若不拦截后续写入就会抛 ERR_STREAM_WRITE_AFTER_END
  let ended = false;
  // 注意：业务失败事件命名为 failed 而非 error。
  // EventSource 的连接关闭本身会派发内建的 error 事件，若业务错误也叫 error，
  // 前端无法区分「分析失败」和「连接正常结束」，会把已完成的报告误判为失败。
  const TERMINAL = new Set(['done', 'failed', 'closed']);

  const send = (evt) => {
    if (ended) return;
    res.write(`id: ${evt.seq}\n`);
    res.write(`event: ${evt.type}\n`);
    res.write(`data: ${JSON.stringify(evt.data ?? {})}\n\n`);
    if (TERMINAL.has(evt.type)) {
      ended = true;
      // 延迟关闭，确保客户端有时间处理终止事件（客户端收到后会主动 close）
      setTimeout(() => {
        try {
          res.end();
        } catch {
          /* 连接可能已被客户端关闭 */
        }
      }, 300);
    }
  };

  const unsubscribe = taskManager.subscribe(task, send);
  const heartbeat = setInterval(() => {
    if (ended) return clearInterval(heartbeat);
    res.write(': ping\n\n');
  }, 15000);
  // 客户端提前断开时 socket 写入会报错，需就地消化，避免冒泡为进程级未捕获异常
  res.on('error', (err) => {
    ended = true;
    clearInterval(heartbeat);
    unsubscribe();
    logger.warn('SSE 连接异常', { error: err.message });
  });
  req.on('close', () => {
    ended = true;
    clearInterval(heartbeat);
    unsubscribe();
  });
});

/** 轮询查询任务状态（弱网/断网恢复后使用） */
router.get('/analyze/:taskId', (req, res) => {
  const task = taskManager.get(req.params.taskId);
  if (!task) return res.status(404).json({ ok: false, error: '任务不存在或已过期' });
  res.json({
    ok: true,
    status: task.status,
    reportId: task.reportId,
    error: task.error,
    events: task.events,
  });
});

/* =========================== 报告 =========================== */
router.get('/report/:id', (req, res) => {
  const id = String(req.params.id || '');
  if (!/^r_[a-f0-9]{16,48}$/.test(id)) {
    return res.status(400).json({ ok: false, error: '报告ID 格式不正确' });
  }
  const report = db.getReport(id);
  if (!report) return res.status(404).json({ ok: false, error: '报告不存在或已过期' });
  res.json({ ok: true, data: report });
});

router.get('/reports', (req, res) => {
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
  res.json({ ok: true, data: db.listReports(limit) });
});

/* ===================== 评分与规则口径说明 ===================== */
router.get('/rules', (req, res) => {
  res.json({
    ok: true,
    data: {
      statement:
        '本平台的评分是对公开数据的程序化描述，用于帮助理解标的特征，不构成投资建议，也不预测涨跌。',
      quadrant: {
        threshold: orchestrator.QUADRANT_THRESHOLD,
        description: '横轴为好价格得分 P，纵轴为好生意得分 B，以阈值划分四个象限',
        labels: [
          { quadrant: 'good_business_good_price', label: '质地与价位皆在合理区间' },
          { quadrant: 'good_business_high_price', label: '公司优秀，但当前价位已反映较多预期' },
          { quadrant: 'weak_business_low_price', label: '便宜有便宜的原因，需分辨是错杀还是陷阱' },
          { quadrant: 'weak_business_high_price', label: '基本面与价位均缺乏支撑' },
        ],
      },
      businessWeights: {
        businessModel: 0.15,
        profitability: 0.25,
        growth: 0.2,
        earningsQuality: 0.2,
        moat: 0.1,
        solvency: 0.1,
      },
      priceWeights: {
        valuationAbsolute: 0.3,
        valuationRelative: 0.12,
        technical: 0.25,
        fundFlow: 0.15,
        sentiment: 0.1,
        crowding: 0.08,
      },
      riskThresholds: thresholds,
      riskRules: RULES.map((r) => ({
        key: r.key,
        category: r.category,
        categoryLabel: CATEGORY_LABELS[r.category],
        title: r.title,
      })),
      hardRedLines: [
        'ST / *ST 标记',
        '退市风险警示相关公告',
        '非标准审计意见',
        '连续两年亏损',
        `商誉占净资产 > ${thresholds.goodwillToEquityRed}%`,
        `短期有息负债 > 货币资金 ${thresholds.shortDebtToCashRed} 倍`,
        `股权质押比例 > ${thresholds.pledgeRatioRed}%（需数据支持）`,
      ],
    },
  });
});

/* =========================== 健康检查 =========================== */
router.get('/health', async (req, res) => {
  const deep = req.query.deep === '1';
  const ds = await datasource.healthProbe();
  const ai = deep
    ? await client.probe()
    : { ok: config.ai.enabled, error: config.ai.enabled ? null : '未配置模型密钥（将使用规则版分析）' };
  const stats = db.todayStats();
  res.json({
    ok: true,
    service: 'stock-analysis-platform',
    version: require('../../package.json').version,
    time: new Date().toISOString(),
    dataSource: ds,
    model: { configured: config.ai.enabled, name: config.ai.model, ...ai },
    storage: { kind: db.kind },
    cache: cache.stats(),
    today: stats,
    quota: { perMinute: config.rateLimit.perMinute, perDay: config.rateLimit.perDay },
  });
});

/* ============================ HTML 深度报告 ============================ */

/**
 * POST /api/report/:id/generate-html
 * 基于已有分析报告，生成完整的 HTML 深度分析报告（含四派圆桌、5年估值中位图等）
 */
router.post('/report/:id/generate-html', async (req, res) => {
  // 独立限流：每分钟2次，每天10次
  const rl = rateLimit.check(req);
  if (!rl.allowed) return res.status(429).json({ ok: false, error: rl.reason });
  const id = String(req.params.id || '').trim();
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) return res.status(400).json({ ok: false, error: '无效的报告 ID' });

  try {
    rateLimit.consume(req);
    const result = await htmlReportService.generateHtmlReport(id);
    res.json({ ok: true, url: result.url });
  } catch (e) {
    logger.error('生成HTML报告失败', { id, error: e.message });
    res.status(500).json({ ok: false, error: e.message || '生成报告失败' });
  }
});

/**
 * GET /reports/html/:filename
 * 提供生成的 HTML 报告文件
 */
router.get('/reports/html/:filename', (req, res) => {
  const filename = req.params.filename;
  // 安全校验：只允许字母数字、下划线、连字符和点
  if (!/^[A-Za-z0-9_.-]+\.html$/.test(filename)) return res.status(400).send('Invalid filename');
  
  const filePath = path.join(htmlReportService.REPORTS_DIR, filename);
  if (!fs.existsSync(filePath)) return res.status(404).send('Report not found');
  
  res.type('html').sendFile(filePath);
});

/* ============================ 财务分析深度报告 ============================ */

/**
 * POST /api/financial-report
 * 生成财务分析深度报告（基于 STOCK-FINANCIAL-REPORT-ANALYSIS-SKILL）
 * Body: { symbol, name? }  →  { ok, url }
 */
router.post('/financial-report', async (req, res) => {
  const rl = rateLimit.check(req);
  if (!rl.allowed) return res.status(429).json({ ok: false, error: rl.reason });

  const raw = String(req.body?.symbol || '');
  const code = raw.replace(/\.(SH|SZ)$/i, '');
  if (!/^\d{6}$/.test(code)) {
    return res.status(400).json({ ok: false, error: '财务深度报告目前仅支持 A 股（6 位代码）' });
  }

  try {
    rateLimit.consume(req);
    const result = financialReportService.generateFinancialReport({ symbol: code, name: req.body?.name });
    res.json({ ok: true, url: result.url });
  } catch (e) {
    logger.error('生成财务报告失败', { symbol: code, error: e.message });
    res.status(500).json({ ok: false, error: e.message || '生成财务报告失败' });
  }
});

/**
 * GET /api/reports/financial/:filename
 * 提供生成的财务分析报告文件
 */
router.get('/reports/financial/:filename', (req, res) => {
  const filename = req.params.filename;
  // 只允许字母数字、下划线、连字符与点，防目录穿越
  if (!/^[A-Za-z0-9_-]+\.html$/.test(filename)) return res.status(400).send('Invalid filename');

  const filePath = path.join(financialReportService.REPORTS_DIR, filename);
  if (!fs.existsSync(filePath)) return res.status(404).send('Report not found');

  res.type('html').sendFile(filePath);
});

module.exports = router;
