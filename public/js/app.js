/* 首页逻辑：搜索联想（防抖 300ms）、键盘操作、热门与历史 */
(function () {
  'use strict';
  const { el, $, clear, api, toast, pct, num, dirClass } = U;

  const isDesktop = () => window.matchMedia('(min-width: 1024px)').matches;

  const input = $('#q');
  const inputMobile = $('#q-mobile');
  const suggest = $('#suggest');
  const list = $('#suggest-list');

  let items = [];
  let activeIndex = -1;
  let debounceTimer = null;
  let reqSeq = 0;

  $('#disclaimer-text').textContent = U.DISCLAIMER_TEXT;

  function depth() {
    const checked = document.querySelector('input[name="depth"]:checked');
    return checked ? checked.value : 'quick';
  }

  /* ---------------- 联想面板 ---------------- */
  function openSuggest() {
    suggest.classList.add('open');
    input.setAttribute('aria-expanded', 'true');
    if (!isDesktop()) {
      inputMobile.value = input.value;
      inputMobile.focus();
    }
  }
  function closeSuggest() {
    suggest.classList.remove('open');
    input.setAttribute('aria-expanded', 'false');
    activeIndex = -1;
  }

  function renderSuggest(data, keyword) {
    items = data || [];
    activeIndex = -1;
    clear(list);

    if (!items.length) {
      list.appendChild(
        el('div', { class: 'suggest__empty' }, [
          el('div', { text: '没有找到「' + keyword + '」' }),
          el('div', {
            style: { marginTop: '6px', fontSize: '12px' },
            text: '支持 A 股（6位数字）、港股（如 00700/腾讯控股）、美股（如 AAPL/苹果）',
          }),
        ])
      );
      return;
    }

    items.forEach(function (it, i) {
      const btn = el('button', { class: 'suggest__item tap', attrs: { type: 'button', role: 'option' } }, [
        el('div', null, [
          el('div', { class: 'suggest__name', text: it.name + (it.isST ? ' · ST' : '') }),
          el('div', { class: 'suggest__meta', text: it.code + ' · ' + (it.market ||'A 股') }),
        ]),
        el('span', { class: 'suggest__spacer' }),
        U.isNum(it.price)
          ? el('div', { style: { textAlign: 'right' } }, [
              el('div', { class: 'suggest__price ' + dirClass(it.changePct), text: num(it.price) }),
              el('div', { class: 'suggest__meta ' + dirClass(it.changePct), text: pct(it.changePct) }),
            ])
          : null,
      ]);
      btn.addEventListener('click', function () { go(it); });
      btn.dataset.index = String(i);
      list.appendChild(btn);
    });
  }

  function highlight(delta) {
    if (!items.length) return;
    activeIndex = (activeIndex + delta + items.length) % items.length;
    Array.prototype.forEach.call(list.children, function (node, i) {
      node.classList.toggle('active', i === activeIndex);
      if (i === activeIndex && node.scrollIntoView) node.scrollIntoView({ block: 'nearest' });
    });
  }

  async function search(keyword) {
    const kw = (keyword || '').trim();
    if (!kw) { closeSuggest(); return; }
    const seq = ++reqSeq;
    try {
      const res = await api('search?q=' + encodeURIComponent(kw));
      if (seq !== reqSeq) return; // 丢弃过期响应
      renderSuggest(res.data, kw);
      openSuggest();
    } catch (e) {
      toast('搜索失败：' + e.message);
    }
  }

  function onInput(value) {
    clearTimeout(debounceTimer);
    if (!value.trim()) { closeSuggest(); return; }
    debounceTimer = setTimeout(function () { search(value); }, 300);
  }

  input.addEventListener('input', function () {
    if (!isDesktop()) openSuggest();
    onInput(input.value);
  });
  input.addEventListener('focus', function () {
    if (!isDesktop() && input.value.trim()) openSuggest();
  });
  inputMobile.addEventListener('input', function () {
    input.value = inputMobile.value;
    onInput(inputMobile.value);
  });

  /* ---------------- 键盘操作（D-1） ---------------- */
  function keyHandler(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); highlight(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); highlight(-1); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      // 命中多个结果时不自动跳转，必须显式选择（F1-4）
      if (activeIndex >= 0 && items[activeIndex]) go(items[activeIndex]);
      else if (items.length === 1) go(items[0]);
      else if (items.length > 1) toast('有多个匹配结果，请选择具体标的');
      else search(e.target.value);
    } else if (e.key === 'Escape') { closeSuggest(); input.blur(); }
  }
  input.addEventListener('keydown', keyHandler);
  inputMobile.addEventListener('keydown', keyHandler);

  document.addEventListener('keydown', function (e) {
    if (e.key === '/' && document.activeElement !== input && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      input.focus();
    }
  });

  $('#btn-suggest-close').addEventListener('click', closeSuggest);
  $('#btn-search').addEventListener('click', function () {
    if (activeIndex >= 0 && items[activeIndex]) return go(items[activeIndex]);
    if (items.length === 1) return go(items[0]);
    search(input.value);
  });

  document.addEventListener('click', function (e) {
    if (isDesktop() && !$('#searchbox').contains(e.target)) closeSuggest();
  });

  /* ---------------- 跳转分析 ---------------- */
  function go(item) {
    U.recentAdd(item);
    location.href = 'report.html?symbol=' + encodeURIComponent(item.symbol) + '&depth=' + depth();
  }

  /* ---------------- 最近搜索 ---------------- */
  function renderRecent() {
    const data = U.recentGet();
    const wrap = $('#recent-wrap');
    const box = $('#recent-list');
    clear(box);
    if (!data.length) { wrap.classList.add('hidden'); return; }
    wrap.classList.remove('hidden');
    data.forEach(function (it) {
      const chip = el('button', { class: 'chip tap', attrs: { type: 'button' }, text: it.name });
      chip.addEventListener('click', function () { go(it); });
      box.appendChild(chip);
    });
  }
  $('#btn-recent-clear').addEventListener('click', function () {
    U.recentClear();
    renderRecent();
  });
  renderRecent();

  /* ---------------- 自选侧拉抽屉 ---------------- */
  var drawer = $('#watchlist-drawer');
  var drawerBody = $('#drawer-body');
  var drawerClose = $('#drawer-close');

  function openDrawer() {
    drawer.style.display = 'flex';
    document.body.style.overflow = 'hidden';
    loadDrawerList();
  }
  function closeDrawer() {
    drawer.style.display = 'none';
    document.body.style.overflow = '';
  }

  $('#btn-open-watchlist').addEventListener('click', openDrawer);
  drawerClose.addEventListener('click', closeDrawer);
  drawer.addEventListener('click', function (e) {
    if (e.target === drawer) closeDrawer();
  });
  // ESC 关闭
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && drawer.style.display !== 'none') closeDrawer();
  });

  async function loadDrawerList() {
    clear(drawerBody);
    drawerBody.innerHTML = '<p class="drawer-empty">加载中...</p>';
    try {
      var res = await api('watchlist');
      clear(drawerBody);
      if (!res.ok || !res.data.length) {
        drawerBody.innerHTML = '<p class="drawer-empty">暂无自选股票<br><small style="color:var(--c-text-3)">在详情页点击「加自选」添加</small></p>';
        return;
      }
      res.data.forEach(function (it) {
        var item = el('div', { class: 'drawer-item' });
        var left = el('div', { style: { flex: 1, minWidth: 0 } });
        left.appendChild(el('span', { class: 'drawer-item__name', text: it.name || it.symbol }));
        left.appendChild(el('span', { class: 'drawer-item__code', text: it.symbol }));
        var quoteEl = el('span', { class: 'drawer-item__quote', text: '…' });
        item.appendChild(left);
        item.appendChild(quoteEl);
        // 删除按钮
        var delBtn = el('button', { class: 'drawer-item__del', attrs: { type: 'button' }, text: '\u00D7' });
        delBtn.addEventListener('click', function (e) { e.stopPropagation(); removeWatchItem(it.symbol, item); });
        item.appendChild(delBtn);
        // 点击跳转分析
        item.addEventListener('click', function () { go({ symbol: it.symbol, name: it.name }); closeDrawer(); });
        drawerBody.appendChild(item);
        // 异步加载行情
        loadDrawerQuote(it.symbol, quoteEl);
      });
    } catch (_) {
      drawerBody.innerHTML = '<p class="drawer-empty">加载失败，请重试</p>';
    }
  }

  async function removeWatchItem(symbol, itemEl) {
    try {
      await fetch('/api/watchlist', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: symbol }),
      });
      if (itemEl && itemEl.parentNode) {
        itemEl.style.opacity = '0'; itemEl.style.transform = 'translateX(20px)';
        setTimeout(function () { if (itemEl.parentNode) itemEl.parentNode.removeChild(itemEl); }, 200);
      }
      // 同步更新页面内自选区域
      loadWatchlist();
    } catch (_) {}
  }

  /* ---------------- 自选股票实时行情 ---------------- */
  async function loadWatchQuote(symbol, priceEl, pctEl) {
    try {
      var q = await api('quote/' + symbol);
      if (q.ok && q.data) {
        var d = q.data;
        priceEl.textContent = num(d.price);
        priceEl.className = 'hot-item__price ' + dirClass(d.changePct);
        pctEl.textContent = pct(d.changePct);
        pctEl.className = 'hot-item__code ' + dirClass(d.changePct);
      } else {
        priceEl.textContent = '—';
        pctEl.textContent = '—';
      }
    } catch (_) {
      priceEl.textContent = '—';
      pctEl.textContent = '—';
    }
  }

  async function loadDrawerQuote(symbol, el) {
    try {
      var q = await api('quote/' + symbol);
      if (q.ok && q.data) {
        var d = q.data, c = d.changePct;
        el.textContent = num(d.price) + '  ' + pct(c);
        el.className = 'drawer-item__quote ' + (c > 0 ? 'up' : c < 0 ? 'down' : '');
      } else { el.textContent = '—'; }
    } catch (_) { el.textContent = '—'; }
  }

  /* ---------------- 热门股票（有自选优先展示自选） ---------------- */
  async function loadHot() {
    const box = $('#hot-list');
    const titleEl = document.querySelector('#hot-list').closest('section').querySelector('.section-title');
    try {
      // 1) 先尝试加载自选
      var watchRes = await api('watchlist');
      if (watchRes.ok && watchRes.data && watchRes.data.length > 0) {
        // 有自选 → 展示自选（含实时行情）
        if (titleEl) titleEl.innerHTML = '我的自选<span id="hot-note" style="font-weight:400;color:var(--c-text-3)"></span>';
        clear(box);
        watchRes.data.forEach(function (it) {
          var priceEl = el('div', { class: 'hot-item__price', text: '…' });
          var pctEl = el('div', { class: 'hot-item__code', text: '…' });
          const btn = el('button', { class: 'hot-item tap', attrs: { type: 'button' } }, [
            el('div', { class: 'hot-item__name', text: it.name || it.symbol }),
            el('div', { class: 'hot-item__code', text: it.symbol }),
            priceEl,
            pctEl,
          ]);
          btn.addEventListener('click', function () { go({ symbol: it.symbol, name: it.name }); });
          box.appendChild(btn);
          // 异步加载行情
          loadWatchQuote(it.symbol, priceEl, pctEl);
        });
        return;
      }

      // 2) 无自选 → 加载热门
      if (titleEl) titleEl.innerHTML = '热门股票<span id="hot-note" style="font-weight:400;color:var(--c-text-3)"></span>';
      const res = await api('hot?limit=12');
      clear(box);
      if (res.degraded) $('#hot-note').textContent = '（演示数据）';
      (res.data || []).forEach(function (it) {
        const btn = el('button', { class: 'hot-item tap', attrs: { type: 'button' } }, [
          el('div', { class: 'hot-item__name', text: it.name }),
          el('div', { class: 'hot-item__code', text: it.code }),
          el('div', { class: 'hot-item__price ' + dirClass(it.changePct), text: num(it.price) }),
          el('div', { class: 'hot-item__code ' + dirClass(it.changePct), text: pct(it.changePct) }),
        ]);
        btn.addEventListener('click', function () {
          const suffix = /^(60|68|9)/.test(it.code) ? 'SH' : 'SZ';
          go({ symbol: it.code + '.' + suffix, code: it.code, name: it.name });
        });
        box.appendChild(btn);
      });
    } catch (e) {
      clear(box);
      box.appendChild(el('div', { class: 'suggest__empty', text: '热门榜单暂不可用' }));
    }
  }

  /* ---------------- 大盘指数（A股/港股/美股 三组 + 自动刷新） ---------------- */
  const MARKET_REFRESH_MS = 30000; // 30s 自动刷新
  let marketTimer = null;
  let marketSeq = 0;

  function fmtTime() {
    const d = new Date();
    return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2) + ':' + ('0' + d.getSeconds()).slice(-2);
  }

  function renderMarketCard(it) {
    const cls = dirClass(it.changePct);
    return el('div', { class: 'market-card ' + cls, attrs: { role: 'group', 'aria-label': it.name } }, [
      el('div', { class: 'market-card__name', text: it.name }),
      U.isNum(it.point)
        ? el('div', { class: 'market-card__point', text: num(it.point) })
        : el('div', { class: 'market-card__point', text: '—' }),
      el('div', { class: 'market-card__chg', text: pct(it.changePct) }),
    ]);
  }

  async function loadMarket(silent) {
    var seq = ++marketSeq;
    var box = $('#market-list');
    var note = $('#market-note');
    var hint = $('#market-refresh-hint');
    var timeEl = $('#market-time');

    if (!silent) {
      hint.style.display = '';
    }
    try {
      var res = await api('market');
      if (seq !== marketSeq) return; // 丢弃过期响应
      clear(box);
      note.style.display = 'none';

      // data 格式：{ A股: [...], 港股: [...], 美股: [...] }
      var groups = res.data || {};
      var keys = Object.keys(groups);
      if (!keys.length) {
        box.appendChild(el('div', { class: 'suggest__empty', text: '大盘指数暂不可用' }));
        return;
      }

      keys.forEach(function (cat) {
        box.appendChild(el('div', { class: 'market-group-title', text: cat }));
        var grid = el('div', { class: 'market-grid' });
        (groups[cat] || []).forEach(function (it) {
          grid.appendChild(renderMarketCard(it));
        });
        box.appendChild(grid);
      });

      if (res.degraded) { note.textContent = '（演示数据）'; note.style.display = ''; }
      timeEl.textContent = fmtTime();
    } catch (e) {
      if (seq !== marketSeq) return;
      clear(box);
      box.appendChild(el('div', { class: 'suggest__empty', text: '大盘指数暂不可用' }));
    }
    hint.style.display = 'none';
  }

  function startMarketRefresh() {
    clearInterval(marketTimer);
    marketTimer = setInterval(function () { loadMarket(true); }, MARKET_REFRESH_MS);
  }

  /* ---------------- 明暗主题切换 ---------------- */
  function initTheme() {
    const btn = $('#theme-toggle');
    if (!btn) return;
    const icon = btn.querySelector('.theme-toggle__icon');
    function sync() {
      const isLight = document.documentElement.getAttribute('data-theme') === 'light';
      icon.textContent = isLight ? '🌙' : '☀️';
    }
    btn.addEventListener('click', function () {
      const cur = document.documentElement.getAttribute('data-theme');
      const next = cur === 'light' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', next);
      try { localStorage.setItem('theme', next); } catch (e) {}
      sync();
    });
    sync();
  }

  /* ---------------- 最近报告 ---------------- */
  async function loadReports() {
    const box = $('#reports-list');
    try {
      const res = await api('reports?limit=12');
      clear(box);
      if (!res.data.length) {
        box.appendChild(el('div', { class: 'suggest__empty', text: '还没有分析记录，搜索一只股票开始' }));
        return;
      }
      res.data.forEach(function (r) {
        const riskDot = el('i', { class: 'dot dot--' + (r.riskLevel || 'unknown') });
        const a = el('a', { class: 'chip tap', attrs: { href: 'report.html?id=' + encodeURIComponent(r.id) } }, [
          riskDot,
          el('span', { text: ' ' + r.name }),
          el('span', {
            style: { color: 'var(--c-text-3)', fontSize: '11px' },
            text: ' 质地' + (U.isNum(r.scores && r.scores.business) ? r.scores.business : '—') +
                  ' / 价格' + (U.isNum(r.scores && r.scores.price) ? r.scores.price : '—'),
          }),
        ]);
        box.appendChild(a);
      });
    } catch (e) { /* 忽略 */ }
  }

  loadHot();
  loadMarket();
  loadReports();
  initTheme();
  startMarketRefresh();
})();
