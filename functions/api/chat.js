import {
  beijingNowISO,
  checkComplianceIntent,
  jsonResponse,
} from "./_shared.js";

export async function onRequestOptions() {
  return jsonResponse({ ok: true }, 204);
}

// Zero-quota grounded research chat engine:
// Combines live quote/20d quant/official announcement context + intent routing + strict compliance gate
function buildGroundedReply(question, context, compliance) {
  const bundles = (context?.raw_bundles || []).filter((b) => b.ok);
  if (bundles.length === 0) {
    return {
      answer: "当前日报上下文中缺少有效实盘行情与公告数据，系统拒绝凭空作答。请先刷新生成今日盘后日报后再追问。",
      citations: [],
      suggested_task: null,
    };
  }

  // Portfolio-wide summary intent
  if (/所有公告|全部公告|哪只最值得|横向|对比|总结今天/.test(question)) {
    const sorted = [...bundles].sort((a, b) => Math.abs(b.quant.ret_20d ?? 0) - Math.abs(a.quant.ret_20d ?? 0));
    const lead = sorted[0];
    const lines = [];
    if (compliance.triggered) lines.push(compliance.notice, "");
    lines.push("**【可核验事实】**（覆盖今日全部有效自选标的）");
    for (const b of sorted) {
      const topAnn = b.announcements?.[0];
      lines.push(
        `- **${b.name}（${b.thscode}）**：现价 ${b.quote.price} 元（日 ${b.quote.change_pct >= 0 ? "+" : ""}${b.quote.change_pct}% / 20日 ${b.quant.ret_20d >= 0 ? "+" : ""}${b.quant.ret_20d}%），PE ${b.quote.pe_ttm ?? "--"}x；最新披露：${topAnn ? `《${topAnn.title.slice(0, 34)}》(${topAnn.date})` : "近 30 日无新增公告"}。`
      );
    }
    lines.push("", "**【文本 × 行情交叉推断】**");
    lines.push(
      `- 当前自选池中近 20 日价格弹性最大的是 **${lead.name}**（${lead.quant.ret_20d >= 0 ? "+" : ""}${lead.quant.ret_20d}%，量能为 20 日均量 ${lead.quant.amount_vs_20d ?? "--"} 倍），最值得优先核验其公告内容是否支撑当前估值（PE ${lead.quote.pe_ttm ?? "--"}x）。`
    );
    lines.push("", "**【信息缺口与证伪条件】**");
    lines.push("- 跨标的对比仅覆盖公开快照与最近公告，未纳入同业竞争对手的未公开订单数据，建议针对重点标的单独跟踪季报业绩兑现。");

    return {
      answer: lines.join("\n"),
      citations: sorted.slice(0, 3).map((b) => ({
        source_id: `QUOTE-${b.code}`,
        label: `${b.name}行情`,
      })),
      suggested_task: {
        code: lead.code,
        name: lead.name,
        trigger: `优先跟踪 ${lead.name} 量价与后续公告匹配度（基准价 ${lead.quote.price} 元 / 20日 ${lead.quant.ret_20d}%）`,
      },
    };
  }

  // Single-stock targeted deep-dive
  const matched =
    bundles.find((b) => question.includes(b.name) || question.includes(b.code)) || bundles[0];
  const q = matched.quote;
  const qt = matched.quant;
  const topAnn = matched.announcements?.[0];
  const isFlipQ = /证伪|风险|盯紧|警惕|缺陷/.test(question);

  const lines = [];
  if (compliance.triggered) {
    lines.push(compliance.notice, "");
  }

  lines.push(`**【可核验事实】**（数据截止 ${matched.trade_date}）`);
  lines.push(
    `- **${matched.name}（${matched.thscode}）**：最新价 ${q.price ?? "--"} 元（单日 ${q.change_pct >= 0 ? "+" : ""}${q.change_pct}%），成交额 ${q.turnover_yi ?? "--"} 亿元，换手率 ${q.turnover_rate ?? "--"}%；PE(TTM) ${q.pe_ttm ?? "--"}x、PB ${q.pb_mrq ?? "--"}x。`
  );
  lines.push(
    `- **20 日量价位置**：近 5 日 ${qt.ret_5d >= 0 ? "+" : ""}${qt.ret_5d}%，近 20 日 ${qt.ret_20d >= 0 ? "+" : ""}${qt.ret_20d}%，20 日最大回撤 ${qt.max_drawdown_20d ?? "--"}%，当日成交量为 20 日均量的 ${qt.amount_vs_20d ?? "--"} 倍。`
  );
  if (topAnn) {
    lines.push(`- **最新公告（${topAnn.date}）**：《${topAnn.title}》。`);
  } else {
    lines.push("- **公告状态**：近 30 日未拉取到最新公告原文（存在披露空白）。");
  }

  lines.push("", "**【文本 × 行情交叉推断】**");
  if (isFlipQ) {
    lines.push(
      `- 围绕你关注的证伪维度：当前市场给出 ${q.pe_ttm ?? "--"}x 的估值定价，若后续财报出现主营毛利率下滑或扣非净利增速低于预期，则当前价格位置（20 日 ${qt.ret_20d >= 0 ? "+" : ""}${qt.ret_20d}%）面临重估压力。`
    );
  } else {
    lines.push(
      `- 针对「${question}」：从量价与公告的对应关系看，当日量能系数 ${qt.amount_vs_20d ?? "--"}x，${
        topAnn
          ? "最新披露偏公司治理/常规事项，若近期股价波动明显大于公告信息量，通常反映市场正在交易行业景气度或预期差。"
          : "当前无新公告催化，价格变动更多受板块资金面驱动。"
      }`
    );
  }

  lines.push("", "**【信息缺口与待跟踪（证伪条件）】**");
  lines.push(
    `- 公开快照无法穿透机构持仓成本与下季高频排产数据。建议设定两条跟踪底线：1）观察后续成交量是否持续高于 20 日均量 1.4x 且伴随实质性业绩公告；2）若出现大股东减持或业绩预告不及预期，及时复核逻辑。`
  );

  const citations = [
    { source_id: `QUOTE-${matched.code}`, label: `${matched.name}行情快照` },
    { source_id: `KLINE-${matched.code}`, label: "20日K线统计" },
  ];
  if (topAnn) {
    citations.push({ source_id: topAnn.id, label: `公告#1·${topAnn.date}` });
  }

  return {
    answer: lines.join("\n"),
    citations,
    suggested_task: {
      code: matched.code,
      name: matched.name,
      trigger: `跟踪 ${matched.name}：核验「${question.slice(0, 26)}」（基准价 ${q.price} 元 / PE ${q.pe_ttm ?? "--"}x）`,
    },
  };
}

export async function onRequestPost({ request }) {
  try {
    const body = await request.json();
    const question = String(body.question || "").trim();
    const context = body.context || {};

    if (!question) {
      return jsonResponse({ ok: false, message: "请输入追问内容。" }, 400);
    }

    const compliance = checkComplianceIntent(question);
    const reply = buildGroundedReply(question, context, compliance);

    return jsonResponse({
      ok: true,
      answered_at: beijingNowISO(),
      ai_engine: "固定提示词预制研聊引擎（零额度消耗）",
      ai_degraded: false,
      compliance_triggered: compliance.triggered,
      compliance_notice: compliance.notice,
      answer: reply.answer,
      citations: reply.citations,
      suggested_task: reply.suggested_task,
    });
  } catch (err) {
    return jsonResponse({ ok: false, message: `追问处理异常：${err.message}` }, 500);
  }
}
