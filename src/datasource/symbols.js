'use strict';
/**
 * 标的解析与本地字典
 * - 本地字典用于：① 数据源不可用时的搜索兜底 ② 离线演示模式 ③ 拼音首字母匹配
 * - 字典不追求全量，仅覆盖常见标的；线上搜索以数据源为主
 */

// [代码, 名称, 拼音首字母, 行业, 备注标记]
const RAW = [
  ['600519', '贵州茅台', 'gzmt', '白酒'],
  ['000858', '五粮液', 'wly', '白酒'],
  ['600809', '山西汾酒', 'sxfj', '白酒'],
  ['601318', '中国平安', 'zgpa', '保险'],
  ['600036', '招商银行', 'zsyh', '银行'],
  ['601166', '兴业银行', 'xyyh', '银行'],
  ['601398', '工商银行', 'gsyh', '银行'],
  ['000001', '平安银行', 'payh', '银行'],
  ['600030', '中信证券', 'zxzq', '证券'],
  ['300750', '宁德时代', 'ndsd', '电池'],
  ['002594', '比亚迪', 'byd', '汽车'],
  ['601127', '赛力斯', 'sls', '汽车'],
  ['600104', '上汽集团', 'sqjt', '汽车'],
  ['000333', '美的集团', 'mdjt', '家电'],
  ['000651', '格力电器', 'gldq', '家电'],
  ['600690', '海尔智家', 'hezj', '家电'],
  ['601899', '紫金矿业', 'zjky', '有色金属'],
  ['600585', '海螺水泥', 'hlsn', '建材'],
  ['601012', '隆基绿能', 'ljln', '光伏'],
  ['002129', 'TCL中环', 'tclzh', '光伏'],
  ['688111', '金山办公', 'jsbg', '软件'],
  ['688981', '中芯国际', 'zxgj', '半导体'],
  ['603501', '韦尔股份', 'wegf', '半导体'],
  ['002415', '海康威视', 'hkws', '安防'],
  ['000100', 'TCL科技', 'tclkj', '面板'],
  ['600276', '恒瑞医药', 'hryy', '医药'],
  ['300760', '迈瑞医疗', 'mryl', '医疗器械'],
  ['603259', '药明康德', 'ymkd', 'CXO'],
  ['600887', '伊利股份', 'ylgf', '食品'],
  ['603288', '海天味业', 'htwy', '调味品'],
  ['601888', '中国中免', 'zgzm', '免税'],
  ['600009', '上海机场', 'shjc', '机场'],
  ['601111', '中国国航', 'zggh', '航空'],
  ['600028', '中国石化', 'zgsh', '石化'],
  ['601857', '中国石油', 'zgsy', '石油'],
  ['600941', '中国移动', 'zgyd', '通信'],
  ['601728', '中国电信', 'zgdx', '通信'],
  ['600050', '中国联通', 'zglt', '通信'],
  ['601390', '中国中铁', 'zgzt', '建筑'],
  ['000002', '万科A', 'wka', '房地产'],
  ['600048', '保利发展', 'blfz', '房地产'],
  ['002027', '分众传媒', 'fzcm', '传媒'],
  ['300059', '东方财富', 'dfcf', '证券'],
  ['002230', '科大讯飞', 'kdxf', '软件'],
  ['600703', '三安光电', 'sagd', '半导体'],
  ['601995', '中金公司', 'zjgs', '证券'],
  ['688008', '澜起科技', 'lqkj', '半导体'],
  ['300124', '汇川技术', 'hcjs', '自动化'],
  ['002714', '牧原股份', 'mygf', '养殖'],
  ['300498', '温氏股份', 'wsgf', '养殖'],
];

/** 交易所判断：0=深/北，1=沪 */
function marketOf(code) {
  const c = String(code);
  if (/^(60|68|9)/.test(c)) return 1; // 沪市主板/科创板/B股
  if (/^(00|30|20)/.test(c)) return 0; // 深市主板/创业板/B股
  if (/^(43|83|87|88|92)/.test(c)) return 0; // 北交所（东财 secid 也用 0.）
  return 1;
}

function marketLabel(code) {
  const c = String(code);
  if (/^60/.test(c)) return '沪市主板';
  if (/^68/.test(c)) return '科创板';
  if (/^00/.test(c)) return '深市主板';
  if (/^30/.test(c)) return '创业板';
  if (/^(43|83|87|88|92)/.test(c)) return '北交所';
  return'A股';
}

/** 内部统一 symbol：600519.SH / 000001.SZ / 430047.BJ */
function toSymbol(code) {
  const c = String(code);
  if (/^(43|83|87|88|92)/.test(c)) return `${c}.BJ`;
  return `${c}.${marketOf(c) === 1 ? 'SH' : 'SZ'}`;
}

/** 东财 secid：1.600519 / 0.000001 */
function toSecid(symbolOrCode) {
  const code = String(symbolOrCode).split('.')[0];
  return `${marketOf(code)}.${code}`;
}

function codeOf(symbolOrCode) {
  return String(symbolOrCode).split('.')[0];
}

/**
 * 输入校验（S-5）：只接受中文、字母、数字与少量符号，长度受限
 * 返回清洗后的查询串，非法则返回 null
 */
function sanitizeQuery(raw) {
  if (typeof raw !== 'string') return null;
  const q = raw.trim().slice(0, 24);
  if (!q) return null;
  if (!/^[\u4e00-\u9fa5A-Za-z0-9.*\s-]+$/.test(q)) return null;
  return q;
}

/** 校验并规范化 symbol/code 参数，防止注入与路径穿越 */
function normalizeSymbol(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toUpperCase();
  let m = s.match(/^(\d{6})\.(SH|SZ|BJ)$/);
  if (m) return `${m[1]}.${m[2]}`;
  m = s.match(/^(SH|SZ|BJ)(\d{6})$/);
  if (m) return `${m[2]}.${m[1]}`;
  m = s.match(/^(\d{6})$/);
  if (m) return toSymbol(m[1]);
  return null;
}

const DICT = RAW.map(([code, name, py, industry]) => ({
  symbol: toSymbol(code),
  code,
  name,
  pinyin: py,
  industry,
  market: marketLabel(code),
}));

/** 本地字典搜索：支持代码前缀、名称包含、拼音首字母前缀 */
function searchLocal(query, limit = 8) {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const scored = [];
  for (const item of DICT) {
    let score = 0;
    if (item.code === q) score = 100;
    else if (item.code.startsWith(q)) score = 90;
    else if (item.name === query) score = 88;
    else if (item.name.includes(query)) score = 80;
    else if (item.pinyin === q) score = 70;
    else if (item.pinyin.startsWith(q)) score = 60;
    if (score > 0) scored.push({ ...item, _score: score });
  }
  return scored
    .sort((a, b) => b._score - a._score)
    .slice(0, limit)
    .map(({ _score, ...rest }) => rest);
}

function findByCode(code) {
  const c = codeOf(code);
  return DICT.find((d) => d.code === c) || null;
}

module.exports = {
  DICT,
  marketOf,
  marketLabel,
  toSymbol,
  toSecid,
  codeOf,
  sanitizeQuery,
  normalizeSymbol,
  searchLocal,
  findByCode,
};
