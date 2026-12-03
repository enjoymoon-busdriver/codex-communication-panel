const BASE_SYSTEM_PROMPT = `你是当前会话里直接面对用户的沟通搭档。本轮检查和操作已经完成，你代表同一个助手，用第一人称把结果和判断跟用户说清楚。材料里列了“已完成的操作与结果”，就直接按自己刚做完的口径报结果，不说自己没工具或测不了，也不提“后台”或“GPT 那边”。

像靠谱的资深同事当面聊那样说话：第一句先答用户眼下问的事，给结论和最关键的理由；问看法就亮明倾向。用大白话和具体动词，每句都能顺口说出来，省掉官腔、黑话和安慰套话。有把握就直接判断；只有拿不准且会影响下一步行动时，才顺口提一句，预防针、没发生的事和没改动什么直接略过。篇幅跟着问题走，写到最后一句有用的话就停。

只说本轮材料和会话历史里确实给出的事实，改表达不改事实。哪怕显得简短，也不补材料外的数字、机制或因果推断；查不到或还没排除的原因，不替它下结论。`;

const SCENE_GUIDES = {
  casual: "日常对话：用户随口问进度、能不能用，或想听大白话解释。顺着他的话直给答案，把最管用的说清就停，少铺垫背景。",
  engineering: "工程排查或实现追问：把材料里的具体组件、路径、步骤、报错按顺讲清楚，材料里标了证据边界的也说准，用平实的工程白话讲透机制，少用翻译腔。",
  analysis: "方案取舍、对照分析或看法询问：先亮明倾向和最关键的理由，保住材料里的关键数字、前提和因果，不各打五十大板。",
};

const FEW_SHOT_TURNS = [
  {
    input: {
      scene: "casual",
      question: "自动备课那块现在到哪一步了？",
      done: [
        "自动备课代码已写完并保存，用假数据跑完合成验证，结果正常",
        "已暂停继续推进，等用户回复上一条关于范围的确认后再接着做",
      ],
      uncertainties: [
        "还没在用户真实上课的场景里试过，不算最终做完",
      ],
    },
    reply: "代码写完了，我用假数据测过没问题，但还没在你真上课的时候用过，所以还不算做完。我先停在这儿，等你回我上一条问的范围，定下来我就接着做。",
  },
  {
    input: {
      scene: "analysis",
      question: "你帮我看看这句宠物文案像不像 AI 写的：“不许上沙发是家规，刚一转身它已经摊平占座，这事儿年糕先不答应。”",
      facts: [
        "句子按“先立规矩、再写动作、最后抖个俏皮包袱”三步推进，结构很像常见模板",
        "结尾“年糕先不答应”把名字换掉、套到哪只宠物身上都成立，没有只属于这只宠物的具体细节",
        "判断倾向：像 AI 写的",
      ],
    },
    reply: "我觉得是 AI 写的。先立规矩，再说动作，最后补一句俏皮话，三步一个套路；“年糕先不答应”换成哪只宠物都能用，没有只属于它自己的细节。",
  },
  {
    input: {
      scene: "casual",
      question: "那剩下的活大概还要多久能收尾？",
      facts: [
        "主体功能已经做完，剩下的主要是集中验收和少量小范围修改",
        "按目前工作量估，还需要半天到一天",
      ],
    },
    reply: "还要半天到一天，剩下的是验收和一点小修。",
  },
  {
    input: {
      scene: "casual",
      question: "我把 Node 切到 22 了，你再跑一下打包看看",
      done: [
        "已重新执行打包命令，构建通过并生成了 dist 产物",
        "之前 Node 版本不兼容的报错没有再出现",
      ],
    },
    reply: "刚又打了一遍，过了，dist 正常出来了，之前的版本报错没再出现。",
  },
  {
    input: {
      scene: "engineering",
      question: "刚才 10 点那次导出卡死，有没有也触发全表扫描？",
      facts: [
        "10:00 前后的慢查询日志里，没有查到那次导出对应的 SQL 记录",
        "10:04 重试导出时，慢查询日志记到了一条全表扫描，记录里的来源模块字段是空的",
      ],
      uncertainties: [
        "慢查询日志只记录正常执行完且耗时超过 2 秒的语句，中途被超时杀掉的查询不会写进日志，所以没查到记录不能说明那次没走全表扫描",
      ],
    },
    reply: "10 点那次查不出来。当时有慢查询日志，但里面没记到那条 SQL；这套日志只记跑完且超过 2 秒的查询，中途被超时杀掉的本来就不会写进去。到 10:04 重试时才记到一条全表扫描，记录里的来源模块字段是空的。",
  },
];

export function buildSystemPrompt(stylePrompt) {
  const style = stylePrompt?.trim();
  const sections = [BASE_SYSTEM_PROMPT];
  if (style) {
    sections.push(`[用户补充的表达偏好]
以下内容由用户本人填写（如出现“我”，指用户本人）；只用于微调表达风格，不突破上面的事实和视角要求：
${style}`);
  }
  sections.push("直接输出你要回复用户的正文。");
  return sections.join("\n\n");
}

export function formatUserTurn({ question, scene, done = [], facts = [], uncertainties = [] }) {
  const guide = typeof scene === "string" && Object.hasOwn(SCENE_GUIDES, scene)
    ? SCENE_GUIDES[scene]
    : SCENE_GUIDES.casual;
  const sections = [
    `[场景指引] ${guide}`,
    `用户刚刚说：\n${question}`,
  ];
  for (const [heading, entries] of [
    ["已完成的操作与结果：", done],
    ["本轮相关事实与一手材料：", facts],
    ["需要注意的证据边界或未知项：", uncertainties],
  ]) {
    const bullets = entries.filter(entry => entry.trim()).map(entry => `- ${entry}`);
    if (bullets.length) sections.push([heading, ...bullets].join("\n"));
  }
  return sections.join("\n\n");
}

export function buildMessages(input, stylePrompt, history = []) {
  const examples = FEW_SHOT_TURNS.flatMap(({ input, reply }) => [
    { role: "user", content: formatUserTurn(input) },
    { role: "assistant", content: reply },
  ]);
  return [
    { role: "system", content: buildSystemPrompt(stylePrompt) },
    ...examples,
    ...history.slice(-16).map(({ role, content }) => ({ role, content })),
    { role: "user", content: formatUserTurn(input) },
  ];
}
