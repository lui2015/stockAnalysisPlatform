# 股票分析平台

输入股票名称或代码，AI 按**四个角度**输出结构化分析报告。全站桌面 Web 与移动 Web 共用一套响应式代码。

> 本平台所有内容由 AI 基于公开数据自动生成，仅供学习、研究与娱乐参考，**不构成任何投资建议**。不提供买卖点、目标价与仓位建议。

需求文档见 [`docs/PRD-股票分析平台.md`](docs/PRD-股票分析平台.md)。

## 四大板块

| # | 板块 | 回答的问题 | 输出 |
| --- | --- | --- | --- |
| 01 | 总览 | 这只股票现在整体是什么情况？ | 一句话定性 + 象限定位 + 三刻度 + 正反结论 + 背离提示 |
| 02 | 是不是一门好生意 | 抛开股价，公司本身值不值得拥有？ | 好生意得分 B（0–100）+ 6 个子模块 + 三优点/三瑕疵 |
| 03 | 是不是个好价格 | 现在这个价位贵不贵、时机顺不顺？ | 好价格得分 P（0–100）+ 估值分位 + 技术位置 + 资金 + 消息面 |
| 04 | 风险排雷 | 有没有我没看见的坑？ | 风险等级（红/黄/绿）+ 雷点清单（四要素齐全） |

**刻意不给单一综合总分**：只给「质地 B / 价格 P / 风险等级」三个独立刻度。一个总分会把「好公司 + 贵价格」这类最需要被看见的矛盾抹平，也更容易被误当成买卖信号。

## 三条核心设计原则

1. **先算后说**：所有数字由后端确定性代码算好，模型只做解读。模型输出中的数字会与计算层结果**回校验**，不一致即丢弃该条结论。
2. **板块正交**：「好生意」的数据切片里**不含任何价格字段**，「好价格」禁止评价公司质地。从数据层面隔离，避免「因为涨了所以是好公司」的循环论证。
3. **风险规则先扫、模型只解释**：雷点由 33 条可审计的阈值规则产出，模型不能自行新增雷点。阈值可配置，支持行业差异化（如银行业高负债、白酒业长存货周期均不误报）。

## 快速开始

```bash
npm install
cp .env.example .env      # 填入模型密钥（不填也能跑，自动降级为规则版分析）
npm start# 默认 http://127.0.0.1:3230
```

不配置模型密钥时，报告仍会完整生成，各板块标注「本板块由指标规则生成」。

### 常用脚本

```bash
npm run test:smoke                # 冒烟测试（演示数据，25 项断言，覆盖 PRD 验收标准）
npm run test:e2e                       # 端到端接口验证（自动起停服务，40 项断言）
npm run check:datasource 600519        # 数据源连通性诊断：看每类数据走哪个源

# 双端视口验证（63 项断言，需要 python3 + playwright）
# 先另起一个服务：PORT=3399 DATA_MODE=mock DATA_DIR=./data/e2e npm start
python3 scripts/viewport-check.py
```

三套测试的覆盖范围见 PRD 附录 C.4。

## 数据源（多源互备）

| 数据 | 优先级 |
| --- | --- |
| 行情快照、K 线、大盘指数 | 腾讯/新浪 → 东方财富 |
| 财务指标、资产负债表、资金流向、公告 | 东方财富 |
| 搜索、同业、热门 | 东方财富 → 腾讯/新浪 |

- 某一源失败自动切换下一源；全部失败时按 `DATA_MODE` 处理。
- 优先级可用 `DS_PRIORITY_QUOTE=sinaTencent,eastmoney` 之类的环境变量覆盖。
- `DATA_MODE`：`auto`（默认，真实源失败回退演示数据并**显著标注**）/ `live`（只用真实源）/ `mock`（纯离线演示）。

## 目录结构

```
server.js                     服务入口（安全响应头、静态资源、分享短链）
src/
  config/       index.js       配置（密钥仅从环境变量读取）
                riskRules.js   风险阈值（支持 data/risk-thresholds.json 覆盖）
  utils/        http.js        安全出网客户端（协议+主机白名单+DNS 后 IP 校验，防 SSRF）
                cache.js       TTL 缓存    num.js 数值工具    logger.js脱敏日志
  db/           index.js       SQLite（参数绑定）；better-sqlite3 不可用时降级为 JSON 文件
  datasource/   index.js       多源互备编排 + 数据完整度统计
                eastmoney.js sinaTencent.js mock.js symbols.js（标的解析/输入校验/本地字典）
  compute/      index.js       计算编排 + 板块数据切片（正交隔离在此完成）
                technical.js均线/MACD/RSI/BOLL/波动率/支撑压力/趋势阶段
                fundamental.js ROE/CAGR/杜邦/现金流匹配 + 好生意打分
                valuation.js   估值历史分位/资金/公告归类 + 好价格打分
  risk/         engine.js      33 条风险规则 + 等级判定
  ai/           orchestrator.js 四板块编排（②③④ 并行 → ① 汇总）
                prompts.js validate.js（JSON+数字回校验）compliance.js（合规改写）
                fallback.js（规则版降级）client.js（模型客户端+日预算熔断）
  routes/api.js  services/taskManager.js（SSE+断线轮询）  middleware/rateLimit.js
public/         index.html report.html rules.html + css/js（原生 JS + ECharts 按需加载）
```

## 主要接口

|方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/search?q=` | 联想搜索（支持名称/代码/拼音首字母） |
| GET | `/api/quote/:symbol` | 行情快照 |
| POST | `/api/analyze` | `{symbol, depth}` → `taskId`；命中缓存直接返回 `reportId` 且不消耗配额 |
| GET | `/api/analyze/:taskId/stream` | SSE：`progress` / `meta` / `section` ×3 / `overview` / `done` / `failed` |
| GET | `/api/analyze/:taskId` | 轮询任务状态（弱网兜底） |
| GET | `/api/report/:id` | 报告快照 JSON |
| GET | `/report/:id` | 分享短链（302 → `report.html?id=`） |
| GET | `/api/rules` | 评分权重、风险规则清单与阈值、硬红线 |
| GET | `/api/health` | 健康检查（`?deep=1` 会真实探测模型） |

**注意**：业务失败事件名为 `failed` 而非 `error`。`EventSource` 的连接关闭本身会派发内建 `error` 事件，二者必须区分，否则已完成的报告会被误判为失败。

## 安全要点

- 出网请求：协议 + 主机白名单，DNS 解析后校验 IP，拒绝回环/私有/链路本地及 9/11/21/30 段，不跟随重定向（防 SSRF）。
- 密钥仅存环境变量，日志自动脱敏，不进入代码库与前端产物。
- SQL 全部参数绑定；用户输入的代码/名称走白名单校验，绝不拼接进任何 shell 命令。
- 前端一律 `textContent` 赋值，不使用 `innerHTML` 注入动态内容；服务端下发 CSP。
- 报告 ID 为随机不可枚举串；限流按 IP + 设备维度，命中缓存不消耗配额；模型调用有日预算熔断。

## 部署（子路径 + PM2）

```bash
npm install --omit=dev
cp .env.example .env && vi .env          # 填写密钥与 PORT
pm2 start ecosystem.config.js && pm2 save
```

nginx 追加 `deploy/nginx-stockAnalysis.conf` 中的片段（**SSE 必须关闭 proxy_buffering**），然后：

```bash
nginx -t && nginx -s reload
```

数据目录 `data/` 含分析报告与日志，部署时**不要整体覆盖运行目录**，仅覆盖源码与静态文件。

## 已知限制

- 一期仅支持 A 股（沪深主板、创业板、科创板、北交所），港股/美股未支持。
- 估值历史分位由「收盘价 ÷ 同期 TTM 每股收益」自算（财报按报告期+45 天生效），与第三方公布值口径可能有差异，差异超15% 会在报告中标注。
- 同业列表在部分数据源下缺少 ROE 与增速，对应子模块会标为「部分数据缺失」。
- 股权质押比例、审计意见类型依赖公告标题关键词识别，属于近似判断，报告中已说明依据来源。
