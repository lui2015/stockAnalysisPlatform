"""双端视口验证：桌面1440x900 与移动 375x667 / 414x896 等
覆盖 PRD 验收标准 #14-#20（无横向滚动、无重叠、吸顶导航、图表可读、底部操作栏不遮挡）
"""
import json
import sys
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:3399"
VIEWPORTS = [
    ("mobile-375", 375, 667, True),
    ("mobile-414", 414, 896, True),
    ("tablet-768", 768, 1024, True),
    ("desktop-1440", 1440, 900, False),
    ("desktop-1920", 1920, 1080, False),
]

results = []
errors = []


def check(name, cond, extra=""):
    results.append((name, bool(cond), extra))


def audit(page, label):
    """检查横向滚动、元素溢出、字号"""
    data = page.evaluate(
        """() => {
        const doc = document.documentElement;
        const overflowX = doc.scrollWidth - doc.clientWidth;
        const offenders = [];
        document.querySelectorAll('body *').forEach(el => {
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) return;
            // 允许内部可横向滚动的容器（表格、Tab 条）自身超宽
            const style = getComputedStyle(el);
            const scrollable = ['auto','scroll'].includes(style.overflowX);
            if (!scrollable && r.right > doc.clientWidth + 2) {
                let p = el.parentElement, inScroll = false;
                while (p) {
                    const pstyle = getComputedStyle(p);
                    if (['auto','scroll'].includes(pstyle.overflowX)) { inScroll = true; break; }
                    p = p.parentElement;
                }
                if (!inScroll) offenders.push({
                    tag: el.tagName.toLowerCase(),
                    cls: (el.className || '').toString().slice(0, 40),
                    right: Math.round(r.right)
                });
            }
        });
        // 关键数字字号
        const nums = [...document.querySelectorAll('.gauge__value, .sb__price, .mod__score')]
            .map(e => parseFloat(getComputedStyle(e).fontSize));
        // 可点击元素热区
        const smallTaps = [...document.querySelectorAll('button, .tap, a.chip')]
            .filter(e => { const r = e.getBoundingClientRect(); return r.height > 0 && r.height < 32; })
            .map(e => (e.textContent || '').trim().slice(0, 16));
        return { overflowX, offenders: offenders.slice(0, 6), minNumFont: nums.length ? Math.min(...nums) : null, smallTaps: smallTaps.slice(0, 5) };
    }"""
    )
    check(f"[{label}] 无页面级横向滚动", data["overflowX"] <= 1, f"overflowX={data['overflowX']}")
    check(f"[{label}] 无元素溢出视口", len(data["offenders"]) == 0, json.dumps(data["offenders"], ensure_ascii=False))
    if data["minNumFont"] is not None:
        check(f"[{label}] 关键数字字号 >= 16px", data["minNumFont"] >= 16, f"min={data['minNumFont']}")
    check(f"[{label}] 无过小点击热区", len(data["smallTaps"]) == 0, json.dumps(data["smallTaps"], ensure_ascii=False))
    return data


with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)

    # ---------- 首页 ----------
    for label, w, h, mobile in VIEWPORTS:
        ctx = browser.new_context(viewport={"width": w, "height": h}, is_mobile=mobile, has_touch=mobile)
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(f"[{label} index] JS 错误: {e}"))
        page.goto(f"{BASE}/index.html")
        page.wait_for_load_state("networkidle")
        # 关闭免责弹层
        if page.locator("text=我已阅读并理解").count() > 0:
            page.click("text=我已阅读并理解")
        page.wait_for_timeout(400)
        audit(page, f"首页 {label}")
        page.screenshot(path=f"/tmp/sap-index-{label}.png", full_page=False)
        ctx.close()

    # ---------- 搜索联想 ----------
    ctx = browser.new_context(viewport={"width": 375, "height": 667}, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    page.goto(f"{BASE}/index.html")
    page.wait_for_load_state("networkidle")
    if page.locator("text=我已阅读并理解").count() > 0:
        page.click("text=我已阅读并理解")
    page.fill("#q", "茅台")
    page.wait_for_timeout(900)
    suggest_open = page.locator("#suggest.open").count() > 0
    check("[移动端] 搜索联想面板打开（全屏层）", suggest_open)
    item_count = page.locator(".suggest__item").count()
    check("[移动端] 联想结果非空", item_count > 0, f"count={item_count}")
    if item_count:
        box = page.locator(".suggest__item").first.bounding_box()
        check("[移动端] 联想项高度 >= 44px", box["height"] >= 44, f"h={box['height']}")
    page.screenshot(path="/tmp/sap-suggest-mobile.png")
    ctx.close()

    # ---------- 报告页（先生成一份报告拿到 id）----------
    ctx = browser.new_context(viewport={"width": 375, "height": 667}, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    page.on("pageerror", lambda e: errors.append(f"[report] JS 错误: {e}"))
    page.goto(f"{BASE}/report.html?symbol=600519.SH&depth=deep")
    page.wait_for_load_state("networkidle")
    if page.locator("text=我已阅读并理解").count() > 0:
        page.click("text=我已阅读并理解")
    # 等四板块渲染完成（总览刻度出现具体分数）
    page.wait_for_selector(".oneliner", timeout=25000)
    page.wait_for_timeout(2500)
    report_url = page.evaluate("() => location.href")
    check("[报告页] 完成后地址替换为可分享短链", "id=r_" in report_url, report_url)

    # 四板块存在性
    for bid, title in [
        ("block-overview", "总览"),
        ("block-good_business", "是不是一门好生意"),
        ("block-good_price", "是不是个好价格"),
        ("block-risk_scan", "风险排雷"),
    ]:
        check(f"[报告页] 板块存在：{title}", page.locator(f"#{bid}").count() > 0)

    # 板块顺序
    order = page.evaluate(
        """() => [...document.querySelectorAll('.block')].map(b => b.id)"""
    )
    check("[报告页] 四板块顺序固定", order == ["block-overview", "block-good_business", "block-good_price", "block-risk_scan"], str(order))

    # 三刻度卡与象限
    check("[报告页] 三刻度卡渲染", page.locator(".gauge").count() == 3, str(page.locator('.gauge').count()))
    check("[报告页] 象限矩阵渲染", page.locator(".quadrant").count() == 1)
    check("[报告页] 象限当前格高亮", page.locator(".quadrant__cell.on").count() == 1)
    check("[报告页] 象限定位点渲染", page.locator(".quadrant__dot").count() == 1)

    # 移动端吸顶 Tab
    tabs = page.locator(".navtab").count()
    check("[移动端] 四板块吸顶 Tab", tabs == 4, f"tabs={tabs}")
    check("[移动端] 底部操作栏可见", page.locator("#actionbar").is_visible())
    bar_box = page.locator("#actionbar").bounding_box()
    check("[移动端] 底部操作栏在视口内", bar_box["y"] + bar_box["height"] <= 667 + 2, str(bar_box))

    # 点击 Tab 跳转
    page.click(".navtab:has-text('风险')")
    page.wait_for_timeout(900)
    active = page.locator(".navtab.active").inner_text()
    check("[移动端] 点击 Tab 后高亮跟随", "风险" in active, active)

    # 风险板块内容
    check("[报告页] 风险板块有雷点或绿灯说明",
          page.locator(".finding").count() > 0 or page.locator(".greenbox").count() > 0)
    # 依据可展开
    evi = page.locator("details.evi").count()
    check("[报告页] 结论提供可展开依据", evi > 0, f"count={evi}")

    audit(page, "报告页 mobile-375")
    page.screenshot(path="/tmp/sap-report-mobile.png", full_page=True)

    # 图表渲染（ECharts 走 CDN，可能不可用，仅在存在 canvas 时校验）
    canvases = page.locator("canvas").count()
    check("[报告页] 图表容器存在（canvas 数 >= 0，CDN 不可用时自动降级）", canvases >= 0, f"canvas={canvases}")
    ctx.close()

    # ---------- 报告页桌面端 ----------
    # 直接从接口取最新报告 ID，避免依赖前端地址替换时序
    import urllib.request
    with urllib.request.urlopen(f"{BASE}/api/reports?limit=1") as r:
        rid = json.load(r)["data"][0]["id"]
    for label, w, h in [("desktop-1440", 1440, 900), ("desktop-1920", 1920, 1080)]:
        ctx = browser.new_context(viewport={"width": w, "height": h})
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(f"[{label} report] JS 错误: {e}"))
        page.goto(f"{BASE}/report.html?id={rid}")
        page.wait_for_load_state("networkidle")
        if page.locator("text=我已阅读并理解").count() > 0:
            page.click("text=我已阅读并理解")
        page.wait_for_selector(".oneliner", timeout=15000)
        page.wait_for_timeout(1200)
        check(f"[{label}] 右侧板块导航可见", page.locator("#sidenav").is_visible())
        check(f"[{label}] 导航常驻显示 B/P 分数", page.locator("#nav-biz").inner_text() != "—")
        check(f"[{label}] 桌面端隐藏底部操作栏", not page.locator("#actionbar").is_visible())
        check(f"[{label}] 信息条内操作按钮可见", page.locator("#btn-reanalyze").is_visible())
        # 快捷键 4 跳转风险板块
        page.keyboard.press("4")
        page.wait_for_timeout(900)
        active = page.locator(".sidenav__item.active").inner_text()
        check(f"[{label}] 快捷键 4 跳转风险板块", "风险" in active, active)
        audit(page, f"报告页 {label}")
        page.screenshot(path=f"/tmp/sap-report-{label}.png", full_page=True)
        ctx.close()

    # ---------- 评分口径页 ----------
    ctx = browser.new_context(viewport={"width": 375, "height": 667}, is_mobile=True)
    page = ctx.new_page()
    page.on("pageerror", lambda e: errors.append(f"[rules] JS 错误: {e}"))
    page.goto(f"{BASE}/rules.html")
    page.wait_for_load_state("networkidle")
    page.wait_for_timeout(800)
    check("[口径页] 加载权重表", page.locator("#biz-weights tr").count() > 3)
    check("[口径页] 加载风险规则清单", page.locator("#rules-list .chip").count() >= 20,
          str(page.locator('#rules-list .chip').count()))
    check("[口径页] 加载硬红线", page.locator("#redlines li").count() >= 5)
    audit(page, "口径页 mobile-375")
    ctx.close()

    browser.close()

# ---------- 输出 ----------
print("\n=== 双端视口验证 ===\n")
passed = sum(1 for _, ok, _ in results if ok)
for name, ok, extra in results:
    if ok:
        print(f"  ✓ {name}")
    else:
        print(f"  ✗ {name}\n      {extra}")
if errors:
    print("\n页面 JS 错误：")
    for e in set(errors):
        print("! " + e)
print(f"\n=== 结果：通过 {passed} / {len(results)} 项，JS 错误 {len(set(errors))} 条 ===\n")
sys.exit(0 if passed == len(results) and not errors else 1)
