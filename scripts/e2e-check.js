'use strict';
/**
 * 端到端接口验证：脚本自行拉起服务、跑完全部检查后自动关闭
 * 运行：node scripts/e2e-check.js
 *
 * 覆盖：静态页面可达 / 搜索 / 分析任务 + SSE 流式 / 报告快照 / 分享短链 / 限流 / 规则页/ 健康检查
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.E2E_PORT || 3399);
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.join(__dirname, '..');
const E2E_DATA = path.join(ROOT, 'data', 'e2e');

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    console.error(`  ✗ ${name}${extra ? '\n      ' + extra : ''}`);
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitReady(timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return true;
    } catch {
      /* 未就绪 */
    }
    await sleep(300);
  }
  return false;
}

async function portInUse() {
  try {
    const res = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(1200) });
    return res.ok;
  } catch {
    return false;
  }
}

async function main() {
  console.log(`\n=== 端到端接口验证（端口 ${PORT}，演示数据模式）===\n`);

  // 端口若已被占用，请求会打到旧进程上，导致验证结果失真（曾因此误判限流未生效）
  if (await portInUse()) {
    console.error(`端口 ${PORT} 已被占用，请先停止该进程，或用 E2E_PORT 指定其它端口。`);
    process.exit(1);
  }

  // 清理上一次的测试数据，保证每次都覆盖完整的「新建分析 + SSE」路径
  // 仅限本脚本专用目录 data/e2e，不会触碰正式数据目录
  try {
    fs.rmSync(E2E_DATA, { recursive: true, force: true });
  } catch {
    /* 忽略 */
  }
  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      DATA_MODE: 'mock',
      DATA_DIR: './data/e2e',
      RATE_LIMIT_PER_MINUTE: '3',
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let serverLog = '';
  server.stdout.on('data', (d) => { serverLog += d.toString(); });
  server.stderr.on('data', (d) => { serverLog += d.toString(); });

  const cleanup = () => {
    if (!server.killed) server.kill('SIGTERM');
  };
  process.on('exit', cleanup);

  try {
    const ready = await waitReady();
    if (!ready) throw new Error(`服务未能启动:\n${serverLog}`);

    /* ---------- 静态页面 ---------- */
    console.log('[1] 页面与静态资源');
    for (const p of ['/', '/index.html', '/report.html', '/rules.html', '/css/style.css', '/js/common.js', '/js/report.js', '/js/charts.js']) {
      const res = await fetch(BASE + p);
      check(`${p} 可访问 (${res.status})`, res.ok);
    }

    /* ---------- 健康检查 ---------- */
    console.log('\n[2] 健康检查');
    const health = await (await fetch(`${BASE}/api/health`)).json();
    check('返回服务与存储信息', health.ok && health.storage && health.storage.kind, JSON.stringify(health).slice(0, 200));
    check('标注模型未配置时的降级说明', health.model && health.model.configured === false && Boolean(health.model.error));

    /* ---------- 搜索 ---------- */
    console.log('\n[3] 搜索（名称/代码/拼音三种形式均命中贵州茅台）');
    for (const q of ['茅台', '600519', 'gzmt']) {
      const r = await (await fetch(`${BASE}/api/search?q=${encodeURIComponent(q)}`)).json();
      const hit = (r.data || []).some((x) => x.name === '贵州茅台');
      check(`输入「${q}」命中贵州茅台`, hit, JSON.stringify(r.data || []).slice(0, 160));
    }
    const bad = await (await fetch(`${BASE}/api/search?q=${encodeURIComponent('!!!非法输入###')}`)).json();
    check('非法输入被安全处理（返回空列表而非报错）', bad.ok && Array.isArray(bad.data));

    /* ---------- 分析任务 + SSE ---------- */
    console.log('\n[4] 分析任务与 SSE 流式推送');
    const created = await (await fetch(`${BASE}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Device-Id': 'e2e-device-1' },
      body: JSON.stringify({ symbol: '600519.SH', depth: 'deep' }),
    })).json();
    check('创建分析任务返回 taskId', Boolean(created.taskId || created.reportId), JSON.stringify(created));

    let reportId = created.reportId;
    if (created.taskId) {
      const events = [];
      const res = await fetch(`${BASE}/api/analyze/${created.taskId}/stream`);
      check('SSE 响应 Content-Type 正确', String(res.headers.get('content-type')).includes('text/event-stream'));
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let doneData = null;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const chunks = buf.split('\n\n');
        buf = chunks.pop();
        for (const c of chunks) {
          const evtMatch = c.match(/event: (\w+)/);
          const dataMatch = c.match(/data: (.*)/s);
          if (evtMatch) {
            events.push(evtMatch[1]);
            if (evtMatch[1] === 'done' && dataMatch) doneData = JSON.parse(dataMatch[1]);
          }
        }
        if (doneData) break;
      }
      try { await reader.cancel(); } catch { /* 忽略 */ }
      check('收到 meta 事件', events.includes('meta'), events.join(','));
      check('收到 3 个 section 事件（三个详情板块）', events.filter((e) => e === 'section').length === 3, events.join(','));
      check('收到 overview 事件（总览最后生成）', events.includes('overview'));
      check('overview 事件排在 section 之后', events.lastIndexOf('section') < events.indexOf('overview'), events.join(','));
      check('收到 done 事件并携带 reportId', Boolean(doneData && doneData.reportId));
      reportId = doneData && doneData.reportId;
    }

    /* ---------- 报告快照 ---------- */
    console.log('\n[5] 报告快照与分享链接');
    const rep = await (await fetch(`${BASE}/api/report/${reportId}`)).json();
    check('报告可按 ID 读取', rep.ok && rep.data && rep.data.id === reportId);
    check('报告含四大板块', rep.ok && rep.data.overview && rep.data.sections.length === 3);
    check('板块顺序为 好生意 → 好价格 → 风险排雷',
      rep.ok && JSON.stringify(rep.data.sections.map((s) => s.key)) === JSON.stringify(['good_business', 'good_price', 'risk_scan']));
    check('报告含免责声明与数据来源', rep.ok && rep.data.disclaimer.includes('不构成任何投资建议') && rep.data.sources.length > 0);

    const shortLink = await fetch(`${BASE}/report/${reportId}`, { redirect: 'manual' });
    check('分享短链 302跳转到 report.html', shortLink.status === 302 && String(shortLink.headers.get('location')).includes('report.html?id='),
      `status=${shortLink.status} location=${shortLink.headers.get('location')}`);

    const badId = await fetch(`${BASE}/api/report/notavalidid`);
    check('非法报告 ID 被拒绝（400）', badId.status === 400);
    const notFound = await fetch(`${BASE}/api/report/r_${'a'.repeat(24)}`);
    check('不存在的报告返回 404', notFound.status === 404);

    /* ---------- 缓存复用不消耗配额 ---------- */
    console.log('\n[6] 缓存复用与限流');
    const again = await (await fetch(`${BASE}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Device-Id': 'e2e-device-1' },
      body: JSON.stringify({ symbol: '600519.SH', depth: 'deep' }),
    })).json();
    check('重复分析命中缓存且不消耗配额', again.cached === true && again.quotaConsumed === false, JSON.stringify(again));

    // 限流：本次配置每分钟 3 次，用不同标的连续请求触发
    const symbols = ['000858.SZ', '601318.SH', '600036.SH', '000333.SZ', '300750.SZ', '600276.SH'];
    let limited = null;
    const trace = [];
    for (const s of symbols) {
      const res = await fetch(`${BASE}/api/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Device-Id': 'e2e-device-2' },
        body: JSON.stringify({ symbol: s, depth: 'quick' }),
      });
      const body = await res.json().catch(() => ({}));
      trace.push(`${s}:${res.status}${body.cached ? '(cached)' : ''}`);
      if (res.status === 429) {
        limited = body;
        break;
      }
      await sleep(150);
    }
    check('超过每分钟配额后返回 429 并提示等待时间', Boolean(limited && limited.error),
      `请求轨迹 ${trace.join(' → ')}；响应 ${JSON.stringify(limited)}`);

    /* ---------- 规则口径 ---------- */
    console.log('\n[7] 评分口径与风险规则');
    const rules = await (await fetch(`${BASE}/api/rules`)).json();
    check('返回象限阈值与四象限文案', rules.ok && rules.data.quadrant.labels.length === 4);
    check('返回好生意/好价格权重', rules.ok && Object.keys(rules.data.businessWeights).length === 6 && Object.keys(rules.data.priceWeights).length === 6);
    check('返回风险规则清单（≥20 条）', rules.ok && rules.data.riskRules.length >= 20, `实际 ${rules.ok ? rules.data.riskRules.length : 0} 条`);
    check('返回硬红线清单', rules.ok && rules.data.hardRedLines.length >= 5);
    check('声明评分非投资建议', rules.ok && rules.data.statement.includes('不构成投资建议'));

    /* ---------- 安全响应头 ---------- */
    console.log('\n[8] 安全响应头');
    const headRes = await fetch(`${BASE}/index.html`);
    check('设置 X-Content-Type-Options', headRes.headers.get('x-content-type-options') === 'nosniff');
    check('设置 Content-Security-Policy', Boolean(headRes.headers.get('content-security-policy')));
    check('隐藏 X-Powered-By', !headRes.headers.get('x-powered-by'));

    /* ---------- 参数校验 ---------- */
    console.log('\n[9] 入参校验');
    const badSymbol = await fetch(`${BASE}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol: '../../etc/passwd' }),
    });
    check('非法 symbol 被拒绝（400）', badSymbol.status === 400);
    const badQuote = await fetch(`${BASE}/api/quote/abc`);
    check('非法 quote 参数被拒绝（400）', badQuote.status === 400);

    console.log(`\n=== 结果：通过 ${pass} 项，失败 ${fail} 项 ===\n`);
  } catch (e) {
    console.error('\n验证异常：', e.message);
    const tail = serverLog.split('\n').filter((l) => /error|Error|exception/i.test(l)).slice(-6).join('\n');
    if (tail) console.error('服务端错误日志：\n' + tail);
    fail += 1;
  } finally {
    server.kill('SIGTERM');
    await sleep(400);
    if (!server.killed) server.kill('SIGKILL');
  }

  process.exit(fail > 0 ? 1 : 0);
}

main();
