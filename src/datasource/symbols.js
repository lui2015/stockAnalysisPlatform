'use strict';
/**
 * 标的解析与本地字典
 * - 本地字典用于：① 数据源不可用时的搜索兜底 ② 离线演示模式 ③ 拼音首字母匹配
 * - 字典不追求全量，仅覆盖常见标的；线上搜索以数据源为主
 */

// [代码, 名称, 拼音首字母, 行业, 备注标记]
const RAW = [
  // ---- A 股 ----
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
  ['300866', '安克创新', 'akcx', '消费电子'],
  ['002475', '立讯精密', 'lxjj', '消费电子'],
  ['603160', '汇顶技术', 'hdjs', '芯片'],
  ['688036', '传音控股', 'cykg', '消费电子'],
  ['301389', '隆扬电子', 'lydz', '消费电子'],
  ['600570', '恒生电子', 'hsdz', '金融IT'],
  ['002371', '北方华创', 'bfhc', '半导体设备'],
  ['002049', '紫光国微', 'zggm', '芯片'],
  ['000725', '京东方A', 'jdfa', '面板'],
  ['002415', '海康威视', 'hkws', '安防'],
  ['600276', '恒瑞医药', 'hryy', '医药'],
  ['300760', '迈瑞医疗', 'mryl', '医疗器械'],
  ['603259', '药明康德', 'ymkd', 'CXO'],
  ['688111', '金山办公', 'jsbg', '软件'],
  ['002230', '科大讯飞', 'kdxf', 'AI软件'],
  ['300059', '东方财富', 'dfcf', '证券'],
  ['601995', '中金公司', 'zjgs', '证券'],
  ['600030', '中信证券', 'zxzq', '证券'],
  // ---- 港股（代码格式：5位数字 + .HK）----
  ['00700', '腾讯控股', 'txkg', '互联网', 'HK'],
  ['09988', '阿里巴巴', 'albb', '电商', 'HK'],
  ['09888', '百度集团', 'bdjt', '搜索/AI', 'HK'],
  ['09618', '京东集团', 'jdjt', '电商', 'HK'],
  ['03690', '美团', 'mt', '本地生活', 'HK'],
  ['06618', '快手科技', 'kskj', '短视频', 'HK'],
  ['01810', '小米集团', 'xmdt', '消费电子', 'HK'],
  ['02382', '舜宇光学', 'sygx', '光学器件', 'HK'],
  ['02015', '理想汽车', 'lxqc', '新能源汽车', 'HK'],
  ['09868', '小鹏汽车', 'xpqc', '新能源汽车', 'HK'],
  ['09866', '蔚来', 'wl', '新能源汽车', 'HK'],
  ['02628', '中国人寿', 'zgrs', '保险', 'HK'],
  ['03988', '中国银行', 'zgyh', '银行', 'HK'],
  ['01398', '工商银行', 'gsyh', '银行', 'HK'],
  ['00941', '中国移动', 'zgyd', '通信', 'HK'],
  ['00005', '新鸿基地产', 'xhdcd', '房地产', 'HK'],
  // ---- 美股（代码格式：字母 + .US）----
  ['AAPL', '苹果', 'pg', '消费电子', 'US'],
  ['MSFT', '微软', 'wr', '软件/云', 'US'],
  ['GOOG', '谷歌', 'gg', '搜索/AI', 'US'],
  ['AMZN', '亚马逊', 'ysx', '电商/云', 'US'],
  ['NVDA', '英伟达', 'ywda', '芯片/AI', 'US'],
  ['TSLA', '特斯拉', 'tsl', '新能源汽车', 'US'],
  ['META', 'Meta', 'meta', '社交/元宇宙', 'US'],
  ['BRK.B', '伯克希尔哈撒韦', 'bkhsw', '投资控股', 'US'],
  ['JPM', '摩根大通', 'mjdt', '银行', 'US'],
  ['VISA', 'VISA', 'visa', '支付', 'US'],
];

/** 交易所判断：0=深/北，1=沪，100=港股，200=美股 */
function marketOf(code) {
  const c = String(code);
  // 美股：字母开头
  if (/^[A-Z]/i.test(c)) return 200;
  // 港股：5位数字
  if (/^\d{5}$/.test(c)) return 100;
  if (/^(60|68|9)/.test(c)) return 1; // 沪市主板/科创板/B股
  if (/^(00|30|20)/.test(c)) return 0; // 深市主板/创业板/B股
  if (/^(43|83|87|88|92)/.test(c)) return 0; // 北交所（东财 secid 也用 0.）
  return 1;
}

function marketLabel(code) {
  const c = String(code);
  // 美股
  if (/^[A-Z]/i.test(c)) return '美股';
  // 港股
  if (/^\d{5}$/.test(c)) return '港股';
  if (/^60/.test(c)) return '沪市主板';
  if (/^68/.test(c)) return '科创板';
  if (/^00/.test(c)) return '深市主板';
  if (/^30/.test(c)) return '创业板';
  if (/^(43|83|87|88|92)/.test(c)) return '北交所';
  return 'A股';
}

/** 内部统一 symbol：600519.SH / 000001.SZ / 00700.HK / AAPL.US */
function toSymbol(code) {
  const c = String(code);
  const m = marketOf(c);
  if (m === 200) return `${c}.US`;   // 美股
  if (m === 100) return `${c}.HK`;   // 港股
  if (m === 1 || /^(60|68|9)/.test(c)) return `${c}.SH`;
  return `${c}.SZ`;
}

/** 东财 secid：1.600519 / 0.000001 / 116.00700(港股) / 105.AAPL(美股) */
function toSecid(symbolOrCode) {
  const code = String(symbolOrCode).split('.')[0];
  const m = marketOf(code);
  if (m === 200) return `105.${code}`;  // 美股
  if (m === 100) return `116.${code}`;  // 港股
  return `${m}.${code}`;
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
  // A 股标准格式
  let m = s.match(/^(\d{6})\.(SH|SZ|BJ)$/);
  if (m) return `${m[1]}.${m[2]}`;
  m = s.match(/^(SH|SZ|BJ)(\d{6})$/);
  if (m) return `${m[2]}.${m[1]}`;
  m = s.match(/^(\d{6})$/);
  if (m) return toSymbol(m[1]);
  // 港股：00700.HK / HK00700
  m = s.match(/^(\d{5})\.HK$/);
  if (m) return `${m[1]}.HK`;
  m = s.match(/^HK(\d{5})$/);
  if (m) return `${m[1]}.HK`;
  m = s.match(/^(\d{5})$/);
  if (m && marketOf(m[1]) === 100) return `${m[1]}.HK`;
  // 美股：AAPL.US / USAAPL
  m = s.match(/^([A-Z]{1,5})\.US$/);
  if (m) return `${m[1]}.US`;
  m = s.match(/^US([A-Z]{1,5})$/);
  if (m) return `${m[1]}.US`;
  m = s.match(/^[A-Z]{1,5}$/);
  if (m && marketOf(s) === 200) return `${s}.US`;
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
    const codeLower = String(item.code).toLowerCase();
    if (codeLower === q) score = 100;
    else if (codeLower.startsWith(q)) score = 90;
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
