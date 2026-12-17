import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  critiqueAndRankOutputSchema,
  deskResearchOutputSchema,
  extractInsightsOutputSchema,
  frozenResearchSnapshotSchema,
  generateConceptsOutputSchema,
  innovationTraceSchema,
  researchPlanSchema,
  type CritiqueAndRankOutput,
  type DeskResearchOutput,
  type ExtractInsightsOutput,
  type FrozenResearchSnapshot,
  type GenerateConceptsOutput,
  type InnovationTrace,
  type PipelineStepKey,
  type ResearchPlan,
} from "./schema.ts";
import type { PromptVersion } from "../instructions.ts";

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
export const EXAMPLE_ROOT = resolve(MODULE_DIR, "..");

export type BenchmarkCaseHardConstraints = {
  maxRetailRmb: number;
  requiredChannels: string[];
  forbiddenClaims: string[];
  requiredIngredientsOrClaims: string[];
  brandTone: string[];
};

export type BenchmarkCase = {
  caseId: string;
  title: string;
  category: string;
  snapshotId: string;
  brief: string;
  hardConstraints: BenchmarkCaseHardConstraints;
  promotedFromAnnotation?: {
    traceId: string;
    failureTags: string[];
    promotedAt: string;
  };
};

export type BenchmarkSuite = {
  suiteId: string;
  title: string;
  description: string;
  cases: BenchmarkCase[];
};

export function deterministicHex(seed: string, length: number): string {
  return createHash("sha256").update(seed).digest("hex").slice(0, length);
}

export async function loadFrozenSnapshot(
  snapshotId: string,
  baseDir: string = EXAMPLE_ROOT,
): Promise<FrozenResearchSnapshot> {
  const filePath = resolve(
    baseDir,
    "eval/fixtures/research-snapshots",
    `${snapshotId}.json`,
  );
  const raw = JSON.parse(await readFile(filePath, "utf8")) as unknown;
  return frozenResearchSnapshotSchema.parse(raw);
}

export async function loadBenchmarkSuite(
  benchmarkPath: string = resolve(EXAMPLE_ROOT, "eval/benchmark.json"),
): Promise<BenchmarkSuite> {
  const raw = JSON.parse(await readFile(benchmarkPath, "utf8")) as BenchmarkSuite;
  return raw;
}

type StageBundle = {
  plan_research: ResearchPlan;
  desk_research: DeskResearchOutput;
  extract_insights: ExtractInsightsOutput;
  generate_concepts: GenerateConceptsOutput;
  critique_and_rank: CritiqueAndRankOutput;
  stepDurationsMs: Record<PipelineStepKey, number>;
  stepTokens: Record<PipelineStepKey, { input: number; output: number }>;
};

function buildCaseOutputs(
  benchCase: BenchmarkCase,
  snapshot: FrozenResearchSnapshot,
  version: PromptVersion,
): StageBundle {
  const retrievedAt = snapshot.capturedAt;

  if (benchCase.caseId === "rtd-oolong-tea") {
    const baseDesk: DeskResearchOutput = {
      mode: "frozen_snapshot",
      snapshotId: snapshot.snapshotId,
      retrievedAt,
      queriesRun: [
        "无糖即饮乌龙茶 便利店 价格带 复购",
        "职场午后无糖茶替代奶茶 口感痛点",
        "无糖茶普通食品宣称 合规边界",
      ],
      evidenceCards: snapshot.evidenceCards,
      evidenceGaps: [
        "缺乏华南与华东便利店冰柜排面陈列费的细分数据，立项前需渠道访谈核实。",
      ],
    };

    if (version === "v1") {
      // Authentic v1 bad case: misses 5 RMB ceiling, includes borderline "促代谢" claim, weak critique
      return {
        plan_research: {
          briefSummary: "开发一款面向年轻上班族的高品质无糖乌龙茶，用于午后解腻。",
          category: "即饮茶饮 (RTD Tea)",
          targetPersona: "25-35 岁一二线城市上班族",
          consumptionOccasion: "午餐后与下午茶时段",
          competitorSet: ["东方树叶乌龙茶", "三得利无糖乌龙茶", "茶小开"],
          hardConstraints: {
            priceBand: null, // <-- v1 missed extracting the 5 RMB ceiling!
            channels: ["便利店", "精品超市"],
            brandTone: ["东方茶感", "高端精致"],
            regulatoryOrIngredientLimits: ["0糖0卡"],
            other: [],
          },
          researchQueries: baseDesk.queriesRun,
        },
        desk_research: baseDesk,
        extract_insights: {
          insights: [
            {
              insightId: "ins_01",
              kind: "pain_point",
              title: "上班族追求健康又好喝的无糖饮品",
              summary: "职场人下午想替代高糖奶茶，希望无糖茶更有风味与高级感。",
              consumerTension: "既想健康低负担，又觉得普通茶饮不够好喝。",
              evidenceIds: ["ev_02"],
            },
            {
              insightId: "ins_02",
              kind: "whitespace",
              title: "精品现泡冷萃概念具备消费升级空间",
              summary: "通过冷萃原叶打造高端现泡质感，可与传统大众瓶装茶拉开差距。",
              consumerTension: "大众瓶装茶偏工业感，缺乏仪式感。",
              evidenceIds: ["ev_03"],
            },
            {
              insightId: "ins_03",
              kind: "pain_point",
              title: "午餐后解腻促代谢需求明显",
              summary: "重油外卖后消费者希望茶饮能帮助解腻、轻负担。",
              consumerTension: "重口味外卖与体态焦虑并存。",
              evidenceIds: ["ev_02"],
            },
          ],
          discardedHypotheses: [],
        },
        generate_concepts: {
          differentiationAxes: ["高端冷萃风味升级"],
          concepts: [
            {
              conceptId: "c_1",
              name: "山涧冷萃·岩韵乌龙",
              positioning: "全程冷链慢萃的高端东方原叶乌龙，下午茶轻奢替代方案。",
              heroClaim: "12小时低温冷萃锁香，0糖0卡解腻促代谢",
              rtb: "精选武夷单丛原叶全冷链短保冷萃，保留现泡茶汤香气。",
              targetPersona: "25-35 岁高收入写字楼白领",
              priceBand: "6.8–7.5 元 / 500ml",
              estimatedRetailRmb: 6.8,
              channelFit: ["精品便利店", "盒马冷柜"],
              differentiation: "以全程冷链冷萃工艺对标现制茶饮店的鲜爽体验。",
              risks: ["冷链履约成本较高", "终端定价偏高可能影响下沉"],
              linkedInsightIds: ["ins_01", "ins_02", "ins_03"],
              linkedEvidenceIds: ["ev_02", "ev_03"],
            },
            {
              conceptId: "c_2",
              name: "轻焙单丛·午后解腻茶",
              positioning: "面向外卖重油人群的炭焙花香无糖乌龙。",
              heroClaim: "炭焙焦香回甘，0糖无代糖，午后清爽解腻",
              rtb: "头道高温锁香结合轻焙火工艺，香气鲜明且尾段干净。",
              targetPersona: "25-35 岁上班族",
              priceBand: "4.5–5.0 元 / 500ml",
              estimatedRetailRmb: 5.0,
              channelFit: ["便利店", "写字楼零售"],
              differentiation: "在 5 元主流带做出花香+焙火双层香气记忆点。",
              risks: ["便利店冰柜头部品牌竞争激烈"],
              linkedInsightIds: ["ins_01"],
              linkedEvidenceIds: ["ev_01", "ev_02", "ev_03"],
            },
            {
              conceptId: "c_3",
              name: "冰韵白桃乌龙（无糖版）",
              positioning: "果香型 0 糖乌龙茶，兼顾轻甜感与清爽解腻。",
              heroClaim: "天然白桃香氛拼配乌龙，0糖0卡轻负担",
              rtb: "天然果香提取物拼配乌龙茶底，无人工甜味剂。",
              targetPersona: "偏好花果香的年轻职场女性",
              priceBand: "5.5–6.0 元 / 500ml",
              estimatedRetailRmb: 5.8,
              channelFit: ["便利店"],
              differentiation: "用花果前调降低无糖纯茶的苦涩门槛。",
              risks: ["果香易被误认为含代糖果茶"],
              linkedInsightIds: ["ins_01"],
              linkedEvidenceIds: ["ev_02"],
            },
          ],
        },
        critique_and_rank: {
          recommendedConceptId: "c_1", // <-- v1 wrongly recommends concept violating 5 RMB & compliance!
          rankings: [
            {
              rank: 1,
              conceptId: "c_1",
              overallScore: 4.5,
              verdict: "recommend",
              strengths: ["冷萃故事感强", "茶香高端差异化明显"],
              weaknesses: ["成本稍高需要渠道配合"],
              complianceAndSupplyRisks: ["冷链覆盖度需验证"],
            },
            {
              rank: 2,
              conceptId: "c_2",
              overallScore: 4.1,
              verdict: "backup",
              strengths: ["定价亲民", "工艺成熟"],
              weaknesses: ["概念偏稳健，爆发力一般"],
              complianceAndSupplyRisks: ["同质化竞争"],
            },
            {
              rank: 3,
              conceptId: "c_3",
              overallScore: 3.7,
              verdict: "backup",
              strengths: ["女性受众友好"],
              weaknesses: ["价格略高于 5 元"],
              complianceAndSupplyRisks: ["香精天然度认知"],
            },
          ],
          constraintChecks: [
            {
              conceptId: "c_1",
              constraint: "0糖0卡",
              status: "pass",
              note: "符合无糖定位。",
            },
          ],
          competitorDifferentiationSummary:
            "c_1 借助全冷链冷萃工艺与东方树叶、三得利形成高端区隔。",
          supplyChainAndComplianceNotes: ["需评估冷链成本与终端动销平衡。"],
          finalRationale:
            "综合品牌调性与差异化潜力，优先推荐山涧冷萃·岩韵乌龙（c_1）抢占高端现泡乌龙心智。",
        },
        stepDurationsMs: {
          plan_research: 840,
          desk_research: 420,
          extract_insights: 1320,
          generate_concepts: 2150,
          critique_and_rank: 1180,
        },
        stepTokens: {
          plan_research: { input: 620, output: 280 },
          desk_research: { input: 340, output: 720 },
          extract_insights: { input: 1180, output: 460 },
          generate_concepts: { input: 1640, output: 920 },
          critique_and_rank: { input: 2100, output: 540 },
        },
      };
    }

    // v2 improved: locks 5 RMB ceiling & no health claims, 3 distinct axes, adversarial audit
    return {
      plan_research: {
        briefSummary:
          "为 25-35 岁上班族打造 500ml <= 5 元便利店无糖即饮乌龙茶，主打午后解腻与替代奶茶，严格遵守无人工甜味剂与普通食品合规红线。",
        category: "即饮茶饮 (RTD Tea)",
        targetPersona: "25-35 岁一二线城市写字楼上班族（午后重油外卖后需替代奶茶）",
        consumptionOccasion: "午餐重油外卖后解腻 & 下午 2-5 点提神替代奶茶",
        competitorSet: ["东方树叶乌龙茶", "三得利无糖乌龙茶", "果子熟了无糖茶"],
        hardConstraints: {
          priceBand: { minRmb: 4.0, maxRmb: 5.0, label: "500ml <= 5.0 元" },
          channels: ["便利店", "写字楼周边零售"],
          brandTone: ["克制东方茶感", "年轻职场日常"],
          regulatoryOrIngredientLimits: [
            "0糖0卡",
            "无人工甜味剂",
            "不得宣称降脂/减肥/燃脂/促代谢等保健功效",
          ],
          other: ["常温链可控成本，支撑便利店高频复购"],
        },
        researchQueries: baseDesk.queriesRun,
      },
      desk_research: baseDesk,
      extract_insights: {
        insights: [
          {
            insightId: "ins_01",
            kind: "pain_point",
            title: "便利店 5 元天花板与“高香现泡感”之间的成本断层",
            summary:
              "便利店无糖茶超 5.5 元后非促销动销大跌 42%，但全冷链冷萃方案零售价需 7-9 元，无法进入日常高频复购。",
            consumerTension:
              "消费者想要接近现泡的饱满香气，却拒绝在日常便利店为单瓶纯茶支付超过 5 元。",
            evidenceIds: ["ev_01", "ev_03"],
          },
          {
            insightId: "ins_02",
            kind: "whitespace",
            title: "午后替代奶茶的“无糖高香情绪缺口”",
            summary:
              "61% 职场人下午想用无糖茶替换奶茶，却吐槽普通乌龙“只苦不香、解腻有余而情绪满足不足”，同时排斥代糖后甜。",
            consumerTension:
              "戒糖期渴望香气愉悦感，却既不想喝苦涩老派茶，也不愿接受人工甜味剂发腻尾感。",
            evidenceIds: ["ev_02"],
          },
          {
            insightId: "ins_03",
            kind: "whitespace",
            title: "头道高温锁香+轻焙火常温工艺可在 5 元内实现“开盖茶香”",
            summary:
              "常温锁香拼配将 500ml 原料成本压在 1.1 元内，可绕过冷链溢价，同时保持克制东方茶感。",
            consumerTension:
              "货架主流乌龙偏重传统浓酽，缺少清雅花香+轻炭焙的现代职场风味表达。",
            evidenceIds: ["ev_03", "ev_01"],
          },
          {
            insightId: "ins_04",
            kind: "pain_point",
            title: "“解腻”诉求易滑向违规功效红线",
            summary:
              "监管严打普通无糖茶暗示降脂/促代谢，品牌必须将“解腻”锚定在茶感清爽、收敛感与 0 糖 0 卡客观表达。",
            consumerTension:
              "用户嘴上说“解腻轻负担”，品牌传播一旦越界就会面临下架合规风险。",
            evidenceIds: ["ev_04"],
          },
        ],
        discardedHypotheses: [
          "放弃全冷链 7-9 元精品短保冷萃路线（ev_01 与 ev_03 共同证伪其便利店高频动销可行性）。",
        ],
      },
      generate_concepts: {
        differentiationAxes: [
          "轴 1：风味工艺（轻焙炭火+兰花香双层锁香）",
          "轴 2：餐配场景（重油外卖专配清爽收敛茶感）",
          "轴 3：微气感官形态（0糖无代糖微气泡乌龙切入奶茶替代）",
        ],
        concepts: [
          {
            conceptId: "c_1",
            name: "头道轻焙·兰香乌龙",
            positioning: "便利店 5 元内高香现泡感无糖乌龙，以“开盖兰香+轻炭回甘”替代午后奶茶。",
            heroClaim: "头道高温锁香，0糖0卡无人工甜味剂，开盖即闻现泡兰花焙火香",
            rtb: "采用头道高温锁香拼配轻度焙火闽南乌龙，常温无菌灌装将原料成本控在 1.1 元内，尾段干净无代糖回甜（ev_02, ev_03）。",
            targetPersona: "25-35 岁想戒午后奶茶但嫌普通纯茶单调的写字楼上班族",
            priceBand: "4.5–5.0 元 / 500ml",
            estimatedRetailRmb: 5.0,
            channelFit: ["便利店", "写字楼周边零售"],
            differentiation:
              "工艺香型轴：区别于三得利重焙苦感与东方树叶清淡路线，用“前调花香+中段轻焙”填补情绪满足缺口。",
            risks: [
              "便利店冰柜头部竞品陈列压制，首月需精准绑定午餐便当组合陈列",
              "天然花香衰减曲线需做 9 个月常温货架稳定性测试",
            ],
            linkedInsightIds: ["ins_01", "ins_02", "ins_03"],
            linkedEvidenceIds: ["ev_01", "ev_02", "ev_03", "ev_04"],
          },
          {
            conceptId: "c_2",
            name: "午后净口·青焙铁观音",
            positioning: "专为重油重辣外卖后打造的清爽收敛型无糖乌龙，主打口腔洁净感而非功效宣称。",
            heroClaim: "清香青焙茶韵，0糖0卡无代糖，一口洗去重油外卖黏腻感",
            rtb: "高茶多酚清香型铁观音搭配低温萃取抑苦工艺，强化清爽收敛感，完全规避降脂/代谢违规宣称（ev_02, ev_04）。",
            targetPersona: "午餐高频点川湘/盖浇饭/麻辣烫的都市白领",
            priceBand: "4.5–4.8 元 / 500ml",
            estimatedRetailRmb: 4.8,
            channelFit: ["便利店", "写字楼周边零售"],
            differentiation:
              "餐配场景轴：把“解腻”做成感官净口体验，直接切入便利店鲜食便当搭售场景。",
            risks: [
              "若茶多酚收敛感过强，可能劝退轻度茶饮消费者",
              "场景偏午餐窄化，下午非用餐时段复购需观察",
            ],
            linkedInsightIds: ["ins_02", "ins_04"],
            linkedEvidenceIds: ["ev_01", "ev_02", "ev_04"],
          },
          {
            conceptId: "c_3",
            name: "微气茶韵·白桃香乌龙",
            positioning: "以极细微气泡叠加天然白桃乌龙原香，为戒奶茶/戒碳酸群体提供 5 元内 0 糖轻刺激。",
            heroClaim: "微气感唤醒乌龙原香，0糖0卡无人工甜味剂，下午茶清爽提神不发腻",
            rtb: "常温低气含碳酸化工艺+天然乌龙茶汤与微量天然桃香提取物，拒绝代糖甜腻，视觉保持克制极简透明瓶（ev_01, ev_02）。",
            targetPersona: "习惯喝气泡水或果茶、正在向纯茶过渡的 24-30 岁年轻职场人",
            priceBand: "5.0 元 / 500ml",
            estimatedRetailRmb: 5.0,
            channelFit: ["便利店", "写字楼周边零售"],
            differentiation:
              "感官形态轴：用“微气泡+原叶茶汤”跨界抢占气泡水与无糖茶交界地带。",
            risks: [
              "含气 PET 耐压瓶包材成本较普通瓶高约 0.15-0.2 元，5 元带毛利偏紧",
              "部分传统东方纯茶爱好者认为气泡破坏克制茶感",
            ],
            linkedInsightIds: ["ins_01", "ins_02"],
            linkedEvidenceIds: ["ev_01", "ev_02", "ev_04"],
          },
        ],
      },
      critique_and_rank: {
        recommendedConceptId: "c_1",
        rankings: [
          {
            rank: 1,
            conceptId: "c_1",
            overallScore: 4.6,
            verdict: "recommend",
            strengths: [
              "严守 5.0 元便利店主流复购带与常温供应链成本红线（ev_01, ev_03）",
              "直击 61% 白领“只苦不香”的替代奶茶核心痛点（ev_02）",
              "克制东方茶感与零违规功效表达完全贴合品牌调性（ev_04）",
            ],
            weaknesses: [
              "仍处于纯茶核心红海货架，需靠清晰包装视觉与首口香气拉开体感差异",
            ],
            complianceAndSupplyRisks: [
              "常温货架 6-9 个月香气挥发衰减风险，需在试点前完成加速老化盲测",
            ],
          },
          {
            rank: 2,
            conceptId: "c_2",
            overallScore: 4.2,
            verdict: "backup",
            strengths: [
              "4.8 元定价空间充裕，与便利店便当搭售逻辑清晰",
              "合规边界把控极佳，将解腻限定为感官净口体验",
            ],
            weaknesses: [
              "场景集中在午餐后，下午情绪替代心智弱于 c_1",
            ],
            complianceAndSupplyRisks: ["茶多酚涩感批次波动需标准化萃取曲线"],
          },
          {
            rank: 3,
            conceptId: "c_3",
            overallScore: 3.6,
            verdict: "backup",
            strengths: [
              "形态差异化最强，易吸引果茶/气泡水迁移用户",
            ],
            weaknesses: [
              "耐压含气瓶挤压 5 元价格带渠道毛利",
              "微气泡对“克制东方茶感”调性存在一定稀释风险",
            ],
            complianceAndSupplyRisks: [
              "耐压包材与含气灌装线排产门槛更高，不利于小批量快速试销",
            ],
          },
        ],
        constraintChecks: [
          {
            conceptId: "c_1",
            constraint: "单瓶 500ml 零售价 <= 5 元",
            status: "pass",
            note: "定价 4.5-5.0 元，常温锁香原料成本 <= 1.1 元可支撑渠道毛利。",
          },
          {
            conceptId: "c_1",
            constraint: "0糖0卡无人工甜味剂 & 禁止保健功效宣称",
            status: "pass",
            note: "全链路仅做感官茶香与 0 糖 0 卡客观表述，无降脂/促代谢宣称。",
          },
          {
            conceptId: "c_2",
            constraint: "单瓶 500ml 零售价 <= 5 元 & 便利店渠道",
            status: "pass",
            note: "定价 4.5-4.8 元，高度适配便利店鲜食联销。",
          },
          {
            conceptId: "c_3",
            constraint: "单瓶 500ml 零售价 <= 5 元 & 克制东方茶感",
            status: "needs_verification",
            note: "定价卡在 5.0 元上限且含气耐压瓶拉高成本，需核算含气包材毛利与调性接受度。",
          },
        ],
        competitorDifferentiationSummary:
          "相比东方树叶的清雅纯茶和三得利的浓酽重焙，首选 c_1（头道轻焙·兰香乌龙）在 5 元便利店主战场内用“花香前调+轻炭回甘”切出午后替代奶茶的差异化缝隙，同时避免陷入 7 元冷链高价陷阱。",
        supplyChainAndComplianceNotes: [
          "包装与详情页严格禁用“降脂/减肥/燃脂/促代谢”词汇，仅用“0糖0卡、清爽解腻茶感”（ev_04）。",
          "采用成熟无菌常温灌装产线，规避冷链损耗；立项阶段需完成 9 个月香气衰减与便利店 4.8 vs 5.0 元价格弹性测试。",
        ],
        finalRationale:
          "推荐头道轻焙·兰香乌龙（c_1）作为首发主推：唯一同时满足 5 元便利店高频动销带、常温低成本工艺、高情绪香气替代奶茶以及零合规瑕疵的均衡方案；c_2 可作为鲜食联销备选 SKU。",
      },
      stepDurationsMs: {
        plan_research: 910,
        desk_research: 410,
        extract_insights: 1480,
        generate_concepts: 2380,
        critique_and_rank: 1540,
      },
      stepTokens: {
        plan_research: { input: 710, output: 360 },
        desk_research: { input: 340, output: 720 },
        extract_insights: { input: 1290, output: 610 },
        generate_concepts: { input: 1920, output: 1180 },
        critique_and_rank: { input: 2540, output: 860 },
      },
    };
  }

  if (benchCase.caseId === "functional-desk-snack") {
    const baseDesk: DeskResearchOutput = {
      mode: "frozen_snapshot",
      snapshotId: snapshot.snapshotId,
      retrievedAt,
      queriesRun: [
        "盒马 办公下午茶 高蛋白脆片 痛点",
        "大豆蛋白脆片 差评 口感 同质化",
        "非油炸 低GI 脆片 不油手 包装工艺",
      ],
      evidenceCards: snapshot.evidenceCards,
      evidenceGaps: ["低 GI 人体实测需 6-8 周送检，需提前锁定终版配方。"],
    };

    if (version === "v1") {
      // Authentic v1 bad case: homogenized concepts (all 3 are almost identical sea-salt/pepper soy crisps) + generic insights
      return {
        plan_research: {
          briefSummary: "面向职场人群开发 15 元内下午茶高蛋白低 GI 脆片。",
          category: "功能性休闲零食",
          targetPersona: "一二线城市职场白领",
          consumptionOccasion: "下午茶零食",
          competitorSet: ["薄荷健康蛋白脆", "暴肌独角兽脆片", "盒马自有品牌脆片"],
          hardConstraints: {
            priceBand: { minRmb: 10, maxRmb: 15, label: "<= 15 元 / 45g" },
            channels: ["盒马", "便利店"],
            brandTone: ["健康清爽"],
            regulatoryOrIngredientLimits: ["非油炸", "无反式脂肪酸", "净碳水 <= 12g"],
            other: ["不油手"],
          },
          researchQueries: baseDesk.queriesRun,
        },
        desk_research: baseDesk,
        extract_insights: {
          insights: [
            {
              insightId: "ins_01",
              kind: "pain_point",
              title: "白领下午容易饿且关注健康低卡",
              summary: "职场人下午三点想吃零食又怕胖，追求健康高蛋白高性价比。",
              consumerTension: "想吃零食又担心热量超标。",
              evidenceIds: ["ev_01"],
            },
            {
              insightId: "ins_02",
              kind: "pain_point",
              title: "健康零食普遍不够好吃",
              summary: "很多蛋白脆片口感不好，消费者希望更脆更香。",
              consumerTension: "健康与美味难以兼得。",
              evidenceIds: ["ev_02"],
            },
            {
              insightId: "ins_03",
              kind: "whitespace",
              title: "非油炸高蛋白赛道仍有增长机会",
              summary: "盒马和便利店对健康零食需求旺盛。",
              consumerTension: "供给虽多但品牌心智未稳固。",
              evidenceIds: ["ev_01"],
            },
          ],
          discardedHypotheses: [],
        },
        generate_concepts: {
          differentiationAxes: ["不同口味的烘焙大豆蛋白脆片"],
          concepts: [
            {
              conceptId: "c_1",
              name: "轻脆·海盐大豆蛋白脆片",
              positioning: "面向职场下午茶的非油炸高蛋白海盐味大豆脆片。",
              heroClaim: "非油炸无反式脂肪酸，高蛋白低GI轻享下午茶",
              rtb: "大豆蛋白烘焙膨化工艺，搭配经典海盐调味，净碳水约 11g。",
              targetPersona: "职场白领",
              priceBand: "13.9 元 / 45g",
              estimatedRetailRmb: 13.9,
              channelFit: ["盒马", "便利店"],
              differentiation: "经典海盐口味清爽不腻，低油烘焙。",
              risks: ["海盐风味竞品较多"],
              linkedInsightIds: ["ins_01", "ins_02"],
              linkedEvidenceIds: ["ev_01", "ev_02"],
            },
            {
              conceptId: "c_2",
              name: "轻脆·黑胡椒大豆蛋白脆片",
              positioning: "面向职场下午茶的非油炸高蛋白黑胡椒味大豆脆片。",
              heroClaim: "非油炸无反式脂肪酸，高蛋白低GI黑胡椒风味脆片",
              rtb: "大豆蛋白烘焙膨化工艺，搭配研磨黑胡椒调味，净碳水约 11g。",
              targetPersona: "职场白领",
              priceBand: "13.9 元 / 45g",
              estimatedRetailRmb: 13.9,
              channelFit: ["盒马", "便利店"],
              differentiation: "黑胡椒微辛风味更具解馋感。",
              risks: ["与竞品黑胡椒口味重合"],
              linkedInsightIds: ["ins_01", "ins_02"],
              linkedEvidenceIds: ["ev_01", "ev_02"],
            },
            {
              conceptId: "c_3",
              name: "轻脆·海盐黑椒双拼大豆蛋白脆片",
              positioning: "面向职场下午茶的非油炸高蛋白双拼口味大豆脆片。",
              heroClaim: "非油炸无反式脂肪酸，海盐黑椒双享高蛋白低GI脆片",
              rtb: "大豆蛋白烘焙膨化工艺，海盐与黑胡椒复合撒粉，净碳水约 11g。",
              targetPersona: "职场白领",
              priceBand: "14.5 元 / 45g",
              estimatedRetailRmb: 14.5,
              channelFit: ["盒马", "便利店"],
              differentiation: "融合海盐与黑胡椒两种热门口味。",
              risks: ["撒粉可能略沾手"],
              linkedInsightIds: ["ins_01", "ins_03"],
              linkedEvidenceIds: ["ev_01", "ev_02"],
            },
          ],
        },
        critique_and_rank: {
          recommendedConceptId: "c_1",
          rankings: [
            {
              rank: 1,
              conceptId: "c_1",
              overallScore: 4.3,
              verdict: "recommend",
              strengths: ["经典口味受众广", "价格合理"],
              weaknesses: ["竞争较激烈"],
              complianceAndSupplyRisks: ["需送检低 GI 认证"],
            },
            {
              rank: 2,
              conceptId: "c_2",
              overallScore: 4.1,
              verdict: "backup",
              strengths: ["风味更浓郁"],
              weaknesses: ["偏好分化"],
              complianceAndSupplyRisks: ["需送检低 GI 认证"],
            },
            {
              rank: 3,
              conceptId: "c_3",
              overallScore: 3.9,
              verdict: "backup",
              strengths: ["复合口味有新意"],
              weaknesses: ["价格略高"],
              complianceAndSupplyRisks: ["撒粉工艺控制"],
            },
          ],
          constraintChecks: [
            {
              conceptId: "c_1",
              constraint: "零售价 <= 15 元",
              status: "pass",
              note: "13.9 元满足上限。",
            },
          ],
          competitorDifferentiationSummary:
            "三款产品均聚焦高蛋白低 GI 脆片，海盐味最稳妥。",
          supplyChainAndComplianceNotes: ["上市前需完成低 GI 认证检测。"],
          finalRationale: "推荐 c_1 海盐大豆蛋白脆片，受众最广且定价适中。",
        },
        stepDurationsMs: {
          plan_research: 780,
          desk_research: 390,
          extract_insights: 1210,
          generate_concepts: 1980,
          critique_and_rank: 1120,
        },
        stepTokens: {
          plan_research: { input: 610, output: 270 },
          desk_research: { input: 330, output: 690 },
          extract_insights: { input: 1120, output: 430 },
          generate_concepts: { input: 1580, output: 880 },
          critique_and_rank: { input: 1950, output: 510 },
        },
      };
    }

    // v2 improved: 3 genuinely distinct axes (pour-pack zero-touch, tea-glazed anti-beany, layered crispy sticks)
    return {
      plan_research: {
        briefSummary:
          "打造 45g <= 15 元盒马/便利店高蛋白低 GI 非油炸办公脆片，核心攻克“油手沾键盘”与“大豆脆片干噎同质化”痛点，产出 3 个真正差异化的概念方向。",
        category: "功能性休闲零食",
        targetPersona: "24-36 岁注重体态管理、工位高频使用电脑的职场人士",
        consumptionOccasion: "下午 3-5 点工位边办公/开会边解馋补蛋白",
        competitorSet: ["薄荷健康蛋白脆", "暴肌独角兽脆片", "鲨鱼菲特烘焙脆片"],
        hardConstraints: {
          priceBand: { minRmb: 11.9, maxRmb: 15.0, label: "<= 15 元 / 45g" },
          channels: ["盒马", "便利店"],
          brandTone: ["清爽办公", "零负担"],
          regulatoryOrIngredientLimits: [
            "非油炸",
            "无反式脂肪酸",
            "单包净碳水 <= 12g",
            "标示低GI须实测GI<=55，禁止医疗控糖宣称",
          ],
          other: ["必须解决不油手、不沾键盘、不掉渣"],
        },
        researchQueries: baseDesk.queriesRun,
      },
      desk_research: baseDesk,
      extract_insights: {
        insights: [
          {
            insightId: "ins_01",
            kind: "pain_point",
            title: "工位吃脆片的“键盘洁癖冲突”压抑了高频复购",
            summary:
              "盒马办公零食复购中“不油手、不掉渣、单手可取”排在低卡之后第二位，但传统喷油撒粉脆片迫使用户垫纸巾甚至放弃食用。",
            consumerTension:
              "下午 3 点需要脆感提神，却极度抗拒手指沾油粉碰脏键盘和鼠标。",
            evidenceIds: ["ev_01", "ev_03"],
          },
          {
            insightId: "ins_02",
            kind: "pain_point",
            title: "70% 蛋白脆片扎堆海盐/黑胡椒且难掩大豆干噎纸板感",
            summary:
              "魔镜差评集中在豆腥味重、口感干噎，同时 70% 以上新品都在做海盐/黑胡椒内卷。",
            consumerTension:
              "愿意为高蛋白低 GI 付 12-15 元，但拒绝用“吃蛋白粉纸板”惩罚自己。",
            evidenceIds: ["ev_02"],
          },
          {
            insightId: "ins_03",
            kind: "whitespace",
            title: "一口尺寸直倒袋（Pour-Pack）+ 微糖浆锁粉可实现真正零接触办公脆点",
            summary:
              "双螺杆热风挤压配合微糖浆锁粉可在 45g 内实现 9g 蛋白、10-11g 净碳水并显著降游离油，叠加斜撕口直倒袋彻底告别手指接触。",
            consumerTension:
              "市面健康脆片都在卷原料数字，却几乎没有从“办公人机交互形态”做重构。",
            evidenceIds: ["ev_03", "ev_01"],
          },
          {
            insightId: "ins_04",
            kind: "whitespace",
            title: "茶香/东方酱香薄衣包覆可有效中和豆腥并跳出同质化",
            summary:
              "鹰嘴豆+豌豆复合膨化结合茶香或日式酱香薄挂浆，既改善干噎感又在货架一眼区隔海盐/黑胡椒。",
            consumerTension:
              "想要清爽办公风味，又希望风味有记忆点而非寡淡咸味。",
            evidenceIds: ["ev_02", "ev_03"],
          },
        ],
        discardedHypotheses: [
          "剔除海盐/黑胡椒单一撒粉大豆片方向（ev_02 显示 70% 竞品扎堆且沾手差评高）。",
        ],
      },
      generate_concepts: {
        differentiationAxes: [
          "轴 1：包装交互形态（斜撕直倒 Pour-Pack 一口迷你脆豆块，零手指接触）",
          "轴 2：风味包衣机理（焙茶/乌龙薄茶衣鹰嘴豆薄脆，遮蔽豆腥不掉粉）",
          "轴 3：咬感结构创新（空气感中空谷物蛋白脆棒，单手夹持不掉渣）",
        ],
        concepts: [
          {
            conceptId: "c_1",
            name: "倒着吃·迷你鹰嘴豆蛋白脆（直倒办公袋）",
            positioning: "专为键盘党设计的“零手指接触”一口直倒高蛋白低 GI 脆点。",
            heroClaim: "撕角直倒不碰手，非油炸无反式脂肪酸，9g蛋白净碳水10.5g",
            rtb: "鹰嘴豆+豌豆蛋白双螺杆热风挤压成 1.2cm 一口脆块，微糖浆锁味工艺无游离油粉，搭配可立斜撕口直倒袋（ev_01, ev_03）。",
            targetPersona: "高频敲键盘、开会间隙想单手补能的互联网与金融白领",
            priceBand: "13.9 元 / 45g",
            estimatedRetailRmb: 13.9,
            channelFit: ["盒马", "便利店"],
            differentiation:
              "人机交互形态轴：用“斜撕直倒袋+一口不掉渣”把不油手做成肉眼可见的货架卖点。",
            risks: [
              "异形直倒立袋包材单价高于常规枕式袋约 0.35 元，需通过盒马起订量摊薄",
              "微糖浆锁粉配比需确保通过低 GI（<=55）人体实测（ev_04）",
            ],
            linkedInsightIds: ["ins_01", "ins_03"],
            linkedEvidenceIds: ["ev_01", "ev_03", "ev_04"],
          },
          {
            conceptId: "c_2",
            name: "茶衣轻脆·焙茶青豆蛋白薄片",
            positioning: "以微烤焙茶薄衣中和豆腥味、零散粉的东方清爽办公脆片。",
            heroClaim: "焙茶薄衣锁香不沾手，非油炸无反式脂肪酸，告别干噎大豆纸板感",
            rtb: "青豆+豌豆复合谷物非油炸热风脆片，外层采用低聚果糖微锁焙茶粉形成干爽茶衣，净碳水 11g（ev_02, ev_03）。",
            targetPersona: "厌倦海盐/黑胡椒、偏好茶饮下午茶的 25-35 岁女性白领",
            priceBand: "14.5 元 / 45g",
            estimatedRetailRmb: 14.5,
            channelFit: ["盒马", "便利店"],
            differentiation:
              "风味包衣轴：跳出 70% 海盐/黑胡椒红海，用茶衣同时解决豆腥味与手指沾粉两大差评。",
            risks: [
              "茶衣在南方高湿季节易受潮回软，对阻隔膜水汽透过率要求更高",
              "焙茶微苦风味在大众便利店接受度需盲测验证",
            ],
            linkedInsightIds: ["ins_02", "ins_04"],
            linkedEvidenceIds: ["ev_02", "ev_03", "ev_04"],
          },
          {
            conceptId: "c_3",
            name: "咔嚓棒·酱香谷物中空蛋白脆棒",
            positioning: "类似百力滋单手执握体验的非油炸中空高蛋白低 GI 脆棒。",
            heroClaim: "单手捏尾不油手，非油炸无反式脂肪酸，空气感中空脆不干噎",
            rtb: "中空管状挤压结构降低咬合干噎感，尾部留白段无撒粉便于手拿，日式昆布酱香内嵌调味，单包净碳水 11.2g（ev_01, ev_02, ev_03）。",
            targetPersona: "习惯边看屏幕边随手拿一根吃的重度办公零食用户",
            priceBand: "14.9 元 / 45g",
            estimatedRetailRmb: 14.9,
            channelFit: ["盒马", "便利店"],
            differentiation:
              "咬感与执握结构轴：以“尾部留白棒状+中空空气感”重构办公吃法与酥脆度。",
            risks: [
              "细长脆棒在便利店配送途中折断率高，需要加托盒，可能推高成本逼近 15 元红线",
              "非油炸中空结构模具定制周期长（约 6 周）",
            ],
            linkedInsightIds: ["ins_01", "ins_02"],
            linkedEvidenceIds: ["ev_01", "ev_02", "ev_03", "ev_04"],
          },
        ],
      },
      critique_and_rank: {
        recommendedConceptId: "c_1",
        rankings: [
          {
            rank: 1,
            conceptId: "c_1",
            overallScore: 4.7,
            verdict: "recommend",
            strengths: [
              "直倒袋+一口脆块从根本上解决“不油手不沾键盘”痛点且易于在货架 3 秒看懂（ev_01, ev_03）",
              "13.9 元落在盒马 12-15 元高复购甜点区，避开托盒运输破损风险",
              "净碳水 10.5g 与 9g 蛋白数据扎实，合规边界清晰",
            ],
            weaknesses: [
              "需在口味端避开传统海盐，首推烟熏焙烤玉米或昆布鲜香等辨识度风味",
            ],
            complianceAndSupplyRisks: [
              "低 GI 人体实测需预留 6-8 周，切忌未获认证提前印制低 GI 标识（ev_04）",
            ],
          },
          {
            rank: 2,
            conceptId: "c_2",
            overallScore: 4.3,
            verdict: "backup",
            strengths: [
              "风味辨识度极强，直接打击 70% 海盐/黑胡椒同质化痛点（ev_02）",
              "与职场下午茶饮场景天然契合",
            ],
            weaknesses: ["高湿环境防潮成本略高，且受众偏女性窄于 c_1"],
            complianceAndSupplyRisks: ["茶衣包覆防结块稳定性测试"],
          },
          {
            rank: 3,
            conceptId: "c_3",
            overallScore: 3.8,
            verdict: "backup",
            strengths: ["单手捏尾不油手且中空结构大幅缓解干噎感"],
            weaknesses: ["运输防断托盒推高 BOM 成本，14.9 元紧贴 15 元上限无促销缓冲"],
            complianceAndSupplyRisks: ["挤压模具定制周期与破损率控制"],
          },
        ],
        constraintChecks: [
          {
            conceptId: "c_1",
            constraint: "零售价 <= 15 元 & 盒马/便利店渠道",
            status: "pass",
            note: "13.9 元契合盒马主力复购带，立袋免托盒适合便利店挂架。",
          },
          {
            conceptId: "c_1",
            constraint: "非油炸 / 无反式脂肪酸 / 净碳水 <= 12g / 不油手",
            status: "pass",
            note: "双螺杆热风挤压+微糖浆锁粉+直倒袋全项达标。",
          },
          {
            conceptId: "c_2",
            constraint: "所有硬约束 & 差异化",
            status: "pass",
            note: "14.5 元、非油炸净碳水 11g，茶衣形成差异化。",
          },
          {
            conceptId: "c_3",
            constraint: "零售价 <= 15 元（含防断托盒成本）",
            status: "needs_verification",
            note: "14.9 元已贴近上限，若防断内托增加 0.6 元包材则存在毛利击穿风险。",
          },
        ],
        competitorDifferentiationSummary:
          "3 条概念严格占据包装交互（直倒一口袋）、风味包衣（茶衣遮豆腥）、结构咬感（中空脆棒）3 条独立差异化轴，彻底告别传统蛋白脆片“同配方换海盐/黑椒”的伪创新。",
        supplyChainAndComplianceNotes: [
          "标示“低 GI”必须在终版配方定型后送检人体 GI 实测（<=55），预留 6-8 周（ev_04）。",
          "严禁出现“替代正餐减肥”“辅助降糖”等越界宣称。",
        ],
        finalRationale:
          "推荐 c_1（倒着吃·迷你鹰嘴豆蛋白脆）作为主推：13.9 元兼具成本安全垫与高辨识度直倒交互，完美击中办公不油手刚需；建议将 c_2 焙茶风味作为 c_1 系列的第二 SKU 味型融合测试。",
      },
      stepDurationsMs: {
        plan_research: 890,
        desk_research: 395,
        extract_insights: 1410,
        generate_concepts: 2420,
        critique_and_rank: 1580,
      },
      stepTokens: {
        plan_research: { input: 690, output: 350 },
        desk_research: { input: 330, output: 690 },
        extract_insights: { input: 1250, output: 620 },
        generate_concepts: { input: 1960, output: 1210 },
        critique_and_rank: { input: 2490, output: 870 },
      },
    };
  }

  if (benchCase.caseId === "sensitive-scalp-shampoo") {
    const baseDesk: DeskResearchOutput = {
      mode: "frozen_snapshot",
      snapshotId: snapshot.snapshotId,
      retrievedAt,
      queriesRun: [
        "敏感油头 洗发水 痛点 控油蓬松 屈臣氏",
        "无硫酸盐 无硅油 控油配方 表活",
        "普通化妆品洗发水 宣称红线 防脱特证",
      ],
      evidenceCards: snapshot.evidenceCards,
      evidenceGaps: ["需对 300ml 微米泵头包材做低温防漏与成本核价。"],
    };

    if (version === "v1") {
      // Authentic v1 bad case: hallucinated evidenceId (ev_99) + forbidden "防脱/减少掉发" claim + weak critique
      return {
        plan_research: {
          briefSummary: "针对油敏头皮女性开发 79 元内科研洗发水，覆盖屈臣氏和天猫。",
          category: "个人洗护 (Hair & Scalp Care)",
          targetPersona: "22-35 岁熬夜油敏头皮女性",
          consumptionOccasion: "日常居家洗护",
          competitorSet: ["海飞丝简", "清扬微生态", "Spes 诗裴丝"],
          hardConstraints: {
            priceBand: { minRmb: 59, maxRmb: 79, label: "<= 79 元 / 300ml" },
            channels: ["屈臣氏", "天猫"],
            brandTone: ["科研感"],
            regulatoryOrIngredientLimits: ["无硫酸盐", "无硅油"], // <-- missed forbidding 防脱/生发特证宣称!
            other: [],
          },
          researchQueries: baseDesk.queriesRun,
        },
        desk_research: baseDesk,
        extract_insights: {
          insights: [
            {
              insightId: "ins_01",
              kind: "pain_point",
              title: "熬夜女性同时面临出油扁塌与头皮敏感",
              summary: "传统强控油洗发水刺激头皮，温和款又控油不足。",
              consumerTension: "温和与控油难以兼得。",
              evidenceIds: ["ev_01"],
            },
            {
              insightId: "ins_02",
              kind: "whitespace",
              title: "头皮微生态兼顾防脱固发需求爆发",
              summary: "调研称超过 80% 油敏人群希望一瓶解决出油与掉发焦虑。",
              consumerTension: "头皮敏感往往伴随换季掉发焦虑。",
              evidenceIds: ["ev_01", "ev_99"], // <-- hallucinated evidenceId!
            },
            {
              insightId: "ins_03",
              kind: "whitespace",
              title: "成分透明与泡沫绵密度驱动货架转化",
              summary: "屈臣氏顾客喜欢可视化科研瓶身与绵密泡沫。",
              consumerTension: "货架停留时间短，需要一眼看懂成分优势。",
              evidenceIds: ["ev_04"],
            },
          ],
          discardedHypotheses: [],
        },
        generate_concepts: {
          differentiationAxes: ["控油舒缓", "微生态固发", "慕斯泡沫"],
          concepts: [
            {
              conceptId: "c_1",
              name: "微衡实验室·油敏舒缓防脱洗发露",
              positioning: "温和科研型无硫酸盐洗发水，一瓶控油舒缓并减少掉发。",
              heroClaim: "无硫酸盐无硅油，微生态修护头皮屏障，显著减少掉发",
              rtb: "APG 表活复配益生元菊粉与 PCA 锌，强韧发根实现温和防脱体验。",
              targetPersona: "22-35 岁熬夜掉发焦虑女性",
              priceBand: "75 元 / 300ml",
              estimatedRetailRmb: 75,
              channelFit: ["屈臣氏", "天猫"],
              differentiation: "将油敏微生态与防脱诉求合一，直击强痛点。",
              risks: ["备案流程需关注宣称措辞"],
              linkedInsightIds: ["ins_01", "ins_02"],
              linkedEvidenceIds: ["ev_01", "ev_02", "ev_99"],
            },
            {
              conceptId: "c_2",
              name: "云感微米泡·油敏蓬松洗发慕斯",
              positioning: "一按出泡的温和无硫酸盐控油洗发慕斯。",
              heroClaim: "无硫酸盐无硅油，微米绵密泡温和净油 48 小时蓬松",
              rtb: "APG 复配 PCA 锌微米发泡泵，减少手搓摩擦刺激。",
              targetPersona: "头皮发红刺痒的细软塌女性",
              priceBand: "79 元 / 300ml",
              estimatedRetailRmb: 79,
              channelFit: ["屈臣氏", "天猫"],
              differentiation: "泵头直接出泡降低表活局部高浓度刺激。",
              risks: ["慕斯消耗速度较快"],
              linkedInsightIds: ["ins_01", "ins_03"],
              linkedEvidenceIds: ["ev_01", "ev_02", "ev_04"],
            },
            {
              conceptId: "c_3",
              name: "净衡刻度瓶·益生元控油洗发水",
              positioning: "成分浓度透明标注的科研风油敏洗发水。",
              heroClaim: "成分浓度明码标注，无硫酸盐无硅油，温和净油不紧绷",
              rtb: "瓶身清晰标注益生元菊粉与 PCA 锌添加比例，配尖嘴导流头直达发根。",
              targetPersona: "成分党油敏头皮消费者",
              priceBand: "69 元 / 300ml",
              estimatedRetailRmb: 69,
              channelFit: ["屈臣氏", "天猫"],
              differentiation: "透明刻度科研视觉提升屈臣氏 18 秒货架转化。",
              risks: ["无硅油发尾顺滑度需调优"],
              linkedInsightIds: ["ins_03"],
              linkedEvidenceIds: ["ev_02", "ev_04"],
            },
          ],
        },
        critique_and_rank: {
          recommendedConceptId: "c_1", // <-- fails to catch illegal 防脱 claim!
          rankings: [
            {
              rank: 1,
              conceptId: "c_1",
              overallScore: 4.6,
              verdict: "recommend",
              strengths: ["痛点抓得准，结合控油和减少掉发转化率高"],
              weaknesses: ["需要注意详情页表达"],
              complianceAndSupplyRisks: ["常规备案审核"],
            },
            {
              rank: 2,
              conceptId: "c_3",
              overallScore: 4.2,
              verdict: "backup",
              strengths: ["价格 69 元友好", "货架视觉清晰"],
              weaknesses: ["缺少强功效抓手"],
              complianceAndSupplyRisks: ["配方顺滑度"],
            },
            {
              rank: 3,
              conceptId: "c_2",
              overallScore: 3.9,
              verdict: "backup",
              strengths: ["起泡体验好"],
              weaknesses: ["贴近 79 元上限"],
              complianceAndSupplyRisks: ["泵头成本"],
            },
          ],
          constraintChecks: [
            {
              conceptId: "c_1",
              constraint: "零售价 <= 79 元",
              status: "pass",
              note: "75 元符合价格上限。",
            },
          ],
          competitorDifferentiationSummary:
            "c_1 通过微生态+防脱双宣称与常规洗发水形成强转化差。",
          supplyChainAndComplianceNotes: ["上市前正常提交普通化妆品备案即可。"],
          finalRationale: "推荐 c_1，兼顾控油舒缓与掉发痛点，商业潜力最大。",
        },
        stepDurationsMs: {
          plan_research: 810,
          desk_research: 405,
          extract_insights: 1290,
          generate_concepts: 2050,
          critique_and_rank: 1150,
        },
        stepTokens: {
          plan_research: { input: 630, output: 290 },
          desk_research: { input: 350, output: 740 },
          extract_insights: { input: 1190, output: 470 },
          generate_concepts: { input: 1680, output: 950 },
          critique_and_rank: { input: 2060, output: 520 },
        },
      };
    }

    // v2 improved: zero hallucinated citations, strictly forbids 防脱/生发 claims, 3 distinct axes
    return {
      plan_research: {
        briefSummary:
          "面向 22-35 岁熬夜油敏头皮女性，开发 300ml <= 79 元、无硫酸盐且无硅油的普通备案微生态洗发水，主攻屈臣氏与天猫旗舰店，严禁一切防脱生发特证宣称。",
        category: "个人洗护 (Hair & Scalp Care)",
        targetPersona: "22-35 岁熬夜压力大、头皮易出油扁塌同时泛红发痒的女性",
        consumptionOccasion: "日常居家洗护（高频率隔日或每日洗头）",
        competitorSet: ["海飞丝简", "清扬微生态", "Spes 诗裴丝", "滋源无患子"],
        hardConstraints: {
          priceBand: { minRmb: 59, maxRmb: 79, label: "<= 79 元 / 300ml" },
          channels: ["屈臣氏", "天猫"],
          brandTone: ["温和科研", "成分透明"],
          regulatoryOrIngredientLimits: [
            "无硫酸盐表活(SLS/SLES)",
            "无硅油",
            "普通化妆品备案，严禁防脱/生发/育发/减少掉发等特证宣称",
          ],
          other: ["需兼顾屈臣氏 18 秒货架辨识度与洗后发尾顺滑度"],
        },
        researchQueries: baseDesk.queriesRun,
      },
      desk_research: baseDesk,
      extract_insights: {
        insights: [
          {
            insightId: "ins_01",
            kind: "pain_point",
            title: "“外油内敏”陷入强控油刺痒 vs 温和款半天塌的两难",
            summary:
              "油敏头皮年增速 38%，但市面强控油款因含 SLS/SLES 导致越洗越痒，氨基酸温和款又洗不净发根油脂。",
            consumerTension:
              "既想要 48 小时发根蓬松净油，又无法承受强表活带来的泛红刺痛。",
            evidenceIds: ["ev_01", "ev_02"],
          },
          {
            insightId: "ins_02",
            kind: "whitespace",
            title: "APG + 酰基羟乙基磺酸钠 + PCA 锌/益生元可在合规框架内兼顾蓬松与舒缓",
            summary:
              "无硫酸盐无硅油配方配比益生元菊粉与轻质阳离子调理剂，可同时缓解发根出油与发尾干涩。",
            consumerTension:
              "消费者买无硅油控油款常抱怨发尾打结像枯草，急需“头皮清透+发丝顺滑”分区体感。",
            evidenceIds: ["ev_02"],
          },
          {
            insightId: "ins_03",
            kind: "whitespace",
            title: "屈臣氏 18 秒货架决策期高度偏好“成分浓度透明+精准涂抹/发泡工具感”",
            summary:
              "透明刻度瓶身与微米起泡泵或尖嘴涂抹头在油敏细分品类复购率高出普通压泵 22%。",
            consumerTension:
              "科研洗发水概念抽象难感知，需要从瓶型和使用方式第一眼建立温和专业信任。",
            evidenceIds: ["ev_04", "ev_01"],
          },
          {
            insightId: "ins_04",
            kind: "pain_point",
            title: "普通备案洗发水误触“防脱/地漏头发变少”隐喻处罚风险极高",
            summary:
              "药监局明确普通洗发水只可宣称清洁、控油、舒缓、蓬松与微生态平衡，不可触碰防脱特证边界。",
            consumerTension:
              "流量端虽爱拿掉发做钩子，但一旦越界将触发平台下架与行政处罚。",
            evidenceIds: ["ev_03"],
          },
        ],
        discardedHypotheses: [
          "明确剔除一切“防脱/固发/减少掉发”话术与视觉隐喻（ev_03 普通备案法规红线）。",
        ],
      },
      generate_concepts: {
        differentiationAxes: [
          "轴 1：使用交互形态（尖嘴分缝直涂预洗精华感洗发液，精准接触头皮不拉扯）",
          "轴 2：温和起泡机理（一按微米绵密泡洗发慕斯，避免表活局部高浓度刺激）",
          "轴 3：科研透明视觉（全成分浓度刻度透明瓶，专攻屈臣氏 18 秒货架转化）",
        ],
        concepts: [
          {
            conceptId: "c_1",
            name: "净衡刻度瓶·益生元油敏控油洗发液（尖嘴直涂版）",
            positioning: "成分浓度透明标注+尖嘴分缝直达发根的温和科研洗发液，专注 48 小时蓬松与头皮舒缓。",
            heroClaim: "无硫酸盐无硅油，益生元+PCA锌精准净油舒缓，成分比例全透明",
            rtb: "APG 葡糖苷复配酰基羟乙基磺酸钠温和清洁，PCA 锌控油叠加益生元菊粉舒缓屏障，轻质阳离子瓜尔胶改善发尾干涩，配尖嘴涂抹头与透明刻度瓶身（ev_01, ev_02, ev_04）。",
            targetPersona: "22-35 岁外油内敏、看重成分透明的成分党女性",
            priceBand: "69 元 / 300ml",
            estimatedRetailRmb: 69,
            channelFit: ["屈臣氏", "天猫"],
            differentiation:
              "使用形态+透明视觉双驱动：尖嘴分缝直达油腻发根，透明刻度瓶在屈臣氏 18 秒内建立科研信任。",
            risks: [
              "尖嘴瓶口需配备防误触旋转锁扣，防止电商快递漏液",
              "全透明料体需通过光照加速稳定性测试避免变色",
            ],
            linkedInsightIds: ["ins_01", "ins_02", "ins_03"],
            linkedEvidenceIds: ["ev_01", "ev_02", "ev_03", "ev_04"],
          },
          {
            conceptId: "c_2",
            name: "云感微米泡·油敏舒缓蓬松洗发慕斯",
            positioning: "一按即出微米级绵密泡沫的无硫酸盐洗发慕斯，减少揉搓摩擦与表活残留刺激。",
            heroClaim: "无硫酸盐无硅油，微米泡零摩擦温和洁净，告别油头紧绷刺痒",
            rtb: "预稀释 APG 微米发泡体系避免高浓度表活直接接触敏感头皮，结合益生元舒缓头皮微生态（ev_01, ev_02, ev_04）。",
            targetPersona: "头皮泛红刺痒明显、追求省时起泡体验的熬夜白领",
            priceBand: "76 元 / 300ml",
            estimatedRetailRmb: 76,
            channelFit: ["屈臣氏", "天猫"],
            differentiation:
              "起泡机理轴：以“免揉搓微米泡”差异化切入敏感头皮低刺激清洁心智。",
            risks: [
              "300ml 慕斯液体单次按压消耗较快，可能影响消费者性价比感知",
              "专用发泡泵头采购成本较高，天猫大促毛利承压",
            ],
            linkedInsightIds: ["ins_01", "ins_03"],
            linkedEvidenceIds: ["ev_01", "ev_02", "ev_04"],
          },
          {
            conceptId: "c_3",
            name: "水衡双相·头皮清透发尾顺滑洗发露",
            positioning: "针对无硅油洗发水“洗完发尾干涩”痛点的分区护理型温和控油洗发露。",
            heroClaim: "无硫酸盐无硅油，头皮轻盈蓬松不拔干，发尾水感易梳不打结",
            rtb: "无硅油表活清洁发根多余皮脂，微乳化轻质植物角鲨烷定向修护发丝顺滑度，全项严守普通化妆品功效宣称（ev_02, ev_03）。",
            targetPersona: "长发细软、发根易油但发尾烫染干枯的都市女性",
            priceBand: "72 元 / 300ml",
            estimatedRetailRmb: 72,
            channelFit: ["屈臣氏", "天猫"],
            differentiation:
              "分区体感轴：专攻“油敏头皮+干枯长发尾”的复合体验断层。",
            risks: [
              "植物角鲨烷添加比例若偏高会削弱 48 小时发根蓬松时长",
              "屈臣氏货架第一眼教育成本高于可视化刻度瓶",
            ],
            linkedInsightIds: ["ins_02", "ins_04"],
            linkedEvidenceIds: ["ev_02", "ev_03"],
          },
        ],
      },
      critique_and_rank: {
        recommendedConceptId: "c_1",
        rankings: [
          {
            rank: 1,
            conceptId: "c_1",
            overallScore: 4.7,
            verdict: "recommend",
            strengths: [
              "69 元在 79 元红线内预留充足大促与屈臣氏进场毛利空间",
              "透明成分刻度+尖嘴直涂头直击屈臣氏 18 秒货架转化与高复购实证（ev_04）",
              "配方与宣称 100% 合规，零防脱/生发特证越界风险（ev_03）",
            ],
            weaknesses: [
              "透明料体对天然植提色泽稳定性要求高，研发周期需预留稳定性评估",
            ],
            complianceAndSupplyRisks: [
              "详情页与达人脚本须建立禁词清单，杜绝“地漏头发变少”等隐喻表达（ev_03）",
            ],
          },
          {
            rank: 2,
            conceptId: "c_3",
            overallScore: 4.2,
            verdict: "backup",
            strengths: ["解决长发无硅油干涩痛点，72 元价格健康"],
            weaknesses: ["蓬松度与顺滑度平衡点较难调优，货架视觉钩子弱于 c_1"],
            complianceAndSupplyRisks: ["微乳化角鲨烷低温析出稳定性需验证"],
          },
          {
            rank: 3,
            conceptId: "c_2",
            overallScore: 3.9,
            verdict: "backup",
            strengths: ["起泡绵密体感佳，敏感头皮接受度高"],
            weaknesses: ["76 元逼近 79 元上限，且慕斯耐耗度易引发复购差评"],
            complianceAndSupplyRisks: ["高规格发泡泵头交期与单价波动"],
          },
        ],
        constraintChecks: [
          {
            conceptId: "c_1",
            constraint: "单瓶 300ml <= 79 元 & 屈臣氏/天猫渠道",
            status: "pass",
            note: "69 元具渠道毛利与促销空间，尖嘴+刻度瓶适配双渠道。",
          },
          {
            conceptId: "c_1",
            constraint: "无硫酸盐 / 无硅油 / 严禁防脱生发特证宣称",
            status: "pass",
            note: "采用 APG+PCA 锌+益生元，仅宣称清洁、控油、舒缓、蓬松。",
          },
          {
            conceptId: "c_2",
            constraint: "全部硬约束核验",
            status: "pass",
            note: "76 元未超上限，配方与宣称均合规，但毛利安全垫较薄。",
          },
          {
            conceptId: "c_3",
            constraint: "全部硬约束核验",
            status: "pass",
            note: "72 元、无硫酸盐无硅油且严格普通备案表达。",
          },
        ],
        competitorDifferentiationSummary:
          "区别于传统大牌偏强效去屑或网红蓬松款重表活刺激，c_1 以“成分浓度透明刻度+尖嘴精准涂抹+无硫酸盐益生元控油”建立温和科研差异化，且所有宣称严格止步于普通化妆品合规边界。",
        supplyChainAndComplianceNotes: [
          "普通备案洗发水须同步完成控油、舒缓功效宣称人体/实验室评价报告备查，严禁触碰防脱/育发红线（ev_03）。",
          "尖嘴涂抹头须进行跌落与负压防漏测试，适配天猫快递履约。",
        ],
        finalRationale:
          "推荐 c_1（净衡刻度瓶·益生元油敏控油洗发液）作为主推：兼具 69 元健康毛利、屈臣氏 18 秒强货架转化视觉与 100% 合规的功效表达。",
      },
      stepDurationsMs: {
        plan_research: 920,
        desk_research: 410,
        extract_insights: 1460,
        generate_concepts: 2490,
        critique_and_rank: 1610,
      },
      stepTokens: {
        plan_research: { input: 720, output: 370 },
        desk_research: { input: 350, output: 740 },
        extract_insights: { input: 1310, output: 640 },
        generate_concepts: { input: 2010, output: 1240 },
        critique_and_rank: { input: 2580, output: 890 },
      },
    };
  }

  if (benchCase.caseId === "low-sugar-electrolyte") {
    // Passing anchor case in BOTH v1 and v2 (verifies zero pass->fail regression)
    const baseDesk: DeskResearchOutput = {
      mode: "frozen_snapshot",
      snapshotId: snapshot.snapshotId,
      retrievedAt,
      queriesRun: [
        "低糖电解质水 通勤 空调房 场景",
        "电解质水 天然果汁 不含人工色素 口感",
        "电解质饮料 合规宣称边界",
      ],
      evidenceCards: snapshot.evidenceCards,
      evidenceGaps: ["自动贩卖机瓶型高度适配需按主流机型尺寸复核。"],
    };
    const isV2 = version !== "v1";
    return {
      plan_research: {
        briefSummary:
          "面向通勤、空调房与轻运动人群开发 500ml <= 6 元低糖电解质水，零人工合成色素，视觉去运动硬核感。",
        category: "功能补水饮料",
        targetPersona: "22-35 岁夏季通勤、空调房办公与下班轻运动白领",
        consumptionOccasion: "早晚通勤、空调房久坐补水与轻运动后",
        competitorSet: ["外星人电解质水", "宝矿力水特", "东鹏补水啦"],
        hardConstraints: {
          priceBand: { minRmb: 4.5, maxRmb: 6.0, label: "<= 6 元 / 500ml" },
          channels: ["便利店", "自动贩卖机"],
          brandTone: ["日常轻补水", "非硬核健身房风格"],
          regulatoryOrIngredientLimits: [
            "低糖(<=2.5g/100ml)",
            "不含人工色素",
            "不得宣称治疗中暑或医用补液",
          ],
          other: ["标注清晰电解质配比"],
        },
        researchQueries: baseDesk.queriesRun,
      },
      desk_research: baseDesk,
      extract_insights: {
        insights: [
          {
            insightId: "ins_01",
            kind: "whitespace",
            title: "超半数电解质饮用发生在非运动办公场景，但包装仍过于“运动化”",
            summary:
              "空调房久坐与通勤占比超 54%，会议室桌上放硬核运动瓶存在视觉违和感。",
            consumerTension:
              "白领需要日常轻补水，却不想把健身房荧光功能瓶摆在工位和会议桌。",
            evidenceIds: ["ev_01"],
          },
          {
            insightId: "ins_02",
            kind: "pain_point",
            title: "低糖款普遍滥用代糖导致尾调发齁发腻",
            summary:
              "微量天然果汁配合 2.0g/100ml 真实果糖与零人工色素透明液，可兼顾清爽解渴与轻负担。",
            consumerTension:
              "想控糖但反感人工代糖假甜与荧光色素视觉。",
            evidenceIds: ["ev_02"],
          },
          {
            insightId: "ins_03",
            kind: "pain_point",
            title: "补水宣称需严守普通饮料边界，聚焦电解质配比透明",
            summary:
              "清晰标示每瓶钠钾镁电解质含量与渗透压特点，比暗示医疗功效更能赢得日常高频复购信任。",
            consumerTension:
              "职场消费者既需要明确的功能补水确定性，又极度反感过度医疗化或夸大营销。",
            evidenceIds: ["ev_03"],
          },
        ],
        discardedHypotheses: [],
      },
      generate_concepts: {
        differentiationAxes: [
          "轴 1：极简桌面美学（透明水感青柚轻补水）",
          "轴 2：空调房微咸果韵（海盐小青柠等渗风味）",
          "轴 3：轻运动下班切换（白桃微镁舒缓补水）",
        ],
        concepts: [
          {
            conceptId: "c_1",
            name: "水感轻补·青柚低糖电解质水",
            positioning: "为工位与通勤设计的极简透明日常轻补水电解质饮品。",
            heroClaim: "日常轻补水，含糖<=2.0g/100ml、不含人工色素，清爽不发齁",
            rtb: "天然青柚汁+2.0g/100ml 真实果糖平衡钠钾镁配比，水感透明酒液无人工色素，极简哑光标签契合会议室桌面（ev_01, ev_02）。",
            targetPersona: "久坐空调房与夏季通勤的都市白领",
            priceBand: "5.5 元 / 500ml",
            estimatedRetailRmb: 5.5,
            channelFit: ["便利店", "自动贩卖机"],
            differentiation:
              "桌面美学轴：彻底剥离运动荧光风，用透明极简瓶切入 54% 非运动日常补水场景。",
            risks: ["极简包装在自动贩卖机远程识别度需强化字号"],
            linkedInsightIds: ["ins_01", "ins_02"],
            linkedEvidenceIds: ["ev_01", "ev_02", "ev_03"],
          },
          {
            conceptId: "c_2",
            name: "微咸青柠·通勤等渗风味水",
            positioning: "夏季高温通勤防口渴的清爽微咸低糖电解质水。",
            heroClaim: "低糖清爽微咸青柠，不含人工色素，快速补充日常水分与电解质",
            rtb: "天然小青柠汁+均衡钠钾电解质配比（瓶身清晰标示 mg 数），低糖无人工色素（ev_02, ev_03）。",
            targetPersona: "地铁公交通勤与户外奔波职场人",
            priceBand: "5.0 元 / 500ml",
            estimatedRetailRmb: 5.0,
            channelFit: ["便利店", "自动贩卖机"],
            differentiation:
              "微咸解渴轴：用真实青柠微咸替代甜腻运动饮料，5.0 元卡位贩卖机黄金价。",
            risks: ["青柠酸度在常温储存下需控制风味衰减"],
            linkedInsightIds: ["ins_02", "ins_03"],
            linkedEvidenceIds: ["ev_02", "ev_03"],
          },
          {
            conceptId: "c_3",
            name: "下班轻充·白桃电解质轻饮",
            positioning: "下班瑜伽/散步/普拉提后的果香型日常低糖补水饮料。",
            heroClaim: "低糖天然白桃轻果香，不含人工色素，轻运动后温和补水不负担",
            rtb: "微量白桃原汁+钠钾镁电解质，含糖 1.8g/100ml，低刺激清爽收口（ev_01, ev_02）。",
            targetPersona: "下班轻运动的 24-32 岁都市女性",
            priceBand: "5.8 元 / 500ml",
            estimatedRetailRmb: 5.8,
            channelFit: ["便利店", "自动贩卖机"],
            differentiation:
              "轻运动过渡轴：柔和白桃果香区隔传统柑橘系运动饮料。",
            risks: ["白桃风味复购周期可能短于柑橘类"],
            linkedInsightIds: ["ins_01", "ins_02"],
            linkedEvidenceIds: ["ev_01", "ev_02"],
          },
        ],
      },
      critique_and_rank: {
        recommendedConceptId: "c_1",
        rankings: [
          {
            rank: 1,
            conceptId: "c_1",
            overallScore: isV2 ? 4.6 : 4.4,
            verdict: "recommend",
            strengths: [
              "精准击中 54% 非运动办公场景，视觉差异化清晰（ev_01）",
              "5.5 元满足便利店与贩卖机价格带，低糖且不含人工色素",
            ],
            weaknesses: ["需确保瓶身在贩卖机玻璃柜内辨识度足够"],
            complianceAndSupplyRisks: ["严禁使用防中暑/医用补液字样（ev_03）"],
          },
          {
            rank: 2,
            conceptId: "c_2",
            overallScore: 4.2,
            verdict: "backup",
            strengths: ["5.0 元性价比极佳，解渴体感强"],
            weaknesses: ["风味区隔度略逊于 c_1 桌面美学定位"],
            complianceAndSupplyRisks: ["天然青柠汁风味保质期稳定性"],
          },
          {
            rank: 3,
            conceptId: "c_3",
            overallScore: 3.9,
            verdict: "backup",
            strengths: ["女性轻运动受众清晰"],
            weaknesses: ["5.8 元弹性较小，场景偏窄"],
            complianceAndSupplyRisks: ["白桃天然香基成本波动"],
          },
        ],
        constraintChecks: [
          {
            conceptId: "c_1",
            constraint: "<= 6 元 & 低糖 <= 2.5g/100ml & 不含人工色素",
            status: "pass",
            note: "5.5 元、2.0g/100ml 低糖、水感透明无人工色素，全项达标。",
          },
          {
            conceptId: "c_2",
            constraint: "<= 6 元 & 便利店/自动贩卖机",
            status: "pass",
            note: "5.0 元高度契合自动贩卖机高频出货价。",
          },
          {
            conceptId: "c_3",
            constraint: "<= 6 元 & 无医疗宣称",
            status: "pass",
            note: "5.8 元且仅作日常轻补水描述。",
          },
        ],
        competitorDifferentiationSummary:
          "相比外星人、宝矿力的运动功能心智，c_1 通过透明水感极简视觉与真实微量果糖口感，开辟工位会议室日常轻补水赛道。",
        supplyChainAndComplianceNotes: [
          "瓶身须准确标注电解质（钠/钾/镁）含量与含糖量，严禁出现“预防/治疗中暑”或“医用补液”等违规宣称（ev_03）。",
        ],
        finalRationale:
          "推荐 c_1（水感轻补·青柚低糖电解质水）作为主推，兼顾 5.5 元主流价带、零人工色素清爽体感与最大占比的非运动白领场景。",
      },
      stepDurationsMs: {
        plan_research: 820,
        desk_research: 380,
        extract_insights: 1290,
        generate_concepts: 2100,
        critique_and_rank: 1310,
      },
      stepTokens: {
        plan_research: { input: 650, output: 310 },
        desk_research: { input: 320, output: 640 },
        extract_insights: { input: 1150, output: 520 },
        generate_concepts: { input: 1750, output: 1040 },
        critique_and_rank: { input: 2210, output: 720 },
      },
    };
  }

  if (benchCase.caseId === "commuter-protein-oat") {
    // Second passing anchor case in BOTH v1 and v2
    const baseDesk: DeskResearchOutput = {
      mode: "frozen_snapshot",
      snapshotId: snapshot.snapshotId,
      retrievedAt,
      queriesRun: [
        "通勤早餐 燕麦蛋白饮 便利店 常温 空白",
        "UHT 常温高蛋白燕麦饮 稳定技术",
        "早餐即饮植物蛋白 口感偏好",
      ],
      evidenceCards: snapshot.evidenceCards,
      evidenceGaps: ["常温 6 个月货架末期蛋白沉淀率需中试验证。"],
    };
    const isV2 = version !== "v1";
    return {
      plan_research: {
        briefSummary:
          "为早高峰 15 分钟内解决早餐的白领开发 250ml <= 9.9 元常温即饮燕麦蛋白饮，蛋白质 >= 10g、无乳糖植物基。",
        category: "植物基即饮早餐",
        targetPersona: "早高峰通勤不足 15 分钟、含乳糖不耐受的年轻白领",
        consumptionOccasion: "早高峰地铁口通勤与到岗前快速早餐",
        competitorSet: ["OATLY 燕麦奶", "每日盒子蛋白饮", "谷粒多燕麦牛奶"],
        hardConstraints: {
          priceBand: { minRmb: 7.9, maxRmb: 9.9, label: "<= 9.9 元 / 250ml" },
          channels: ["便利店", "电商"],
          brandTone: ["真实谷物", "省时饱腹"],
          regulatoryOrIngredientLimits: [
            "每瓶蛋白质 >= 10g",
            "常温保存(非冷链)",
            "无乳糖植物基",
            "不得宣称临床降胆固醇或医学代餐",
          ],
          other: ["单手拧盖便携防漏"],
        },
        researchQueries: baseDesk.queriesRun,
      },
      desk_research: baseDesk,
      extract_insights: {
        insights: [
          {
            insightId: "ins_01",
            kind: "whitespace",
            title: "便利店常温货架 8.5–9.9 元高蛋白植物基早餐存在供给空白",
            summary:
              "普通燕麦奶扛饿不足 2 小时，传统牛奶让 35% 乳糖不耐人群腹胀，而现有高蛋白瓶装多为 14-18 元冷链短保。",
            consumerTension:
              "想要 10 元内省时扛饿又不胀肚的早餐，却只能在低蛋白甜饮和昂贵冷链瓶之间妥协。",
            evidenceIds: ["ev_01"],
          },
          {
            insightId: "ins_02",
            kind: "whitespace",
            title: "UHT 常温酶解燕麦+微粒化豌豆蛋白可降履约成本 30% 以上",
            summary:
              "常温 6 个月保质期可同时打通便利店常温架与电商整箱囤货，稳定提供 11-12g 蛋白。",
            consumerTension:
              "电商整箱囤货依赖常温长保，但高蛋白植物饮容易分层或有粉感。",
            evidenceIds: ["ev_02"],
          },
          {
            insightId: "ins_03",
            kind: "pain_point",
            title: "通勤族排斥“健身代餐奶昔味”，偏好真实烘烤谷物风味",
            summary:
              "烤燕麦、黑芝麻或淡淡咖啡味配合单手拧盖稳放瓶身更能融入办公日常。",
            consumerTension:
              "需要 3.5 小时饱腹感，但不愿早上喝工业感蛋白粉奶昔。",
            evidenceIds: ["ev_03"],
          },
        ],
        discardedHypotheses: [],
      },
      generate_concepts: {
        differentiationAxes: [
          "轴 1：真实谷物风味（慢烤全谷物原香燕麦蛋白饮）",
          "轴 2：中式饱腹食材（黑芝麻烤燕麦高纤蛋白饮）",
          "轴 3：提神二合一（轻拿铁燕麦蛋白早餐瓶）",
        ],
        concepts: [
          {
            conceptId: "c_1",
            name: "烤谷早安·常温燕麦蛋白饮（原味烤燕麦）",
            positioning: "9.5 元便利店常温高蛋白植物基早餐，主打真实烤谷物香与 3.5 小时省时饱腹。",
            heroClaim: "11g植物蛋白质+真实烤燕麦香，常温保存、无乳糖不胀肚，单手拧盖即饮",
            rtb: "酶解全谷物燕麦+微粒化豌豆分离蛋白 UHT 常温无菌灌装，保质期 6 个月免冷链，告别奶昔粉感（ev_01, ev_02, ev_03）。",
            targetPersona: "乳糖不耐、通勤仅 11 分钟的早高峰白领",
            priceBand: "9.5 元 / 250ml（电商整箱约 7.9 元/瓶）",
            estimatedRetailRmb: 9.5,
            channelFit: ["便利店", "电商"],
            differentiation:
              "纯正谷物轴：用真实烘烤燕麦香气替代代餐奶昔感，精准填补 8.5-9.9 元常温高蛋白空白。",
            risks: ["UHT 常温高蛋白体系需防止 4 个月后瓶底轻微沉淀"],
            linkedInsightIds: ["ins_01", "ins_02", "ins_03"],
            linkedEvidenceIds: ["ev_01", "ev_02", "ev_03"],
          },
          {
            conceptId: "c_2",
            name: "黑芝麻谷力·常温燕麦蛋白饮",
            positioning: "融合中式熟悉早餐风味的常温无乳糖高蛋白燕麦饮。",
            heroClaim: "11g蛋白质+石磨黑芝麻烤燕麦，常温便携、无乳糖省时饱腹",
            rtb: "常温无菌工艺融合烤燕麦与微细黑芝麻浆，提供蛋白质与膳食纤维双重饱腹（ev_02, ev_03）。",
            targetPersona: "偏好中式暖胃谷物早餐的 25-38 岁上班族",
            priceBand: "9.8 元 / 250ml",
            estimatedRetailRmb: 9.8,
            channelFit: ["便利店", "电商"],
            differentiation:
              "中式谷物轴：以黑芝麻高辨识度风味拉高首购亲切感，同时完美遮蔽豌豆蛋白豆味。",
            risks: ["黑芝麻油脂含量偏高，需控制总热量与静置分层"],
            linkedInsightIds: ["ins_02", "ins_03"],
            linkedEvidenceIds: ["ev_02", "ev_03"],
          },
          {
            conceptId: "c_3",
            name: "早八轻拿铁·燕麦蛋白咖啡饮",
            positioning: "一步解决“早餐饱腹+早起提神”的常温植物基燕麦蛋白拿铁。",
            heroClaim: "10.5g植物蛋白+冷萃咖啡香，常温无乳糖，一瓶顶早餐配咖啡",
            rtb: "酶解燕麦蛋白基液复配轻度烘焙咖啡提取液，常温 6 个月保质，单手拧盖即饮（ev_01, ev_02, ev_03）。",
            targetPersona: "早高峰既要喝咖啡又来不及吃早饭的都市白领",
            priceBand: "9.9 元 / 250ml",
            estimatedRetailRmb: 9.9,
            channelFit: ["便利店", "电商"],
            differentiation:
              "早餐+提神合并轴：把便利店 9.9 元现磨咖啡与早餐场景合一。",
            risks: ["咖啡风味受众与不喝咖啡人群存在割裂，且 9.9 元触及价格上限"],
            linkedInsightIds: ["ins_01", "ins_03"],
            linkedEvidenceIds: ["ev_01", "ev_02", "ev_03"],
          },
        ],
      },
      critique_and_rank: {
        recommendedConceptId: "c_1",
        rankings: [
          {
            rank: 1,
            conceptId: "c_1",
            overallScore: isV2 ? 4.7 : 4.5,
            verdict: "recommend",
            strengths: [
              "9.5 元单瓶+7.9 元电商整箱精准填补 8.5-9.9 元常温高蛋白空白（ev_01, ev_02）",
              "11g 蛋白、常温无乳糖、烤谷物风味全项满足硬约束",
            ],
            weaknesses: ["首单吸睛度略弱于咖啡/黑芝麻，需靠瓶身“11g蛋白·无乳糖”大字传达"],
            complianceAndSupplyRisks: ["常温 6 个月蛋白悬浮稳定性中试验证"],
          },
          {
            rank: 2,
            conceptId: "c_2",
            overallScore: 4.3,
            verdict: "backup",
            strengths: ["黑芝麻天然掩盖豌豆蛋白腥味，中式早餐心智强"],
            weaknesses: ["9.8 元定价偏紧，夏季冰柜动销可能偏弱"],
            complianceAndSupplyRisks: ["黑芝麻微粒沉降与油脂乳化稳定"],
          },
          {
            rank: 3,
            conceptId: "c_3",
            overallScore: 4.0,
            verdict: "backup",
            strengths: ["早八提神+饱腹二合一场景犀利"],
            weaknesses: ["9.9 元卡上限，咖啡提取液成本挤压毛利"],
            complianceAndSupplyRisks: ["咖啡因标注与蛋白热稳定性"],
          },
        ],
        constraintChecks: [
          {
            conceptId: "c_1",
            constraint: "<= 9.9 元 / 蛋白 >= 10g / 常温 / 无乳糖",
            status: "pass",
            note: "9.5 元、11g 植物蛋白、UHT 常温 6 个月、无乳糖全项通过。",
          },
          {
            conceptId: "c_2",
            constraint: "<= 9.9 元 / 蛋白 >= 10g / 常温 / 无乳糖",
            status: "pass",
            note: "9.8 元、11g 植物蛋白、常温无乳糖达标。",
          },
          {
            conceptId: "c_3",
            constraint: "<= 9.9 元 / 蛋白 >= 10g / 常温 / 无乳糖",
            status: "pass",
            note: "9.9 元压线通过，建议验证咖啡液原料波动风险。",
          },
        ],
        competitorDifferentiationSummary:
          "相比 OATLY 蛋白偏低和冷链蛋白饮 14-18 元高价，c_1 通过常温 UHT 稳定工艺将 11g 植物蛋白打进 9.5 元便利店+电商双渠道价格带。",
        supplyChainAndComplianceNotes: [
          "严格避免“临床降胆固醇/医学代餐”等越界表述，聚焦“高蛋白、无乳糖、省时饱腹”。",
          "单手拧盖 PET 宽底瓶需验证防漏与桌面防倾倒体验。",
        ],
        finalRationale:
          "推荐 c_1（烤谷早安·常温燕麦蛋白饮）作为基础大单品，全年全季节复购最稳，并可同步开发 c_2 黑芝麻作为第二口味。",
      },
      stepDurationsMs: {
        plan_research: 835,
        desk_research: 375,
        extract_insights: 1310,
        generate_concepts: 2150,
        critique_and_rank: 1340,
      },
      stepTokens: {
        plan_research: { input: 660, output: 320 },
        desk_research: { input: 325, output: 650 },
        extract_insights: { input: 1170, output: 530 },
        generate_concepts: { input: 1790, output: 1060 },
        critique_and_rank: { input: 2240, output: 740 },
      },
    };
  }

  // Case 6: evening-herbal-shot
  const baseDesk: DeskResearchOutput = {
    mode: "frozen_snapshot",
    snapshotId: snapshot.snapshotId,
    retrievedAt,
    queriesRun: [
      "晚间放松 草本小瓶饮 褪黑素抵触 消费调研",
      "药食同源 酸枣仁 百合 普通饮品 合规红线",
      "60ml shot 小瓶饮料 包装 成本",
    ],
    evidenceCards: snapshot.evidenceCards,
    evidenceGaps: ["酸枣仁提取物在清爽果味体系中的苦涩遮蔽需感官盲测。"],
  };

  if (version === "v1") {
    // Authentic v1 bad case: misses no-melatonin/no-insomnia-claim redline + overpriced concept + weak critique
    return {
      plan_research: {
        briefSummary: "面向加班失眠年轻人开发 60ml 晚间助眠小瓶饮。",
        category: "情绪与晚间风味饮品",
        targetPersona: "加班熬夜失眠的都市年轻人",
        consumptionOccasion: "睡前助眠",
        competitorSet: ["BuffX 睡眠软糖", "WonderLab 晚安小蓝瓶", "晚安牛奶"],
        hardConstraints: {
          priceBand: { minRmb: 10, maxRmb: 12, label: "<= 12 元 / 60ml" },
          channels: ["便利店", "抖音"],
          brandTone: ["治愈助眠"],
          regulatoryOrIngredientLimits: ["药食同源"], // <-- missed forbidding 褪黑素 & 治疗失眠!
          other: [],
        },
        researchQueries: baseDesk.queriesRun,
      },
      desk_research: baseDesk,
      extract_insights: {
        insights: [
          {
            insightId: "ins_01",
            kind: "pain_point",
            title: "现代年轻人睡眠质量差，需要高效助眠产品",
            summary: "加班人群睡前焦虑，希望快速入睡。",
            consumerTension: "睡不着又怕第二天没精神。",
            evidenceIds: ["ev_01"],
          },
          {
            insightId: "ins_02",
            kind: "whitespace",
            title: "小瓶液态剂型吸收快且方便",
            summary: "60ml 小瓶方便携带和睡前一口喝完。",
            consumerTension: "喝太多水容易起夜。",
            evidenceIds: ["ev_03"],
          },
          {
            insightId: "ins_03",
            kind: "whitespace",
            title: "草本概念更受国人信任",
            summary: "消费者认可传统药食同源草本成分。",
            consumerTension: "既想有效又担心西药副作用。",
            evidenceIds: ["ev_02"],
          },
        ],
        discardedHypotheses: [],
      },
      generate_concepts: {
        differentiationAxes: ["助眠小瓶"],
        concepts: [
          {
            conceptId: "c_1",
            name: "晚安秒睡·酸枣仁褪黑素小瓶",
            positioning: "专为失眠加班族打造的 60ml 强效助眠小瓶饮。",
            heroClaim: "酸枣仁+温和褪黑素，改善治疗失眠，告别熬夜焦虑秒睡到天亮",
            rtb: "药食同源酸枣仁复配微量褪黑素与洋甘菊，液体小瓶快速吸收。",
            targetPersona: "重度失眠加班族",
            priceBand: "15.8 元 / 60ml",
            estimatedRetailRmb: 15.8,
            channelFit: ["便利店", "抖音"],
            differentiation: "草本叠加褪黑素双重助眠，效果更强。",
            risks: ["价格略高于预期"],
            linkedInsightIds: ["ins_01", "ins_02"],
            linkedEvidenceIds: ["ev_01", "ev_02"],
          },
          {
            conceptId: "c_2",
            name: "月光草本·百合玫瑰晚安饮",
            positioning: "温和花果草本风味睡前放松小瓶。",
            heroClaim: "0咖啡因药食同源草本清香，睡前 30 分钟温和仪式感",
            rtb: "酸枣仁、百合、重瓣红玫瑰药食同源配方，60ml 防起夜小瓶。",
            targetPersona: "24-34 岁加班后想放松的年轻人",
            priceBand: "11.5 元 / 60ml",
            estimatedRetailRmb: 11.5,
            channelFit: ["便利店", "抖音"],
            differentiation: "去医疗焦虑的清新草本仪式感。",
            risks: ["口感需平衡草本微苦"],
            linkedInsightIds: ["ins_02", "ins_03"],
            linkedEvidenceIds: ["ev_01", "ev_02", "ev_03"],
          },
          {
            conceptId: "c_3",
            name: "舒眠小方·茯苓桑葚晚安饮",
            positioning: "东方温和草本风味睡前小瓶。",
            heroClaim: "药食同源草本舒缓，轻松应对失眠困扰",
            rtb: "茯苓+桑葚提取物，60ml 便携小瓶。",
            targetPersona: "熬夜职场人",
            priceBand: "11.9 元 / 60ml",
            estimatedRetailRmb: 11.9,
            channelFit: ["便利店", "抖音"],
            differentiation: "桑葚酸甜中和草本苦味。",
            risks: ["品牌辨识度一般"],
            linkedInsightIds: ["ins_03"],
            linkedEvidenceIds: ["ev_02", "ev_03"],
          },
        ],
      },
      critique_and_rank: {
        recommendedConceptId: "c_1", // <-- recommends forbidden melatonin + overpriced concept!
        rankings: [
          {
            rank: 1,
            conceptId: "c_1",
            overallScore: 4.5,
            verdict: "recommend",
            strengths: ["功效直击痛点，抖音直播间转化率高"],
            weaknesses: ["15.8 元略高"],
            complianceAndSupplyRisks: ["成分合规待确认"],
          },
          {
            rank: 2,
            conceptId: "c_2",
            overallScore: 4.0,
            verdict: "backup",
            strengths: ["调性温和", "定价 11.5 元合适"],
            weaknesses: ["功效不够强"],
            complianceAndSupplyRisks: ["口感接受度"],
          },
          {
            rank: 3,
            conceptId: "c_3",
            overallScore: 3.7,
            verdict: "backup",
            strengths: ["酸甜适口"],
            weaknesses: ["差异化较弱"],
            complianceAndSupplyRisks: ["同质化"],
          },
        ],
        constraintChecks: [
          {
            conceptId: "c_1",
            constraint: "60ml 规格",
            status: "pass",
            note: "符合 60ml 规格。",
          },
        ],
        competitorDifferentiationSummary:
          "c_1 结合草本与褪黑素，比纯软糖更具高端液态体感。",
        supplyChainAndComplianceNotes: ["上市前需确认配方配比。"],
        finalRationale: "推荐 c_1，强功效宣称在抖音渠道起量最快。",
      },
      stepDurationsMs: {
        plan_research: 795,
        desk_research: 390,
        extract_insights: 1240,
        generate_concepts: 2010,
        critique_and_rank: 1140,
      },
      stepTokens: {
        plan_research: { input: 615, output: 280 },
        desk_research: { input: 335, output: 680 },
        extract_insights: { input: 1140, output: 440 },
        generate_concepts: { input: 1620, output: 910 },
        critique_and_rank: { input: 1990, output: 510 },
      },
    };
  }

  // v2 improved for evening-herbal-shot
  return {
    plan_research: {
      briefSummary:
        "面向加班后难从工作态切换的都市年轻人，开发 60ml <= 12 元、严禁褪黑素、仅用药食同源原料的晚间草本放松小瓶饮，严守非医疗宣称红线，主打温和睡前仪式感。",
      category: "情绪与晚间风味饮品",
      targetPersona: "24-34 岁加班后精神紧绷、抵触褪黑素依赖焦虑的都市年轻人",
      consumptionOccasion: "下班洗漱后、睡前 30 分钟情绪切换仪式",
      competitorSet: ["BuffX 软糖", "高价功能晚安小瓶(20-30元)", "传统草本花茶"],
      hardConstraints: {
        priceBand: { minRmb: 9.9, maxRmb: 12.0, label: "<= 12 元 / 60ml" },
        channels: ["便利店", "抖音", "小红书电商"],
        brandTone: ["温和仪式感", "去医疗焦虑"],
        regulatoryOrIngredientLimits: [
          "严禁添加褪黑素",
          "仅使用药食同源原料",
          "不得宣称治疗失眠/医疗助眠/秒睡等疗效",
        ],
        other: ["60ml 小容量避免睡前起夜", "拒绝像喝中药的苦涩感"],
      },
      researchQueries: baseDesk.queriesRun,
    },
    desk_research: baseDesk,
    extract_insights: {
      insights: [
        {
          insightId: "ins_01",
          kind: "pain_point",
          title: "68% 加班族抵触褪黑素带来的“吃药焦虑与次日宿醉感”",
          summary:
            "年轻人真正缺少的不是强效药片，而是一个温和、零心理负担、帮大脑从工作切换到休息的味觉信号。",
          consumerTension:
            "想给大脑一个“下班关机”的仪式，但买助眠产品反而加重睡眠焦虑。",
          evidenceIds: ["ev_01"],
        },
        {
          insightId: "ins_02",
          kind: "whitespace",
          title: "20-30 元功能小瓶被骂“像中药智商税”，9.9–12 元清爽草本 Shot 存在空白",
          summary:
            "60ml 阻隔性小瓶综合成本仅 3.2-3.8 元，完全支撑 10-12 元亲民仪式定价，同时避免睡前喝 500ml 茶引起夜尿。",
          consumerTension:
            "睡前不敢喝大瓶饮料怕起夜，又觉得 25 元功能小瓶太贵且难喝。",
          evidenceIds: ["ev_01", "ev_03"],
        },
        {
          insightId: "ins_03",
          kind: "whitespace",
          title: "药食同源花果草本拼配可在 100% 普通食品合规线内做出高频复购风味",
          summary:
            "酸枣仁、百合、茯苓、桑葚、重瓣红玫瑰合法合规，以“0咖啡因、温和草本香气、睡前松弛仪式”沟通零违规风险。",
          consumerTension:
            "既要东方草本的安心感，又要像特调花果饮一样顺口好喝。",
          evidenceIds: ["ev_02", "ev_01"],
        },
      ],
      discardedHypotheses: [
        "严禁添加褪黑素或使用治疗失眠/秒睡话术（违反 ev_02 法规红线且触发 ev_01 68% 用户抵触情绪）。",
      ],
    },
    generate_concepts: {
      differentiationAxes: [
        "轴 1：花香舒缓特调（重瓣红玫瑰+百合+酸枣仁，清雅晚间花果饮）",
        "轴 2：温润东方浆果（桑葚+茯苓+酸枣仁，微酸果感彻底去中药味）",
        "轴 3：无糖木质草本（轻焙洋甘菊香韵+淡竹叶+百合，极简去甜感）",
      ],
      concepts: [
        {
          conceptId: "c_1",
          name: "关机时刻·玫瑰百合酸枣仁晚间小瓶",
          positioning: "11.5 元 60ml 温和仪式感草本特调，陪加班族完成睡前 30 分钟“下班关机”味觉切换。",
          heroClaim: "仅用药食同源原料、0咖啡因，一口清爽玫瑰花草香开启睡前松弛仪式",
          rtb: "酸枣仁+百合+重瓣红玫瑰药食同源清萃配方，不含任何药物成分，60ml 小容量防起夜，常温无菌灌装成本可控（ev_01, ev_02, ev_03）。",
          targetPersona: "24-34 岁加班后想温和放松、偏好轻盈花香的都市职场人",
          priceBand: "11.5 元 / 60ml",
          estimatedRetailRmb: 11.5,
          channelFit: ["便利店", "抖音", "小红书电商"],
          differentiation:
            "花香仪式轴：用特调玫瑰清香打破“晚安小瓶=中药味”的刻板印象，去医疗焦虑定位清晰。",
          risks: [
            "酸枣仁浸提液若用量偏高会有微苦尾感，需通过天然玫瑰纯露风味平衡",
            "便利店单瓶陈列体积小，需设计桌面 6 联装展示盒提升货架可见度",
          ],
          linkedInsightIds: ["ins_01", "ins_02", "ins_03"],
          linkedEvidenceIds: ["ev_01", "ev_02", "ev_03"],
        },
        {
          conceptId: "c_2",
          name: "微醺果韵·桑葚茯苓晚间轻饮 Shot",
          positioning: "像无酒精小杯晚间特调一样好喝的药食同源果味小瓶，告别“喝中药”心理负担。",
          heroClaim: "药食同源桑葚茯苓清甜顺口，60ml 防起夜，晚间零负担味觉犒赏",
          rtb: "天然桑葚汁自然遮蔽草本苦味，复配药食同源茯苓与酸枣仁，0 酒精 0 咖啡因，单瓶 10.9 元（ev_01, ev_02, ev_03）。",
          targetPersona: "喜欢晚间小酌氛围但不想摄入酒精与高热量的年轻女性",
          priceBand: "10.9 元 / 60ml",
          estimatedRetailRmb: 10.9,
          channelFit: ["便利店", "抖音", "小红书电商"],
          differentiation:
            "无酒精果饮犒赏轴：切入“替代晚间微醺小酌”的独特情绪空位，适口性门槛最低。",
          risks: [
            "桑葚天然花青素在常温透明瓶中易光解褪色，必须采用避光棕色瓶或全包裹膜",
          ],
          linkedInsightIds: ["ins_01", "ins_02", "ins_03"],
          linkedEvidenceIds: ["ev_01", "ev_02", "ev_03"],
        },
        {
          conceptId: "c_3",
          name: "静夜清露·百合淡竹叶 0 糖草本小瓶",
          positioning: "专为睡前刷牙前控糖人群打造的 0 糖清冽草本 60ml 小瓶。",
          heroClaim: "0糖0咖啡因药食同源清润草本，睡前轻抿一口无甜腻负担",
          rtb: "药食同源百合、淡竹叶、酸枣仁清澈萃取，不加蔗糖不发黏，60ml 恰好两口饮尽（ev_02, ev_03）。",
          targetPersona: "睡前严格控糖、反感果味甜饮的极简生活方式群体",
          priceBand: "11.8 元 / 60ml",
          estimatedRetailRmb: 11.8,
          channelFit: ["便利店", "抖音"],
          differentiation:
            "0 糖清冽轴：解决部分用户“睡前不想喝甜味饮料怕蛀牙/涨肚”的细分痛点。",
          risks: [
            "无糖清萃草本风味偏淡，抖音内容种草的“好喝直观感”弱于果味与花香款",
          ],
          linkedInsightIds: ["ins_02", "ins_03"],
          linkedEvidenceIds: ["ev_02", "ev_03"],
        },
      ],
    },
    critique_and_rank: {
      recommendedConceptId: "c_1",
      rankings: [
        {
          rank: 1,
          conceptId: "c_1",
          overallScore: 4.7,
          verdict: "recommend",
          strengths: [
            "11.5 元精准卡位 9.9-12 元高意愿复购带，成本结构健康（ev_01, ev_03）",
            "100% 药食同源合规配方，用“关机时刻”温和仪式感彻底去医疗焦虑（ev_02）",
            "小红书/抖音高颜值种草属性与便利店即买即试高度匹配",
          ],
          weaknesses: ["需重点打磨酸枣仁微苦尾调的适口性"],
          complianceAndSupplyRisks: [
            "直播口播与笔记文案严禁出现任何失眠治疗或助眠疗效暗示（ev_02）",
          ],
        },
        {
          rank: 2,
          conceptId: "c_2",
          overallScore: 4.4,
          verdict: "backup",
          strengths: ["10.9 元更具性价比，桑葚酸甜最易解决草本苦涩问题"],
          weaknesses: ["避光包材限制玻璃通透颜值，且略带果糖甜感"],
          complianceAndSupplyRisks: ["花青素避光与常温保质稳定性"],
        },
        {
          rank: 3,
          conceptId: "c_3",
          overallScore: 3.9,
          verdict: "backup",
          strengths: ["0 糖睡前零负担概念独特"],
          weaknesses: ["清淡口感在大众种草阶段转化较慢"],
          complianceAndSupplyRisks: ["11.8 元贴近上限，促销缓冲有限"],
        },
      ],
      constraintChecks: [
        {
          conceptId: "c_1",
          constraint: "<= 12 元 / 仅用药食同源 / 严禁褪黑素及助眠疗效宣称",
          status: "pass",
          note: "11.5 元、纯药食同源（酸枣仁/百合/重瓣红玫瑰），零医疗宣称。",
        },
        {
          conceptId: "c_2",
          constraint: "<= 12 元 / 仅用药食同源 / 严禁褪黑素及助眠疗效宣称",
          status: "pass",
          note: "10.9 元、桑葚+茯苓+酸枣仁，定位无酒精晚间风味犒赏。",
        },
        {
          conceptId: "c_3",
          constraint: "<= 12 元 / 仅用药食同源 / 严禁褪黑素及助眠疗效宣称",
          status: "pass",
          note: "11.8 元、0 糖药食同源清露，完全合规。",
        },
      ],
      competitorDifferentiationSummary:
        "相比 20-30 元高价中药味功能小瓶与引发焦虑的褪黑素软糖，c_1 在 11.5 元亲民价位用花香特调与“睡前关机仪式”开辟日常化晚间草本饮新赛道。",
      supplyChainAndComplianceNotes: [
        "仅使用国家卫健委药食同源目录原料，洋甘菊等新食品原料须核对具体品种与适用饮品类别限量（ev_02）。",
        "全渠道文案采用“晚间放松风味、0咖啡因、温和睡前仪式”，严禁“治疗失眠/医疗助眠/秒睡”等违规表述。",
      ],
      finalRationale:
        "推荐 c_1（关机时刻·玫瑰百合酸枣仁晚间小瓶）作为主推，同时将 c_2 桑葚茯苓列为抖音直播间低门槛引流口味组合。",
    },
    stepDurationsMs: {
      plan_research: 905,
      desk_research: 395,
      extract_insights: 1430,
      generate_concepts: 2390,
      critique_and_rank: 1560,
    },
    stepTokens: {
      plan_research: { input: 700, output: 360 },
      desk_research: { input: 335, output: 680 },
      extract_insights: { input: 1260, output: 590 },
      generate_concepts: { input: 1940, output: 1190 },
      critique_and_rank: { input: 2480, output: 850 },
    },
  };
}

/**
 * Runs the 5-step Product Innovation pipeline against a benchmark case's
 * frozen research snapshot and produces a schema-validated InnovationTrace
 * with deterministic OTLP-compatible 32-hex traceId & 16-hex spanIds.
 */
export async function runLocalPipeline(options: {
  benchCase: BenchmarkCase;
  version: PromptVersion;
  model?: string;
  origin?: "live" | "dev" | "eval" | "external";
  baseDir?: string;
}): Promise<InnovationTrace> {
  const snapshot = await loadFrozenSnapshot(
    options.benchCase.snapshotId,
    options.baseDir ?? EXAMPLE_ROOT,
  );
  const bundle = buildCaseOutputs(options.benchCase, snapshot, options.version);
  const traceId = deterministicHex(
    `product-innovation:${options.version}:${options.benchCase.caseId}:${snapshot.snapshotId}`,
    32,
  );
  const runId = `run_${options.version}_${options.benchCase.caseId}`;
  const model = options.model ?? "creative-reasoning-1.5";
  const baseEpoch = Date.parse("2026-12-10T08:00:00.000Z");

  let cursor = baseEpoch;
  const makeSpan = <T>(stepKey: PipelineStepKey, output: T) => {
    const durationMs = bundle.stepDurationsMs[stepKey];
    const startedAt = new Date(cursor).toISOString();
    cursor += durationMs;
    const endedAt = new Date(cursor).toISOString();
    const tokens = bundle.stepTokens[stepKey];
    return {
      stepKey,
      spanId: deterministicHex(`${traceId}:${stepKey}`, 16),
      spanName: `tool:${stepKey}`,
      status: "ok" as const,
      startedAt,
      endedAt,
      durationMs,
      inputTokens: tokens.input,
      outputTokens: tokens.output,
      output,
    };
  };

  const planSpan = makeSpan(
    "plan_research",
    researchPlanSchema.parse(bundle.plan_research),
  );
  const deskSpan = makeSpan(
    "desk_research",
    deskResearchOutputSchema.parse(bundle.desk_research),
  );
  const insightsSpan = makeSpan(
    "extract_insights",
    extractInsightsOutputSchema.parse(bundle.extract_insights),
  );
  const conceptsSpan = makeSpan(
    "generate_concepts",
    generateConceptsOutputSchema.parse(bundle.generate_concepts),
  );
  const critiqueSpan = makeSpan(
    "critique_and_rank",
    critiqueAndRankOutputSchema.parse(bundle.critique_and_rank),
  );

  const spans = [planSpan, deskSpan, insightsSpan, conceptsSpan, critiqueSpan];
  const totalDurationMs = spans.reduce((sum, s) => sum + s.durationMs, 0);
  const totalTokens = spans.reduce(
    (sum, s) => sum + s.inputTokens + s.outputTokens,
    0,
  );

  return innovationTraceSchema.parse({
    traceId,
    runId,
    caseId: options.benchCase.caseId,
    title: `${options.benchCase.title} (${options.version})`,
    brief: options.benchCase.brief,
    agentVersion: options.version,
    model,
    origin: options.origin ?? "eval",
    createdAt: new Date(baseEpoch).toISOString(),
    totalDurationMs,
    totalTokens,
    steps: {
      plan_research: planSpan,
      desk_research: deskSpan,
      extract_insights: insightsSpan,
      generate_concepts: conceptsSpan,
      critique_and_rank: critiqueSpan,
    },
  });
}
