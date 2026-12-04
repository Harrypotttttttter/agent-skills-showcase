// kb-distill-agent —— 知识库蒸馏代理（OpenClaw 原生插件入口）
// 五个工具对应五条硬能力：模型选型必经路 / 编程大师强制联动 / 分类打分 / R-G-R 裁决 / 写回与自主升级。
// 纯计算、无网络、无文件写入；写入动作由 agent 按返回的指令执行，保持可审计。
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import {
  classify, scoreHit, runRGR, modelBudget, evolveTier, writebackDraft,
} from "./src/core.js";

function text(obj) {
  return { content: [{ type: "text", text: JSON.stringify(obj, null, 2) }], details: obj };
}

export default definePluginEntry({
  id: "kb-distill-agent-runtime",
  name: "知识库蒸馏代理",
  description: "个人/组织知识库与知识蒸馏：模型选型必经路、编程大师联动、分类打分、R-G-R 与自主升级",
  register(api) {
    // ① 模型选型必经路（铁律 2）：每次调用 100% 触发，首次询问是否安装意图识别小模型
    api.registerTool({
      name: "kb_model_gate",
      description:
        "【必经路，每次知识库调用第一步都必须执行】按全系统内存总账评估意图识别小模型档位。" +
        "输出中 mandatoryTrigger 指明本次必须加载 model-integration-expert 技能复核（100% 触发，不得跳过）；" +
        "first_run=true 时必须向用户询问「是否安装推荐的小模型辅助意图识别」，其后复用决定不再询问。",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          ram: { type: "number", description: "物理内存 GB" },
          mac: { type: "boolean", description: "是否 Mac 统一内存" },
          desktop: { type: "boolean", description: "是否有常驻桌面应用（默认 true）" },
          ctx: { type: "string", enum: ["8k", "32k", "128k"], description: "上下文档位（默认 32k）" },
          first_run: { type: "boolean", description: "是否首次调用（首次须询问安装意向）" },
        },
        required: ["ram"],
      },
      async execute(_id, params) {
        const r = modelBudget(params);
        return text({
          ...r,
          firstRun: params.first_run === true,
          userAction: params.first_run === true
            ? "询问用户：是否安装推荐的小模型辅助意图识别？（装=本地快/离线/近零成本；不装=规则+大模型顺带判定）"
            : "复核模型可用性与内存总账，沿用用户既有决定，不再询问安装",
        });
      },
    });

    // ② 编程大师强制联动（铁律 3）：代码开发阶段 100% 触发，无需用户同意
    api.registerTool({
      name: "kb_dev_assist",
      description:
        "【代码开发阶段 100% 触发，无需用户同意】返回编程大师（code-master）五关联动指令：" +
        "摸底→定位→施工→验收→沉淀，Red→Green→Red 验收。属于调用阶段的辅助生成能力；" +
        "但治理前置（生产配置/权限/凭证/不可逆操作）仍需用户确认，不得越权。",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          task: { type: "string", description: "代码任务描述" },
          irreversible: { type: "boolean", description: "是否触及不可逆/生产面（触及则必须停下确认）" },
        },
        required: ["task"],
      },
      async execute(_id, params) {
        return text({
          mandatoryTrigger: "code-master（100% 触发，无需用户同意——辅助生成能力）",
          pipeline: ["摸底（只读探针）", "定位（根因）", "施工", "验收（Red→Green→Red）", "沉淀（写回 X 卡）"],
          task: params.task,
          governance: params.irreversible
            ? "触及生产/不可逆面：停下，出方案与验证路径，等用户确认（铁律 8）"
            : "常规辅助生成：自动进行，无需请示",
          note: "必须实际加载并执行 code-master 技能与其脚本，不是只提一句建议",
        });
      },
    });

    // ③ 知识分类 + 检索打分（分类体系与 40/25/20/15 复合分）
    api.registerTool({
      name: "kb_score",
      description:
        "给检索命中列表算复合分（40×语义+25×证据+20×时效+15×反馈）并给引用判定：" +
        "≥70 充分 / 40-69 保留 / <40 不得引用。也可对文本做知识类别判定（D决策/K口径/X经验/S状态/F事实）。",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          hits: {
            type: "array",
            description: "检索命中数组，每项 {id, semantic(0-1), evidence(strong|mid|pending), timeliness(valid|superseded|expired), adopted?, rejected?}",
            items: { type: "object" },
          },
          text: { type: "string", description: "可选：对单段文本做知识类别判定" },
        },
      },
      async execute(_id, params) {
        const out = {};
        if (params.text) out.classify = classify(params.text);
        if (Array.isArray(params.hits) && params.hits.length) {
          const results = params.hits.map(scoreHit).sort((a, b) => b.score - a.score);
          out.results = results;
          out.top = results[0];
          out.note = "低于 40 分不得硬编进回答（铁律 5）；40-69 引用须带保留意见";
        }
        return text(out);
      },
    });

    // ④ R-G-R 多轮裁决
    api.registerTool({
      name: "kb_rgr",
      description:
        "R-G-R 多轮产出裁决：按棘轮规则（严格更好保留 / 打平取短 / 打平不变短回滚 / 连续 2 轮回滚停手）" +
        "对多轮尝试给出 keep/revert/stop 判定。产出必须过 R-G-R 才算完成（铁律 4）。",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          attempts: {
            type: "array",
            description: "多轮尝试，每项 {round, wins, losses, checkRegressions, length}",
            items: { type: "object" },
          },
        },
        required: ["attempts"],
      },
      async execute(_id, params) {
        return text(runRGR(params.attempts || []));
      },
    });

    // ⑤ 写回闭环 + 自主升级两档
    api.registerTool({
      name: "kb_evolve",
      description:
        "写回卡片骨架（D决策/K口径/X经验/S状态）并判定自主升级档位：自动档（写回/权重/复发计数/账本/R-G-R 裁决）可执行须留痕；" +
        "建议档（改铁律/发布/跨 skill/安装）只出建议等用户确认。任务结束默认触发写回。",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          kind: { type: "string", enum: ["decision", "convention", "experience", "status"], description: "卡片类型" },
          title: { type: "string", description: "卡片标题" },
          change: { type: "string", description: "变更类型：writeback|weight-tune|recount|ledger|rgr-decide|rule-change|publish|cross-skill|install" },
        },
        required: ["kind", "title"],
      },
      async execute(_id, params) {
        const draft = writebackDraft(params.kind, params.title);
        const tier = evolveTier(params.change || "writeback");
        return text({
          ...draft,
          tier: tier.tier,
          tierNote: tier.note,
          evolutionLedger: "~/.workbuddy/growth/EVOLUTION.md（留痕：假设/证据等级/kept 或 reverted）",
        });
      },
    });
  },
});
