/* 公共工具：DOM、格式化、请求、免责确认
   安全约定：一律使用 textContent 赋值，不使用 innerHTML 注入动态内容（S-4 防 XSS） */
(function (global) {
  'use strict';

  /* ---------------------- DOM ---------------------- */
  function el(tag, opts, children) {
    const node = document.createElement(tag);
    if (opts) {
      if (opts.class) node.className = opts.class;
      if (opts.text !== undefined && opts.text !== null) node.textContent = String(opts.text);
      if (opts.attrs) for (const [k, v] of Object.entries(opts.attrs)) {
        if (v !== null && v !== undefined) node.setAttribute(k, String(v));
      }
      if (opts.on) for (const [k, v] of Object.entries(opts.on)) node.addEventListener(k, v);
      if (opts.style) for (const [k, v] of Object.entries(opts.style)) node.style[k] = v;
    }
    if (children) {
      (Array.isArray(children) ? children : [children]).forEach(function (c) {
        if (c === null || c === undefined || c === false) return;
        node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
      });
    }
    return node;
  }

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function clear(node) { while (node && node.firstChild) node.removeChild(node.firstChild); }

  /* ---------------------- 格式化 ---------------------- */
  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  function num(v, d) {
    if (!isNum(v)) return '—';
    return v.toFixed(d === undefined ? 2 : d);
  }

  function pct(v, d) {
    if (!isNum(v)) return '—';
    return (v > 0 ? '+' : '') + v.toFixed(d === undefined ? 2 : d) + '%';
  }

  function money(v) {
    if (!isNum(v)) return '—';
    const a = Math.abs(v);
    if (a >= 1e12) return (v / 1e12).toFixed(2) + ' 万亿';
    if (a >= 1e8) return (v / 1e8).toFixed(2) + ' 亿';
    if (a >= 1e4) return (v / 1e4).toFixed(2) + ' 万';
    return v.toFixed(2);
  }

  function dirClass(v) {
    if (!isNum(v) || v === 0) return 'flat';
    return v > 0 ? 'up' : 'down';
  }

  function timeAgo(iso) {
    if (!iso) return '—';
    const diff = Date.now() - new Date(iso).getTime();
    if (diff < 60000) return '刚刚';
    if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
    if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前';
    return Math.floor(diff / 86400000) + ' 天前';
  }

  function fmtTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    const p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  /* ---------------------- 请求 ---------------------- */
  function deviceId() {
    let id = localStorage.getItem('sap_device_id');
    if (!id) {
      id = 'd_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
      localStorage.setItem('sap_device_id', id);
    }
    return id;
  }

  async function api(path, opts) {
    const options = Object.assign({ headers: {} }, opts || {});
    options.headers = Object.assign(
      { 'Content-Type': 'application/json', 'X-Device-Id': deviceId() },
      options.headers
    );
    if (options.body && typeof options.body !== 'string') options.body = JSON.stringify(options.body);
    const res = await fetch('api/' + path.replace(/^\/+/, ''), options);
    let json = null;
    try { json = await res.json(); } catch (e) { /* 非 JSON 响应 */ }
    if (!res.ok) {
      const err = new Error((json && json.error) || ('请求失败 (' + res.status + ')'));
      err.status = res.status;
      err.payload = json;
      throw err;
    }
    return json;
  }

  /* ---------------------- 提示 ---------------------- */
  let toastTimer = null;
  function toast(msg) {
    let node = $('#toast');
    if (!node) {
      node = el('div', { class: 'toast', attrs: { id: 'toast' } });
      document.body.appendChild(node);
    }
    node.textContent = msg;
    node.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { node.classList.remove('show'); }, 2600);
  }

  /* ---------------------- 免责声明（F7-1） ---------------------- */
  const DISCLAIMER_KEY = 'sap_disclaimer_ack_v1';
  const DISCLAIMER_TEXT =
    '本平台所有内容由 AI 基于公开数据自动生成，仅供学习、研究与娱乐参考，不构成任何投资建议、要约或承诺。数据可能存在延迟或错误，请以交易所与公司公告为准。投资有风险，决策请独立判断，风险自负。';

  function ensureDisclaimer() {
    if (localStorage.getItem(DISCLAIMER_KEY)) return;
    const modal = el('div', { class: 'modal open', attrs: { role: 'dialog', 'aria-modal': 'true' } });
    const panel = el('div', { class: 'modal__panel' }, [
      el('h2', { class: 'modal__title', text: '使用前请阅读' }),
      el('p', { class: 'modal__text', text: DISCLAIMER_TEXT }),
      el('p', { class: 'modal__text', text: '本平台不提供买卖点、目标价与任何操作建议，仅按「总览 / 好生意 / 好价格 / 风险排雷」四个角度做数据解读。' }),
      el('div', { class: 'modal__actions' }, [
        el('button', {
          class: 'btn-primary',
          text: '我已阅读并理解',
          on: { click: function () {
            localStorage.setItem(DISCLAIMER_KEY, String(Date.now()));
            modal.remove();
          } },
        }),
      ]),
    ]);
    modal.appendChild(panel);
    document.body.appendChild(modal);
  }

  /* ---------------------- 最近搜索（F1-7） ---------------------- */
  const RECENT_KEY = 'sap_recent_v1';
  function recentGet() {
    try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch (e) { return []; }
  }
  function recentAdd(item) {
    const list = recentGet().filter(function (x) { return x.symbol !== item.symbol; });
    list.unshift({ symbol: item.symbol, code: item.code, name: item.name });
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 10)));
  }
  function recentClear() { localStorage.removeItem(RECENT_KEY); }

  /* ---------------------- 长文本折叠 ---------------------- */
  function clampable(text) {
    const p = el('p', { class: 'summary clamp', text: text });
    const btn = el('button', { class: 'clamp-toggle', text: '展开全部' });
    btn.addEventListener('click', function () {
      const on = p.classList.toggle('clamp');
      btn.textContent = on ? '展开全部' : '收起';
    });
    const box = el('div', null, [p, btn]);
    // 内容较短时不显示展开按钮
    requestAnimationFrame(function () {
      if (p.scrollHeight <= p.clientHeight + 2) btn.style.display = 'none';
    });
    return box;
  }

  global.U = {
    el: el, $: $, $$: $$, clear: clear,
    isNum: isNum, num: num, pct: pct, money: money, dirClass: dirClass,
    timeAgo: timeAgo, fmtTime: fmtTime,
    api: api, deviceId: deviceId, toast: toast,
    ensureDisclaimer: ensureDisclaimer, DISCLAIMER_TEXT: DISCLAIMER_TEXT,
    recentGet: recentGet, recentAdd: recentAdd, recentClear: recentClear,
    clampable: clampable,
  };
})(window);
