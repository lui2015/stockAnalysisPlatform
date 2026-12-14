'use strict';
/**
 * 财务分析深度报告生成服务
 *
 * 基于 STOCK-FINANCIAL-REPORT-ANALYSIS-SKILL，三步流水线（脚本均为「位置参数 + --out 文件」）：
 *   ① fetch_financials.py <code> --out <json>    抓取真实财报 → JSON
 *   ② analyze.py <json> --out <json>             七模型 + 红旗扫描 → JSON
 *   ③ build_report.py <json> --out <html>        渲染单文件 HTML 报告
 *
 * 报告落盘到 data/reports/financial/，返回相对 URL 供前端新开页面访问，
 * 避免把几十 KB 的 HTML 塞进 JSON 响应。
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');
const config = require('../config');
const logger = require('../utils/logger');
const { uploadToCos } = require('./cosUpload');

const SKILL_DIR = path.resolve(__dirname, '../../vendor/STOCK-FINANCIAL-REPORT-ANALYSIS-SKILL');
const SCRIPTS = path.join(SKILL_DIR, 'scripts');
const PYTHON_BIN = process.env.PYTHON_BIN || 'python3';
const REPORTS_DIR = path.join(config.dataDir, 'reports', 'financial');

/** 执行 skill 脚本；参数为白名单拼装，不经 shell，避免命令注入 */
function run(script, args, timeout) {
  return execFileSync(PYTHON_BIN, [path.join(SCRIPTS, script)].concat(args), {
    encoding: 'utf8',
    timeout: timeout || 60000,
    maxBuffer: 10 * 1024 * 1024,
    cwd: SKILL_DIR,
  });
}

function tmpfile(prefix, ext) {
  const rnd = Date.now() + '_' + Math.random().toString(36).slice(2, 8);
  return path.join(os.tmpdir(), prefix + '_' + rnd + (ext || '.json'));
}

function cleanup(files) {
  files.forEach(function (f) {
    try { if (f && fs.existsSync(f)) fs.unlinkSync(f); } catch (_) { /* 忽略清理失败 */ }
  });
}

/**
 * 生成财务分析深度报告
 * @param {{ symbol:string, name?:string }} params
 * @returns {{ url:string, filePath:string }} url 形如 reports/financial/<file>.html
 */
function generateFinancialReport(params) {
  // 仅接受 6 位数字 A 股代码（脚本数据源只覆盖 A 股）
  const symbol = String((params && params.symbol) || '').replace(/\.(SH|SZ)$/i, '');
  if (!/^\d{6}$/.test(symbol)) throw new Error('该功能目前仅支持 A 股（6 位代码）');

  fs.mkdirSync(REPORTS_DIR, { recursive: true });

  const tmpFetch = tmpfile('fin_fetch');
  const tmpAnalysis = tmpfile('fin_analysis');
  const filename = symbol + '_' + Date.now() + '.html';
  const filePath = path.join(REPORTS_DIR, filename);

  try {
    logger.info('财务报告 Step1 抓取财报', { symbol });
    run('fetch_financials.py', [symbol, '--out', tmpFetch], 60000);
    if (!fs.existsSync(tmpFetch)) throw new Error('财务数据抓取失败');

    logger.info('财务报告 Step2 模型分析', { symbol });
    run('analyze.py', [tmpFetch, '--out', tmpAnalysis], 60000);
    if (!fs.existsSync(tmpAnalysis)) throw new Error('财务模型分析失败');

    logger.info('财务报告 Step3 渲染报告', { symbol });
    run('build_report.py', [tmpAnalysis, '--out', filePath], 30000);
    if (!fs.existsSync(filePath)) throw new Error('报告渲染失败');

    logger.info('财务报告已生成', { symbol, filename, size: fs.statSync(filePath).size });
    const cosUrl = uploadToCos(
      `stockanalysis/reports/financial/${filename}`,
      fs.readFileSync(filePath)
    );
    return { url: cosUrl || 'reports/financial/' + filename, filePath };
  } finally {
    cleanup([tmpFetch, tmpAnalysis]);
  }
}

module.exports = { generateFinancialReport, REPORTS_DIR, SKILL_DIR };
