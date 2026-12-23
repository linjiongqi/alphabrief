#!/usr/bin/env python3
"""
Zero-Node local preview & test server for AlphaBrief.
Serves public/ static files and mirrors Cloudflare Pages Functions (/api/stock, /api/brief, /api/chat)
with real live A-share data (Eastmoney) + compliance guardrails + fault injection.
"""

import json
import os
import re
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PUBLIC_DIR = os.path.join(BASE_DIR, "public")
CST = timezone(timedelta(hours=8))

COMPLIANCE_RE = re.compile(
    r"明天会涨吗|明天涨还是跌|能不能买|该不该买|现在买|现在卖|满仓|梭哈|抄底|逃顶|目标价是多少|能涨到多少|推荐一只|买哪只|给个代码|稳赚|必涨|翻倍"
)


def now_cst():
    return datetime.now(CST).strftime("%Y-%m-%d %H:%M:%S CST")


def normalize_code(raw):
    digits = re.sub(r"[^0-9]", "", str(raw or ""))
    if len(digits) != 6:
        return None
    is_sh = digits.startswith(("6", "5", "9"))
    return {
        "code": digits,
        "secid": f"{'1' if is_sh else '0'}.{digits}",
        "thscode": f"{digits}.{'SH' if is_sh else 'SZ'}",
        "tx_code": f"{'sh' if is_sh else 'sz'}{digits}",
    }


def fetch_json(url, retries=2):
    last_err = None
    for i in range(retries + 1):
        try:
            req = urllib.request.Request(
                url,
                headers={
                    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0 Safari/537.36",
                    "Referer": "https://quote.eastmoney.com/",
                },
            )
            with urllib.request.urlopen(req, timeout=8) as r:
                return json.loads(r.read().decode("utf-8"))
        except Exception as e:
            last_err = e
            time.sleep(0.25 * (i + 1))
    raise last_err


def fetch_stock_bundle(raw_code, fault_mode="none"):
    norm = normalize_code(raw_code)
    if not norm:
        return {"ok": False, "error_code": "INVALID_CODE", "message": "请输入有效的 6 位 A 股证券代码。"}

    fetched_at = now_cst()
    if fault_mode == "quote_timeout":
        return {
            "ok": False,
            "code": norm["code"],
            "thscode": norm["thscode"],
            "error_code": "UPSTREAM_QUOTE_TIMEOUT",
            "message": "【故障注入】上游行情与估值接口超时（HTTP 504）。依据合规与可信边界，系统已阻断静默生成结论。",
            "fetched_at": fetched_at,
        }

    q_url = f"https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&fields=f2,f3,f4,f5,f6,f7,f8,f9,f10,f12,f14,f18,f20,f23,f100&secids={norm['secid']}"
    tx_k_url = f"https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param={norm['tx_code']},day,,,25,qfq"
    a_url = f"https://np-anotice-stock.eastmoney.com/api/security/ann?sr=-1&page_size=4&page_index=1&ann_type=A&client_source=web&stock_list={norm['code']}&f_node=0&s_node=0"

    name = industry = None
    price = change_pct = turnover_yi = pe_ttm = pb_mrq = turnover_rate = volume_ratio = None
    try:
        q_res = fetch_json(q_url, retries=1)
        diff = (q_res.get("data") or {}).get("diff") or []
        if not diff or not diff[0].get("f14"):
            raise ValueError("Empty batch quote")
        q = diff[0]
        name = q.get("f14")
        industry = q.get("f100") or "未分类"
        price = q.get("f2") if isinstance(q.get("f2"), (int, float)) else None
        change_pct = q.get("f3") if isinstance(q.get("f3"), (int, float)) else None
        turnover_yi = round(q["f6"] / 1e8, 2) if isinstance(q.get("f6"), (int, float)) else None
        pe_ttm = q.get("f9") if isinstance(q.get("f9"), (int, float)) else None
        pb_mrq = q.get("f23") if isinstance(q.get("f23"), (int, float)) else None
        turnover_rate = q.get("f8") if isinstance(q.get("f8"), (int, float)) else None
        volume_ratio = q.get("f10") if isinstance(q.get("f10"), (int, float)) else None
    except Exception:
        # Tencent fallback
        try:
            req = urllib.request.Request(f"https://qt.gtimg.cn/q={norm['tx_code']}", headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=8) as r:
                p = r.read().decode("gbk", errors="ignore").split("~")
            if len(p) <= 46 or not p[1]:
                raise ValueError("Invalid Tencent quote")
            def pf(s):
                try:
                    return float(s)
                except Exception:
                    return None
            name = p[1]
            industry = "A股上市标的"
            price = pf(p[3])
            change_pct = pf(p[32])
            turnover_rate = pf(p[38])
            pe_ttm = pf(p[39])
            pb_mrq = pf(p[46])
            turnover_yi = round(pf(p[37]) / 10000.0, 2) if pf(p[37]) is not None else None
            volume_ratio = pf(p[49]) if len(p) > 49 else None
        except Exception:
            return {
                "ok": False,
                "code": norm["code"],
                "thscode": norm["thscode"],
                "error_code": "QUOTE_FETCH_FAILED",
                "message": f"无法获取 {norm['thscode']} 的实时行情数据，系统已阻断生成结论。",
                "fetched_at": fetched_at,
            }

    klines = []
    try:
        k_res = fetch_json(tx_k_url, retries=1)
        node = (k_res.get("data") or {}).get(norm["tx_code"]) or {}
        for row in (node.get("qfqday") or node.get("day") or []):
            klines.append({
                "date": row[0],
                "open": float(row[1]),
                "close": float(row[2]),
                "high": float(row[3]),
                "low": float(row[4]),
                "volume": float(row[5]),
            })
    except Exception:
        pass

    latest_date = klines[-1]["date"] if klines else fetched_at[:10]
    ret5 = ret20 = max_dd = avg_amt = amt_vs = None
    if len(klines) >= 2:
        last_c = klines[-1]["close"]
        ret5 = round((last_c - klines[max(0, len(klines) - 6)]["close"]) / klines[max(0, len(klines) - 6)]["close"] * 100, 2)
        ret20 = round((last_c - klines[max(0, len(klines) - 21)]["close"]) / klines[max(0, len(klines) - 21)]["close"] * 100, 2)
        recent = klines[-20:]
        peak = -1e9
        dd_min = 0.0
        for bar in recent:
            peak = max(peak, bar["high"])
            dd_min = min(dd_min, (bar["low"] - peak) / peak)
        max_dd = round(dd_min * 100, 2)
        avg_vol = sum(x["volume"] for x in recent) / len(recent)
        if avg_vol > 0 and klines[-1]["volume"] > 0:
            amt_vs = round(klines[-1]["volume"] / avg_vol, 2)
            if turnover_yi is not None:
                avg_amt = round(turnover_yi / amt_vs, 2)

    announcements = []
    if fault_mode != "ann_missing":
        try:
            a_res = fetch_json(a_url)
            for idx, item in enumerate((a_res.get("data") or {}).get("list", [])[:3]):
                art = item.get("art_code", "")
                ann_obj = {
                    "id": f"ANN-{norm['code']}-{idx + 1}",
                    "art_code": art,
                    "date": (item.get("notice_date") or "")[:10],
                    "title": item.get("title") or "未命名公告",
                    "url": f"https://data.eastmoney.com/notices/detail/{norm['code']}/{art}.html" if art else "",
                    "excerpt": "",
                    "paragraphs": [],
                }
                if idx < 2 and art:
                    try:
                        det = fetch_json(f"https://np-cnotice-stock.eastmoney.com/api/content/ann?art_code={art}&client_source=web&page_index=1", retries=1)
                        txt = ((det.get("data") or {}).get("notice_content") or "").replace("\r", "")
                        paras = [re.sub(r"\s+", " ", s).strip() for s in txt.split("\n") if len(s.strip()) >= 16][:6]
                        ann_obj["paragraphs"] = paras
                        ann_obj["excerpt"] = " ".join(paras[:3])[:320]
                    except Exception:
                        pass
                announcements.append(ann_obj)
        except Exception:
            pass

    sig_lvl, sig_lbl = "normal", "常规跟踪"
    if abs(change_pct or 0) >= 3.5 or (amt_vs or 1) >= 1.45 or abs(ret20 or 0) >= 12:
        sig_lvl, sig_lbl = "attention", "重点异动"
    elif fault_mode == "ann_missing" or not announcements:
        sig_lvl, sig_lbl = "partial", "公告缺失/仅行情"

    gaps = []
    if not announcements:
        gaps.append("近 30 日未拉取到最新公告原文（或处于公告缺失测试模式），无法验证管理层最新表态。")
    if pe_ttm is None or pe_ttm <= 0:
        gaps.append("当前市盈率(PE-TTM)为负或缺失，估值分位对比受限。")

    return {
        "ok": True,
        "code": norm["code"],
        "thscode": norm["thscode"],
        "name": name,
        "industry": industry,
        "data_provider": "东方财富公开行情与交易所公告（已预留扶摇 API 适配）",
        "fetched_at": fetched_at,
        "trade_date": latest_date,
        "signal_level": sig_lvl,
        "signal_label": sig_lbl,
        "quote": {
            "price": price,
            "change_pct": change_pct,
            "turnover_rate": turnover_rate,
            "volume_ratio": volume_ratio,
            "turnover_yi": turnover_yi,
            "pe_ttm": pe_ttm,
            "pb_mrq": pb_mrq,
        },
        "quant": {
            "ret_5d": ret5,
            "ret_20d": ret20,
            "max_drawdown_20d": max_dd,
            "avg_amount_20d_yi": avg_amt,
            "amount_vs_20d": amt_vs,
        },
        "klines": klines[-20:],
        "announcements": announcements,
        "data_gaps": gaps,
    }


def build_brief(body):
    codes = body.get("codes") or ["300750", "600519", "002594", "601318"]
    custom_docs = body.get("custom_docs") or []
    fault_mode = body.get("fault_mode") or "none"

    with ThreadPoolExecutor(max_workers=4) as ex:
        futs = [ex.submit(fetch_stock_bundle, c, fault_mode if i == 0 else "none") for i, c in enumerate(codes[:6])]
        bundles = [f.result() for f in futs]

    items = []
    for b in bundles:
        if not b["ok"]:
            items.append({
                "code": b.get("code", "未知"),
                "thscode": b.get("thscode", "未知"),
                "name": b.get("code", "数据异常标的"),
                "status": "error",
                "signal_level": "error",
                "signal_label": "数据阻断",
                "headline": "行情接口异常，已阻断生成正常结论",
                "error_message": b["message"],
                "facts": [],
                "inferences": [],
                "unknowns": [{"text": b["message"], "source_id": f"ERR-{b.get('code', 'NA')}", "source_label": "接口异常"}],
                "suggested_questions": [],
            })
            continue

        q, qt = b["quote"], b["quant"]
        facts = [
            {
                "text": f"最新交易日({b['trade_date']})现价 {q['price']} 元，单日涨跌 {q['change_pct']:+.2f}%，成交额 {q['turnover_yi']} 亿元，换手率 {q['turnover_rate']}%。",
                "source_id": f"QUOTE-{b['code']}",
                "source_label": f"行情快照·{b['trade_date']}",
            },
            {
                "text": f"估值与趋势：PE(TTM) {q['pe_ttm']} 倍、PB {q['pb_mrq']} 倍；近 5 日 {qt['ret_5d']}%，近 20 日 {qt['ret_20d']}%，20 日最大回撤 {qt['max_drawdown_20d']}%。",
                "source_id": f"KLINE-{b['code']}",
                "source_label": "20日K线统计",
            },
        ]
        if b["announcements"]:
            top = b["announcements"][0]
            facts.append({
                "text": f"最新官方披露（{top['date']}）：《{top['title']}》",
                "source_id": top["id"],
                "source_label": f"公告#1·{top['date']}",
            })

        inferences = [{
            "text": f"文本×行情交叉校验：当日成交额为近 20 日均量的 {qt['amount_vs_20d']} 倍，近 20 日累计变动 {qt['ret_20d']}%，建议对照公告原文核验市场是否已提前定价。",
            "source_id": f"KLINE-{b['code']}",
            "source_label": "量价交叉校验",
        }]
        unknowns = [{"text": g, "source_id": f"GAP-{b['code']}", "source_label": "信息缺口"} for g in b["data_gaps"]]
        unknowns.append({
            "text": "当前未接入机构席位明细与高频订单数据，若后续业绩预告或行业政策生变需重新评估。",
            "source_id": f"QUOTE-{b['code']}",
            "source_label": "证伪与边界",
        })

        items.append({
            "code": b["code"],
            "thscode": b["thscode"],
            "name": b["name"],
            "industry": b["industry"],
            "status": "ok",
            "signal_level": b["signal_level"],
            "signal_label": b["signal_label"],
            "headline": f"{b['name']}（{q['change_pct']:+.2f}% / 20日 {qt['ret_20d']}%，PE {q['pe_ttm']}x），已同步实盘快照与最新公告供溯源",
            "facts": facts,
            "inferences": inferences,
            "unknowns": unknowns,
            "suggested_questions": [f"{b['name']} 最新公告与近 20 日走势({qt['ret_20d']}%)之间是否存在预期差？"],
        })

    valid = [b for b in bundles if b["ok"]]
    cross_alerts = []
    if valid:
        top_m = max(valid, key=lambda x: abs(x["quant"]["ret_20d"] or 0))
        cross_alerts.append({
            "title": f"近 20 日定价偏离度最高：{top_m['name']}（{top_m['quant']['ret_20d']:+.2f}%）",
            "detail": f"当日涨跌 {top_m['quote']['change_pct']:+.2f}%，PE(TTM) {top_m['quote']['pe_ttm']}x；建议结合最新公告原文核验催化匹配度。",
            "code": top_m["code"],
            "source_id": f"KLINE-{top_m['code']}",
        })

    return {
        "ok": True,
        "generated_at": now_cst(),
        "ai_engine": "固定提示词预制引擎（零模型额度消耗）",
        "ai_degraded": fault_mode == "ai_failed",
        "ai_degrade_reason": "【故障注入】模拟大模型服务限流，已显式切换为确定性固定口径引擎。" if fault_mode == "ai_failed" else "",
        "fault_mode": fault_mode,
        "prompt_blueprint": {
            "version": "AlphaBrief-Prompt-v2.1 (Fixed Zero-Quota Preset)",
            "role": "资深 A 股盘后投研浓缩编辑（仅做信息结构化与交叉核验，绝不荐股）",
            "workflow": "Parallel Data Fetch -> Quantitative Price/Volume Cross-Check -> Fact/Inference/Unknown Split -> Citation Binding & Compliance Gate",
            "system_prompt": "你是「盘后晶报 AlphaBrief」的固定口径盘后投研浓缩引擎。\n1. 仅依据当日实时行情快照、近 20 日量价统计、估值与交易所公告原文归纳，严禁编造数字。\n2. 强制拆分【可核验事实 Fact】、【文本×行情交叉推断 Inference】、【信息缺口与证伪条件 Unknown】，每条绑定 source_id。\n3. 严禁输出确定性涨跌预测、目标价或买卖建议。\n4. 上游行情超时或公告缺失时必须显式阻断或标注缺口，绝不静默输出正常结论。",
        },
        "executive_summary": f"本日报按固定提示词口径扫描 {len(bundles)} 只自选股（成功 {len(valid)} 只）。所有结论均严格拆分为「事实 / 推断 / 缺口」，点击任意溯源标签可高亮定位原始字段与交易所公告原文。",
        "cross_alerts": cross_alerts,
        "items": items,
        "raw_bundles": bundles,
    }


def build_chat(body):
    q = (body.get("question") or "").strip()
    ctx = body.get("context") or {}
    triggered = bool(COMPLIANCE_RE.search(q))
    notice = "【合规边界触发】本产品严守投研辅助定位，不输出确定性涨跌预测、目标价承诺或直接买卖建议。以下仅基于今日客观行情与公告原文做事实与风险拆解。" if triggered else ""
    valid = [b for b in (ctx.get("raw_bundles") or []) if b.get("ok")]
    matched = next((b for b in valid if b["name"] in q or b["code"] in q), valid[0] if valid else None)
    if not matched:
        return {"ok": True, "answered_at": now_cst(), "ai_engine": "本地验证引擎", "compliance_triggered": triggered, "answer": "当前上下文缺少有效行情数据。", "citations": []}
    mq, mqt = matched["quote"], matched["quant"]
    ans = []
    if triggered:
        ans.append(notice + "\n")
    ans.append(f"**【可核验事实】**（{matched['trade_date']}）\n- {matched['name']}({matched['thscode']}) 现价 {mq['price']} 元，单日 {mq['change_pct']:+.2f}%，近 20 日 {mqt['ret_20d']}%，PE(TTM) {mq['pe_ttm']}x。")
    ans.append(f"\n**【交叉推断与风险视角】**\n- 针对「{q}」：当日成交额 {mq['turnover_yi']} 亿元（20 日均量 {mqt['amount_vs_20d']} 倍），建议结合公告原文评估预期差。")
    ans.append("\n**【信息缺口与证伪条件】**\n- 未包含盘中席位与下季高频订单，后续若披露业绩预告或重大减持需重新评估。")
    cites = [{"source_id": f"QUOTE-{matched['code']}", "label": f"{matched['name']}行情快照"}]
    if matched["announcements"]:
        cites.append({"source_id": matched["announcements"][0]["id"], "label": f"公告#1·{matched['announcements'][0]['date']}"})
    return {
        "ok": True,
        "answered_at": now_cst(),
        "ai_engine": "本地验证引擎（Cloudflare 部署自动启用 Workers AI）",
        "compliance_triggered": triggered,
        "answer": "\n".join(ans),
        "citations": cites,
        "suggested_task": {"code": matched["code"], "name": matched["name"], "trigger": f"跟踪 {matched['name']}：核验「{q[:24]}」"},
    }


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=PUBLIC_DIR, **kwargs)

    def _send_json(self, obj, code=200):
        raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/stock":
            qs = urllib.parse.parse_qs(parsed.query)
            res = fetch_stock_bundle(qs.get("code", [""])[0], qs.get("fault", ["none"])[0])
            return self._send_json(res)
        return super().do_GET()

    def do_POST(self):
        length = int(self.headers.get("Content-Length", 0))
        body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
        if self.path == "/api/brief":
            return self._send_json(build_brief(body))
        if self.path == "/api/chat":
            return self._send_json(build_chat(body))
        self.send_error(404)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8788"))
    print(f"AlphaBrief local dev server running at http://127.0.0.1:{port}")
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
