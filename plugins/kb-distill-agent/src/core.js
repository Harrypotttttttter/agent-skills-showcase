// src/core.js —— 知识库蒸馏核心算法（纯函数，无网络、无文件写入）
// 与 skill 的 scripts/kb_*.py 同一口径，两处实现必须同步修订。

export const DOMAIN_NAME = { D: "决策", K: "口径", X: "经验", S: "状态", F: "事实" };

const DOMAIN_RULES = [
  ["D", ["决定", "选定", "拍板", "改为", "采用", "放弃", "排除", "取舍", "决策", "权衡", "选型"]],
  ["K", ["口径", "统一表述", "对外称", "统计口径", "一律按", "表述为", "说法", "规范说法"]],
  ["X", ["教训", "踩坑", "根因", "复发", "翻车", "失败", "排查", "修复", "经验", "坑"]],
  ["S", ["当前阶段", "下一步", "卡点", "进行中", "已完成", "在研", "排期", "里程碑", "状态"]],
];

export function classify(text) {
  let best = null, bestScore = 0;
  for (const [label, kws] of DOMAIN_RULES) {
    const s = kws.reduce((n, k) => n + (text.split(k).length - 1), 0);
    if (s > bestScore) { best = label; bestScore = s; }
  }
  return { domain: best || "F", domainName: DOMAIN_NAME[best || "F"], confidence: bestScore >= 2 ? "high" : bestScore === 0 ? "low" : "mid" };
}

// —— 检索打分：复合分 = 40×语义 + 25×证据 + 20×时效 + 15×反馈 ——
const EV = { strong: 1.0, mid: 0.6, pending: 0.3 };
const TI = { valid: 1.0, superseded: 0.4, expired: 0.2 };
const W = { semantic: 40, evidence: 25, timeliness: 20, feedback: 15 };

export function scoreHit(h) {
  const sem = Math.min(1, Math.max(0, Number(h.semantic ?? 0)));
  const ev = EV[h.evidence] ?? 0.6;
  const ti = TI[h.timeliness] ?? 1.0;
  const adopted = Number(h.adopted ?? 0), rejected = Number(h.rejected ?? 0);
  const totalF = adopted + rejected;
  const fw = totalF === 0 ? 0.5 : adopted / totalF;
  const score = W.semantic * sem + W.evidence * ev + W.timeliness * ti + W.feedback * fw;
  const verdict = score >= 70 ? "充分" : score >= 40 ? "保留" : "不足";
  const action = score >= 70 ? "直接引用，标注卡片编号与时效"
    : score >= 40 ? "引用须带保留意见，并建议写回补证"
    : "不得引用；按未收录/待补证表述";
  return { id: h.id ?? "?", score: Math.round(score * 10) / 10, verdict, action };
}

// —— R-G-R 棘轮裁决 ——
export function judgeRound(prev, cur) {
  if ((cur.checkRegressions ?? 0) > 0) return ["revert", "检查项倒退"];
  const wins = cur.wins ?? 0, losses = cur.losses ?? 0;
  if (losses > wins) return ["revert", "更差（负多于胜）"];
  if (wins > losses) return ["keep", "严格更好（胜多于负）"];
  if (prev && (cur.length ?? 0) < (prev.length ?? 0)) return ["keep", "打平且更短"];
  return ["revert", "打平不变短（无证据不保留）"];
}

export function runRGR(attempts) {
  const list = [...attempts].sort((a, b) => (a.round ?? 0) - (b.round ?? 0));
  const verdicts = [];
  let reverts = 0, prev = null;
  for (const cur of list) {
    if (!prev) verdicts.push({ round: cur.round, verdict: "base", reason: "基线轮，不裁决" });
    else {
      const [v, why] = judgeRound(prev, cur);
      reverts = v === "revert" ? reverts + 1 : 0;
      verdicts.push({ round: cur.round, verdict: v, reason: why });
      if (reverts >= 2) { verdicts.push({ round: cur.round, verdict: "stop", reason: "连续 2 轮回滚，停手进入验收" }); break; }
    }
    prev = cur;
  }
  return { final: verdicts[verdicts.length - 1].verdict, verdicts };
}

// —— 模型选型必经路：全系统内存总账（与 model-integration-expert 同口径） ——
// 实占 = 权重 × 1.7；可用 = 物理内存 − 系统 − 常驻 − 上下文 − 缓冲；超 75% 判结构性超载。
export function modelBudget({ ram, mac = true, desktop = true, ctx = "32k" }) {
  const osBudget = mac ? 5.5 : 3.0;
  const desktopBudget = desktop ? 2.0 : 0.0;
  const ctxBudget = { "8k": 0.5, "32k": 2.0, "128k": 8.0 }[ctx] ?? 2.0;
  const infer = 1.0;
  const usable = ram - osBudget - desktopBudget - ctxBudget - infer;
  const candidates = [
    { id: "intent-0.6b", sizeGb: 0.5, use: "意图识别（规则+小模型混合）" },
    { id: "intent-4b", sizeGb: 2.5, use: "意图识别（推荐甜点档）" },
    { id: "intent-9b", sizeGb: 5.5, use: "意图识别+轻生成（需大内存）" },
  ];
  const fit = candidates.map((c) => {
    const need = c.sizeGb * 1.7;
    const ratio = usable > 0 ? need / usable : 99;
    return {
      ...c, needGb: Math.round(need * 10) / 10,
      verdict: ratio > 0.75 ? "结构性超载，排除" : ratio <= 0.15 ? "余量过大" : ratio <= 0.55 ? "甜点区" : "能跑但吃紧",
      usable: ratio <= 0.75,
    };
  });
  return {
    budget: { osBudget, desktopBudget, ctxBudget, infer, usable: Math.round(usable * 10) / 10 },
    fit,
    recommended: fit.find((f) => f.usable && f.id === "intent-4b") || fit.find((f) => f.usable) || null,
    // 铁律 2：无论结果如何，本次调用必须加载 model-integration-expert skill 复核
    mandatoryTrigger: "model-integration-expert（本次调用 100% 触发，运行其 select_model.py 复核）",
  };
}

// —— 自主升级两档判定 ——
export function evolveTier(kind) {
  const auto = ["writeback", "weight-tune", "recount", "ledger", "rgr-decide"];
  const advisory = ["rule-change", "pipeline-change", "publish", "cross-skill", "install"];
  if (auto.includes(kind)) return { tier: "auto", note: "自动档：可执行，须留痕可回滚" };
  if (advisory.includes(kind)) return { tier: "advisory", note: "建议档：只出建议，用户确认后才生效" };
  return { tier: "advisory", note: "未识别类型，默认走建议档（不越权）" };
}

// —— 写回卡片骨架 ——
export function writebackDraft(kind, title) {
  const today = new Date().toISOString().slice(0, 10);
  const map = {
    decision: { prefix: "D", file: "决策卡片", body: "- 上下文：待补\n- 选项：待补（含被拒项）\n- 决策：待补\n- 后果：待补\n- 回滚条件：待补\n- 证据：待补证" },
    convention: { prefix: "K", file: "口径卡片", body: "- 口径：待补\n- 适用范围：待补\n- 证据：待补证" },
    experience: { prefix: "X", file: "经验账本", body: "- 现象：待补\n- 根因：待补\n- 做法：待补\n- 来源：待补证" },
    status: { prefix: "S", file: "项目状态机", body: "- 阶段：待补\n- 下一步：待补\n- 卡点：待补\n- 证据：待补证" },
  };
  const t = map[kind];
  if (!t) return { error: `未知卡片类型 ${kind}（可用 decision/convention/experience/status）` };
  return {
    file: `wiki/${kind === "decision" ? "decisions" : kind === "convention" ? "conventions" : kind === "experience" ? "experience" : "status"}/${t.file}.md`,
    draft: `## ${t.prefix}-NNN ${title}\n> ${t.file} | 时效：有效 | ${today}\n\n${t.body}\n`,
    next: "补齐证据 → 人确认后固化 → log 留痕",
  };
}
