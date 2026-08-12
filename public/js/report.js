/* 报告页：SSE 流式接收四板块 → 渲染 → 图表
   两种入口：?id=报告ID（查看快照）  |  ?symbol=代码&depth=quick|deep（发起新分析） */
(function () {
  'use strict';
  const { el, $, clear, api, toast, num, pct, money, isNum, dirClass, fmtTime } = U;

  const params = new URLSearchParams(location.search);
  const reportIdParam = params.get('id');
  const symbolParam = params.get('symbol');
  const depthParam = params.get('depth') === 'deep' ? 'deep' : 'quick';

  const RISK_TEXT = { red: '高风险', yellow: '中等风险', green: '低风险' };
  const RISK_SYMBOL = { red: '红', yellow: '黄', green: '绿' };
  const SEV_TEXT = { high: '高', medium: '中', low: '低' };
  const ANCHOR_TEXT = { good_business: '好生意', good_price: '好价格', risk_scan: '风险' };

  let currentReport = null;
  let overviewTextForCopy = '';

  $('#disclaimer-text').textContent = U.DISCLAIMER_TEXT;

  /* ================= 通用小组件 ================= */

  function evidenceBlock(evidence, missing) {
    if ((!evidence || !evidence.length) && (!missing || !missing.length)) return null;
    const dl = el('dl', { class: 'evi__grid' });
    (evidence || []).forEach(function (e) {
      dl.appendChild(el('dt', { text: e.label }));
      dl.appendChild(el('dd', { text: String(e.value) + (e.period ? '（' + e.period + '）' : '') }));
    });
    (missing || []).forEach(function (label) {
      dl.appendChild(el('dt', { text: label }));
      dl.appendChild(el('dd', { text: '数据缺失' }));
    });
    const d = el('details', { class: 'evi' }, [
      el('summary', { text: '查看依据（' + ((evidence || []).length) + ' 项数据）' }),
      dl,
    ]);
    return d;
  }

  function moduleCard(m) {
    const unavailable = m.status === 'unavailable';
    const card = el('div', { class: 'mod' + (unavailable ? ' mod--unavailable' : '') });
    const head = el('div', { class: 'mod__head' }, [
      el('span', { class: 'mod__title', text: m.title }),
      isNum(m.score)
        ? el('span', { class: 'mod__score', text: m.score + ' 分' })
        : el('span', { class: 'mod__na', text: '数据不可用' }),
    ]);
    card.appendChild(head);

    if (isNum(m.score)) {
      card.appendChild(el('div', { class: 'mod__bar' }, [el('i', { style: { width: Math.max(2, m.score) + '%' } })]));
    }
    if (m.status === 'degraded') {
      card.appendChild(el('div', { style: { marginBottom: '6px' } }, [el('span', { class: 'tag tag--rules', text: '部分数据缺失' })]));
    }
    if (m.summary) card.appendChild(el('p', { class: 'mod__summary', text: m.summary }));
    if (m.points && m.points.length) {
      const ul = el('ul');
      m.points.forEach(function (p) { ul.appendChild(el('li', { text: p })); });
      card.appendChild(ul);
    }
    if (m.note) card.appendChild(el('div', { style: { fontSize: '11px', color: 'var(--c-text-3)' }, text: m.note }));
    const evi = evidenceBlock(m.evidence, m.missing);
    if (evi) card.appendChild(evi);
    /* 财务分析模块：追加「查看更多」按钮 */
    if ((m.key === 'financial' || /财务/.test(m.title)) && !unavailable && isNum(m.score)) {
      card.appendChild(financialDetailBtn());
    }
    return card;
  }

  /** 财务分析「查看更多」按钮 */
  var BTN_FIN_HTML = '<span>查看更多</span> <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14M12 5l7 7-7 7"/></svg>';
  function financialDetailBtn() {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-financial-detail';
    btn.title = '生成财务分析与风险排雷报告（七模型 + 13 类财务红旗）';
    btn.innerHTML = BTN_FIN_HTML;
    btn.addEventListener('click', function () { openFinancialReport(btn); });
    return btn;
  }

  var _financialPending = false;
  /** 生成财务深度报告：按钮内转圈，完成后新标签页打开（与总览「查看更多」一致） */
  function openFinancialReport(btn) {
    if (_financialPending) return;
    var sym = getSymbol();
    if (!sym) return toast('缺少标的信息，请稍后重试');
    if (!/^\d{6}(\.(SH|SZ))?$/i.test(sym)) return toast('财务深度报告目前仅支持 A 股');

    _financialPending = true;
    if (btn) {
      btn.disabled = true;
      btn.classList.add('loading');
      btn.innerHTML = '<span class="btn-spinner"></span><span>生成中…</span>';
    }

    api('financial-report', { method: 'POST', body: { symbol: sym, name: getName() } })
      .then(function (d) {
        if (!d.ok || !d.url) throw new Error(d.error || '生成失败');
        // 兼容子路径部署：基于当前页面目录拼接
        var basePath = location.pathname.replace(/\/[^/]*$/, '/');
        window.open(basePath + 'api/' + d.url, '_blank');
      })
      .catch(function (e) {
        toast(e.message || '财务报告生成失败，请稍后重试');
      })
      .then(function () {
        _financialPending = false;
        if (btn) {
          btn.disabled = false;
          btn.classList.remove('loading');
          btn.innerHTML = BTN_FIN_HTML;
        }
      });
  }

  function prosConsBlock(strengths, weaknesses) {
    if ((!strengths || !strengths.length) && (!weaknesses || !weaknesses.length)) return null;
    const box = el('div', { class: 'prosCons' });
    function part(cls, title, arr) {
      const ul = el('ul');
      (arr || []).forEach(function (x) { ul.appendChild(el('li', { text: x })); });
      return el('div', { class: 'pc ' + cls }, [el('div', { class: 'pc__t', text: title }), ul]);
    }
    box.appendChild(part('pc--pro', '优点', strengths));
    box.appendChild(part('pc--con', '瑕疵 / 不利点', weaknesses));
    return box;
  }

  function badgeRow(section) {
    const row = el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '8px' } });
    if (section.generatedBy === 'rules') {
      row.appendChild(el('span', { class: 'tag tag--rules', text: '本板块由指标规则生成' }));
    }
    if (section.dataCompleteness) {
      row.appendChild(el('span', { class: 'tag', text: '数据完整度 ' + section.dataCompleteness }));
    }
    if (section.degradedReason) {
      row.appendChild(el('span', { class: 'tag tag--rules', text: section.degradedReason }));
    }
    return row.children.length ? row : null;
  }

  function chartBox(id, tall) {
    return el('div', { class: 'chart' + (tall ? ' chart--tall' : ''), attrs: { id: id } });
  }

  /* ================= ① 总览渲染 ================= */

  function gauge(label, value, tag, level) {
    return el('div', { class: 'gauge' + (level ? ' gauge--' + level : '') }, [
      el('div', { class: 'gauge__label', text: label }),
      el('div', { class: 'gauge__value', text: value }),
      el('div', { class: 'gauge__tag', text: tag }),
    ]);
  }

  function quadrantChart(overview) {
    const b = overview.scores && overview.scores.business;
    const p = overview.scores && overview.scores.price;
    const th = overview.quadrantThreshold || 60;

    const cells = [
      { key: 'good_business_good_price', text: '好生意 · 好价格\n质地与价位皆在合理区间' },
      { key: 'good_business_high_price', text: '好生意 · 贵价格\n公司优秀但预期已反映' },
      { key: 'weak_business_low_price', text: '弱生意 · 便宜价格\n分辨错杀还是陷阱' },
      { key: 'weak_business_high_price', text: '弱生意 · 贵价格\n两端均缺乏支撑' },
    ];
    // 网格顺序：左上(好生意+贵价格) 右上(好生意+好价格) 左下(弱+贵) 右下(弱+便宜)
    const layout = ['good_business_high_price', 'good_business_good_price', 'weak_business_high_price', 'weak_business_low_price'];

    const grid = el('div', { class: 'quadrant' + (overview.riskLevel === 'red' ? ' quadrant--red' : '') });
    layout.forEach(function (key) {
      const cell = cells.find(function (c) { return c.key === key; });
      grid.appendChild(el('div', {
        class: 'quadrant__cell' + (overview.quadrant === key ? ' on' : ''),
        text: cell.text,
      }));
    });

    if (isNum(b) && isNum(p)) {
      // 横轴 P（0-100 → 左到右），纵轴 B（0-100 → 下到上）
      grid.appendChild(el('i', {
        class: 'quadrant__dot',
        style: { left: Math.min(96, Math.max(4, p)) + '%', top: Math.min(96, Math.max(4, 100 - b)) + '%' },
        attrs: { title: '好生意 ' + b + ' / 好价格 ' + p },
      }));
    }

    return el('div', { class: 'quadrant-wrap' }, [
      grid,
      el('div', { class: 'quadrant__axis', text: '横轴：好价格得分 →纵轴：好生意得分 ↑　阈值 ' + th + ' 分' }),
    ]);
  }

  function renderOverview(overview) {
    const body = $('#overview-body');
    clear(body);
    $('#overview-sub').textContent = overview.quadrantLabel || '';

    const badges = el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '8px' } });
    if (overview.generatedBy === 'rules') badges.appendChild(el('span', { class: 'tag tag--rules', text: '总览由规则生成' }));
    if (overview.degradedSections && overview.degradedSections.length) {
      badges.appendChild(el('span', { class: 'tag tag--rules', text: '以下板块为规则版：' + overview.degradedSections.join('、') }));
    }
    if (badges.children.length) body.appendChild(badges);

    // 风险红线前置（A-5：不可折叠）
    if (overview.hardRedLines && overview.hardRedLines.length) {
      body.appendChild(el('div', { class: 'redline' }, [
        el('div', { text: '⚠ 已触发风险红线：' + overview.hardRedLines.map(function (r) { return r.title; }).join('；') }),
        el('div', { style: { fontWeight: '400', marginTop: '4px', fontSize: '12px' }, text: '请优先阅读第 04 板块「风险排雷」。' }),
      ]));
    }

    body.appendChild(el('p', { class: 'oneliner', text: overview.oneLiner || '' }));

    const grid = el('div', { class: 'overview-grid' });
    const left = el('div');

    const gauges = el('div', { class: 'gauges' }, [
      gauge('公司质地', isNum(overview.scores.business) ? String(overview.scores.business) : '—', overview.tags ? overview.tags.business : '—'),
      gauge('价格与时机', isNum(overview.scores.price) ? String(overview.scores.price) : '—', overview.tags ? overview.tags.price : '—'),
      gauge('风险等级', RISK_SYMBOL[overview.riskLevel] || '—', overview.riskTag || '—', overview.riskLevel),
    ]);
    left.appendChild(gauges);

    if (overview.conflictNote) {
      left.appendChild(el('div', { class: 'conflict' }, [
        el('b', { text: '结论背离提示' }),
        el('span', { text: overview.conflictNote }),
      ]));
    }

    if (overview.keyPoints && overview.keyPoints.length) {
      const ul = el('ul', { class: 'keypoints' });
      overview.keyPoints.forEach(function (kp) {
        const btn = el('button', {
          class: 'keypoint keypoint--' + (kp.tone || 'neutral') + ' tap',
          attrs: { type: 'button' },
        }, [
          el('span', { class: 'keypoint__tone', text: kp.tone === 'positive' ? '＋' : kp.tone === 'negative' ? '－' : '·' }),
          el('span', { text: kp.text }),
          kp.anchor ? el('span', { class: 'keypoint__anchor', text: '→ ' + (ANCHOR_TEXT[kp.anchor] || '') }) : null,
        ]);
        if (kp.anchor) {
          btn.addEventListener('click', function () { scrollToBlock('block-' + kp.anchor); });
        }
        ul.appendChild(el('li', null, btn));
      });
      left.appendChild(ul);
    }

    grid.appendChild(left);
    grid.appendChild(quadrantChart(overview));
    body.appendChild(grid);

    // 供「复制总览」使用
    overviewTextForCopy = buildCopyText(overview);
  }

  function buildCopyText(overview) {
    const lines = [];
    if (currentReport) lines.push(currentReport.name + '（' + currentReport.code + '）分析总览');
    lines.push(overview.oneLiner || '');
    lines.push(
      '公司质地 ' + (isNum(overview.scores.business) ? overview.scores.business : '—') +
      ' / 价格与时机 ' + (isNum(overview.scores.price) ? overview.scores.price : '—') +
      ' / 风险等级 ' + (RISK_TEXT[overview.riskLevel] || '—')
    );
    lines.push('象限定位：' + (overview.quadrantLabel || '—'));
    (overview.keyPoints || []).forEach(function (kp) { lines.push('· ' + kp.text); });
    if (overview.conflictNote) lines.push('背离提示：' + overview.conflictNote);
    lines.push('—— 本内容由 AI 基于公开数据生成，不构成投资建议。');
    return lines.filter(Boolean).join('\n');
  }

  /* ================= ②③ 分析板块渲染 ================= */

  function renderAnalysisSection(section) {
    const isBiz = section.key === 'good_business';
    const body = $(isBiz ? '#biz-body' : '#price-body');
    clear(body);

    $(isBiz ? '#biz-score' : '#price-score').textContent = isNum(section.score) ? String(section.score) : '—';
    $(isBiz ? '#biz-tag' : '#price-tag').textContent = section.tag || '';
    $(isBiz ? '#tab-biz' : '#tab-price').textContent = isNum(section.score) ? String(section.score) : '—';
    const navBadge = $(isBiz ? '#nav-biz' : '#nav-price');
    if (navBadge) navBadge.textContent = isNum(section.score) ? String(section.score) : '—';

    const badges = badgeRow(section);
    if (badges) body.appendChild(badges);

    body.appendChild(U.clampable(section.summary || ''));

    const pc = prosConsBlock(section.strengths, section.weaknesses);
    if (pc) body.appendChild(pc);

    /* 图表区*/
    if (isBiz && section.charts) {
      if (section.charts.annualTrend && section.charts.annualTrend.length > 1) {
        const box = chartBox('chart-annual');
        body.appendChild(box);
        Charts.renderAnnualTrend(box, section.charts.annualTrend);
      }
      if (section.charts.roeSeries && section.charts.roeSeries.length > 1) {
        const box = chartBox('chart-roe');
        body.appendChild(box);
        Charts.renderRoe(box, section.charts.roeSeries);
      }
    }

    if (!isBiz && section.charts) {
      if (section.charts.kline && section.charts.kline.length) {
        const box = chartBox('chart-kline', true);
        body.appendChild(box);
        body.appendChild(el('div', { class: 'chart-hint', text: '移动端可双指缩放、长按查看某日数值；桌面端悬停显示十字光标' }));
        Charts.renderKline(box, section.charts.kline, section.charts.ma);
      }
      const vs = section.charts.valuationSeries;
      const primary = section.valuation && section.valuation.primary === 'PB' ? 'pb' : 'pe';
      if (vs && vs[primary] && vs[primary].length > 10) {
        const box = chartBox('chart-val');
        body.appendChild(box);
        Charts.renderValuationBand(
          box,
          vs[primary],
          primary.toUpperCase(),
          section.valuation[primary] ? section.valuation[primary].current : null,
          section.valuation[primary] ? section.valuation[primary].percentile : null
        );
      }
      if (section.charts.fundFlowDaily && section.charts.fundFlowDaily.length) {
        const box = chartBox('chart-flow');
        body.appendChild(box);
        Charts.renderFundFlow(box, section.charts.fundFlowDaily);
      }
    }

    /* 估值口径说明 */
    if (!isBiz && section.valuation) {
      const notes = (section.valuation.notes || []).concat(section.valuation.crossCheckNotes || []);
      if (notes.length || section.valuation.method) {
        const box = el('div', { class: 'finding__trigger' });
        if (notes.length) {
          box.appendChild(el('b', { text: '估值口径说明：' }));
          notes.forEach(function (n) { box.appendChild(el('div', { text: '· ' + n })); });
        }
        if (section.valuation.method) {
          box.appendChild(el('div', { style: { color: 'var(--c-text-3)', marginTop: '4px' }, text: '分位计算口径：' + section.valuation.method }));
        }
        body.appendChild(box);
      }
    }

    /* 子模块 */
    if (section.modules && section.modules.length) {
      body.appendChild(el('div', { class: 'section-title', text: '细分维度' }));
      const grid = el('div', { class: 'modules' });
      section.modules.forEach(function (m) { grid.appendChild(moduleCard(m)); });
      body.appendChild(grid);
    }

    /* 同业对比表（首列冻结+ 横向滚动） */
    if (isBiz && section.peerCompare && section.peerCompare.peers && section.peerCompare.peers.length) {
      body.appendChild(el('div', { class: 'section-title', text: '同业对比（同行业、市值相近）' }));
      body.appendChild(peerTable(section.peerCompare, true));
    }

    /* 消息面条目 */
    if (!isBiz && section.sentimentItems && section.sentimentItems.length) {
      body.appendChild(el('div', { class: 'section-title', text: '近期公告（影响消息面判断的具体条目）' }));
      const box = el('div', { class: 'news' });
      section.sentimentItems.forEach(function (it) {
        box.appendChild(el('div', { class: 'news__item' }, [
          el('span', { class: 'news__date', text: it.date || '—' }),
          el('span', { class: 'news__type news__type--' + (it.tone || 'neutral'), text: it.type }),
          el('span', { class: 'news__title', text: it.title }),
        ]));
      });
      body.appendChild(box);
    }
  }

  function peerTable(peerCompare, businessOnly) {
    const wrap = el('div', { class: 'table-scroll' });
    const table = el('table', { class: 'data' });
    const heads = businessOnly
      ? ['公司', 'ROE(%)', '营收同比(%)', '净利同比(%)']
      : ['公司', 'PE', 'PB'];
    const thead = el('thead', null, el('tr', null, heads.map(function (h) { return el('th', { text: h }); })));
    const tbody = el('tbody');
    (peerCompare.peers || []).forEach(function (p) {
      const cells = businessOnly
        ? [p.name, num(p.roe), num(p.revenueYoY), num(p.netProfitYoY)]
        : [p.name, num(p.pe), num(p.pb)];
      tbody.appendChild(el('tr', null, cells.map(function (c) { return el('td', { text: c }); })));
    });
    if (businessOnly && isNum(peerCompare.peerRoeMedian)) {
      tbody.appendChild(el('tr', null, [
        el('td', { text: '同业中位数' }),
        el('td', { text: num(peerCompare.peerRoeMedian) }),
        el('td', { text: '—' }),
        el('td', { text: '—' }),
      ]));
    }
    table.appendChild(thead);
    table.appendChild(tbody);
    wrap.appendChild(table);
    return wrap;
  }

  /* ================= ④ 风险板块渲染 ================= */

  function renderRiskSection(section) {
    const body = $('#risk-body');
    clear(body);

    $('#risk-level').textContent = RISK_SYMBOL[section.level] || '—';
    $('#risk-level').style.color =
      section.level === 'red' ? 'var(--c-risk-red)' : section.level === 'yellow' ? 'var(--c-risk-yellow)' : 'var(--c-risk-green)';
    $('#risk-tag').textContent = section.tag || '';
    const tabDot = $('#tab-risk');
    if (tabDot) tabDot.className = 'dot dot--' + (section.level || 'unknown');
    const navDot = $('#nav-risk');
    if (navDot) navDot.className = 'dot dot--' + (section.level || 'unknown');

    const badges = badgeRow(section);
    if (badges) body.appendChild(badges);

    body.appendChild(U.clampable(section.summary || ''));

    // 统计条
    const stat = el('div', { class: 'finding__trigger' }, [
      el('div', null, [
        el('b', { text: '扫描概况：' }),
        el('span', {
          text: '已检查 ' + section.checkedRiskItems + ' / ' + section.totalRules + ' 项规则，命中 ' +
            (section.findings ? section.findings.length : 0) + ' 项（高 ' + section.counts.high +
            ' · 中 ' + section.counts.medium + ' · 低 ' + section.counts.low + '）',
        }),
      ]),
      el('div', { style: { color: 'var(--c-text-3)', marginTop: '4px' }, text: '检查范围：' + (section.categoriesChecked || []).join('、') }),
      section.skipped && section.skipped.length
        ? el('div', { style: { color: 'var(--c-text-3)', marginTop: '2px' }, text: '因数据不可用未检查 ' + section.skipped.length + ' 项' })
        : null,
    ]);
    body.appendChild(stat);

    if (!section.findings || !section.findings.length) {
      body.appendChild(el('div', { class: 'greenbox' }, [
        el('b', { text: '未发现显著异常' }),
        el('div', {
          style: { marginTop: '4px' },
          text: '基于已获取的公开数据，共完成 ' + section.checkedRiskItems + ' 项风险指标检查，未发现命中项。' +
                '需要说明的是：「未发现风险」不等于「安全」，' +
                (section.skipped && section.skipped.length ? '本次有 ' + section.skipped.length + ' 项因数据不可用未能检查。' : '仍存在数据未覆盖的风险类型。'),
        }),
      ]));
    } else {
      // 按严重度分组：高严重度默认展开，中低可折叠（D-7 / 移动端 4.3）
      const high = section.findings.filter(function (f) { return f.severity === 'high'; });
      const rest = section.findings.filter(function (f) { return f.severity !== 'high'; });

      if (high.length) {
        const grid = el('div', { class: 'findings' });
        high.forEach(function (f) { grid.appendChild(findingCard(f)); });
        body.appendChild(grid);
      }
      if (rest.length) {
        const details = el('details', { class: 'evi', attrs: window.matchMedia('(min-width:1024px)').matches ? { open: 'open' } : {} });
        details.appendChild(el('summary', { text: '查看其余 ' + rest.length + ' 项中低严重度风险' }));
        const grid = el('div', { class: 'findings', style: { marginTop: '8px' } });
        rest.forEach(function (f) { grid.appendChild(findingCard(f)); });
        details.appendChild(grid);
        body.appendChild(details);
      }
    }

    // 大盘环境
    const env = section.marketEnvironment;
    if (env && env.available) {
      body.appendChild(el('div', { class: 'section-title', text: '大盘环境（系统性风险参照）' }));
      const box = el('div', { class: 'finding__trigger' }, [
        el('div', { text: '上证指数 ' + num(env.shIndexPoint) + '，年线(MA250) ' + num(env.shIndexMA250) + '，' + (env.trend || '') }),
        el('div', { text: '指数年内位置 ' + (isNum(env.shIndexYearPosition) ? env.shIndexYearPosition + '%' : '—') + '（区间 ' + num(env.shIndexYearLow) + ' ~ ' + num(env.shIndexYearHigh) + '）' }),
      ]);
      body.appendChild(box);
    }
  }

  function findingCard(f) {
    const card = el('div', { class: 'finding finding--' + f.severity });
    card.appendChild(el('div', { class: 'finding__head' }, [
      el('span', { class: 'finding__sev', text: SEV_TEXT[f.severity] || '?' }),
      el('span', { class: 'finding__title', text: f.title }),
      f.hardRedLine ? el('span', { class: 'finding__redline', text: '硬红线' }) : null,
      el('span', { class: 'tag', text: f.categoryLabel || f.category }),
    ]));
    if (f.trigger) {
      const t = el('div', { class: 'finding__trigger' }, [
        el('div', null, [
          el('b', { text: f.trigger.label + '：' }),
          el('span', { text: String(f.trigger.value) }),
          f.trigger.threshold ? el('span', { style: { color: 'var(--c-text-3)' }, text: '　（阈值 ' + f.trigger.threshold + '）' }) : null,
        ]),
        f.trigger.extra ? el('div', { style: { color: 'var(--c-text-3)', marginTop: '2px' }, text: f.trigger.extra }) : null,
      ]);
      card.appendChild(t);
    }
    if (f.explain) card.appendChild(el('p', { class: 'finding__text', text: f.explain }));
    if (f.watch) {
      card.appendChild(el('div', { class: 'finding__watch' }, [
        el('b', { text: '关注建议：' }),
        el('span', { text: f.watch }),
      ]));
    }
    return card;
  }

  /* ================= 头部信息与页脚 ================= */

  function renderHeader(meta) {
    $('#sb-name').textContent = meta.name || '—';
    $('#sb-code').textContent = (meta.code || '') + (meta.industry ? ' · ' + meta.industry : '');
    document.title = (meta.name || '分析报告') + ' · 四板块分析';
    const q = meta.quote;
    if (q) {
      $('#sb-price').textContent = num(q.price);
      $('#sb-price').className = 'sb__price ' + dirClass(q.changePct);
      $('#sb-chg').textContent = pct(q.changePct);
      $('#sb-chg').className = 'sb__chg ' + dirClass(q.changePct);
    }
  }

  function renderFooter(report) {
    const info = $('#meta-info');
    clear(info);

    const createdAt = report.createdAt ? fmtTime(report.createdAt) : '—';
    info.appendChild(el('div', { text: '报告生成时间：' + createdAt + '　数据截止：' + (report.dataAsOf ? fmtTime(report.dataAsOf) : '—') }));
    info.appendChild(el('div', { text: '分析深度：' + (report.depth === 'deep' ? '深度' : '快速') + '　数据完整度：' + (report.dataCompleteness || '—') }));

    if (report.unavailableData && report.unavailableData.length) {
      info.appendChild(el('div', { style: { color: 'var(--c-warn)' }, text: '以下数据本次不可用：' + report.unavailableData.join('、') }));
    }
    if (report.mocked) {
      info.appendChild(el('div', { style: { color: 'var(--c-warn)', fontWeight: '600' }, text: '⚠ 本报告部分或全部使用内置演示数据（非实时行情），仅用于功能演示，不可作为真实分析依据。' }));
    }

    // 数据过期提示（F4-8）
    const ageMs = Date.now() - new Date(report.createdAt).getTime();
    if (ageMs > 24 * 3600 * 1000) {
      info.appendChild(el('div', { style: { color: 'var(--c-warn)' }, text: '⚠ 数据已过期（生成于 ' + U.timeAgo(report.createdAt) + '），建议重新分析。' }));
    }

    const sources = $('#meta-sources');
    clear(sources);
    (report.sources || []).forEach(function (s) {
      sources.appendChild(el('span', { class: 'tag', text: s.name + (s.asOf ? ' · ' + fmtTime(s.asOf) : '') }));
    });
    if (report.timing) {
      sources.appendChild(el('span', {
        class: 'tag',
        text: '耗时 ' + (report.timing.totalMs / 1000).toFixed(1) + 's（取数 ' +
          (report.timing.fetchMs / 1000).toFixed(1) + 's · 计算 ' + (report.timing.computeMs / 1000).toFixed(1) +
          's · 生成 ' + (report.timing.modelMs / 1000).toFixed(1) + 's）',
      }));
    }
  }

  /* ================= 进度 ================= */

  function setProgress(percent, message, stage) {
    const fill = $('#progress-fill');
    if (fill) fill.style.width = Math.min(100, Math.max(3, percent)) + '%';
    if (message) $('#progress-msg').textContent = message;
    if (stage) {
      const order = ['fetch', 'compute', 'model', 'overview'];
      const idx = order.indexOf(stage);
      U.$$('.pstep').forEach(function (node) {
        const i = order.indexOf(node.dataset.step);
        node.classList.toggle('done', i < idx);
        node.classList.toggle('active', i === idx);
      });
    }
  }

  function hideProgress() {
    const p = $('#progress');
    if (p) p.classList.add('hidden');
  }

  /* ================= 板块导航 ================= */

  function scrollToBlock(id) {
    const node = document.getElementById(id);
    if (node) node.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setActiveNav(id);
    // 平滑滚动期间锁定高亮，避免途经的板块把用户选中的目标覆盖掉
    navLockUntil = Date.now() + 900;
    setTimeout(function () { setActiveNav(id); }, 950);
  }

  let navLockUntil = 0;

  function setActiveNav(id) {
    U.$$('.navtab').forEach(function (t) { t.classList.toggle('active', t.dataset.target === id); });
    U.$$('.sidenav__item').forEach(function (t) { t.classList.toggle('active', t.dataset.target === id); });
    const active = document.querySelector('.navtab.active');
    if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest', inline: 'center' });
  }

  function setupNav() {
    U.$$('.navtab, .sidenav__item').forEach(function (btn) {
      btn.addEventListener('click', function () { scrollToBlock(btn.dataset.target); });
    });

    const ids = ['block-overview', 'block-good_business', 'block-good_price', 'block-risk_scan'];
    const blocks = ids.map(function (id) { return document.getElementById(id); }).filter(Boolean);

    /**
     * 滚动高亮：取「当前视口内位置最靠上」的板块。
     * 不用 IntersectionObserver 的窄条判定，因为最后一个板块在页面触底时
     * 可能永远无法进入窄条区域，导致导航高亮卡在上一个板块。
     */
    let ticking = false;
    function syncActive() {
      if (Date.now() < navLockUntil) return; // 用户主动跳转期间不覆盖
      // 判定线取吸顶高度与视口 40% 中的较大值：
      // 这样即使最后一个板块无法滚动到顶部，进入视野后也能正确高亮
      const anchorY = Math.max(110, window.innerHeight * 0.4);
      let current = ids[0];
      for (let i = 0; i < blocks.length; i += 1) {
        if (blocks[i].getBoundingClientRect().top <= anchorY) current = blocks[i].id;
      }
      if (window.innerHeight + window.scrollY >= document.body.scrollHeight - 8) {
        current = ids[ids.length - 1];
      }
      setActiveNav(current);
    }
    window.addEventListener('scroll', function () {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(function () {
        syncActive();
        ticking = false;
      });
    }, { passive: true });

    // 桌面端快捷键 1/2/3/4
    document.addEventListener('keydown', function (e) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const map = { 1: 'block-overview', 2: 'block-good_business', 3: 'block-good_price', 4: 'block-risk_scan' };
      if (map[e.key]) { e.preventDefault(); scrollToBlock(map[e.key]); }
      if (e.key === 'Escape') window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    const sidenav = $('#sidenav');
    function syncSidenav() {
      if (window.matchMedia('(min-width: 1024px)').matches) sidenav.removeAttribute('hidden');
      else sidenav.setAttribute('hidden', 'hidden');
    }
    syncSidenav();
    window.addEventListener('resize', syncSidenav);
  }

  /* ================= 操作按钮 ================= */

  function setupActions() {
    // ---- 自选功能 ----
    var _isWatched = null;
    var _pending = false;   // 请求进行中标志，防止重复点击导致状态翻转错乱

    // 当前标的与名称：优先用已加载的报告，其次用 URL 参数与页面标题
    function getSymbol() {
      if (currentReport) return currentReport.symbol || currentReport.code || symbolParam || '';
      return symbolParam || '';
    }
    window.getSymbol = getSymbol;   // 供页面内其他模块（财务报告按钮等）读取当前标的
    function getName() {
      if (currentReport && currentReport.name) return currentReport.name;
      var n = $('#sb-name');
      return (n && n.textContent) || getSymbol();
    }

    function checkWatchlist() {
      var sym = getSymbol();
      if (!sym) return; // 快照模式下报告未加载完时跳过，加载后会再次同步
      api('watchlist?symbol=' + encodeURIComponent(sym))
        .then(function (d) { _isWatched = !!d.watched; updateWatchBtn(); })
        .catch(function () {});
    }
    // 供报告加载完成后回调同步按钮状态
    window.__syncWatchBtn = checkWatchlist;

    window.toggleWatchlist = function () {
      if (_pending) return;                       // 请求进行中，忽略重复点击
      var sym = getSymbol();
      if (!sym) return toast('缺少标的信息');
      if (_isWatched === null) return;            // 初始状态未知，避免误操作

      _pending = true;
      var next = !_isWatched;
      _isWatched = next;
      updateWatchBtn();                           // 乐观更新：点击即刻反馈
      setBtnLoading(true);
      bounceStar();

      api('watchlist', {
        method: next ? 'POST' : 'DELETE',
        body: { symbol: sym, name: getName() },
      })
        .then(function () {
          toast(next ? '已加入自选' : '已移出自选');
        })
        .catch(function (e) {
          _isWatched = !next;                     // 失败回滚
          updateWatchBtn();
          toast('操作失败：' + (e.message || '请稍后重试'));
        })
        .then(function () {
          _pending = false;
          setBtnLoading(false);
        });
    };

    /** 加载态：仅置灰禁用，不改文案（文案已乐观更新） */
    function setBtnLoading(loading) {
      eachWatchBtn(function (btn) {
        btn.classList.toggle('loading', !!loading);
        btn.disabled = !!loading;
      });
    }

    /** 星星弹跳反馈 */
    function bounceStar() {
      eachWatchBtn(function (btn) {
        var svg = btn.querySelector('svg');
        if (!svg) return;
        svg.classList.remove('bounce');
        void svg.offsetWidth;                     // 强制重排以重启动画
        svg.classList.add('bounce');
      });
    }

    function eachWatchBtn(fn) {
      ['btn-watch', 'btn-watch-m'].forEach(function (id) {
        var btn = document.getElementById(id);
        if (btn) fn(btn);
      });
    }

    function updateWatchBtn() {
      var txt = _isWatched ? '已加自选' : '加自选';
      for (var _i2 = 0, _arr2 = ['watchText', 'watchText-m']; _i2 < _arr2.length; _i2++) {
        var el = document.getElementById(_arr2[_i2]);
        if (el) { el.textContent = txt; el.style.opacity = '1'; }
      }
      eachWatchBtn(function (btn) {
        btn.classList.toggle('watched', !!_isWatched);
        btn.setAttribute('title', _isWatched ? '点击移出自选' : '点击加入自选');
        btn.setAttribute('aria-pressed', _isWatched ? 'true' : 'false');
        var svg = btn.querySelector('svg');
        if (svg) svg.setAttribute('fill', _isWatched ? 'currentColor' : 'none');
      });
    }

    // ---- 重新分析 ----
    function reanalyze() {
      var symbol = (currentReport && currentReport.symbol) || symbolParam;
      if (!symbol) return toast('缺少标的信息');
      location.href = 'report.html?symbol=' + encodeURIComponent(symbol) + '&depth=' + ((currentReport && currentReport.depth) || depthParam) + '&t=' + Date.now();
    }

    // 绑定事件
    ['#btn-watch', '#btn-watch-m'].forEach(function (s) { var n = $(s); if (n) n.addEventListener('click', toggleWatchlist); });
    ['#btn-reanalyze', '#btn-reanalyze-m'].forEach(function (s) { var n = $(s); if (n) n.addEventListener('click', reanalyze); });

    // 页面加载后查询自选状态
    checkWatchlist();

    // 查看更多 - 生成深度 HTML 报告
    var btnDetail = $('#btn-detail-report');
    if (btnDetail) btnDetail.addEventListener('click', function () {
      if (!currentReport || !currentReport.id) return toast('报告信息不完整，请稍后再试');
      var btn = this;
      if (btn.disabled) return;
      btn.disabled = true;
      btn.classList.add('loading');
      btn.textContent = '生成中…';

      api('report/' + encodeURIComponent(currentReport.id) + '/generate-html', { method: 'POST' })
        .then(function (r) {
          if (!r.ok) throw new Error(r.error || '生成失败');
          // 在新标签页打开生成的 HTML 报告（兼容子路径部署）
          var basePath = location.pathname.replace(/\/[^/]*$/, '/');
          window.open(basePath + 'api/' + r.url, '_blank');
        })
        .catch(function (e) {
          toast(e.message || '生成深度报告失败，请稍后重试');
        })
        .finally(function () {
          btn.disabled = false;
          btn.classList.remove('loading');
          btn.textContent = '查看更多 →';
        });
    });
  }

  /* ================= 渲染完整报告（快照模式） ================= */

  function renderFullReport(report) {
    currentReport = report;
    hideProgress();
    renderHeader({ name: report.name, code: report.code, industry: report.industry, quote: report.quote });
    (report.sections || []).forEach(function (s) {
      if (s.key === 'risk_scan') renderRiskSection(s);
      else renderAnalysisSection(s);
    });
    renderOverview(report.overview);
    renderFooter(report);
    // 报告就绪后再同步自选按钮（此时 symbol 一定可用）
    if (typeof window.__syncWatchBtn === 'function') window.__syncWatchBtn();
  }

  /* ================= 流式分析（新分析模式） ================= */

  function runAnalysis(symbol, depth) {
    const sections = {};
    let finished = false;

    api('analyze', { method: 'POST', body: { symbol: symbol, depth: depth } })
      .then(function (res) {
        if (res.cached && res.reportId) {
          // 命中缓存：直接展示已有报告（不消耗配额），同样要把地址换成短链，
          // 否则刷新会再次发起分析，也无法直接分享
          toast('已复用近期分析结果');
          history.replaceState(null, '', 'report.html?id=' + encodeURIComponent(res.reportId));
          return loadReport(res.reportId);
        }
        if (res.remaining) {
          setProgress(8, '任务已创建，本分钟剩余 ' + res.remaining.minute + ' 次、今日剩余 ' + res.remaining.day + ' 次', 'fetch');
        }
        subscribe(res.taskId);
      })
      .catch(function (e) {
        hideProgress();
        showError(e.status === 429 ? e.message : '发起分析失败：' + e.message, e.status === 429);
      });

    function subscribe(taskId) {
      const es = new EventSource('api/analyze/' + encodeURIComponent(taskId) + '/stream');

      es.addEventListener('progress', function (ev) {
        const d = JSON.parse(ev.data);
        setProgress(d.percent || 20, d.message, d.stage);
      });

      es.addEventListener('meta', function (ev) {
        const d = JSON.parse(ev.data);
        renderHeader(d);
        if (d.mocked) toast('部分数据源不可用，已使用演示数据');
      });

      es.addEventListener('section', function (ev) {
        const s = JSON.parse(ev.data);
        sections[s.key] = s;
        if (s.key === 'risk_scan') renderRiskSection(s);
        else renderAnalysisSection(s);
        const doneCount = Object.keys(sections).length;
        setProgress(40 + doneCount * 13, '已完成 ' + doneCount + ' / 3 个详情板块', 'model');
      });

      es.addEventListener('overview', function (ev) {
        const overview = JSON.parse(ev.data);
        // 先构造一个临时 report 供复制文本使用，稍后 done 时以服务端快照覆盖
        currentReport = currentReport || { name: $('#sb-name').textContent, code: $('#sb-code').textContent, symbol: symbol, depth: depth };
        currentReport.overview = overview;
        renderOverview(overview);
        setProgress(95, '总览已生成', 'overview');
      });

      es.addEventListener('done', function (ev) {
        finished = true;
        const d = JSON.parse(ev.data);
        es.close(); // 客户端主动关闭，避免触发内建 error 事件
        hideProgress();
        loadReport(d.reportId, true);
        // 用短链替换地址，便于分享与刷新（不再重复消耗配额）
        history.replaceState(null, '', 'report.html?id=' + encodeURIComponent(d.reportId));
      });

      // 业务失败事件名为 failed：EventSource 的内建 error 事件表示连接问题，二者必须区分
      es.addEventListener('failed', function (ev) {
        finished = true;
        let msg = '分析过程出错';
        try { msg = JSON.parse(ev.data).message || msg; } catch (e) { /* 无 data */ }
        es.close();
        hideProgress();
        showError(msg);
      });

      es.onerror = function () {
        if (finished) return; // 正常结束后的连接关闭，忽略
        es.close();
        // 弱网/断网：改用轮询兜底（M-7）
        setProgress(60, '连接中断，正在尝试恢复…', 'model');
        pollTask(taskId);
      };
    }

    function pollTask(taskId) {
      let tries = 0;
      const timer = setInterval(async function () {
        tries += 1;
        try {
          const res = await api('analyze/' + encodeURIComponent(taskId));
          (res.events || []).forEach(function (evt) {
            if (evt.type === 'section' && !sections[evt.data.key]) {
              sections[evt.data.key] = evt.data;
              if (evt.data.key === 'risk_scan') renderRiskSection(evt.data);
              else renderAnalysisSection(evt.data);
            }
            if (evt.type === 'overview') {
              currentReport = currentReport || {};
              currentReport.overview = evt.data;
              renderOverview(evt.data);
            }
          });
          if (res.status === 'done' && res.reportId) {
            clearInterval(timer);
            hideProgress();
            loadReport(res.reportId, true);
            history.replaceState(null, '', 'report.html?id=' + encodeURIComponent(res.reportId));
          } else if (res.status === 'failed') {
            clearInterval(timer);
            hideProgress();
            showError(res.error || '分析失败');
          }
        } catch (e) {
          if (tries > 30) { clearInterval(timer); hideProgress(); showError('网络异常，无法获取分析结果'); }
        }
      }, 2500);
    }
  }

  function showError(message, isQuota) {
    const body = $('#overview-body');
    clear(body);
    body.appendChild(el('div', { class: 'redline' }, [
      el('div', { text: isQuota ? '请求受限' : '分析失败' }),
      el('div', { style: { fontWeight: '400', marginTop: '4px' }, text: message }),
    ]));
    const btn = el('button', { class: 'btn-primary', text: '重试', style: { marginTop: '10px' } });
    btn.addEventListener('click', function () { location.reload(); });
    body.appendChild(btn);
  }

  async function loadReport(id, silent) {
    try {
      const res = await api('report/' + encodeURIComponent(id));
      renderFullReport(res.data);
    } catch (e) {
      if (!silent) showError('报告加载失败：' + e.message);
      else toast('报告快照加载失败，但页面内容已显示');
    }
  }

  /* ================= 启动 ================= */
  setupNav();
  // 操作按钮初始化失败不应阻断主分析流程
  try { setupActions(); } catch (e) { console.error('操作按钮初始化失败', e); }

  if (reportIdParam) {
    setProgress(50, '正在加载报告快照…');
    loadReport(reportIdParam);
  } else if (symbolParam) {
    runAnalysis(symbolParam, depthParam);
  } else {
    hideProgress();
    showError('缺少参数：请从首页选择股票后开始分析');
  }
})();
