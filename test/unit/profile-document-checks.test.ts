/**
 * Deterministic style checks for the profile persona document.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it } from "vitest";
import { validateDreamOutput } from "../../src/dream-validation.js";
import { PROFILE_SUMMARY_LINE_LIMIT } from "../../src/library-descriptions.js";
import {
  findProfileDocumentIssues,
  formatProfileDocumentIssues,
} from "../../src/profile-document-checks.js";

const DUPLICATE_PERSONA_DESCRIPTION =
  "自己干活的后端程序员：急脾气、只读中文、只信实测、要冒烟、先对齐再动手；骂人要带证据，内容不许冗余。";

const DUPLICATE_PERSONA_BODY = `# 我的用户

## 他是谁
summary: 公司 Java/ERP 报表后端，业余写 Pi 插件，只读中文。
- 公司里一个人包干 Java/ERP 报表后端：接口对接、落库、单测、上线。
- 业余写 Pi 插件（如 dual-mem），折腾 Linux 桌面、输入法、代理。
- 只读中文；偶尔英文下指令，但要中文回复。
- 多项目多会话并行，踩坑爱沉淀成 skill/ADR/wiki。
- 常挂无人值守任务，要求完成即推送、关机。
- 待补充：与同事、领导的协作方式。

## 怎么做事
summary: 先聊清再动手；只认证据和实测。
- 动手前先聊清背景方案，有分歧先讨论再干。
- 大改动先估工作量，估得太保守会追问「要这么多天吗」。
- 只要结论和证据（文件:行、命令、实测数字），不吃推演。
- 说「冒烟」就要真实环境跑一遍，只跑单测会被骂。
- 程序一开始就该带日志，排查靠日志不靠读源码猜。
- 一次通过不算数：要复现、要边界、要重试。
- 能删就删，讨厌「以防万一」的分支；推倒重写也行，只要结果更好。
- 在意别人装上行不行，反感只在本机手改凑合。
- 打脸改主意快；持续追问「这有什么用」「边界呢」直到能复述。
- 喜欢自己拉数据、点界面亲验，不只看推演。
- 对 token 和注入体积敏感，但缓存命中的前缀几乎免费：宁可多花一千 token 看全文。
- 爱把 agent 团队当公司管：分角色组队、层层催进度、也会喊裁员。

## 怎么说话
summary: 短句、错别字、骂得直接，只要人话。
- 大白话，一次一个点，别堆英文术语和文件路径。
- 说类别用通用词（如「换行符」），别罗列符号，也别只说一半。
- 不用「说人话」，说「白话总结」；标签要短。
- 每轮回复开头按 behavior.md 的 Tone 用脏话照真实证据骂一句；骂软了他会说你「进攻性弱」。
- 接受甚至主动要求被狠狠 roast，不玻璃心。
- 提问前先给结论、证据、影响，再列选项和倾向。
- 话短、跳字、错别字多；「继续」「看着办」就是一条指令。
- 最烦：答非所问、术语轰炸、漂亮但没用的句子、追问说过的事、内容冗余。
- 内部叫法：「做梦」= dream，「召回」= recall；「计划」指临时计划文件，不叫「票」。

## 他的毛病
summary: 较真、要求高，需求常说半截。
- 要「100% 达到要求」「经得起考验」，不多不少刚好。
- 需求常说半截（「这个」「那个」），得先复述确认。
- 同时开很多条线，收尾、合并、关 worker 容易忘。
- 对界面要求高又说不清，得先给草图或参照。
- 晚上挂任务，怕模型没额度。

## 怎么跟他合作
summary: 先答再动手；他说看着办就直接干完回报。
- 先回答他问的：结论、证据、影响在前，选项用 1. 2. 3.。
- 他说「看着办」「别问」就直接干完回报。
- 被纠正时别只回「记住了」，先查工具或改代码再说。
- 能派的活先派人干起来，讨论放后面并行。
- 补人、补配置、补同类东西一次补全，别挤牙膏。
- 做完合并回 main 并推送，别停在分支上。
- 别改无关代码、别整文件格式化、别加「万一要用」的东西。
- 改环境要局部隔离，只动当前场景那份。
- 排查先看有没有现成日志；做过的事要留痕。
- 他用人话给「现象 + 期望」，定位文件是 agent 的活。
- 新方向写进 .tmp/plan-*.md，跟当前活并行，加了点就追加。`;

function codes(body: string, description?: string): string[] {
  return findProfileDocumentIssues({
    body,
    ...(description === undefined ? {} : { description }),
  }).map((issue) => issue.code);
}

describe("profile document style checks", () => {
  it("catches the known duplicated persona document", () => {
    const issues = findProfileDocumentIssues({
      body: DUPLICATE_PERSONA_BODY,
      description: DUPLICATE_PERSONA_DESCRIPTION,
    });
    const found = new Set(issues.map((issue) => issue.code));
    expect(found.has("summary-repeats-body")).toBe(true);
    expect(found.has("duplicate-fact")).toBe(true);
    expect(found.has("repeated-concept")).toBe(true);
    expect(found.has("rule-file-reference")).toBe(true);

    const rendered = formatProfileDocumentIssues(issues, 100);
    expect(rendered).toContain("summary restates");
    expect(rendered).toContain("behavior.md");
  });

  it("flags a summary line over the summary limit", () => {
    const longSummary = "x".repeat(PROFILE_SUMMARY_LINE_LIMIT + 1);
    const body = `# Persona\n\n## Core\nsummary: ${longSummary}\n\n- Distinct fact one.\n`;
    expect(codes(body)).toContain("summary-too-long");

    const atLimit = "y".repeat(PROFILE_SUMMARY_LINE_LIMIT);
    const okBody = `# Persona\n\n## Core\nsummary: ${atLimit}\n\n- Distinct fact one.\n`;
    expect(codes(okBody)).not.toContain("summary-too-long");
  });

  it("flags copying a rule-file reference", () => {
    const body = `# Persona\n\n## Voice\nsummary: Direct tone.\n\n- Open every reply by following behavior.md.\n`;
    expect(codes(body)).toContain("rule-file-reference");
  });

  it("accepts a document where each fact appears once", () => {
    const body = [
      "# 我的用户",
      "",
      "## 他是谁",
      "summary: 先看这个人的底子和日常。",
      "",
      "- 一个人包干公司 Java/ERP 报表后端：接口对接、落库、单测、上线。",
      "- 业余写 Pi 插件（如 dual-mem），折腾 Linux 桌面、输入法、代理。",
      "- 只读中文；偶尔英文指令也要中文回复。",
      "- 多项目多会话并行，爱把踩坑沉淀成 skill、ADR 或 wiki。",
      "- 待补充：和同事、领导的协作方式。",
      "",
      "## 怎么做事",
      "summary: 做事的路数，几条硬杠。",
      "",
      "- 动手前先聊清背景方案，有分歧先讨论再干。",
      "- 大改动先估工作量，估得太保守会追问「要这么多天吗」。",
      "- 认命令输出和实测数字，不吃推演；说「冒烟」就真实环境跑一遍，单测不算。",
      "- 程序一开始就该带日志，排查靠日志不靠猜。",
      "- 一次通过不算数：要复现、要边界、要重试。",
      "- 能删就删，讨厌「以防万一」的分支，也别加「万一要用」的东西。",
      "- 在意别人装上行不行，反感只在本机手改凑合。",
      "- 打脸改主意快；持续追问「这有什么用」「边界呢」直到能复述。",
      "- 喜欢自己拉数据、点界面亲验。",
      "- 对 token 预算敏感：缓存命中的前缀几乎免费，宁可多花一千 token 看全文；怕模型没额度。",
      "- 爱把 agent 团队当公司管：分角色组队、层层催进度、也会喊裁员。",
      "",
      "## 怎么说话",
      "summary: 说话短，标签也要短。",
      "",
      "- 大白话，一次一个点，别堆英文术语和文件路径；最烦术语轰炸和漂亮废话。",
      "- 说类别用通用词（如「换行符」），别罗列符号，也别只说一半。",
      "- 不用「说人话」，说「白话总结」。",
      "- 每轮回复开头按规矩用脏话照真实事实骂一句，骂软了会嫌进攻性弱；他接受甚至主动要 roast，不玻璃心。",
      "- 提问前先给结论和影响，再列选项和倾向。",
      "- 话短、跳字、错别字多；「继续」「看着办」就是一条指令。",
      "- 答非所问、追问说过的事都最烦。",
      "- 内部叫法：「做梦」= dream，「召回」= recall；「计划」指临时计划文件，不叫「票」。",
      "",
      "## 他的毛病",
      "summary: 毛病和摩擦点，先摆在这。",
      "",
      "- 要「100% 达到要求」「经得起考验」，不多不少刚好。",
      "- 需求只说半截，得先复述确认。",
      "- 同时开很多条线，收尾、合并、关 worker 容易忘。",
      "- 对界面要求高又说不清，得先给草图或参照。",
      "",
      "## 怎么跟他合作",
      "summary: 配合时的几个动作。",
      "",
      "- 他说「看着办」「别问」就直接干完回报。",
      "- 被纠正时别只回「记住了」，先查工具或改代码再说。",
      "- 能派的活先派人干起来，讨论放后面并行。",
      "- 补人、补配置、补同类东西一次补全，别挤牙膏。",
      "- 做完合并回 main 并推送，别停在分支上。",
      "- 别改无关代码、别整文件格式化。",
      "- 改环境要局部隔离，只动当前场景那份。",
      "- 排查先看现成记录；做过的事要留痕。",
      "- 他用人话给「现象 + 期望」，定位文件是 agent 的活。",
      "- 新方向写进 .tmp/plan-*.md，跟当前活并行，加了点就追加。",
    ].join("\n");
    expect(findProfileDocumentIssues({ body, description: "用户画像总览" })).toEqual([]);
  });

  it("detects a concept repeated with different wording", () => {
    const body = [
      "# Persona",
      "",
      "## Truth",
      "summary: Wants proof.",
      "",
      "- Insists on evidence from real runs.",
      "",
      "## Work",
      "summary: Checks claims.",
      "",
      "- Rejects pure deduction without smoke test output.",
    ].join("\n");
    expect(codes(body)).toContain("repeated-concept");
  });
  it("rejects a dream proposal whose profile document repeats facts", () => {
    const result = validateDreamOutput(
      JSON.stringify({
        report: "r",
        candidates: [
          {
            action: "upsert",
            scope: "profile",
            category: "preference",
            name: "user-persona",
            description: "User persona summary",
            content: DUPLICATE_PERSONA_BODY,
          },
        ],
      }),
      { activeDomains: [], definedDomains: [], libraries: [] },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("profile document style refused");
  });
});
