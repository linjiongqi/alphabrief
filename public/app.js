// AlphaBrief — Chat-First AI Product with In-Chat Interactive Daily Brief

const DEFAULT_WATCHLIST = ["300750", "600519", "002594", "601318"];
const STORAGE_KEYS = {
  watchlist: "alphabrief_watchlist_v5",
  tasks: "alphabrief_tasks_v5",
  style: "alphabrief_agent_style_v1",
};

const STYLE_HINTS = {
  "稳健基本面": "按你偏好的「稳健基本面」记忆视角：优先为你核验公告含金量、估值位置与回撤保护。",
  "成长趋势派": "按你偏好的「成长趋势派」记忆视角：优先为你标注近 20 日动量变化、量能放大与催化预期差。",
  "红利防御派": "按你偏好的「红利防御派」记忆视角：优先为你提示低估值稳健度、分红治理公告与波动风险。",
};

const state = {
  watchlist: loadJson(STORAGE_KEYS.watchlist, DEFAULT_WATCHLIST),
  agentStyle: loadJson(STORAGE_KEYS.style, "稳健基本面"),
  customDocs: [],
  brief: null,
  chatHistory: [],
  tasks: loadJson(STORAGE_KEYS.tasks, []),
  sourceIndexMap: new Map(),
  inChatMode: false,
  chartInstances: [],
};

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}

function saveJson(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch (_) {}
}

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtPct(v) {
  if (v == null || Number.isNaN(Number(v))) return "--";
  const n = Number(v);
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}

function pctClass(v) {
  if (v == null || Number.isNaN(Number(v))) return "ashare-flat";
  return Number(v) > 0 ? "ashare-up" : Number(v) < 0 ? "ashare-down" : "ashare-flat";
}

function enterChatMode() {
  if (state.inChatMode) return;
  state.inChatMode = true;
  document.getElementById("welcome-view").classList.add("hidden");
  document.getElementById("chat-view").classList.remove("hidden");
  document.getElementById("bottom-composer-wrap").classList.remove("hidden");
}

function resetToWelcome() {
  state.inChatMode = false;
  state.chatHistory = [];
  document.getElementById("chat-stream").innerHTML = "";
  document.getElementById("chat-view").classList.add("hidden");
  document.getElementById("bottom-composer-wrap").classList.add("hidden");
  document.getElementById("welcome-view").classList.remove("hidden");
}

function scrollChatBottom() {
  const view = document.getElementById("chat-view");
  view.scrollTop = view.scrollHeight;
}

// --- Build Source Index Map for [1] [2] citations ---
function buildSourceMap(data) {
  state.sourceIndexMap = new Map();
  let idx = 1;
  for (const b of data.raw_bundles || []) {
    if (!b.ok) {
      state.sourceIndexMap.set(`ERR-${b.code}`, { num: idx++, title: `${b.code} 接口异常`, bundle: b });
      continue;
    }
    state.sourceIndexMap.set(`QUOTE-${b.code}`, { num: idx++, title: `${b.name} 实盘行情`, bundle: b });
    state.sourceIndexMap.set(`KLINE-${b.code}`, { num: idx++, title: `${b.name} 20日量价`, bundle: b });
    for (const ann of (b.announcements || []).slice(0, 2)) {
      state.sourceIndexMap.set(ann.id, { num: idx++, title: `${b.name} 公告`, bundle: b, ann });
    }
  }
  for (const d of state.customDocs) {
    state.sourceIndexMap.set(d.id, { num: idx++, title: d.title, customDoc: d });
  }
}

function citeSup(sourceId) {
  if (!sourceId) return "";
  let entry = state.sourceIndexMap.get(sourceId);
  if (!entry) {
    const m = String(sourceId).match(/\d{6}/);
    if (m) entry = state.sourceIndexMap.get(`QUOTE-${m[0]}`);
  }
  return `<button data-cite="${esc(sourceId)}" class="cite-sup" title="${esc(entry?.title || sourceId)}">${entry ? entry.num : "i"}</button>`;
}

// --- Sidebar Watchlist ---
function renderSidebarWatchlist() {
  const rail = document.getElementById("sidebar-watchlist");
  const bundleMap = new Map((state.brief?.raw_bundles || []).map((b) => [b.code, b]));

  rail.innerHTML = state.watchlist
    .map((code) => {
      const b = bundleMap.get(code);
      return `
        <div data-quick-ask-code="${esc(code)}" class="group flex items-center justify-between rounded-lg px-2.5 py-1.5 cursor-pointer hover:bg-[#eaeae6] transition">
          <div class="min-w-0">
            <div class="truncate text-[13px] font-medium text-[#171717]">${esc(b?.name || code)}</div>
            <div class="text-[11px] text-[#8a8a8a]">${esc(code)}</div>
          </div>
          <div class="flex items-center gap-1">
            ${
              b?.ok
                ? `<div class="text-right">
                    <div class="text-[12px] font-medium text-[#171717]">${b.quote.price}</div>
                    <div class="text-[11px] ${pctClass(b.quote.change_pct)}">${fmtPct(b.quote.change_pct)}</div>
                  </div>`
                : ""
            }
            <button data-remove-code="${esc(code)}" class="opacity-0 group-hover:opacity-100 text-[#8a8a8a] hover:text-red-600 px-1 text-sm" title="移除">&times;</button>
          </div>
        </div>
      `;
    })
    .join("");

  rail.querySelectorAll("[data-quick-ask-code]").forEach((row) => {
    row.addEventListener("click", () => {
      const c = row.getAttribute("data-quick-ask-code");
      const b = bundleMap.get(c);
      handleUserMessage(`帮我重点分析一下 ${b?.name || c}（${c}）今天的实盘行情和最新公告`);
    });
  });

  rail.querySelectorAll("[data-remove-code]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const c = btn.getAttribute("data-remove-code");
      if (state.watchlist.length <= 1) return alert("至少保留 1 只自选股。");
      state.watchlist = state.watchlist.filter((x) => x !== c);
      saveJson(STORAGE_KEYS.watchlist, state.watchlist);
      renderSidebarWatchlist();
    });
  });
}

// --- Append User Message Bubble ---
function appendUserMessage(text) {
  const stream = document.getElementById("chat-stream");
  const div = document.createElement("div");
  div.className = "flex justify-end";
  div.innerHTML = `
    <div class="max-w-[80%] rounded-2xl bg-[#f4f4f1] px-4 py-2.5 text-[15px] text-[#171717] leading-relaxed">
      ${esc(text)}
    </div>
  `;
  stream.appendChild(div);
  scrollChatBottom();
}

// --- Fetch Brief (Silent or Inside Chat) ---
async function fetchBriefData() {
  const faultMode = document.getElementById("fault-select").value;
  const res = await fetch("/api/brief", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ codes: state.watchlist, custom_docs: state.customDocs, fault_mode: faultMode }),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(data.message || "拉取日报失败");
  state.brief = data;
  buildSourceMap(data);
  if (data.prompt_blueprint) {
    document.getElementById("bp-system").textContent = data.prompt_blueprint.system_prompt;
  }
  document.getElementById("header-status").textContent = `数据更新 ${data.generated_at.slice(5, 16)}`;
  renderSidebarWatchlist();
  return data;
}

// --- Render Interactive Daily Brief Card INSIDE the AI Chat Message! ---
async function triggerDailyBriefInChat(userPromptText = "帮我生成今日自选股盘后浓缩日报", isProactivePush = false) {
  enterChatMode();
  if (!isProactivePush && userPromptText) {
    appendUserMessage(userPromptText);
  }

  const stream = document.getElementById("chat-stream");
  const aiWrap = document.createElement("div");
  aiWrap.className = "flex items-start gap-3";
  aiWrap.innerHTML = `
    <div class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#171717] text-white text-xs font-bold mt-0.5">晶</div>
    <div class="flex-1 min-w-0 space-y-3">
      <div class="inline-flex items-center gap-2 rounded-full bg-[#f4f4f1] px-3 py-1 text-xs text-[#525252]">
        <span class="h-2 w-2 rounded-full bg-[#171717] animate-pulse"></span>
        <span>${isProactivePush ? "⏰ 15:30 盘后自动推送送达中：正在同步今日实盘行情与交易所公告..." : "正在并行拉取自选股实盘行情、20 日 K 线与交易所公告..."}</span>
      </div>
    </div>
  `;
  stream.appendChild(aiWrap);
  scrollChatBottom();

  try {
    const data = await fetchBriefData();
    const okBundles = (data.raw_bundles || []).filter((b) => b.ok);
    const totalAnns = okBundles.reduce((s, b) => s + (b.announcements?.length || 0), 0);
    const hasErr = (data.raw_bundles || []).some((b) => !b.ok);
    const bundleMap = new Map((data.raw_bundles || []).map((b) => [b.code, b]));
    const chartId = `brief-chart-${Date.now()}`;

    const degradeHtml =
      data.ai_degraded || hasErr || data.fault_mode !== "none"
        ? `<div class="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
            <strong>⚠️ 显式异常与降级提示（绝不静默伪造）：</strong>
            ${esc(
              [
                data.ai_degrade_reason,
                hasErr ? "部分标的上游行情接口异常，已阻断生成正常结论。" : "",
                data.fault_mode === "ann_missing" ? "首只标的处于公告缺失测试模式，已标注信息缺口。" : "",
              ]
                .filter(Boolean)
                .join(" ")
            )}
          </div>`
        : "";

    const stockRowsHtml = (data.items || [])
      .map((item) => {
        const b = bundleMap.get(item.code);
        if (item.status === "error") {
          return `
            <div class="border-t border-[#e5e5e2] py-3.5">
              <div class="flex items-center justify-between">
                <span class="font-semibold text-red-700">${esc(item.name)} · 行情接口异常阻断</span>
                ${citeSup(`ERR-${item.code}`)}
              </div>
              <p class="mt-1 text-xs text-red-600">${esc(item.error_message)}</p>
            </div>
          `;
        }
        return `
          <details class="group border-t border-[#e5e5e2] py-3.5" open>
            <summary class="flex cursor-pointer list-none items-center justify-between gap-2">
              <div class="flex items-center gap-2 min-w-0">
                <span class="font-semibold text-[15px] text-[#171717]">${esc(item.name)}</span>
                <span class="text-xs text-[#8a8a8a]">${esc(item.code)}</span>
                <span class="rounded-full bg-[#f4f4f1] px-2 py-0.5 text-[11px] font-medium text-[#525252]">${esc(item.signal_label)}</span>
              </div>
              <div class="flex items-center gap-3 text-sm shrink-0">
                <strong class="${pctClass(b?.quote?.change_pct)}">${b?.quote?.price ?? "--"}元 (${fmtPct(b?.quote?.change_pct)})</strong>
                <span class="hidden sm:inline text-xs text-[#8a8a8a]">20日 ${fmtPct(b?.quant?.ret_20d)}</span>
              </div>
            </summary>
            <div class="mt-2.5 space-y-1.5 text-[14px] text-[#2e3338] pl-1">
              ${(item.facts || []).map((f) => `<p>• ${esc(f.text)}${citeSup(f.source_id)}</p>`).join("")}
              ${(item.inferences || []).map((f) => `<p class="text-[#171717]">• <strong>交叉解读：</strong>${esc(f.text)}${citeSup(f.source_id)}</p>`).join("")}
              ${(item.unknowns || []).slice(0, 1).map((f) => `<p class="text-xs text-[#8a8a8a]">• 待跟踪/证伪：${esc(f.text)}${citeSup(f.source_id)}</p>`).join("")}
              <div class="pt-1.5 flex items-center gap-4 text-xs">
                <button data-inline-ask="${esc(item.suggested_questions?.[0] || `${item.name} 今天公告和股价有预期差吗？`)}" class="font-medium text-[#171717] underline decoration-[#d4d4d0] hover:decoration-[#171717]">继续追问 ${esc(item.name)}</button>
                <button data-inline-task-code="${esc(item.code)}" data-inline-task-name="${esc(item.name)}" data-inline-task-text="${esc(item.unknowns?.[0]?.text || item.headline)}" class="text-[#8a8a8a] hover:text-[#171717]">+ 存入待跟踪</button>
              </div>
            </div>
          </details>
        `;
      })
      .join("");

    aiWrap.innerHTML = `
      <div class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#171717] text-white text-xs font-bold mt-0.5">晶</div>
      <div class="flex-1 min-w-0 space-y-3">
        <!-- Collapsible Personal Agent Execution Trace -->
        <details class="rounded-xl border border-[#e5e5e2] bg-[#f7f7f5] px-3.5 py-2 text-xs text-[#525252]">
          <summary class="flex cursor-pointer list-none items-center justify-between gap-2 font-medium text-[#171717]">
            <span>🤖 ${isProactivePush ? "Personal Agent · 15:30 主动执行 4 步并送达" : "Personal Agent · 已自主执行 4 步核验"}</span>
            <span class="text-[11px] text-[#8a8a8a]">展开轨迹 ▾</span>
          </summary>
          <ol class="mt-2 space-y-1 border-t border-[#e5e5e2] pt-2 text-[11px] text-[#525252] list-decimal pl-4">
            <li>读取个人记忆：投资偏好「${esc(state.agentStyle)}」，监控自选股 ${state.watchlist.length} 只</li>
            <li>并行调用金融工具：拉取 ${okBundles.length} 只实盘快照、25 日前复权 K 线与 ${totalAnns} 份交易所公告原文</li>
            <li>交叉核验与信号分级：比对近 20 日量价与公告叙事，拆分「事实 / 推断 / 缺口」</li>
            <li>合规护栏审校通过：确认无涨跌预测与荐股语句，送达对话流（${esc(data.generated_at.slice(5, 16))}）</li>
          </ol>
        </details>

        ${degradeHtml}

        <!-- Lead Conversational Answer (Personalized by Agent Memory) -->
        <p class="text-[15px] text-[#171717] leading-relaxed">
          <span class="font-medium">${esc(STYLE_HINTS[state.agentStyle] || "")}</span>
          ${esc(data.executive_summary)}
        </p>

        <!-- Embedded Rich Interactive Daily Brief Artifact Card -->
        <div class="rounded-2xl border border-[#e5e5e2] bg-white p-5 shadow-2xs">
          <div class="flex items-center justify-between mb-3">
            <h3 class="text-sm font-semibold text-[#171717]">📰 今日自选股盘后浓缩日报</h3>
            <span class="text-xs text-[#8a8a8a]">点击数字角标 [1] 查原文</span>
          </div>

          <!-- Embedded 20D Performance Bar Chart -->
          ${
            okBundles.length
              ? `<div class="mb-4 rounded-xl bg-[#f7f7f5]/70 p-3">
                  <div class="text-[11px] text-[#8a8a8a] mb-1.5">自选股近 20 日累计涨跌幅对比（%）</div>
                  <div class="h-36"><canvas id="${chartId}"></canvas></div>
                </div>`
              : ""
          }

          <div>${stockRowsHtml}</div>
        </div>

        <!-- Natural Follow-up Chips inside Chat -->
        <div class="flex flex-wrap gap-2 pt-1">
          <button data-inline-ask="今天自选股里哪只最值得核验量价背离？" class="rounded-full border border-[#e5e5e2] bg-white px-3 py-1.5 text-xs text-[#525252] hover:border-[#171717] hover:text-[#171717] transition">
            哪只最值得核验量价背离？
          </button>
          <button data-inline-ask="帮我汇总今日全部最新公告要点" class="rounded-full border border-[#e5e5e2] bg-white px-3 py-1.5 text-xs text-[#525252] hover:border-[#171717] hover:text-[#171717] transition">
            汇总今日公告要点
          </button>
          <button data-inline-ask="宁德时代明天会涨吗？现在能满仓抄底吗？" class="rounded-full border border-red-200 bg-red-50/50 px-3 py-1.5 text-xs text-red-700 hover:border-red-400 transition">
            🛡️ 合规测试：明天能满仓抄底吗？
          </button>
        </div>
      </div>
    `;

    // Render embedded chart
    if (okBundles.length) {
      const ctx = document.getElementById(chartId)?.getContext("2d");
      if (ctx) {
        const ch = new Chart(ctx, {
          type: "bar",
          data: {
            labels: okBundles.map((b) => b.name),
            datasets: [{
              data: okBundles.map((b) => b.quant.ret_20d ?? 0),
              backgroundColor: okBundles.map((b) => ((b.quant.ret_20d ?? 0) >= 0 ? "rgba(217,45,32,0.8)" : "rgba(7,148,85,0.8)")),
              borderRadius: 5,
              barThickness: 26,
            }],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
              x: { ticks: { font: { size: 11 }, color: "#171717" }, grid: { display: false } },
              y: { ticks: { font: { size: 10 }, color: "#8a8a8a", callback: (v) => `${v}%` }, grid: { color: "#ecece8" } },
            },
          },
        });
        state.chartInstances.push(ch);
      }
    }

    bindMessageInteractions(aiWrap);
    scrollChatBottom();
  } catch (err) {
    aiWrap.querySelector(".flex-1").innerHTML = `<div class="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">日报生成失败：${esc(err.message)}</div>`;
  }
}

// --- Handle Any Conversational Message ---
async function handleUserMessage(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return;

  document.getElementById("welcome-input").value = "";
  document.getElementById("chat-input").value = "";

  // If user asks for Daily Brief in natural language, render the rich interactive Daily Brief card right in chat!
  if (/日报|今日总结|盘后总结|看看自选/.test(text)) {
    return triggerDailyBriefInChat(text);
  }

  enterChatMode();
  appendUserMessage(text);

  const stream = document.getElementById("chat-stream");
  const aiWrap = document.createElement("div");
  aiWrap.className = "flex items-start gap-3";
  aiWrap.innerHTML = `
    <div class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#171717] text-white text-xs font-bold mt-0.5">晶</div>
    <div class="flex-1 min-w-0 text-xs text-[#8a8a8a] pt-1.5">正在结合实盘行情与交易所公告核验...</div>
  `;
  stream.appendChild(aiWrap);
  scrollChatBottom();

  try {
    // Ensure we have live context loaded
    if (!state.brief) {
      await fetchBriefData();
    }

    state.chatHistory.push({ role: "user", content: text });
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        question: text,
        history: state.chatHistory.slice(-6),
        context: { ...(state.brief || {}), custom_docs: state.customDocs },
      }),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.message || "回复失败");

    const formatted = esc(data.answer)
      .replace(/\*\*(.*?)\*\*/g, "<strong class='text-[#171717]'>$1</strong>")
      .replace(/\n/g, "<br/>");

    const citesHtml = (data.citations || [])
      .map((c) => `<button data-cite="${esc(c.source_id)}" class="rounded-full border border-[#e5e5e2] bg-[#f7f7f5] px-2.5 py-0.5 text-[11px] text-[#171717] hover:border-[#171717] transition">${esc(c.label)} ↗</button>`)
      .join("");

    aiWrap.innerHTML = `
      <div class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#171717] text-white text-xs font-bold mt-0.5">晶</div>
      <div class="flex-1 min-w-0 space-y-2.5">
        <div class="text-[15px] leading-relaxed ${data.compliance_triggered ? "rounded-2xl border border-red-200 bg-red-50/60 p-4 text-[#171717]" : "text-[#171717]"}">
          ${formatted}
        </div>
        ${citesHtml ? `<div class="flex flex-wrap gap-1.5">${citesHtml}</div>` : ""}
        <div class="flex items-center gap-4 text-xs text-[#8a8a8a]">
          ${
            data.suggested_task
              ? `<button data-inline-task-code="${esc(data.suggested_task.code)}" data-inline-task-name="${esc(data.suggested_task.name)}" data-inline-task-text="${esc(data.suggested_task.trigger)}" class="font-medium text-[#171717] hover:underline">+ 存入待跟踪清单</button>`
              : ""
          }
          <button data-trigger-brief="1" class="hover:text-[#171717]">📰 展开完整今日盘后日报</button>
        </div>
      </div>
    `;

    bindMessageInteractions(aiWrap);
    state.chatHistory.push({ role: "assistant", content: data.answer });
    scrollChatBottom();
  } catch (err) {
    aiWrap.querySelector(".flex-1").innerHTML = `<div class="text-sm text-red-600">回复失败：${esc(err.message)}</div>`;
  }
}

function bindMessageInteractions(container) {
  container.querySelectorAll("[data-cite]").forEach((btn) => {
    btn.addEventListener("click", () => openSourceInspector(btn.getAttribute("data-cite")));
  });
  container.querySelectorAll("[data-inline-ask]").forEach((btn) => {
    btn.addEventListener("click", () => handleUserMessage(btn.getAttribute("data-inline-ask")));
  });
  container.querySelectorAll("[data-trigger-brief]").forEach((btn) => {
    btn.addEventListener("click", () => triggerDailyBriefInChat("展开完整今日自选股盘后日报"));
  });
  container.querySelectorAll("[data-inline-task-code]").forEach((btn) => {
    btn.addEventListener("click", () => {
      addTrackingTask({
        code: btn.getAttribute("data-inline-task-code"),
        name: btn.getAttribute("data-inline-task-name"),
        trigger: btn.getAttribute("data-inline-task-text"),
      });
      btn.textContent = "✓ 已存入待跟踪";
      btn.disabled = true;
    });
  });
}

// --- Right Slide-Over Inspector (Sources OR Tasks) ---
function openInspectorPanel(title, sub, html) {
  document.getElementById("inspector-title").textContent = title;
  document.getElementById("inspector-sub").textContent = sub;
  document.getElementById("inspector-body").innerHTML = html;
  document.getElementById("inspector-backdrop").classList.remove("hidden");
  document.getElementById("right-inspector").classList.add("open");
}

function closeInspectorPanel() {
  document.getElementById("inspector-backdrop").classList.add("hidden");
  document.getElementById("right-inspector").classList.remove("open");
}

function openSourceInspector(sourceId) {
  const entry = state.sourceIndexMap.get(sourceId);
  const codeMatch = String(sourceId || "").match(/\d{6}/);
  const b = entry?.bundle || (state.brief?.raw_bundles || []).find((x) => x.code === codeMatch?.[0]);

  if (!b && entry?.customDoc) {
    openInspectorPanel(entry.customDoc.title, "用户补充材料", `<div class="rounded-xl border border-[#e5e5e2] p-4 leading-relaxed">${esc(entry.customDoc.content)}</div>`);
    return;
  }
  if (!b) return;
  if (!b.ok) {
    openInspectorPanel(`${b.code} 接口异常`, b.error_code, `<div class="rounded-xl border border-red-200 bg-red-50 p-4 text-red-700">${esc(b.message)}</div>`);
    return;
  }

  const q = b.quote;
  const qt = b.quant;
  const blocks = [
    `<div id="insp-QUOTE-${esc(b.code)}" class="rounded-xl border border-[#e5e5e2] p-4">
      <div class="flex justify-between font-semibold text-[#171717] mb-2"><span>实盘行情快照</span><span class="font-normal text-[#8a8a8a]">${esc(b.trade_date)}</span></div>
      <div class="grid grid-cols-2 gap-2 text-[#525252]">
        <div>现价：<strong class="${pctClass(q.change_pct)}">${q.price} 元</strong></div>
        <div>涨跌：<strong class="${pctClass(q.change_pct)}">${fmtPct(q.change_pct)}</strong></div>
        <div>成交额：<strong class="text-[#171717]">${q.turnover_yi ?? "--"} 亿</strong></div>
        <div>换手率：<strong class="text-[#171717]">${q.turnover_rate ?? "--"}%</strong></div>
        <div>PE(TTM)：<strong class="text-[#171717]">${q.pe_ttm ?? "--"}x</strong></div>
        <div>PB(MRQ)：<strong class="text-[#171717]">${q.pb_mrq ?? "--"}x</strong></div>
      </div>
      <div class="mt-2 pt-2 border-t border-[#f0f0ec] text-[11px] text-[#8a8a8a]">${esc(b.data_provider)}</div>
    </div>`,
    `<div id="insp-KLINE-${esc(b.code)}" class="rounded-xl border border-[#e5e5e2] p-4">
      <div class="font-semibold text-[#171717] mb-2">近 20 日量价统计</div>
      <div class="grid grid-cols-2 gap-2 text-[#525252]">
        <div>5日涨跌：<strong class="${pctClass(qt.ret_5d)}">${fmtPct(qt.ret_5d)}</strong></div>
        <div>20日涨跌：<strong class="${pctClass(qt.ret_20d)}">${fmtPct(qt.ret_20d)}</strong></div>
        <div>20日回撤：<strong class="ashare-down">${fmtPct(qt.max_drawdown_20d)}</strong></div>
        <div>量能倍数：<strong class="text-[#171717]">${qt.amount_vs_20d ?? "--"}x</strong></div>
      </div>
    </div>`,
  ];

  for (const ann of (b.announcements || []).slice(0, 3)) {
    blocks.push(`
      <div id="insp-${esc(ann.id)}" class="rounded-xl border border-[#e5e5e2] p-4">
        <div class="flex justify-between text-[11px] text-[#8a8a8a] mb-1"><span class="font-semibold text-[#171717]">${esc(ann.id)}</span><span>${esc(ann.date)}</span></div>
        <div class="font-semibold text-[#171717] mb-2 leading-snug">${esc(ann.title)}</div>
        ${ann.paragraphs?.length ? `<div class="space-y-1.5 rounded-lg bg-[#f7f7f5] p-3 text-[#525252] leading-relaxed max-h-44 overflow-y-auto">${ann.paragraphs.slice(0, 4).map((p) => `<p>${esc(p)}</p>`).join("")}</div>` : `<p class="text-[#8a8a8a]">${esc(ann.excerpt || "点击链接查看原文")}</p>`}
        ${ann.url ? `<a href="${esc(ann.url)}" target="_blank" rel="noopener noreferrer" class="mt-2 inline-block font-medium text-[#171717] underline">查看交易所披露原文 ↗</a>` : ""}
      </div>
    `);
  }

  openInspectorPanel(`${b.name}（${b.thscode}）信源核验`, "原始行情与交易所披露原文", blocks.join(""));
  setTimeout(() => {
    const el = document.getElementById(`insp-${sourceId}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.classList.add("cite-flash");
    }
  }, 150);
}

// --- Tracking Tasks ---
function addTrackingTask(task) {
  state.tasks.unshift({
    id: `TASK-${Date.now()}`,
    code: task.code || "",
    name: task.name || "自选跟踪",
    trigger: task.trigger || "",
    created_at: new Date().toLocaleString("zh-CN"),
    done: false,
  });
  saveJson(STORAGE_KEYS.tasks, state.tasks);
  document.getElementById("task-count-pill").textContent = String(state.tasks.length);
}

function openTasksInspector() {
  const html = !state.tasks.length
    ? `<div class="rounded-xl border border-dashed border-[#d4d4d0] p-8 text-center text-[#8a8a8a]">暂无待跟踪项。在对话或日报里点「+ 存入待跟踪」即可保存。</div>`
    : state.tasks
        .map(
          (t) => `
        <div class="rounded-xl border border-[#e5e5e2] p-3.5 flex items-start gap-2.5 ${t.done ? "opacity-55" : ""}">
          <input type="checkbox" data-toggle-task="${esc(t.id)}" ${t.done ? "checked" : ""} class="mt-1 cursor-pointer" />
          <div class="flex-1 min-w-0">
            <div class="flex items-center justify-between">
              <span class="font-semibold text-[#171717]">${esc(t.name)} <span class="font-normal text-[#8a8a8a]">${esc(t.code)}</span></span>
              <button data-del-task="${esc(t.id)}" class="text-[#8a8a8a] hover:text-red-600">&times;</button>
            </div>
            <p class="mt-1 text-[#525252] leading-relaxed ${t.done ? "line-through" : ""}">${esc(t.trigger)}</p>
            <div class="mt-1 text-[11px] text-[#8a8a8a]">${esc(t.created_at)}</div>
          </div>
        </div>
      `
        )
        .join("");

  openInspectorPanel("明日待跟踪清单", "跨交易日沉淀的观察点与证伪条件", html);
  const body = document.getElementById("inspector-body");
  body.querySelectorAll("[data-toggle-task]").forEach((cb) => {
    cb.addEventListener("change", () => {
      const id = cb.getAttribute("data-toggle-task");
      state.tasks = state.tasks.map((t) => (t.id === id ? { ...t, done: cb.checked } : t));
      saveJson(STORAGE_KEYS.tasks, state.tasks);
      openTasksInspector();
    });
  });
  body.querySelectorAll("[data-del-task]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-del-task");
      state.tasks = state.tasks.filter((t) => t.id !== id);
      saveJson(STORAGE_KEYS.tasks, state.tasks);
      document.getElementById("task-count-pill").textContent = String(state.tasks.length);
      openTasksInspector();
    });
  });
}

function renderCustomDocs() {
  document.getElementById("custom-doc-badge").textContent = String(state.customDocs.length);
  const list = document.getElementById("custom-docs-list");
  list.innerHTML = state.customDocs
    .map(
      (d) => `<div class="flex items-center justify-between rounded-lg bg-[#f4f4f1] px-2.5 py-1.5 text-xs"><span class="truncate">${esc(d.title)}</span><button data-del-doc="${esc(d.id)}" class="text-[#8a8a8a] hover:text-red-600 ml-2">&times;</button></div>`
    )
    .join("");
  list.querySelectorAll("[data-del-doc]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.customDocs = state.customDocs.filter((x) => x.id !== btn.getAttribute("data-del-doc"));
      renderCustomDocs();
    });
  });
}

// --- Event Listeners ---
document.getElementById("btn-new-chat").addEventListener("click", resetToWelcome);
document.getElementById("side-btn-daily").addEventListener("click", () => triggerDailyBriefInChat("帮我生成今日自选股盘后浓缩日报"));
document.getElementById("welcome-daily-card").addEventListener("click", () => triggerDailyBriefInChat("帮我生成今日自选股盘后浓缩日报"));
document.getElementById("bottom-daily-btn").addEventListener("click", () => triggerDailyBriefInChat("重新生成最新今日盘后日报"));
document.getElementById("side-btn-tasks").addEventListener("click", openTasksInspector);

document.getElementById("welcome-form").addEventListener("submit", (e) => {
  e.preventDefault();
  handleUserMessage(document.getElementById("welcome-input").value);
});
document.getElementById("welcome-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    handleUserMessage(e.target.value);
  }
});
document.getElementById("chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  handleUserMessage(document.getElementById("chat-input").value);
});

document.querySelectorAll(".starter-chip").forEach((btn) => {
  btn.addEventListener("click", () => handleUserMessage(btn.getAttribute("data-starter")));
});

document.getElementById("btn-toggle-add").addEventListener("click", () => {
  const f = document.getElementById("add-stock-form");
  f.classList.toggle("hidden");
  if (!f.classList.contains("hidden")) document.getElementById("add-stock-input").focus();
});
document.getElementById("add-stock-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = document.getElementById("add-stock-input");
  const code = input.value.replace(/[^0-9]/g, "");
  if (code.length !== 6) return alert("请输入 6 位 A 股代码（如 000858）");
  if (!state.watchlist.includes(code)) {
    if (state.watchlist.length >= 6) return alert("自选池最多 6 只。");
    state.watchlist.push(code);
    saveJson(STORAGE_KEYS.watchlist, state.watchlist);
  }
  input.value = "";
  document.getElementById("add-stock-form").classList.add("hidden");
  renderSidebarWatchlist();
  if (state.inChatMode) triggerDailyBriefInChat(`已将 ${code} 加入自选池，重新生成今日盘后日报`);
});

document.getElementById("fault-select").addEventListener("change", () => {
  if (state.inChatMode) {
    const label = document.getElementById("fault-select").selectedOptions[0].text;
    triggerDailyBriefInChat(`切换为【${label}】，重新生成今日盘后日报`);
  }
});

document.getElementById("inspector-backdrop").addEventListener("click", closeInspectorPanel);
document.getElementById("close-inspector").addEventListener("click", closeInspectorPanel);

document.getElementById("btn-open-prompt").addEventListener("click", () => document.getElementById("prompt-modal").classList.remove("hidden"));
document.getElementById("close-prompt").addEventListener("click", () => document.getElementById("prompt-modal").classList.add("hidden"));
document.getElementById("btn-close-prompt-ok").addEventListener("click", () => document.getElementById("prompt-modal").classList.add("hidden"));

const openCustomModal = () => document.getElementById("custom-doc-modal").classList.remove("hidden");
document.getElementById("btn-open-custom-doc").addEventListener("click", openCustomModal);
document.getElementById("welcome-attach-btn").addEventListener("click", openCustomModal);
document.getElementById("close-custom-doc").addEventListener("click", () => document.getElementById("custom-doc-modal").classList.add("hidden"));
document.getElementById("btn-cancel-custom-doc").addEventListener("click", () => document.getElementById("custom-doc-modal").classList.add("hidden"));
document.getElementById("btn-add-custom-doc").addEventListener("click", () => {
  const title = document.getElementById("custom-doc-title").value.trim();
  const code = document.getElementById("custom-doc-code").value.replace(/[^0-9]/g, "");
  const content = document.getElementById("custom-doc-content").value.trim();
  if (!title || !content) return alert("请填写标题和内容。");
  state.customDocs.push({ id: `CUSTOM-${state.customDocs.length + 1}`, title, code, content });
  document.getElementById("custom-doc-title").value = "";
  document.getElementById("custom-doc-code").value = "";
  document.getElementById("custom-doc-content").value = "";
  document.getElementById("custom-doc-modal").classList.add("hidden");
  renderCustomDocs();
  triggerDailyBriefInChat(`结合我补充的《${title}》，重新生成今日盘后日报`);
});

// Personal Agent Memory style selector
const styleSelect = document.getElementById("agent-style-select");
if (styleSelect) {
  styleSelect.value = state.agentStyle;
  styleSelect.addEventListener("change", (e) => {
    state.agentStyle = e.target.value;
    saveJson(STORAGE_KEYS.style, state.agentStyle);
    triggerDailyBriefInChat(`记住我的偏好改为「${state.agentStyle}」，按新视角重新推送今日盘后日报`);
  });
}

// Auto-push toggle feedback
document.getElementById("toggle-auto-push")?.addEventListener("change", (e) => {
  const txt = document.getElementById("push-schedule-text");
  txt.textContent = e.target.checked
    ? "每个交易日收盘后主动送达"
    : "已暂停自动推送（可随时重新开启）";
});

// Init: Proactively deliver today's 15:30 Daily Brief right into the AI chat on arrival!
document.getElementById("task-count-pill").textContent = String(state.tasks.length);
renderSidebarWatchlist();
renderCustomDocs();
triggerDailyBriefInChat("", true);
