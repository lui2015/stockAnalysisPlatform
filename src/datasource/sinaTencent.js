'use strict';
/**
 * 腾讯 / 新浪 公开行情适配器（多源互备中的第二个数据源）
 *
 * 分工：
 *   行情快照、同业、热门 → 腾讯 qt.gtimg.cn（含 PE/PB/市值/换手/量比，GBK 编码）
 *   历史 K 线、指数 K 线 → 新浪 money.finance.sina.com.cn
 *   资金流向/ 公告 / 财务 → 本源不提供，由东财适配器负责
 *
 * 与东财适配器保持完全相同的返回信封，便于上层无感切换。
 */
const { safeGetTextEncoded, safeGetJson } = require('../utils/http');
const cache = require('../utils/cache');
const { codeOf, marketOf, marketLabel, DICT, findByCode, toSymbol } = require('./symbols');
const { toNum, round } = require('../utils/num');

const SOURCE = '腾讯/新浪行情';

function ok(data) {
  return { ok: true, data, source: SOURCE, asOf: new Date().toISOString() };
}
function fail(error) {
  return { ok: false, data: null, source: SOURCE, error: String(error?.message || error) };
}

/** 腾讯代码：sh600519 / sz000001 / hk00700 / usAAPL */
function tencentCode(symbolOrCode) {
  const code = codeOf(symbolOrCode);
  const m = marketOf(code);
  if (m === 200) return `us${code}`;   // 美股
  if (m === 100) return `hk${code}`;   // 港股
  return `${m === 1 ? 'sh' : 'sz'}${code}`;
}

/** 新浪代码同腾讯 */
const sinaCode = tencentCode;

const TENCENT_HEADERS = { Referer: 'https://gu.qq.com/' };
const SINA_HEADERS = { Referer: 'https://finance.sina.com.cn/' };

/** 解析腾讯单条行情 */
function parseTencentRow(raw) {
  const f = raw.split('~');
  if (f.length < 50 || !f[2]) return null;
  const price = toNum(f[3]);
  const marketCapYi = toNum(f[45]);
  const floatCapYi = toNum(f[44]);
  const totalShares = price && marketCapYi ? Math.round((marketCapYi * 1e8) / price) : null;
  return {
    code: f[2],
    name: f[1],
    price,
    preClose: toNum(f[4]),
    open: toNum(f[5]),
    high: toNum(f[33]),
    low: toNum(f[34]),
    volume: toNum(f[36]), // 手
    amount: toNum(f[37]) !== null ? toNum(f[37]) * 1e4 : null, // 万元 -> 元
    change: toNum(f[31]),
    changePct: toNum(f[32]),
    turnoverRate: toNum(f[38]),
    peTTM: toNum(f[39]),
    peStatic: toNum(f[52]),
    peDynamic: toNum(f[39]),
    amplitude: toNum(f[43]),
    floatCap: floatCapYi !== null ? Math.round(floatCapYi * 1e8) : null,
    marketCap: marketCapYi !== null ? Math.round(marketCapYi * 1e8) : null,
    pb: toNum(f[46]),
    volumeRatio: toNum(f[49]),
    totalShares,
    floatShares: price && floatCapYi ? Math.round((floatCapYi * 1e8) / price) : null,
    time: f[30] || null,
    isST: /ST/i.test(f[1] || ''),
    suspended: !price,
  };
}

/** 批量拉取腾讯行情 */
async function tencentQuotes(codes) {
  if (!codes.length) return [];
  const url = `https://qt.gtimg.cn/q=${codes.join(',')}`;
  const text = await cache.wrap(`tq:${codes.join(',')}`, cache.TTL.QUOTE, () =>
    safeGetTextEncoded(url, 'gbk', { headers: TENCENT_HEADERS })
  );
  const rows = [];
  text.split(';').forEach((line) => {
    const m = line.match(/="([^"]*)"/);
    if (!m) return;
    const parsed = parseTencentRow(m[1]);
    if (parsed) rows.push(parsed);
  });
  return rows;
}

/* ========================== 行情快照 ========================== */
async function quote(symbol) {
  try {
    const rows = await tencentQuotes([tencentCode(symbol)]);
    if (!rows.length) throw new Error('行情数据为空');
    const q = rows[0];
    const dict = findByCode(q.code);
    const data = {
      ...q,
      industry: dict?.industry || null,
      // 本源不提供财务快照字段，交由财务接口补齐
      roe: null,
      revenue: null,
      revenueYoY: null,
      netProfit: null,
      netProfitYoY: null,
      grossMargin: null,
      debtRatio: null,
      ps: null,
    };
    return ok(data);
  } catch (e) {
    return fail(e);
  }
}

/* ============================ K 线 ============================ */
/** klt: 101=日(scale 240) 102=周(1200) 103=月(7200) */
async function kline(symbol, { klt = 101, limit = 250 } = {}) {
  try {
    const scale = klt === 103 ? 7200 : klt === 102 ? 1200 : 240;
    const url =
      'https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData' +
      `?symbol=${sinaCode(symbol)}&scale=${scale}&ma=no&datalen=${Math.min(1000, limit)}`;
    const json = await cache.wrap(`sk:${sinaCode(symbol)}:${scale}:${limit}`, cache.TTL.KLINE, () =>
      safeGetJson(url, { headers: SINA_HEADERS })
    );
    if (!Array.isArray(json) || !json.length) throw new Error('K 线为空');
    const bars = json
      .map((b) => {
        const open = toNum(b.open);
        const close = toNum(b.close);
        const volume = toNum(b.volume); // 股
        return {
          date: String(b.day || '').slice(0, 10),
          open,
          close,
          high: toNum(b.high),
          low: toNum(b.low),
          volume: volume !== null ? Math.round(volume / 100) : null, // 股 -> 手，与东财口径一致
          // 新浪不返回成交额，用收盘价× 成交量估算，仅用于流动性量级判断
          amount: close !== null && volume !== null ? Math.round(close * volume) : null,
          changePct: open ? round(((close - open) / open) * 100, 2) : null,
          change: open !== null && close !== null ? round(close - open, 2) : null,
          amplitude: null,
          turnoverRate: null,
        };
      })
      .filter((b) => b.date && b.close !== null);
    if (!bars.length) throw new Error('K 线解析为空');
    return ok(bars);
  } catch (e) {
    return fail(e);
  }
}

/* ========================= 大盘与指数 ========================= */
const MARKET_INDEXES = {
  A股: [
    { tencent: 'sh000001', name: '上证指数' },
    { tencent: 'sz399001', name: '深证成指' },
    { tencent: 'sz399006', name: '创业板指' },
    { tencent: 'sh000300', name: '沪深300' },
    { tencent: 'sh000688', name: '科创50' },
    { tencent: 'sh000016', name: '上证50' },
  ],
  港股: [
    { tencent: 'hkHSI', name: '恒生指数' },
    { tencent: 'hkHSTECH', name: '恒生科技' },
    { tencent: 'hkHSCEI', name: '国企指数' },
  ],
  美股: [
    { tencent: 'usDJI', name: '道琼斯' },
    { tencent: 'usIXIC', name: '纳斯达克' },
    { tencent: 'usINX', name: '标普500' },
  ],
};

/** 将分类对象展平为 [{tencent,name,category}] 列表 */
function flattenIndexes() {
  const list = [];
  for (const [cat, items] of Object.entries(MARKET_INDEXES)) {
    for (const item of items) list.push({ ...item, category: cat });
  }
  return list;
}

async function marketOverview() {
  try {
    const flat = flattenIndexes();
    const url = `https://qt.gtimg.cn/q=${flat.map((i) => i.tencent).join(',')}`;
    const text = await cache.wrap('sidx', cache.TTL.INDEX, () =>
      safeGetTextEncoded(url, 'gbk', { headers: TENCENT_HEADERS })
    );
    // 按类别聚合
    const groups = {};
    for (const cat of Object.keys(MARKET_INDEXES)) groups[cat] = [];
    let idx = 0;
    text.split(';').forEach((line) => {
      const m = line.match(/="([^"]*)"/);
      if (!m) return;
      const f = m[1].split('~');
      if (f.length < 40) return;
      const meta = flat[idx];
      if (!meta) return;
      const cat = meta.category || 'A股';
      groups[cat].push({
        name: f[1] || meta.name,
        point: toNum(f[3]),
        changePct: toNum(f[32]),
        amount: toNum(f[37]) !== null ? toNum(f[37]) * 1e4 : null,
        code: f[2],
      });
      idx++;
    });

    const hist = await kline('000001.SH', { klt: 101, limit: 250 });
    if (Object.values(groups).every(g => g.length === 0) && !hist.ok) throw new Error('指数数据为空');
    return ok({ groups, shIndexBars: hist.ok ? hist.data : null });
  } catch (e) {
    return fail(e);
  }
}

/* ========================== 同业列表 ========================== */
async function peers(symbol, limit = 5) {
  try {
    const dict = findByCode(symbol);
    if (!dict?.industry) throw new Error('无法确定所属行业（本地字典未覆盖）');
    const sameIndustry = DICT.filter((d) => d.industry === dict.industry && d.code !== dict.code).slice(0, limit);
    if (!sameIndustry.length) throw new Error('未找到同行业标的');
    const rows = await tencentQuotes(sameIndustry.map((d) => tencentCode(d.code)));
    const data = rows.map((r) => ({
      code: r.code,
      name: r.name,
      price: r.price,
      changePct: r.changePct,
      pe: r.peTTM,
      pb: r.pb,
      marketCap: r.marketCap,
      // 本源无ROE 与增速，留空由上层标注缺失
      roe: null,
      revenueYoY: null,
      netProfitYoY: null,
    }));
    if (!data.length) throw new Error('同业行情为空');
    return ok(data);
  } catch (e) {
    return fail(e);
  }
}

/* ======================= 热门股票（首页） ======================= */
async function hotStocks(limit = 12) {
  try {
    // 本源无涨幅榜接口，改用本地股票池按当日涨幅排序（口径已在前端标注）
    const pool = DICT.slice(0, 30);
    const rows = await tencentQuotes(pool.map((d) => tencentCode(d.code)));
    const data = rows
      .filter((r) => r.price !== null)
      .sort((a, b) => Math.abs(b.changePct || 0) - Math.abs(a.changePct || 0))
      .slice(0, limit)
      .map((r) => ({ code: r.code, name: r.name, price: r.price, changePct: r.changePct }));
    if (!data.length) throw new Error('热门列表为空');
    return ok(data);
  } catch (e) {
    return fail(e);
  }
}

/* ============================ 搜索 ============================ */
async function search(query, limit = 8) {
  try {
    // 本源无联想接口：先用本地字典匹配，再用腾讯补齐实时价格
    const { searchLocal } = require('./symbols');
    const hits = searchLocal(query, limit);
    // 纯 6 位数字代码即使不在字典中也直接尝试取行情
    if (!hits.length && /^\d{6}$/.test(query.trim())) {
      const rows = await tencentQuotes([tencentCode(query.trim())]);
      if (rows.length) {
        return ok([
          {
            code: rows[0].code,
            symbol: toSymbol(rows[0].code),
            name: rows[0].name,
            market: marketLabel(rows[0].code),
            price: rows[0].price,
            changePct: rows[0].changePct,
            isST: rows[0].isST,
          },
        ]);
      }
    }
    if (!hits.length) throw new Error('本地字典无匹配');
    const rows = await tencentQuotes(hits.map((h) => tencentCode(h.code)));
    const priceMap = new Map(rows.map((r) => [r.code, r]));
    return ok(
      hits.map((h) => {
        const q = priceMap.get(h.code);
        return {
          code: h.code,
          symbol: h.symbol,
          name: q?.name || h.name,
          market: h.market,
          price: q?.price ?? null,
          changePct: q?.changePct ?? null,
          isST: Boolean(q?.isST),
        };
      })
    );
  } catch (e) {
    return fail(e);
  }
}

/** 本源不提供的能力，显式返回失败，由多源编排继续尝试下一个数据源 */
async function unsupported(name) {
  return fail(`${SOURCE} 不提供${name}数据`);
}

async function healthProbe() {
  const r = await quote('600519.SH');
  return { ok: r.ok, error: r.error || null };
}

module.exports = {
  search,
  quote,
  kline,
  marketOverview,
  peers,
  hotStocks,
  mainFinance: () => unsupported('财务'),
  balanceSheet: () => unsupported('资产负债表'),
  fundFlow: () => unsupported('资金流向'),
  announcements: () => unsupported('公告'),
  healthProbe,
};
