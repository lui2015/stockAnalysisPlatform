'use strict';
/**
 * 存储层
 * - 首选 SQLite（better-sqlite3），所有查询使用参数绑定（S-3，禁止字符串拼接 SQL）
 * - 若 better-sqlite3 不可用（未编译安装），自动降级为 JSON 文件存储，保证服务可启动
 */
const fs = require('fs');
const path = require('path');
const config = require('../config');
const logger = require('../utils/logger');

fs.mkdirSync(config.dataDir, { recursive: true });

let impl = null;

/* ------------------------- SQLite 实现 ------------------------- */
function createSqliteImpl() {
  const Database = require('better-sqlite3');
  const db = new Database(config.dbFile);
  db.pragma('journal_mode = WAL');

  db.exec(`
    CREATE TABLE IF NOT EXISTS reports (
      id          TEXT PRIMARY KEY,
      symbol      TEXT NOT NULL,
      name        TEXT NOT NULL,
      depth       TEXT NOT NULL,
      created_at  TEXT NOT NULL,
      data_as_of  TEXT,
      biz_score   INTEGER,
      price_score INTEGER,
      risk_level  TEXT,
      payload     TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_reports_symbol ON reports(symbol, created_at DESC);

    CREATE TABLE IF NOT EXISTS analysis_log (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at    TEXT NOT NULL,
      symbol        TEXT,
      depth         TEXT,
      ok            INTEGER,
      total_ms      INTEGER,
      fetch_ms      INTEGER,
      compute_ms    INTEGER,
      model_ms      INTEGER,
      model_calls   INTEGER,
      prompt_tokens INTEGER,
      output_tokens INTEGER,
      degraded      TEXT,
      err           TEXT
    );

    CREATE TABLE IF NOT EXISTS compliance_log (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      symbol     TEXT,
      section    TEXT,
      kind       TEXT,
      original   TEXT,
      rewritten  TEXT
    );
  `);

  const stmtInsertReport = db.prepare(
    `INSERT OR REPLACE INTO reports
     (id,symbol,name,depth,created_at,data_as_of,biz_score,price_score,risk_level,payload)
     VALUES (@id,@symbol,@name,@depth,@created_at,@data_as_of,@biz_score,@price_score,@risk_level,@payload)`
  );
  const stmtGetReport = db.prepare('SELECT payload FROM reports WHERE id = ?');
  const stmtLatestBySymbol = db.prepare(
    'SELECT payload, created_at FROM reports WHERE symbol = ? ORDER BY created_at DESC LIMIT 1'
  );
  const stmtList = db.prepare(
    `SELECT id,symbol,name,created_at,biz_score,price_score,risk_level
     FROM reports ORDER BY created_at DESC LIMIT ?`
  );
  const stmtLog = db.prepare(
    `INSERT INTO analysis_log
     (created_at,symbol,depth,ok,total_ms,fetch_ms,compute_ms,model_ms,model_calls,prompt_tokens,output_tokens,degraded,err)
     VALUES (@created_at,@symbol,@depth,@ok,@total_ms,@fetch_ms,@compute_ms,@model_ms,@model_calls,@prompt_tokens,@output_tokens,@degraded,@err)`
  );
  const stmtCompliance = db.prepare(
    `INSERT INTO compliance_log (created_at,symbol,section,kind,original,rewritten)
     VALUES (@created_at,@symbol,@section,@kind,@original,@rewritten)`
  );
  const stmtTodayStats = db.prepare(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN ok=1 THEN 1 ELSE 0 END) AS ok_count,
            SUM(COALESCE(model_calls,0)) AS model_calls,
            SUM(COALESCE(prompt_tokens,0)+COALESCE(output_tokens,0)) AS tokens
     FROM analysis_log WHERE substr(created_at,1,10) = ?`
  );

  // ---- 自选表（watchlist） ----
  db.exec(`
    CREATE TABLE IF NOT EXISTS watchlist (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      added_at INTEGER NOT NULL DEFAULT (unixepoch()),
      UNIQUE(symbol)
    )
  `);
  const stmtWatchAdd = db.prepare(
    'INSERT OR IGNORE INTO watchlist (symbol, name, added_at) VALUES (@symbol, @name, unixepoch())'
  );
  const stmtWatchRemove = db.prepare('DELETE FROM watchlist WHERE symbol = ?');
  const stmtWatchCheck = db.prepare('SELECT id FROM watchlist WHERE symbol = ? LIMIT 1');
  const stmtWatchList = db.prepare(
    'SELECT symbol, name, added_at FROM watchlist ORDER BY added_at DESC'
  );

  return {
    kind: 'sqlite',
    saveReport(report) {
      stmtInsertReport.run({
        id: report.id,
        symbol: report.symbol,
        name: report.name,
        depth: report.depth,
        created_at: report.createdAt,
        data_as_of: report.dataAsOf || null,
        biz_score: report.overview?.scores?.business ?? null,
        price_score: report.overview?.scores?.price ?? null,
        risk_level: report.overview?.riskLevel ?? null,
        payload: JSON.stringify(report),
      });
    },
    getReport(id) {
      const row = stmtGetReport.get(id);
      return row ? JSON.parse(row.payload) : null;
    },
    getLatestBySymbol(symbol) {
      const row = stmtLatestBySymbol.get(symbol);
      return row ? JSON.parse(row.payload) : null;
    },
    listReports(limit = 20) {
      return stmtList.all(limit).map((r) => ({
        id: r.id,
        symbol: r.symbol,
        name: r.name,
        createdAt: r.created_at,
        scores: { business: r.biz_score, price: r.price_score },
        riskLevel: r.risk_level,
      }));
    },
    logAnalysis(rec) {
      stmtLog.run({
        created_at: new Date().toISOString(),
        symbol: rec.symbol || null,
        depth: rec.depth || null,
        ok: rec.ok ? 1 : 0,
        total_ms: rec.totalMs?? null,
        fetch_ms: rec.fetchMs ?? null,
        compute_ms: rec.computeMs ?? null,
        model_ms: rec.modelMs ?? null,
        model_calls: rec.modelCalls ?? null,
        prompt_tokens: rec.promptTokens ?? null,
        output_tokens: rec.outputTokens ?? null,
        degraded: rec.degraded ? JSON.stringify(rec.degraded) : null,
        err: rec.err ? String(rec.err).slice(0, 500) : null,
      });
    },
    logCompliance(rec) {
      stmtCompliance.run({
        created_at: new Date().toISOString(),
        symbol: rec.symbol || null,
        section: rec.section || null,
        kind: rec.kind || null,
        original: (rec.original || '').slice(0, 500),
        rewritten: (rec.rewritten || '').slice(0, 500),
      });
    },
    todayStats() {
      const day = new Date().toISOString().slice(0, 10);
      const r = stmtTodayStats.get(day) || {};
      return {
        total: r.total || 0,
        okCount: r.ok_count || 0,
        modelCalls: r.model_calls || 0,
        tokens: r.tokens || 0,
      };
    },
    // ---- 自选 CRUD ----
    watchAdd(symbol, name) {
      stmtWatchAdd.run({ symbol, name: name || '' });
      return true;
    },
    watchRemove(symbol) {
      stmtWatchRemove.run(symbol);
      return true;
    },
    watchCheck(symbol) {
      return !!stmtWatchCheck.get(symbol);
    },
    watchList() {
      return stmtWatchList.all();
    },
  };
}

/* ---------------------- JSON 文件降级实现 ---------------------- */
function createFileImpl() {
  const reportsDir = path.join(config.dataDir, 'reports');
  const logFile = path.join(config.dataDir, 'analysis-log.jsonl');
  const complianceFile = path.join(config.dataDir, 'compliance-log.jsonl');
  fs.mkdirSync(reportsDir, { recursive: true });

  const safeId = (id) => /^[A-Za-z0-9_-]{6,64}$/.test(id);

  return {
    kind: 'file',
    saveReport(report) {
      if (!safeId(report.id)) throw new Error('非法报告 ID');
      fs.writeFileSync(path.join(reportsDir, `${report.id}.json`), JSON.stringify(report), 'utf8');
    },
    getReport(id) {
      if (!safeId(id)) return null;
      const f = path.join(reportsDir, `${id}.json`);
      if (!fs.existsSync(f)) return null;
      try {
        return JSON.parse(fs.readFileSync(f, 'utf8'));
      } catch {
        return null;
      }
    },
    listAll() {
      return fs
        .readdirSync(reportsDir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => {
          try {
            return JSON.parse(fs.readFileSync(path.join(reportsDir, f), 'utf8'));
          } catch {
            return null;
          }
        })
        .filter(Boolean)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    },
    getLatestBySymbol(symbol) {
      return this.listAll().find((r) => r.symbol === symbol) || null;
    },
    listReports(limit = 20) {
      return this.listAll()
        .slice(0, limit)
        .map((r) => ({
          id: r.id,
          symbol: r.symbol,
          name: r.name,
          createdAt: r.createdAt,
          scores: r.overview?.scores || {},
          riskLevel: r.overview?.riskLevel,
        }));
    },
    logAnalysis(rec) {
      fs.appendFileSync(logFile, `${JSON.stringify({ t: new Date().toISOString(), ...rec })}\n`);
    },
    logCompliance(rec) {
      fs.appendFileSync(
        complianceFile,
        `${JSON.stringify({ t: new Date().toISOString(), ...rec })}\n`
      );
    },
    todayStats() {
      if (!fs.existsSync(logFile)) return { total: 0, okCount: 0, modelCalls: 0, tokens: 0 };
      const day = new Date().toISOString().slice(0, 10);
      let total = 0;
      let okCount = 0;
      let modelCalls = 0;
      let tokens = 0;
      for (const line of fs.readFileSync(logFile, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          const r = JSON.parse(line);
          if (!String(r.t).startsWith(day)) continue;
          total += 1;
          if (r.ok) okCount += 1;
          modelCalls += r.modelCalls || 0;
          tokens += (r.promptTokens || 0) + (r.outputTokens || 0);
        } catch {
          /* 跳过坏行 */
        }
      }
      return { total, okCount, modelCalls, tokens };
    },
  };
}

try {
  impl = createSqliteImpl();
  logger.info('存储层已就绪', { kind: 'sqlite', file: config.dbFile });
} catch (e) {
  impl = createFileImpl();
  logger.warn('better-sqlite3 不可用，已降级为 JSON 文件存储', { reason: e.message });
}

module.exports = impl;
