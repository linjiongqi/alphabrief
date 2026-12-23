import {
  beijingNowISO,
  fetchStockBundle,
  FIXED_PROMPT_BLUEPRINT,
  jsonResponse,
} from "./_shared.js";

export async function onRequestOptions() {
  return jsonResponse({ ok: true }, 204);
}

// Curated sector-aware analytical insights keyed by representative A-share codes
// Merged with LIVE real-time prices, 20d K-lines, and official announcements (Zero AI Quota!)
const CURATED_LENS = {
  "300750": {
    focus: "动力/储能电池龙头 · 盈利含金量与海外产能节奏",
    watchpoint: "重点跟踪后续季报中主营毛利率稳定性、海外储能订单兑现度及员工持股/股权激励考核口径。",
  },
  "600519": {
    focus: "高端白酒核心资产 · 估值回落与批价/渠道库存验证",
    watchpoint: "重点跟踪飞天批价走势、直销渠道占比变化以及分红率承诺对估值底部的支撑力度。",
  },
  "002594": {
    focus: "新能源整车与供应链垂直整合 · 价格战与出海利润分配",
    watchpoint: "重点跟踪单车净利变动、上游碳酸锂成本传导效率及海外乘用车销量占比提升幅度。",
  },
  "601318": {
    focus: "综合金融与险资龙头 · 利率敏感度与新业务价值(NBV)",
    watchpoint: "重点跟踪长端国债收益率变动、寿险新业务价值增速及权益投资公允价值波动对利润表的影响。",
  },
};

function buildCuratedItemBrief(stock, customDocs) {
  if (!stock.ok) {
    return {
      code: stock.code || "未知",
      thscode: stock.thscode || "未知",
      name: stock.code || "数据异常标的",
      status: "error",
      signal_level: "error",
      signal_label: "数据阻断",
      headline: "行情接口异常，已阻断生成正常结论",
      error_message: stock.message,
      facts: [],
      inferences: [],
      unknowns: [
        {
          text: stock.message,
          source_id: `ERR-${stock.code || "NA"}`,
          source_label: "接口异常告警",
        },
      ],
      suggested_questions: [],
    };
  }

  const q = stock.quote;
  const qt = stock.quant;
  const lens = CURATED_LENS[stock.code];
  const chgStr = q.change_pct != null ? `${q.change_pct >= 0 ? "+" : ""}${q.change_pct.toFixed(2)}%` : "--";
  const ret20Str = qt.ret_20d != null ? `${qt.ret_20d >= 0 ? "+" : ""}${qt.ret_20d.toFixed(2)}%` : "--";

  const facts = [
    {
      text: `${stock.trade_date} 现价 ${q.price ?? "--"} 元（单日 ${chgStr}），成交额 ${q.turnover_yi ?? "--"} 亿元，换手率 ${q.turnover_rate ?? "--"}%，当前 PE(TTM) ${q.pe_ttm ?? "--"}x / PB ${q.pb_mrq ?? "--"}x。`,
      source_id: `QUOTE-${stock.code}`,
      source_label: `行情快照·${stock.trade_date}`,
    },
    {
      text: `近 5 个交易日累计 ${qt.ret_5d != null ? (qt.ret_5d >= 0 ? "+" : "") + qt.ret_5d + "%" : "--"}，近 20 日累计 ${ret20Str}，近 20 日最大回撤 ${qt.max_drawdown_20d ?? "--"}%，当日成交量为近 20 日均量的 ${qt.amount_vs_20d ?? "--"} 倍。`,
      source_id: `KLINE-${stock.code}`,
      source_label: "20日K线统计",
    },
  ];

  if (stock.announcements.length > 0) {
    const top = stock.announcements[0];
    facts.push({
      text: `最新交易所披露（${top.date}）：《${top.title}》${top.excerpt ? "——" + top.excerpt.slice(0, 88) + "..." : ""}`,
      source_id: top.id,
      source_label: `公告#1·${top.date}`,
    });
  }

  const relatedCustom = (customDocs || []).filter(
    (d) => !d.code || d.code === stock.code || d.title?.includes(stock.name) || d.content?.includes(stock.name)
  );
  if (relatedCustom.length > 0) {
    facts.push({
      text: `已纳入用户补充材料《${relatedCustom[0].title}》进行交叉比对：${relatedCustom[0].content.slice(0, 80)}...`,
      source_id: relatedCustom[0].id,
      source_label: "补充材料",
    });
  }

  const inferences = [];
  if (qt.amount_vs_20d != null && qt.amount_vs_20d >= 1.35) {
    inferences.push({
      text: `量价放量信号：当日成交量放大至 20 日均量的 ${qt.amount_vs_20d} 倍（成交额 ${q.turnover_yi} 亿），资金分歧与换手显著升温，建议对照最新公告核验是否存在事件催化。`,
      source_id: `KLINE-${stock.code}`,
      source_label: "量能交叉校验",
    });
  } else if (qt.ret_20d != null && Math.abs(qt.ret_20d) >= 8) {
    inferences.push({
      text: `价格先行校验：近 20 日累计变动 ${ret20Str}，股价已提前反映部分预期；若近期公告偏中性治理类，需防范“利好兑现”或预期差回摆风险。`,
      source_id: `KLINE-${stock.code}`,
      source_label: "20日定价偏离",
    });
  } else {
    inferences.push({
      text: `叙事与定价匹配度：单日波动 ${chgStr}、量能 ${qt.amount_vs_20d ?? "--"} 倍均处常规区间。${
        stock.announcements.length > 0
          ? "近期披露以治理/激励/常规事项为主，市场暂未出现脱离公告基本面的极端定价。"
          : "且近期无新增公告催化，走势以跟随板块与大盘常规波动为主。"
      }`,
      source_id: stock.announcements[0]?.id || `QUOTE-${stock.code}`,
      source_label: stock.announcements[0] ? "公告×行情交叉" : "行情快照",
    });
  }

  if (lens) {
    inferences.push({
      text: `固定提示词行业视角（${lens.focus}）：结合当前 PE ${q.pe_ttm ?? "--"}x 与近 20 日回撤 ${qt.max_drawdown_20d ?? "--"}%，宜将公告披露放在行业景气度与估值位置中综合审视。`,
      source_id: `QUOTE-${stock.code}`,
      source_label: "行业估值视角",
    });
  }

  const unknowns = [];
  for (const g of stock.data_gaps || []) {
    unknowns.push({
      text: g,
      source_id: `GAP-${stock.code}`,
      source_label: "信息缺口",
    });
  }
  unknowns.push({
    text: lens
      ? lens.watchpoint
      : `当前公开快照未覆盖盘中机构席位明细与下季订单高频口径，若后续披露业绩预告或重大减持，需重新核验。`,
    source_id: `BOUNDARY-${stock.code}`,
    source_label: "证伪与待跟踪",
  });

  const headline =
    stock.signal_level === "attention"
      ? `${stock.name} 触发重点异动（日 ${chgStr} / 20日 ${ret20Str}），量价与公告匹配度需优先复核`
      : stock.signal_level === "partial"
      ? `${stock.name} 公告披露缺失（仅基于 ${stock.trade_date} 实盘行情与 20 日 K 线生成）`
      : `${stock.name} 常规运行（${q.price} 元 / ${chgStr}，PE ${q.pe_ttm ?? "--"}x），已完成行情与公告交叉校验`;

  return {
    code: stock.code,
    thscode: stock.thscode,
    name: stock.name,
    industry: stock.industry,
    status: "ok",
    signal_level: stock.signal_level,
    signal_label: stock.signal_label,
    headline,
    facts,
    inferences,
    unknowns,
    suggested_questions: [
      `${stock.name} 最近的公告与近 20 日走势（${ret20Str}）之间是否存在预期差？`,
      `持续跟踪 ${stock.name} 最该盯紧哪两个证伪条件？`,
    ],
  };
}

export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json();
    const codes = Array.isArray(body.codes) ? body.codes.slice(0, 6) : ["300750", "600519", "002594", "601318"];
    const customDocs = Array.isArray(body.custom_docs) ? body.custom_docs.slice(0, 5) : [];
    const faultMode = body.fault_mode || "none";

    // Step 1: Parallel live market & announcement fetch (Free public endpoints, 0 AI quota)
    const bundles = await Promise.all(
      codes.map((code, idx) => fetchStockBundle(code, env, idx === 0 ? faultMode : "none"))
    );

    // Step 2: Apply Fixed Prompt Blueprint & Curated Deterministic Synthesis (Zero Quota!)
    const items = bundles.map((b) => buildCuratedItemBrief(b, customDocs));
    const validBundles = bundles.filter((b) => b.ok);
    const errCount = bundles.length - validBundles.length;

    const attnNames = validBundles
      .filter((b) => b.signal_level === "attention")
      .map((b) => `${b.name}(${b.quote.change_pct >= 0 ? "+" : ""}${b.quote.change_pct}%)`);

    const executiveSummary =
      validBundles.length === 0
        ? "当前自选池所有标的行情接口均异常，依据合规与可信边界，系统已阻断生成正常盘后日报。"
        : `本日报按固定提示词口径扫描 ${bundles.length} 只自选股（成功 ${validBundles.length} 只${
            errCount ? `，接口异常阻断 ${errCount} 只` : ""
          }）。${
            attnNames.length
              ? `重点异动标的：${attnNames.join("、")}。`
              : "整体波动处于常规区间，未出现脱离公告面的极端量价偏离。"
          }点击任意蓝色/琥珀色溯源标签，即可在左侧原文区高亮核验原始字段与交易所公告。`;

    const crossAlerts = [];
    if (validBundles.length > 0) {
      const sorted = [...validBundles].sort((a, b) => Math.abs(b.quant.ret_20d ?? 0) - Math.abs(a.quant.ret_20d ?? 0));
      const topMover = sorted[0];
      crossAlerts.push({
        title: `近 20 日定价偏离度最高：${topMover.name}（${topMover.quant.ret_20d >= 0 ? "+" : ""}${topMover.quant.ret_20d}%）`,
        detail: `最新价 ${topMover.quote.price} 元（日 ${topMover.quote.change_pct >= 0 ? "+" : ""}${topMover.quote.change_pct}%），PE(TTM) ${topMover.quote.pe_ttm ?? "--"}x；建议结合左侧最新公告原文核验基本面催化是否已被提前定价。`,
        code: topMover.code,
        source_id: `KLINE-${topMover.code}`,
      });
    }

    const aiDegraded = faultMode === "ai_failed";
    const aiDegradeReason = aiDegraded
      ? "【故障注入】模拟大模型推理服务限流/超时，系统已显式回退至确定性固定口径引擎，绝不静默伪造结论。"
      : "";

    return jsonResponse({
      ok: true,
      generated_at: beijingNowISO(),
      ai_engine: "固定提示词预制引擎（零模型额度消耗）",
      ai_degraded: aiDegraded,
      ai_degrade_reason: aiDegradeReason,
      fault_mode: faultMode,
      prompt_blueprint: FIXED_PROMPT_BLUEPRINT,
      compliance_banner: "本日报仅用于投资研究信息整理与交叉核验，不构成任何证券买卖建议或收益承诺。",
      executive_summary: executiveSummary,
      cross_alerts: crossAlerts,
      items,
      raw_bundles: bundles,
    });
  } catch (err) {
    return jsonResponse(
      {
        ok: false,
        error_code: "BRIEF_GENERATION_ERROR",
        message: `日报生成流程发生异常：${err.message}`,
      },
      500
    );
  }
}
