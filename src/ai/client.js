'use strict';
/**
 * 大模型客户端（OpenAI 兼容 Chat Completions 协议，默认接混元网关）
 * 密钥仅从环境变量读取，且不进入任何日志（S-2）
 */
const config = require('../config');
const { postJson } = require('../utils/http');
const logger = require('../utils/logger');
const db = require('../db');

let dailyCalls = 0;
let dailyCallDate = new Date().toISOString().slice(0, 10);

function resetIfNewDay() {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== dailyCallDate) {
    dailyCallDate = today;
    dailyCalls = 0;
  }
}

/** 日预算熔断（风险应对：模型成本超预算） */
function budgetExceeded() {
  resetIfNewDay();
  const persisted = db.todayStats?.().modelCalls || 0;
  return Math.max(dailyCalls, persisted) >= config.ai.dailyCallBudget;
}

/**
 * 调用模型并要求返回 JSON
 * @returns {{content:string, usage:object}}
 */
async function chatJson({ system, user, temperature = 0.3, maxTokens = 2600 }) {
  if (!config.ai.enabled) throw new Error('模型未配置（缺少 HUNYUAN_API_URL 或 HUNYUAN_API_KEY）');
  if (budgetExceeded()) throw new Error('已达当日模型调用预算上限，本次降级为规则版分析');

  const body = {
    model: config.ai.model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    temperature,
    max_tokens: maxTokens,
    //兼容支持该参数的网关；不支持时会被忽略，仍由下游做 JSON 提取
    response_format: { type: 'json_object' },
  };

  const started = Date.now();
  const res = await postJson(config.ai.apiUrl, body, {
    headers: { Authorization: `Bearer ${config.ai.apiKey}` },
    timeoutMs: config.ai.timeoutMs,
  });
  dailyCalls += 1;

  const content = res?.choices?.[0]?.message?.content;
  if (!content) throw new Error('模型返回内容为空');

  return {
    content,
    usage: {
      promptTokens: res?.usage?.prompt_tokens ?? null,
      outputTokens: res?.usage?.completion_tokens ?? null,
      ms: Date.now() - started,
    },
  };
}

async function probe() {
  if (!config.ai.enabled) return { ok: false, error: '未配置模型密钥' };
  try {
    await chatJson({
      system: '你是一个只输出 JSON 的健康检查器。',
      user: '请返回 {"ok":true}',
      maxTokens: 32,
    });
    return { ok: true, error: null };
  } catch (e) {
    logger.warn('模型探测失败', { error: e.message });
    return { ok: false, error: e.message };
  }
}

module.exports = { chatJson, probe, budgetExceeded, model: config.ai.model };
