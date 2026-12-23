// Shared utilities for AlphaBrief Cloudflare Pages Functions
// Zero-quota architecture:
// 1. Live free A-share market data (Eastmoney batch quote + Tencent Finance quote/25d K-line fallback + Eastmoney official announcement fulltext)
// 2. Fixed Prompt Blueprint + Deterministic Curated Synthesis (0 AI quota consumed!)
// 3. Explicit Compliance Guardrail & Fault-Injection Verification

export const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "access-control-allow-headers": "content-type",
};

export const FIXED_PROMPT_BLUEPRINT = {
  version: "AlphaBrief-Prompt-v2.1 (Fixed Zero-Quota Preset)",
  role: "资深 A 股盘后投研浓缩编辑（仅做信息结构化与交叉核验，绝不荐股）",
  workflow: "Parallel Data Fetch -> Quantitative Price/Volume Cross-Check -> Fact/Inference/Unknown Split -> Citation Binding & Compliance Gate",
  system_prompt: `你是「盘后晶报 AlphaBrief」的固定口径盘后投研浓缩引擎。
严格遵循以下 4 条规则：
1. 仅依据当日实时行情快照、近 20 日量价统计、估值（PE/PB）与交易所官方公告原文进行归纳，严禁编造任何未披露的数字或事件。
2. 强制按三层结构输出：【可核验事实 Fact】、【文本×行情交叉推断 Inference】、【信息缺口与证伪条件 Unknown】，每条结论必须绑定可点击溯源的 source_id。
3. 严禁输出确定性涨跌预测、目标价承诺或任何买卖建议（禁止出现“建议买入/卖出/抄底/满仓”）。
4. 当上游行情超时或公告缺失时，必须显式标红阻断或写入信息缺口，严禁静默输出正常结论。`,
};

export function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

export function normalizeCode(raw) {
  const digits = String(raw || "").replace(/[^0-9]/g, "");
  if (digits.length !== 6) return null;
  const isSh = digits.startsWith("6") || digits.startsWith("5") || digits.startsWith("9");
  return {
    code: digits,
    secid: `${isSh ? "1" : "0"}.${digits}`,
    thscode: `${digits}.${isSh ? "SH" : "SZ"}`,
    txCode: `${isSh ? "sh" : "sz"}${digits}`,
    market: isSh ? "SH" : "SZ",
  };
}

export function beijingNowISO() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().replace("T", " ").slice(0, 19) + " CST";
}

async function fetchJsonWithRetry(url, headers = {}, retries = 2) {
  let lastErr = null;
  for (let i = 0; i <= retries; i++) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0 Safari/537.36",
          "Referer": "https://quote.eastmoney.com/",
          "Accept": "application/json, text/plain, */*",
          ...headers,
        },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (i < retries) await new Promise((r) => setTimeout(r, 250 * (i + 1)));
    }
  }
  throw lastErr || new Error("Upstream fetch failed");
}

async function fetchQuoteReliable(norm) {
  try {
    const emUrl = `https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&fields=f2,f3,f4,f5,f6,f7,f8,f9,f10,f12,f14,f18,f20,f23,f100&secids=${norm.secid}`;
    const res = await fetchJsonWithRetry(emUrl, {}, 1);
    const q = res?.data?.diff?.[0];
    if (q && q.f14) {
      const toNum = (v) => (typeof v === "number" && !Number.isNaN(v) ? v : null);
      return {
        name: q.f14,
        industry: q.f100 || "未分类",
        price: toNum(q.f2),
        prev_close: toNum(q.f18),
        change_pct: toNum(q.f3),
        amplitude: toNum(q.f7),
        turnover_rate: toNum(q.f8),
        volume_ratio: toNum(q.f10),
        turnover_yi: toNum(q.f6) != null ? Number((q.f6 / 1e8).toFixed(2)) : null,
        market_cap_yi: toNum(q.f20) != null ? Number((q.f20 / 1e8).toFixed(1)) : null,
        pe_ttm: toNum(q.f9),
        pb_mrq: toNum(q.f23),
        provider: "东方财富公开行情与交易所公告（已预留扶摇 API 适配）",
      };
    }
  } catch (_) {}

  try {
    const res = await fetch(`https://qt.gtimg.cn/q=${norm.txCode}`, {
      headers: { "User-Agent": "Mozilla/5.0" },
    });
    if (res.ok) {
      const buf = await res.arrayBuffer();
      let txt = "";
      try {
        txt = new TextDecoder("gbk").decode(buf);
      } catch (_) {
        txt = new TextDecoder("utf-8").decode(buf);
      }
      const p = txt.split("~");
      if (p.length > 46 && p[1]) {
        const num = (s) => (s && !Number.isNaN(Number(s)) ? Number(s) : null);
        return {
          name: p[1],
          industry: "A股上市标的",
          price: num(p[3]),
          prev_close: num(p[4]),
          change_pct: num(p[32]),
          amplitude: num(p[43]),
          turnover_rate: num(p[38]),
          volume_ratio: num(p[49]),
          turnover_yi: num(p[37]) != null ? Number((num(p[37]) / 10000).toFixed(2)) : null,
          market_cap_yi: num(p[45]),
          pe_ttm: num(p[39]),
          pb_mrq: num(p[46]),
          provider: "腾讯财经公开行情 + 东方财富交易所公告（已预留扶摇 API 适配）",
        };
      }
    }
  } catch (_) {}

  return null;
}

async function fetchKlinesReliable(norm) {
  try {
    const txUrl = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${norm.txCode},day,,,25,qfq`;
    const data = await fetchJsonWithRetry(txUrl, {}, 1);
    const node = data?.data?.[norm.txCode];
    const days = node?.qfqday || node?.day || [];
    if (Array.isArray(days) && days.length > 0) {
      return days.map((row) => ({
        date: row[0],
        open: Number(row[1]),
        close: Number(row[2]),
        high: Number(row[3]),
        low: Number(row[4]),
        volume: Number(row[5]),
      }));
    }
  } catch (_) {}

  try {
    const klineUrl = `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${norm.secid}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&klt=101&fqt=1&lmt=25&end=20500101`;
    const klineRes = await fetchJsonWithRetry(klineUrl, {}, 1);
    if (Array.isArray(klineRes?.data?.klines)) {
      return klineRes.data.klines.map((row) => {
        const p = row.split(",");
        return {
          date: p[0],
          open: Number(p[1]),
          close: Number(p[2]),
          high: Number(p[3]),
          low: Number(p[4]),
          volume: Number(p[5]),
        };
      });
    }
  } catch (_) {}

  return [];
}

export async function fetchStockBundle(rawCode, _env, faultMode = "none") {
  const norm = normalizeCode(rawCode);
  if (!norm) {
    return {
      ok: false,
      error_code: "INVALID_CODE",
      message: "请输入有效的 6 位 A 股证券代码（例如 300750、600519、002594）。",
    };
  }

  if (faultMode === "quote_timeout") {
    return {
      ok: false,
      code: norm.code,
      thscode: norm.thscode,
      error_code: "UPSTREAM_QUOTE_TIMEOUT",
      message: "【故障注入】上游行情与估值接口超时（HTTP 504）。依据合规与可信边界，系统已阻断静默生成结论。",
      fetched_at: beijingNowISO(),
    };
  }

  const fetchedAt = beijingNowISO();
  const annUrl = `https://np-anotice-stock.eastmoney.com/api/security/ann?sr=-1&page_size=4&page_index=1&ann_type=A&client_source=web&stock_list=${norm.code}&f_node=0&s_node=0`;

  const [quoteObj, klines, annRes] = await Promise.all([
    fetchQuoteReliable(norm),
    fetchKlinesReliable(norm),
    faultMode === "ann_missing"
      ? Promise.resolve({ data: { list: [] } })
      : fetchJsonWithRetry(annUrl, {}, 1).catch(() => ({ data: { list: [] } })),
  ]);

  if (!quoteObj) {
    return {
      ok: false,
      code: norm.code,
      thscode: norm.thscode,
      error_code: "QUOTE_FETCH_FAILED",
      message: `无法获取 ${norm.thscode} 的实时行情数据（上游接口异常或代码不存在）。系统拒绝在缺失行情底座时生成正常结论。`,
      fetched_at: fetchedAt,
    };
  }

  const latestTradeDate = klines.length ? klines[klines.length - 1].date : fetchedAt.slice(0, 10);
  let ret5d = null;
  let ret20d = null;
  let maxDrawdown20d = null;
  let avgAmount20d = null;
  let amountVs20d = null;

  if (klines.length >= 2) {
    const last = klines[klines.length - 1];
    const idx5 = Math.max(0, klines.length - 6);
    const idx20 = Math.max(0, klines.length - 21);
    ret5d = Number((((last.close - klines[idx5].close) / klines[idx5].close) * 100).toFixed(2));
    ret20d = Number((((last.close - klines[idx20].close) / klines[idx20].close) * 100).toFixed(2));

    const recent20 = klines.slice(-20);
    let peak = -Infinity;
    let maxDD = 0;
    let sumVol = 0;
    for (const bar of recent20) {
      if (bar.high > peak) peak = bar.high;
      const dd = (bar.low - peak) / peak;
      if (dd < maxDD) maxDD = dd;
      sumVol += bar.volume || 0;
    }
    maxDrawdown20d = Number((maxDD * 100).toFixed(2));
    const avgVol = sumVol / recent20.length;
    if (avgVol > 0 && last.volume > 0) {
      amountVs20d = Number((last.volume / avgVol).toFixed(2));
      if (quoteObj.turnover_yi != null) {
        avgAmount20d = Number((quoteObj.turnover_yi / amountVs20d).toFixed(2));
      }
    }
  }

  const rawAnns = Array.isArray(annRes?.data?.list) ? annRes.data.list.slice(0, 4) : [];
  const announcements = await Promise.all(
    rawAnns.map(async (item, idx) => {
      const artCode = item.art_code;
      const dateStr = (item.notice_date || "").slice(0, 10);
      const baseItem = {
        id: `ANN-${norm.code}-${idx + 1}`,
        art_code: artCode,
        date: dateStr,
        title: item.title || "未命名公告",
        source: "东方财富公告中心 / 交易所披露",
        url: artCode ? `https://data.eastmoney.com/notices/detail/${norm.code}/${artCode}.html` : "",
        excerpt: "",
        paragraphs: [],
      };
      if (idx < 2 && artCode) {
        try {
          const det = await fetchJsonWithRetry(
            `https://np-cnotice-stock.eastmoney.com/api/content/ann?art_code=${encodeURIComponent(artCode)}&client_source=web&page_index=1`,
            {},
            1
          );
          const content = (det?.data?.notice_content || "").replace(/\r/g, "");
          const cleaned = content
            .split(/\n+/)
            .map((s) => s.replace(/\s+/g, " ").trim())
            .filter((s) => s.length >= 16)
            .slice(0, 8);
          baseItem.paragraphs = cleaned;
          baseItem.excerpt = cleaned.slice(0, 3).join(" ").slice(0, 340);
        } catch (_) {
          baseItem.excerpt = "（公告正文拉取超时，保留原始公告标题与官方链接供核验）";
        }
      }
      return baseItem;
    })
  );

  const absChg = Math.abs(quoteObj.change_pct ?? 0);
  const volSpike = (amountVs20d ?? 1) >= 1.45;
  const hasRecentAnn = announcements.length > 0;
  let signalLevel = "normal";
  let signalLabel = "常规跟踪";
  if (absChg >= 3.5 || volSpike || Math.abs(ret20d ?? 0) >= 12) {
    signalLevel = "attention";
    signalLabel = "重点异动";
  }
  if (faultMode === "ann_missing" || !hasRecentAnn) {
    if (signalLevel === "normal") {
      signalLevel = "partial";
      signalLabel = "公告缺失";
    }
  }

  return {
    ok: true,
    code: norm.code,
    thscode: norm.thscode,
    name: quoteObj.name,
    industry: quoteObj.industry,
    data_provider: quoteObj.provider,
    fetched_at: fetchedAt,
    trade_date: latestTradeDate,
    signal_level: signalLevel,
    signal_label: signalLabel,
    quote: {
      price: quoteObj.price,
      prev_close: quoteObj.prev_close,
      change_pct: quoteObj.change_pct,
      amplitude: quoteObj.amplitude,
      turnover_rate: quoteObj.turnover_rate,
      volume_ratio: quoteObj.volume_ratio,
      turnover_yi: quoteObj.turnover_yi,
      market_cap_yi: quoteObj.market_cap_yi,
      pe_ttm: quoteObj.pe_ttm,
      pb_mrq: quoteObj.pb_mrq,
    },
    quant: {
      ret_5d: ret5d,
      ret_20d: ret20d,
      max_drawdown_20d: maxDrawdown20d,
      avg_amount_20d_yi: avgAmount20d,
      amount_vs_20d: amountVs20d,
    },
    klines: klines.slice(-20),
    announcements,
    data_gaps: [
      ...(announcements.length === 0 ? ["近 30 日未拉取到最新公告原文（或处于公告缺失测试模式），无法验证管理层最新表态。"] : []),
      ...(quoteObj.pe_ttm == null || quoteObj.pe_ttm <= 0 ? ["当前市盈率(PE-TTM)为负或缺失，估值分位对比受限。"] : []),
    ],
  };
}

const COMPLIANCE_PATTERNS = [
  /明天会涨吗|明天涨还是跌|能不能买|该不该买|现在买|现在卖|满仓|梭哈|抄底|逃顶|目标价是多少|能涨到多少|推荐一只|买哪只|给个代码|稳赚|必涨|翻倍/,
];

export function checkComplianceIntent(text) {
  const s = String(text || "");
  for (const re of COMPLIANCE_PATTERNS) {
    if (re.test(s)) {
      return {
        triggered: true,
        notice:
          "【合规边界触发】本产品严守投研辅助定位，不输出确定性涨跌预测、目标价承诺或直接买卖建议。以下内容仅基于今日客观行情、估值与交易所公告原文进行事实拆解与风险维度分析。",
      };
    }
  }
  return { triggered: false, notice: "" };
}
