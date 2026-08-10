'use strict';
/**
 * 全局配置：所有密钥仅从环境变量读取（安全要求 S-2）
 */
const path = require('path');

function int(v, dft) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : dft;
}

const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');

module.exports = {
  port: int(process.env.PORT, 3230),
  env: process.env.NODE_ENV || 'development',
  publicBaseUrl: (process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, ''),

  dataDir: DATA_DIR,
  dbFile: path.join(DATA_DIR, 'analysis.db'),

  ai: {
    apiUrl: process.env.HUNYUAN_API_URL || '',
    apiKey: process.env.HUNYUAN_API_KEY || '',
    model: process.env.HUNYUAN_MODEL || 'hy3',
    timeoutMs: int(process.env.HUNYUAN_TIMEOUT_MS, 45000),
    maxRetry: int(process.env.AI_MAX_RETRY, 1),
    dailyCallBudget: int(process.env.DAILY_MODEL_CALL_BUDGET, 2000),
    get enabled() {
      return Boolean(this.apiUrl && this.apiKey);
    },
  },

  rateLimit: {
    perMinute: int(process.env.RATE_LIMIT_PER_MINUTE, 5),
    perDay: int(process.env.RATE_LIMIT_PER_DAY, 30),
  },

  http: {
    // 出网白名单（S-1防SSRF）
    allowHosts: (process.env.HTTP_ALLOW_HOSTS || [
      'push2.eastmoney.com',
      'push2his.eastmoney.com',
      'searchapi.eastmoney.com',
      'datacenter-web.eastmoney.com',
      'np-anotice-stock.eastmoney.com',
      'emweb.securities.eastmoney.com',
      'qt.gtimg.cn',
      'hq.sinajs.cn',
      'money.finance.sina.com.cn',
    ].join(','))
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    timeoutMs: int(process.env.HTTP_TIMEOUT_MS, 8000),
  },

  analyze: {
    // 各板块耗时上限
    sectionTimeoutMs: int(process.env.HUNYUAN_TIMEOUT_MS, 45000),
    // 同一标的当日报告缓存复用（毫秒）
    reportReuseMs: int(process.env.REPORT_REUSE_MS, 10 * 60 * 1000),
  },
};
