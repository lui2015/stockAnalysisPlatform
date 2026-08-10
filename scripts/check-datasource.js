'use strict';
/**
 * 数据源连通性诊断（前台运行，结束即退出）
 * 用途：部署前/排障时确认各类数据在当前网络环境下走哪个数据源、是否需要回退演示数据
 *
 * 运行：node scripts/check-datasource.js [股票代码]
 *node scripts/check-datasource.js 600519
 */
require('dotenv').config();

const datasource = require('../src/datasource');
const { normalizeSymbol } = require('../src/datasource/symbols');

const symbol = normalizeSymbol(process.argv[2] || '600519') || '600519.SH';

function mark(r) {
  if (!r.ok) return '✗ 全部数据源失败';
  if (r.mocked) return '△ 演示数据（真实源不可用）';
  return `✓ ${r.provider || r.source}${r.degraded ? '（已切换备用源）' : ''}`;
}

async function main() {
  console.log(`\n=== 数据源诊断 ·${symbol} ·模式 ${datasource.MODE} ===\n`);

  const health = await datasource.healthProbe();
  console.log('数据源探测：');
  Object.entries(health.providers || {}).forEach(([name, r]) => {
    console.log(`  ${r.ok ? '✓' : '✗'} ${name}${r.error ? ' — ' + r.error : ''}`);
  });

  console.log('\n分项取数：');
  const fetched = await datasource.fetchBundle(symbol, { deep: true });
  Object.entries(fetched.bundle).forEach(([key, r]) => {
    const count = Array.isArray(r.data) ? `${r.data.length} 条` : r.data ? '1 条' : '—';
    console.log(`  ${mark(r).padEnd(30)} ${r.label.padEnd(14)} ${count}${r.error ? '  错误: ' + r.error : ''}`);
  });

  console.log('\n汇总：');
  console.log(`  数据完整度 ${fetched.meta.dataCompleteness}`);
  if (fetched.meta.unavailable.length) console.log(`  不可用：${fetched.meta.unavailable.join('、')}`);
  console.log(`  是否含演示数据：${fetched.meta.mocked ? '是（报告将显著标注）' : '否'}`);
  console.log(`耗时 ${fetched.meta.fetchMs} ms`);

  const q = fetched.bundle.quote.data;
  if (q) {
    console.log('\n行情样例：');
    console.log(`  ${q.name}（${q.code}） 现价 ${q.price} 涨跌 ${q.changePct}% PE(TTM) ${q.peTTM} PB ${q.pb}`);
    console.log(`  总市值 ${q.marketCap ? (q.marketCap / 1e8).toFixed(2) + ' 亿' : '—'}  总股本 ${q.totalShares ? (q.totalShares / 1e8).toFixed(2) + ' 亿股' : '—'}`);
  }
  const fin = fetched.bundle.mainFinance.data;
  if (fin && fin.length) {
    console.log(`\n财务样例（最新报告期 ${fin[0].reportDate}）：`);
    console.log(`  营收 ${fin[0].revenue} 净利润 ${fin[0].netProfit} ROE ${fin[0].roeWeighted}% 毛利率 ${fin[0].grossMargin}%`);
  }
  const bars = fetched.bundle.klineDaily.data;
  if (bars && bars.length) {
    console.log(`\nK 线样例：${bars.length} 根，${bars[0].date} ~ ${bars[bars.length - 1].date}，最后收盘 ${bars[bars.length - 1].close}`);
  }
  console.log('');
}

main().catch((e) => {
  console.error('诊断失败：', e.message);
  process.exit(1);
});
