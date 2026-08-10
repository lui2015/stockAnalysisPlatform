'use strict';
/**
 * 合规过滤（需求 F3-7 / 附录 B）
 *
 * 两层处理：
 *1) 短语级中性改写：把带操作建议的表述替换为客观描述
 *  2) 词级兜底替换：残留的禁用词统一中性化
 * 每次命中都写入 compliance_log，便于审计（验收标准第 22 条）
 */
const db = require('../db');
const logger = require('../utils/logger');

/** 优先按短语替换，顺序敏感 */
const PHRASE_RULES = [
  [/建议(买入|购入|加仓|买进)/g, '当前数据呈现偏积极特征'],
  [/建议(卖出|减仓|清仓|离场)/g, '当前数据呈现偏谨慎特征'],
  [/可以(买入|加仓|抄底)/g, '数据上处于相对低位区间'],
  [/可以(卖出|减仓|止盈)/g, '数据上处于相对高位区间'],
  [/(值得|适合)(买入|入手|介入|布局)/g, '相关指标处于历史较低分位'],
  [/(逢低|择机)(买入|介入|布局)/g, '价格处于区间下沿时的数据特征'],
  [/(目标价|目标位|合理股价)[为是]?\s*[\d.]+\s*元?/g, '（不提供目标价）'],
  [/(必涨|稳赚|包赚|无风险|一定会涨|肯定上涨)/g, '存在不确定性'],
  [/(翻倍|涨停可期|暴涨)/g, '波动幅度可能较大'],
  [/(强烈推荐|重点推荐|首推)/g, '数据表现相对突出'],
  [/(应该|建议)(持有|长期持有)/g, '相关指标当前状态为'],
  [/(抄底|逃顶)/g, '在区间极值附近交易'],
  [/(加仓|减仓|清仓|建仓|止损位|止盈位)/g, '仓位调整（本平台不提供操作建议）'],
];

/** 残留禁用词兜底 */
const WORD_RULES = [
  [/买入/g, '偏积极信号'],
  [/卖出/g, '偏谨慎信号'],
  [/看多/g, '数据偏强'],
  [/看空/g, '数据偏弱'],
];

const DENY_KEYWORDS = [
  '买入', '卖出', '加仓', '减仓', '清仓', '抄底', '逃顶', '目标价',
  '必涨', '稳赚', '包赚', '无风险', '强烈推荐', '翻倍',
];

/**
 * 过滤单段文本
 * @returns {{text:string, hits:string[]}}
 */
function filterText(text) {
  if (typeof text !== 'string' || !text) return { text, hits: [] };
  let out = text;
  const hits = [];

  for (const [re, rep] of PHRASE_RULES) {
    if (re.test(out)) {
      hits.push(...(out.match(re) || []));
      out = out.replace(re, rep);
    }
  }
  for (const [re, rep] of WORD_RULES) {
    if (re.test(out)) {
      hits.push(...(out.match(re) || []));
      out = out.replace(re, rep);
    }
  }
  return { text: out, hits: [...new Set(hits)] };
}

/**
 * 递归过滤对象中的所有字符串字段
 * @returns {{value:any, hits:Array<{path:string,original:string,rewritten:string}>}}
 */
function filterDeep(value, path = '') {
  const hits = [];
  if (typeof value === 'string') {
    const r = filterText(value);
    if (r.hits.length) hits.push({ path, original: value, rewritten: r.text, words: r.hits });
    return { value: r.text, hits };
  }
  if (Array.isArray(value)) {
    const arr = value.map((v, i) => {
      const r = filterDeep(v, `${path}[${i}]`);
      hits.push(...r.hits);
      return r.value;
    });
    return { value: arr, hits };
  }
  if (value && typeof value === 'object') {
    const obj = {};
    for (const [k, v] of Object.entries(value)) {
      const r = filterDeep(v, path ? `${path}.${k}` : k);
      hits.push(...r.hits);
      obj[k] = r.value;
    }
    return { value: obj, hits };
  }
  return { value, hits };
}

/**
 * 对板块结果做合规过滤并落日志
 */
function sanitizeSection(sectionKey, payload, symbol) {
  const { value, hits } = filterDeep(payload);
  for (const h of hits) {
    try {
      db.logCompliance({
        symbol,
        section: sectionKey,
        kind: h.words.join(','),
        original: h.original,
        rewritten: h.rewritten,
      });
    } catch (e) {
      logger.warn('合规日志写入失败', { error: e.message });
    }
  }
  if (hits.length) {
    logger.warn('模型输出命中合规规则并已改写', {
      symbol,
      section: sectionKey,
      count: hits.length,
      words: [...new Set(hits.flatMap((h) => h.words))],
    });
  }
  return { value, hitCount: hits.length };
}

/** 供Prompt 使用的禁用词说明 */
function denyListText() {
  return DENY_KEYWORDS.join('、');
}

module.exports = { filterText, filterDeep, sanitizeSection, denyListText, DENY_KEYWORDS };
