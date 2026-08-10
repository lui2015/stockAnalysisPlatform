'use strict';
/**
 * 风险排雷规则配置（需求 D-6：阈值必须可配置，不得硬编码在逻辑里）
 *
 * 覆盖方式：可在 data/risk-thresholds.json 中提供同名字段覆盖默认值，
 * 便于按行业或市场环境调参而无需改代码。
 */
const fs = require('fs');
const path = require('path');
const config = require('./index');
const logger = require('../utils/logger');

const DEFAULT_THRESHOLDS = {
  // 财务
  goodwillToEquityWarn: 30, // 商誉/净资产(%) 警戒
  goodwillToEquityRed: 50, // 硬红线
  receivableToRevenueWarn: 50, // 应收/营收(%)
  receivableGrowthGapWarn: 20, // 应收增速 - 营收增速(百分点)
  inventoryDaysWarn: 300, // 存货周转天数
  shortDebtToCashRed: 2, // 短期有息负债/货币资金 倍数（硬红线）
  shortDebtToCashWarn: 1, // 警戒倍数
  debtRatioWarn: 70, // 资产负债率(%)，金融/地产行业豁免
  cashToProfitWarn: 0.5, // 经营现金流/净利润
  deductedRatioWarn: 60, // 扣非净利润占比(%)
  minorityEquityWarn: 40, // 少数股东权益/净资产(%)
  roeDeclineYears: 3, // ROE 连续下滑年数

  // 系统性
  marketBelowMA250: true, // 大盘跌破年线视为风险
  marketPositionHighWarn: 85, // 大盘年内位置(%) 过高
  volatilityWarn: 45, // 个股年化波动率(%)

  // 舆论 / 事件
  negativeAnnouncementWarn: 3, // 近 30 天负面公告条数
  pledgeRatioRed: 50, // 股权质押比例(%) 硬红线（需数据支持）

  // 流动性
  floatCapWarnYi: 30, // 流通市值(亿元) 下限
  avgAmountWarnWan: 5000, // 日均成交额(万元) 下限

  // 估值透支
  valuationPercentileWarn: 90, // 估值历史分位(%)
  rise20DaysWarn: 50, // 20 日涨幅(%)
  turnoverRateWarn: 20, // 换手率(%)
};

let thresholds = { ...DEFAULT_THRESHOLDS };

const overrideFile = path.join(config.dataDir, 'risk-thresholds.json');
try {
  if (fs.existsSync(overrideFile)) {
    const raw = JSON.parse(fs.readFileSync(overrideFile, 'utf8'));
    const applied = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k in DEFAULT_THRESHOLDS) {
        thresholds[k] = v;
        applied[k] = v;
      }
    }
    logger.info('已加载风险阈值覆盖配置', applied);
  }
} catch (e) {
  logger.warn('风险阈值覆盖配置加载失败，使用默认值', { error: e.message });
}

const CATEGORY_LABELS = {
  financial: '财务风险',
  systemic: '系统性/大盘风险',
  sentiment: '舆论与事件风险',
  liquidity: '交易与流动性风险',
  valuation: '估值透支风险',
  governance: '公司治理风险',
};

module.exports = { thresholds, DEFAULT_THRESHOLDS, CATEGORY_LABELS, overrideFile };
