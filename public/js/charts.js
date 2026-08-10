/* 图表渲染：ECharts 按需异步加载（M-6 首屏体积预算）
   移动端：支持双指缩放与长按查看数值；桌面端：悬停十字光标 */
(function (global) {
  'use strict';

  const CDN = 'https://cdn.jsdelivr.net/npm/echarts@5.5.0/dist/echarts.min.js';
  let loading = null;

  function isMobile() { return !window.matchMedia('(min-width: 1024px)').matches; }

  function ensureEcharts() {
    if (global.echarts) return Promise.resolve(global.echarts);
    if (loading) return loading;
    loading = new Promise(function (resolve) {
      const s = document.createElement('script');
      s.src = CDN;
      s.async = true;
      s.onload = function () { resolve(global.echarts || null); };
      s.onerror = function () { resolve(null); }; // 加载失败则图表降级为不渲染
      document.head.appendChild(s);
    });
    return loading;
  }

  const instances = [];
  function make(dom, option) {
    const chart = global.echarts.init(dom, null, { renderer: 'canvas' });
    chart.setOption(option);
    instances.push(chart);
    return chart;
  }

  let resizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      instances.forEach(function (c) { try { c.resize(); } catch (e) {} });
    }, 160);
  });

  const AXIS_STYLE = {
    axisLine: { lineStyle: { color: '#d4d8dd' } },
    axisLabel: { color: '#8b939e', fontSize: 10 },
    splitLine: { lineStyle: { color: 'rgba(140,150,165,0.16)' } },
  };

  const UP = '#e0342b';
  const DOWN = '#12a06a';
  const BRAND = '#1f5eff';

  /* ------------------------- K 线 ------------------------- */
  async function renderKline(dom, bars, ma) {
    const ec = await ensureEcharts();
    if (!ec || !bars || !bars.length) { dom.parentNode && dom.parentNode.removeChild(dom); return null; }

    // 移动端默认展示区间缩短为 60 日（4.3 节要求）
    const showCount = isMobile() ? 60 : 120;
    const startPct = Math.max(0, 100 - (showCount / bars.length) * 100);

    const dates = bars.map(function (b) { return b.date; });
    const candle = bars.map(function (b) { return [b.open, b.close, b.low, b.high]; });
    const volumes = bars.map(function (b, i) {
      return { value: b.volume, itemStyle: { color: b.close >= b.open ? 'rgba(224,52,43,.55)' : 'rgba(18,160,106,.55)' } };
    });

    function maSeries(n) {
      const out = [];
      const closes = bars.map(function (b) { return b.close; });
      for (let i = 0; i < closes.length; i += 1) {
        if (i + 1 < n) { out.push('-'); continue; }
        let s = 0;
        for (let j = i + 1 - n; j <= i; j += 1) s += closes[j];
        out.push(+(s / n).toFixed(2));
      }
      return out;
    }

    return make(dom, {
      animation: false,
      grid: [
        { left: 46, right: 12, top: 16, height: '58%' },
        { left: 46, right: 12, top: '74%', height: '16%' },
      ],
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross' },
        confine: true,
        textStyle: { fontSize: 12 },
      },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      xAxis: [
        Object.assign({ type: 'category', data: dates, boundaryGap: false, axisTick: { show: false } }, AXIS_STYLE),
        Object.assign({ type: 'category', gridIndex: 1, data: dates, axisLabel: { show: false }, axisTick: { show: false } }, AXIS_STYLE),
      ],
      yAxis: [
        Object.assign({ scale: true, position: 'left' }, AXIS_STYLE),
        Object.assign({ gridIndex: 1, splitNumber: 2, axisLabel: { show: false } }, AXIS_STYLE),
      ],
      dataZoom: [
        { type: 'inside', xAxisIndex: [0, 1], start: startPct, end: 100 },
        { type: 'slider', xAxisIndex: [0, 1], start: startPct, end: 100, height: 16, bottom: 2, showDetail: false },
      ],
      series: [
        {
          name: 'K 线',
          type: 'candlestick',
          data: candle,
          itemStyle: { color: UP, color0: DOWN, borderColor: UP, borderColor0: DOWN },
        },
        { name: 'MA5', type: 'line', data: maSeries(5), smooth: true, symbol: 'none', lineStyle: { width: 1, color: '#e8912a' } },
        { name: 'MA20', type: 'line', data: maSeries(20), smooth: true, symbol: 'none', lineStyle: { width: 1, color: BRAND } },
        { name: 'MA60', type: 'line', data: maSeries(60), smooth: true, symbol: 'none', lineStyle: { width: 1, color: '#8b5cf6' } },
        { name: '成交量', type: 'bar', xAxisIndex: 1, yAxisIndex: 1, data: volumes },
      ],
    });
  }

  /* --------------------- 估值历史分位带 --------------------- */
  async function renderValuationBand(dom, series, label, current, percentile) {
    const ec = await ensureEcharts();
    if (!ec || !series || series.length < 10) { dom.parentNode && dom.parentNode.removeChild(dom); return null; }
    const dates = series.map(function (x) { return x.date; });
    const values = series.map(function (x) { return x.value; });
    const sorted = values.slice().sort(function (a, b) { return a - b; });
    const q = function (p) { return sorted[Math.floor((sorted.length - 1) * p)]; };

    return make(dom, {
      animation: false,
      grid: { left: 46, right: 14, top: 26, bottom: 28 },
      tooltip: { trigger: 'axis', confine: true },
      title: {
        text: label + ' 历史走势（当前 ' + (current !== null && current !== undefined ? current : '—') +
              '，分位 ' + (percentile !== null && percentile !== undefined ? percentile + '%' : '—') + '）',
        textStyle: { fontSize: 11, color: '#8b939e', fontWeight: 'normal' },
        left: 0, top: 0,
      },
      xAxis: Object.assign({ type: 'category', data: dates, boundaryGap: false }, AXIS_STYLE),
      yAxis: Object.assign({ scale: true }, AXIS_STYLE),
      series: [
        {
          name: label,
          type: 'line',
          data: values,
          smooth: true,
          symbol: 'none',
          lineStyle: { width: 1.6, color: BRAND },
          areaStyle: { color: 'rgba(31,94,255,0.10)' },
          markLine: {
            symbol: 'none',
            silent: true,
            label: { fontSize: 10, formatter: '{b}' },
            data: [
              { yAxis: q(0.2), name: '20% 分位', lineStyle: { color: DOWN, type: 'dashed' } },
              { yAxis: q(0.5), name: '中位', lineStyle: { color: '#8b939e', type: 'dashed' } },
              { yAxis: q(0.8), name: '80% 分位', lineStyle: { color: UP, type: 'dashed' } },
            ],
          },
        },
      ],
    });
  }

  /* ------------------------ 资金流向 ------------------------ */
  async function renderFundFlow(dom, daily) {
    const ec = await ensureEcharts();
    if (!ec || !daily || !daily.length) { dom.parentNode && dom.parentNode.removeChild(dom); return null; }
    return make(dom, {
      animation: false,
      grid: { left: 52, right: 14, top: 26, bottom: 28 },
      tooltip: {
        trigger: 'axis',
        confine: true,
        valueFormatter: function (v) { return (v / 1e8).toFixed(2) + ' 亿元'; },
      },
      title: { text: '主力资金每日净流入（亿元）', textStyle: { fontSize: 11, color: '#8b939e', fontWeight: 'normal' }, left: 0, top: 0 },
      xAxis: Object.assign({ type: 'category', data: daily.map(function (d) { return d.date.slice(5); }) }, AXIS_STYLE),
      yAxis: Object.assign({ axisLabel: { color: '#8b939e', fontSize: 10, formatter: function (v) { return (v / 1e8).toFixed(1); } } }, AXIS_STYLE),
      series: [
        {
          type: 'bar',
          data: daily.map(function (d) {
            return { value: d.mainNet, itemStyle: { color: d.mainNet >= 0 ? UP : DOWN } };
          }),
        },
      ],
    });
  }

  /* --------------------- 营收与利润趋势 --------------------- */
  async function renderAnnualTrend(dom, trend) {
    const ec = await ensureEcharts();
    if (!ec || !trend || trend.length < 2) { dom.parentNode && dom.parentNode.removeChild(dom); return null; }
    const data = trend.slice().reverse();
    return make(dom, {
      animation: false,
      grid: { left: 52, right: 46, top: 34, bottom: 28 },
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, textStyle: { fontSize: 11, color: '#8b939e' }, itemHeight: 8, itemWidth: 12 },
      xAxis: Object.assign({ type: 'category', data: data.map(function (d) { return d.year; }) }, AXIS_STYLE),
      yAxis: [
        Object.assign({ name: '亿元', nameTextStyle: { fontSize: 10, color: '#8b939e' }, axisLabel: { color: '#8b939e', fontSize: 10, formatter: function (v) { return (v / 1e8).toFixed(0); } } }, AXIS_STYLE),
        Object.assign({ name: '%', nameTextStyle: { fontSize: 10, color: '#8b939e' }, position: 'right', axisLabel: { color: '#8b939e', fontSize: 10 } }, AXIS_STYLE),
      ],
      series: [
        { name: '营业收入', type: 'bar', data: data.map(function (d) { return d.revenue; }), itemStyle: { color: 'rgba(31,94,255,.75)' }, barMaxWidth: 26 },
        { name: '净利润', type: 'bar', data: data.map(function (d) { return d.netProfit; }), itemStyle: { color: 'rgba(122,162,255,.85)' }, barMaxWidth: 26 },
        { name: '毛利率', type: 'line', yAxisIndex: 1, data: data.map(function (d) { return d.grossMargin; }), smooth: true, symbolSize: 5, lineStyle: { color: '#e8912a', width: 2 }, itemStyle: { color: '#e8912a' } },
      ],
    });
  }

  /* ------------------------ ROE 走势 ------------------------ */
  async function renderRoe(dom, roeSeries) {
    const ec = await ensureEcharts();
    if (!ec || !roeSeries || roeSeries.length < 2) { dom.parentNode && dom.parentNode.removeChild(dom); return null; }
    const data = roeSeries.slice().reverse();
    return make(dom, {
      animation: false,
      grid: { left: 40, right: 14, top: 30, bottom: 26 },
      tooltip: { trigger: 'axis', confine: true, valueFormatter: function (v) { return v + '%'; } },
      title: { text: 'ROE 近年走势（%）', textStyle: { fontSize: 11, color: '#8b939e', fontWeight: 'normal' }, left: 0, top: 0 },
      xAxis: Object.assign({ type: 'category', data: data.map(function (d) { return d.year; }) }, AXIS_STYLE),
      yAxis: Object.assign({ scale: true }, AXIS_STYLE),
      series: [
        {
          type: 'line',
          data: data.map(function (d) { return d.roe; }),
          smooth: true,
          symbolSize: 6,
          lineStyle: { color: BRAND, width: 2 },
          itemStyle: { color: BRAND },
          areaStyle: { color: 'rgba(31,94,255,0.10)' },
          label: { show: true, fontSize: 10, color: '#5b6470', formatter: '{c}%' },
        },
      ],
    });
  }

  global.Charts = {
    renderKline: renderKline,
    renderValuationBand: renderValuationBand,
    renderFundFlow: renderFundFlow,
    renderAnnualTrend: renderAnnualTrend,
    renderRoe: renderRoe,
    ensureEcharts: ensureEcharts,
  };
})(window);
