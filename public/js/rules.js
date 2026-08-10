/* 评分口径说明页 */
(function () {
  'use strict';
  const { el, $, clear, api } = U;

  const MODULE_LABELS = {
    businessModel: '生意模式（毛利率水平、应收占比）',
    profitability: '赚钱能力（ROE、ROA、杜邦拆解）',
    growth: '成长性（营收与扣非利润复合增速）',
    earningsQuality: '盈利质量（现金流/净利润、扣非占比、周转天数）',
    moat: '竞争力与护城河（毛利率稳定性、同业分位）',
    solvency: '财务稳健（负债率、流动比率）',
    valuationAbsolute: '估值贵贱·对比自身历史（PE/PB 历史分位）',
    valuationRelative: '估值贵贱·对比同业（相对中位数溢价）',
    technical: '技术面位置（趋势阶段、年内位置、RSI）',
    fundFlow: '资金态度（主力净流入规模与连续性）',
    sentiment: '市场情绪与消息面（公告归类与倾向）',
    crowding: '交易拥挤度（换手率、量比）',
  };

  const THRESHOLD_LABELS = {
    goodwillToEquityWarn: '商誉/净资产 警戒线(%)',
    goodwillToEquityRed: '商誉/净资产 硬红线(%)',
    receivableToRevenueWarn: '应收账款/营收 警戒线(%)',
    receivableGrowthGapWarn: '应收增速超营收增速 警戒(百分点)',
    inventoryDaysWarn: '存货周转天数 警戒线(天)',
    shortDebtToCashRed: '短期有息负债/货币资金 硬红线(倍)',
    shortDebtToCashWarn: '短期有息负债/货币资金 警戒线(倍)',
    debtRatioWarn: '资产负债率 警戒线(%)（金融/地产豁免）',
    cashToProfitWarn: '经营现金流/净利润 警戒线',
    deductedRatioWarn: '扣非净利润占比 警戒线(%)',
    minorityEquityWarn: '少数股东权益占比 警戒线(%)',
    roeDeclineYears: 'ROE 连续下滑判定年数',
    marketPositionHighWarn: '大盘年内位置 警戒线(%)',
    volatilityWarn: '个股年化波动率 警戒线(%)',
    negativeAnnouncementWarn: '近 30 天负面公告 警戒条数',
    pledgeRatioRed: '股权质押比例 硬红线(%)',
    floatCapWarnYi: '流通市值 下限(亿元)',
    avgAmountWarnWan: '日均成交额 下限(万元)',
    valuationPercentileWarn: '估值历史分位 警戒线(%)',
    rise20DaysWarn: '20 日涨幅 警戒线(%)',
    turnoverRateWarn: '换手率 警戒线(%)',
    marketBelowMA250: '大盘跌破年线视为风险',
  };

  function weightTable(tableEl, weights) {
    clear(tableEl);
    const thead = el('thead', null, el('tr', null, [
      el('th', { text: '子模块' }),
      el('th', { text: '权重' }),
    ]));
    const tbody = el('tbody');
    Object.entries(weights).forEach(function (pair) {
      tbody.appendChild(el('tr', null, [
        el('td', { text: MODULE_LABELS[pair[0]] || pair[0] }),
        el('td', { text: Math.round(pair[1] * 100) + '%' }),
      ]));
    });
    tableEl.appendChild(thead);
    tableEl.appendChild(tbody);
  }

  async function load() {
    $('#disclaimer-text').textContent = U.DISCLAIMER_TEXT;
    try {
      const res = await api('rules');
      const d = res.data;

      $('#statement').textContent = d.statement;

      const qi = $('#quadrant-info');
      clear(qi);
      qi.appendChild(el('p', { class: 'modal__text', text: d.quadrant.description + '，阈值为 ' + d.quadrant.threshold + ' 分。' }));
      const ul = el('ul', { style: { fontSize: '13px', color: 'var(--c-text-2)' } });
      d.quadrant.labels.forEach(function (x) {
        ul.appendChild(el('li', { text: x.label }));
      });
      qi.appendChild(ul);
      qi.appendChild(el('p', { class: 'modal__text', text: '象限文案均为描述性表达，不含任何操作建议。' }));

      weightTable($('#biz-weights'), d.businessWeights);
      weightTable($('#price-weights'), d.priceWeights);

      const rl = $('#redlines');
      clear(rl);
      d.hardRedLines.forEach(function (x) { rl.appendChild(el('li', { text: x })); });

      // 规则按分类分组
      const byCat = {};
      d.riskRules.forEach(function (r) {
        (byCat[r.categoryLabel] = byCat[r.categoryLabel] || []).push(r);
      });
      const box = $('#rules-list');
      clear(box);
      Object.entries(byCat).forEach(function (pair) {
        box.appendChild(el('div', { class: 'section-title', text: pair[0] + '（' + pair[1].length + ' 条）' }));
        const chips = el('div', { class: 'chips' });
        pair[1].forEach(function (r) { chips.appendChild(el('span', { class: 'chip', text: r.title })); });
        box.appendChild(chips);
      });

      const th = $('#thresholds');
      clear(th);
      th.appendChild(el('thead', null, el('tr', null, [el('th', { text: '阈值项' }), el('th', { text: '当前值' })])));
      const tbody = el('tbody');
      Object.entries(d.riskThresholds).forEach(function (pair) {
        tbody.appendChild(el('tr', null, [
          el('td', { text: THRESHOLD_LABELS[pair[0]] || pair[0] }),
          el('td', { text: String(pair[1]) }),
        ]));
      });
      th.appendChild(tbody);
    } catch (e) {
      $('#statement').textContent = '规则说明加载失败：' + e.message;
    }
  }

  load();
})();
