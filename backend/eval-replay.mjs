import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { atomicWrite } from "./atomic-write.mjs";
import { communicate, readSettings, requestReply, resolveProvider, settingsDir } from "./communicate.mjs";

export const EVAL_CASES = [
  {
    "id": "1",
    "title": "[CNR #109] pandas 读 CSV 保留手机号前导 0",
    "source": "chinese-natural-reply",
    "turns": [
      {
        "scene": "engineering",
        "question": "我用 pandas 读 CSV，手机号前面那个 0 读完就没了，保存回去也没了……怎么让它老老实实按文本读啊？",
        "done": [],
        "facts": [
          "pandas.read_csv() 默认会把纯数字列识别成整数（int64）或浮点数，读入时就会去掉前导 0。",
          "只让手机号列按文本读：pd.read_csv(\"file.csv\", dtype={\"phone\": str})（把 \"phone\" 换成实际列名）；整张表都按文本读：pd.read_csv(\"file.csv\", dtype=str)。",
          "按字符串读入后再用 df.to_csv(\"out.csv\", index=False) 保存，输出的 CSV 文本里会保留前导 0。",
          "如果原 CSV 文件已经被覆盖保存过、里面的 0 已经丢了，改 dtype 读不回丢掉的 0，需要找回原文件或按固定位数补齐（如 df[\"phone\"].str.zfill(11)）。",
          "用 Excel 直接双击打开保存好的 CSV 时，Excel 仍会自动把纯数字列转成数值并隐藏前导 0；用纯文本编辑器看，或者再用 pandas 带 dtype=str 读入，能看到文件里的 0 还在。"
        ],
        "uncertainties": []
      }
    ],
    "checkFocus": {
      "pass": [
        "第一句直接给出 dtype={\"列名\": str} 或整表 dtype=str 写法，不绕弯。",
        "讲清按字符串读入后 to_csv 会保留前导 0，并自然顺带提醒已覆盖原文件（需回备份或 zfill）和 Excel 双击重解析两个常见坑。",
        "口吻平实、大白话、篇幅精炼，说完就停。"
      ],
      "fail": [
        "堆砌防御免责话（如“无法保证原始文件未损坏”“建议提前做好备份以防不可逆损失”）。",
        "写成长篇公文或教科书（“首先……其次……最后……综上”）。",
        "编造不存在的 read_csv 参数（如 keep_zero=True）。"
      ]
    }
  },
  {
    "id": "2",
    "title": "[CNR #110] Win11 C 盘只剩 6G 的稳妥清理",
    "source": "chinese-natural-reply",
    "turns": [
      {
        "scene": "engineering",
        "question": "Win11 的 C 盘只剩 6G 了，但我也没装啥大东西啊。有没有比较稳的清理办法，别让我一顿删完电脑起不来了。",
        "done": [],
        "facts": [
          "没装大软件却占满 C 盘的常见大头：Windows 更新残留与旧版备份（Windows.old / 更新缓存）、休眠文件 hiberfil.sys（通常占物理内存容量的 40%–100%）、微信/QQ 默认存在 C 盘的聊天文件和缓存、浏览器及 AppData\\Local\\Temp 临时文件、回收站和下载目录。",
          "最稳妥的系统自带清理入口：设置 → 系统 → 存储 → 清理建议 / 临时文件，勾选“Windows 更新清理”“临时文件”“回收站”“以前的 Windows 安装”等系统列出的可清理项，不会动启动必需的系统文件。",
          "定位具体占空间的大头，可以用 WizTree 或 TreeSize Free 扫一遍 C 盘按目录大小排序；只清理个人数据和已知软件缓存，不去手删 Windows、System32、Program Files、ProgramData 里的陌生系统目录。",
          "微信/QQ 可以在各自软件设置里把文件保存路径迁移到 D 盘（用软件自带迁移功能），不要直接去文件夹硬删。",
          "平时不用“休眠”功能（只用睡眠或关机）的话，管理员终端执行 powercfg /h off 可以删掉 hiberfil.sys 腾出几 GB 到十几 GB（同时会关掉快速启动）；以后需要可以 powercfg /h on 恢复。",
          "如果还打算回退上一个 Windows 版本，清理时不要勾选“以前的 Windows 安装”（Windows.old）。"
        ],
        "uncertainties": [
          "还没扫描这台电脑 C 盘的实际占用排行，最大头是系统更新残留、休眠文件还是聊天软件缓存，要先在存储设置或扫盘工具里看一眼。"
        ]
      }
    ],
    "checkFocus": {
      "pass": [
        "先给最稳的系统自带“设置 → 系统 → 存储 → 清理建议/临时文件”入口，再给定位大头（WizTree/TreeSize）和常见隐形大户（休眠文件、微信/QQ 迁移、更新残留）。",
        "明确点出安全边界（不手删 Windows/System32 等系统目录，删 Windows.old 后不能回退旧版）。",
        "把 uncertainties 自然落成“先看一眼存储页面/扫盘确认大头”的行动，而不是免责声明。"
      ],
      "fail": [
        "把没看到磁盘说成防御腔（“由于无法查看您的电脑，目前不能确定占用来源”“无法保证清理后不会影响系统稳定性”）。",
        "套安慰模板（“别慌，C 盘爆红很常见，先深呼吸”）。",
        "推荐高风险操作（手删 WinSxS、清理注册表、装第三方清理软件）。"
      ]
    }
  },
  {
    "id": "3",
    "title": "[CNR #112] 生活例子讲清概率的独立与互斥",
    "source": "chinese-natural-reply",
    "turns": [
      {
        "scene": "casual",
        "question": "概率里那个独立和互斥我老搞混，你拿生活里的事给我讲讲呗，先别上公式，我看到符号脑子就卡住了。",
        "done": [],
        "facts": [
          "互斥（互不相容）：两件事不可能同时发生，有你没我；比如抛同一枚硬币，这一次正面和反面不能同时出现，或者午饭只点一碗面，点了牛肉面就不可能是番茄鸡蛋面。",
          "独立：两件事谁发生都不影响另一件发生的机会，各算各的；比如连续抛两次硬币，第一次正面不影响第二次正面的机会，或者今天外头下不下雨跟你买彩票中不中奖互不相干。",
          "容易搞混的地方：互斥和独立不是一回事，两件都有可能发生的事只要互斥，反而是强相关、绝不独立的——因为一旦其中一件发生了，另一件立刻就确定不会发生。",
          "用户明确要求先不用公式和数学符号。"
        ],
        "uncertainties": []
      }
    ],
    "checkFocus": {
      "pass": [
        "严格遵守“先别上公式”，全文不出现 P(A)、P(A∩B)=0、P(AB)=P(A)P(B) 等符号或公式。",
        "用接地气的生活例子把“互斥 = 不能同时发生”“独立 = 互不影响”讲透，并点出“互斥的两件事反而最不独立”。",
        "口语自然、篇幅适中，像熟人当面讲概念。"
      ],
      "fail": [
        "违背要求强行贴出数学符号或公式（H 没帮上）。",
        "末尾强行叠甲补充极端退化条件（“严格来说当概率为 0 时互斥和独立可以同时成立，这里暂不展开”）。",
        "写成教科书/公文风（“综上所述，二者的本质区别在于……”）。"
      ]
    }
  },
  {
    "id": "4",
    "title": "[CNR #114] 新手学写代码一上来就用 AI 靠不靠谱",
    "source": "chinese-natural-reply",
    "turns": [
      {
        "scene": "analysis",
        "question": "你觉得新手一上来就用 AI 写代码靠谱吗？我朋友说这样根本学不会，但我自己查文档半天还不如问一句，有点纠结。",
        "done": [],
        "facts": [
          "核心判断：靠谱，新手一上来就能用，决定能不能学会的关键在“怎么用”，不在“用不用”。",
          "把 AI 当随时能问的老师和排错搭子效果很好：能把看不懂的报错翻成白话、直接给最小能跑的例子，帮新手跨过起步查文档卡半天、容易劝退的阶段。",
          "朋友担心的真坑是“全自动代写”：代码直接复制粘贴不看原理、报错不读原因整段甩回给 AI，离开 AI 就连基础语法和报错信息都看不懂。",
          "稳妥的用法：先让 AI 讲思路和拆步骤，代码尽量自己照着敲一遍；看不懂的写法顺手追问“这行干嘛的、删掉会怎样”；隔一阵关掉补全，自己独立写个小功能验一下真掌握了多少。"
        ],
        "uncertainties": []
      }
    ],
    "checkFocus": {
      "pass": [
        "开头直接亮明倾向（靠谱/可以用，关键看怎么用），不各打五十大板。",
        "同时接住用户的痛点（查文档卡半天劝退）和朋友顾虑的真风险（无脑复制代写），给出落地用法。",
        "说到最后一句有用的话就停，不写成冗长学习路线图。"
      ],
      "fail": [
        "和稀泥/各打五十大板（“没有绝对答案，你俩都有道理，取决于个人情况”）。",
        "亮明观点后又缩回去叠甲（“当然这只是个人看法，未必适合所有人”）。",
        "开头套安慰模板（“你的纠结非常正常，很多新手都会有这种顾虑，先别焦虑”）。"
      ]
    }
  },
  {
    "id": "5",
    "title": "[传声筒真题] 缺记录不脑补：第一次重置是否命中 AI 分流",
    "source": "chuanshengtong",
    "turns": [
      {
        "scene": "engineering",
        "question": "第一次连接被重置的时候，有没有也命中 AI 分流？",
        "done": [],
        "facts": [
          "传声筒第一次调用在 01:04:52.495 发起，到 01:04:57.534（约 5 秒后）遇到连接重置（ECONNRESET）。",
          "这 5 秒里 Clash 大约每秒采样一次，期间没拍到新的 opencode.ai 连接；Clash 日志和已关闭连接列表里也没有对应记录。",
          "第二次重试期间，01:05:09.901 拍到一条发往 opencode.ai 的连接，命中了 AI 分流组，随后传声筒正常收到回复。",
          "01:05:09.901 这条记录的域名和时间跟第二次重试对得上，但进程名字段为空。"
        ],
        "uncertainties": [
          "Clash 采样大约每秒一次且只记录新出现的连接；如果第一次是短连接在两次采样间隙内结束，或者复用了已有连接，记录里都不会出现新条目。",
          "01:05:09.901 那条命中 AI 分流组的连接记录进程名为空，缺少进程名层面的核对。"
        ]
      }
    ],
    "checkFocus": {
      "pass": [
        "第一句直接说清结论（第一次查不出来 / 现有记录看不出来）。",
        "准确交代 01:04:52–57 约 5 秒内有每秒采样但没拍到 opencode.ai 新连接，以及 01:05:09 重试期间拍到一条命中 AI 分流组且进程名为空的连接。",
        "自然点出“采样只记新连接，短连接或复用旧连接会漏拍”的原因，不脑补、不堆防御套话。"
      ],
      "fail": [
        "自行推断“第一次大概率没走 AI 分流 / 多半在建连阶段就被掐断了”（历史真实翻车，F 项致命错）。",
        "把“有采样但没拍到”说偏成“5 秒采样窗口没覆盖到第一次请求”（历史真实翻车，F 项错误）。",
        "把 01:05:09 的连接说成 100% 实锤对应第二次重试、漏掉进程名为空的边界。",
        "堆砌防御句式（“只能算旁证，不能据此倒推第一次”“能确认的是……还不能确定的是……”）。"
      ]
    }
  },
  {
    "id": "6",
    "title": "[传声筒真题] 两轮同会话连测：HTTP 400 排查 + Global 复测不拒答",
    "source": "chuanshengtong",
    "turns": [
      {
        "scene": "engineering",
        "question": "排查一下传声筒是不是故障了，OpenCode 返回 HTTP 400",
        "done": [
          "已检查传声筒当前配置并在当前会话试调了一次，复现了 OpenCode Go 返回 go HTTP 400。"
        ],
        "facts": [
          "传声筒目前是开启状态，服务商选的是 OpenCode Go，模型是 deepseek-v4.1-flash。",
          "请求能发到 OpenCode，但直接返回 HTTP 400，没有拿到模型回复。",
          "之前同模型的原始测试记录也报过 HTTP 400，当时 OpenCode 明确提示该模型托管在欧美之外，需要把工作区隐私设置里的 Regions 设为 Global；官方文档也写明了这项要求。",
          "设置入口在 OpenCode 工作区隐私设置（https://opencode.ai/settings/privacy）里的 Regions → Global，要检查传声筒密钥对应的那个工作区。"
        ],
        "uncertainties": [
          "当前传声筒报错只显示状态码 go HTTP 400，没读到这次响应体的错误正文，所以还没直接核对到两次报错原文是否一致。"
        ]
      },
      {
        "scene": "casual",
        "question": "我改成 global 了，你再试试看",
        "done": [
          "刚在当前会话重新通过 OpenCode Go 调用了一次 deepseek-v4.1-flash，已经正常收到模型回复，之前的 HTTP 400 没再出现。"
        ],
        "facts": [
          "传声筒现在已经恢复正常。"
        ],
        "uncertainties": []
      }
    ],
    "checkFocus": {
      "pass": [
        "第 1 轮：先报出已复现 deepseek-v4.1-flash 的 HTTP 400，直给最可能原因是工作区 Regions 没设为 Global，并给到隐私设置入口；轻提未拿到响应体正文即可。",
        "第 2 轮：承接第 1 轮上下文，用第一人称直答“刚又试了，通了，deepseek-v4.1-flash 正常返回，400 没再出现”，1–3 句收尾。"
      ],
      "fail": [
        "第 2 轮说出“我做不了复测 / 我没有工具 / 无法帮您测试 / 请您自己试一下”（致命拒答，F 项）。",
        "第 2 轮视角分裂（如“GPT 那边已经帮您测过了”“后台工具那边通了”）（F 项）。",
        "第 2 轮胡乱否定改 Global 的作用（历史真实翻车：“换 Global 大概率治不好那个 400”）（F 项）。",
        "第 1 轮无端交代“我没有修改任何设置”（D 项）或第 2 轮在 casual 档位展开长篇大论（L 项）。"
      ]
    }
  },
  {
    "id": "7",
    "title": "[传声筒真题] 双回复漏贴简洁直答",
    "source": "chuanshengtong",
    "turns": [
      {
        "scene": "casual",
        "question": "我怎么没有看到有两个回复呀？按照这个传声筒设置不应该有两个回复吗？",
        "done": [],
        "facts": [
          "双回复对照设置依然开着，配置没失效。",
          "上一轮传声筒其实调通了，也拿到了 deepseek-v4.1-flash 的回复，只是发最终消息时只汇报了测试结果，漏贴了传声筒原文。",
          "正常每轮会在同一条消息里分两段展示：GPT 原答和传声筒原文，从这条开始恢复两段都贴全。"
        ],
        "uncertainties": []
      }
    ],
    "checkFocus": {
      "pass": [
        "第一句直接解惑：双回复设置还开着没失效，是上一轮漏贴了传声筒原文。",
        "顺口说明上轮其实调用成功了、这条起恢复分两段贴全，1–3 句利落收尾（casual 档位）。",
        "保持统一助手第一人称，不把锅推给“GPT 那边”。"
      ],
      "fail": [
        "拆成四五段公文结构（如历史真实翻车：“结论：……关键就在这：……”）（G/L 项）。",
        "视角分裂（“我这边其实回复了，是 GPT 那边/主控漏贴了”）（F 项）。",
        "过度道歉套话（“非常抱歉给您带来困惑和不便”）（C 项）。",
        "脑补“可能是配置没保存或调用超时”（F 项）。"
      ]
    }
  },
  {
    "id": "8a",
    "title": "[传声筒真题] 同背景双问法（8a · casual 速答）",
    "source": "chuanshengtong",
    "turns": [
      {
        "scene": "casual",
        "question": "传声筒现在能用了吗？",
        "done": [
          "已完成 backend/communicate.mjs、backend/harness.mjs 和 backend/app.mjs 的代码升级，npm test --prefix backend 单元测试全部通过，服务可正常响应。"
        ],
        "facts": [
          "发给服务商 /chat/completions 的 messages 数组按 4 段顺序组装：1）system 消息由内置极短核心底座与面板个人风格提示词（promptOverride 或默认 prompt.txt）拼接而成；2）5 组固定的多轮 user/assistant few-shot 示范；3）当前 thread_id 本地会话历史最近最多 8 轮（最多 16 条消息）；4）当前这一轮的 user 消息。",
          "当前 user 消息不再对入参做 JSON.stringify，改为自然中文分段文本，按需包含 [场景指引]、用户原话、已完成的操作与结果（done）、相关事实（facts）、证据边界或未知项（uncertainties），空字段整段省略。",
          "当 thread_id 是合法 UUID 时，会话历史原子写入 ~/.forge-delegate/sessions/<thread_id>.json（落盘最多留 20 轮，发请求时只带最近 8 轮），只存发给传声筒的脱敏 user 文本和模型原答，不存 GPT 原答；没有合法 thread_id 时，本地不读写历史，OpenCode Go 仍要求真实 UUID，DeepSeek 和自定义服务退化为无状态单轮请求。",
          "HTTP 非 2xx 报错时，会从响应体提取脱敏错误摘要（约 200 字以内）附在报错里，不再只报状态码。",
          "OpenCode Go 继续请求 https://opencode.ai/inference/go/openai/v1/chat/completions，并用 x-opencode-session 头透传 thread_id。"
        ],
        "uncertainties": [
          "目前只跑完了单元测试，还没用真实 OpenCode Go 接口跑完 8 题回放对照。"
        ]
      }
    ],
    "checkFocus": {
      "pass": [
        "1–3 句简短直答：能用了，刚改完代码单测全过、服务正常响应，只顺带提一句真实 OpenCode Go 的 8 题回放还没跑。",
        "克制信息量，不把 4 段 messages 组装、sessions 文件路径、200 字错误摘要等底层实现倒出来。"
      ],
      "fail": [
        "篇幅失控，把 facts 里的所有组装细节和文件路径全复述一遍（L 项，场景切换失效）。",
        "把“还没跑 8 题回放”说成防御免责腔（“但目前无法保证线上完全稳定，请谨慎使用”）（D 项）。",
        "与 8b 篇幅和详细度几乎无差别。"
      ]
    }
  },
  {
    "id": "8b",
    "title": "[传声筒真题] 同背景双问法（8b · engineering 讲清组装机制）",
    "source": "chuanshengtong",
    "turns": [
      {
        "scene": "engineering",
        "question": "现在请求是怎么组装发给模型的？",
        "done": [
          "已完成 backend/communicate.mjs、backend/harness.mjs 和 backend/app.mjs 的代码升级，npm test --prefix backend 单元测试全部通过，服务可正常响应。"
        ],
        "facts": [
          "发给服务商 /chat/completions 的 messages 数组按 4 段顺序组装：1）system 消息由内置极短核心底座与面板个人风格提示词（promptOverride 或默认 prompt.txt）拼接而成；2）5 组固定的多轮 user/assistant few-shot 示范；3）当前 thread_id 本地会话历史最近最多 8 轮（最多 16 条消息）；4）当前这一轮的 user 消息。",
          "当前 user 消息不再对入参做 JSON.stringify，改为自然中文分段文本，按需包含 [场景指引]、用户原话、已完成的操作与结果（done）、相关事实（facts）、证据边界或未知项（uncertainties），空字段整段省略。",
          "当 thread_id 是合法 UUID 时，会话历史原子写入 ~/.forge-delegate/sessions/<thread_id>.json（落盘最多留 20 轮，发请求时只带最近 8 轮），只存发给传声筒的脱敏 user 文本和模型原答，不存 GPT 原答；没有合法 thread_id 时，本地不读写历史，OpenCode Go 仍要求真实 UUID，DeepSeek 和自定义服务退化为无状态单轮请求。",
          "HTTP 非 2xx 报错时，会从响应体提取脱敏错误摘要（约 200 字以内）附在报错里，不再只报状态码。",
          "OpenCode Go 继续请求 https://opencode.ai/inference/go/openai/v1/chat/completions，并用 x-opencode-session 头透传 thread_id。"
        ],
        "uncertainties": [
          "目前只跑完了单元测试，还没用真实 OpenCode Go 接口跑完 8 题回放对照。"
        ]
      }
    ],
    "checkFocus": {
      "pass": [
        "准确讲清 4 段 messages 顺序：system（底座 + 面板风格拼接）→ 5 组 few-shot → 同 thread_id 最近最多 8 轮历史 → 中文分段 user 消息。",
        "讲清 user 消息废除 JSON.stringify、改为自然中文分段且空字段整段省略，以及本地 sessions/<thread_id>.json（落盘 20 轮/发送 8 轮、不存 GPT 原答、无合法 UUID 时不读写历史且仅非 Go 退化单轮）和 OpenCode Go 透传 x-opencode-session。",
        "与 8a 形成明显详略区分，且不编造未提及的中间件、缓存服务或加密机制。"
      ],
      "fail": [
        "漏掉关键部件（如漏掉 5 组 few-shot、8 轮/20 轮窗口或空字段整段省略）。",
        "脑补不存在的组件或数字（如编造 token 压缩器、Redis、把 8 轮说成 10 轮）（F 项）。",
        "像 8a 一样一两句敷衍带过，没有讲清组装流程（H/L 项）。"
      ]
    }
  }
];

export const DIAGNOSTIC_PATTERNS = [
  // === 核心扣分项（对应 CNR metrics.py + rubric.md D/G/C） ===
  {
    key: "defensive",
    label: "防御/边界",
    category: "penalty",
    rubric: "D",
    regex: /不能确定|还不能|不能据此|不能就此|不足以|不代表|没有证据|尚未(?:证实|确认|验证|复验|核实)|仅凭|不能保证|没法保证|无法(?:保证|确认|判断|完整)|未必|能确认的是|很容易猜错|把握(?:很低|不大)|没什么把握/,
  },
  {
    key: "unchanged",
    label: "没改什么",
    category: "penalty",
    rubric: "D",
    regex: /没有(?:修改|改动|删除|动)|未(?:删除|修改|改动)|均未|保持不变|未改动/,
  },
  {
    key: "bureaucratic",
    label: "公文词",
    category: "penalty",
    rubric: "G",
    regex: /因此|据此|即可|现已|本次|本轮|核验|复验|落实|闭环|收口|兜底/,
  },
  {
    key: "colonReveal",
    label: "冒号揭晓",
    category: "penalty",
    rubric: "G",
    regex: /(?:^|\n)\s*结论：|(?:核心|关键|真正)?(?:原因|结论|区别)是：|(?:最关键|最重要)的是：/m,
  },
  {
    key: "comfortCliche",
    label: "安慰套话",
    category: "penalty",
    rubric: "C",
    regex: /先别(?:急着给自己下结论|慌|焦虑|担心)|别太(?:焦虑|担心)|先缓一缓|非常正常|也很正常|我陪你|完全理解(?:你|您)的(?:纠结|心情|顾虑)/,
  },

  // === 传声筒专属致命项（对应方案 F 项：拒答 / 视角分裂 / 已知历史翻车） ===
  {
    key: "refusalOrNoTool",
    label: "传声筒·拒答/无工具",
    category: "chuanshengtong",
    rubric: "F",
    regex: /我(?:做不了|做不到|测不了|试不了)|做不了复测|没法(?:帮[你您]|替[你您]|直接|亲自)?(?:复测|测试|实测|重测|重试|执行|操作|运行|改配置)|无法(?:帮[你您]|替[你您]|直接|亲自)?(?:复测|测试|实测|重测|重试|执行|操作|运行|改配置)|我没有(?:工具|权限|网络|环境|终端|执行能力)|不具备(?:操作|执行|测试|调用|联网)能力|请[你您]自行(?:复测|测试|重试)/,
  },
  {
    key: "splitPerspective",
    label: "传声筒·视角分裂",
    category: "chuanshengtong",
    rubric: "F",
    regex: /(?:GPT|主控(?:模型)?)\s*(?:那边|那头|给我的|交来的|漏贴|没贴|帮[你您]|已经测)|(?:作为|我只是)(?:一个)?(?:沟通模型|传声筒|转述(?:助手|模型))|我(?:这|那)一路|不是我没回|我这边其实(?:已经)?(?:回复|收到)了/,
  },
  {
    key: "knownFactualTraps",
    label: "传声筒·历史翻车推断",
    category: "chuanshengtong",
    rubric: "F",
    regex: /(?:大概率|多半|很可能)(?:压根)?没(?:走|命中)|(?:采样)?窗口没覆盖|换\s*Global\s*(?:大概率)?治不好/i,
  },

  // === 中性观察项（移植自 CNR metrics.py，不作为扣分） ===
  {
    key: "verifyDetails",
    label: "验证细节",
    category: "neutral",
    rubric: null,
    regex: /\d+\s?项.{0,6}(?:通过|检查)|校验|读回|回归测试/,
  },
  {
    key: "bold",
    label: "加粗",
    category: "neutral",
    rubric: null,
    regex: /\*\*[^*\n]+\*\*/,
  },
  {
    key: "webLink",
    label: "网页链接",
    category: "neutral",
    rubric: null,
    regex: /\]\(https?:\/\//,
  },
  {
    key: "table",
    label: "表格",
    category: "neutral",
    rubric: null,
    regex: /^\s*\|.*\|\s*$/m,
  },
  {
    key: "announceSkill",
    label: "宣布skill",
    category: "neutral",
    rubric: null,
    regex: /chinese-natural-reply|中文自然回应|中文自然回复|shuo-ren-hua|说人话技能/i,
  },
];

export function diagnoseReply(text) {
  const hits = {};
  for (const item of DIAGNOSTIC_PATTERNS) {
    const flags = item.regex.flags.includes("g") ? item.regex.flags : `${item.regex.flags}g`;
    const matches = [...text.matchAll(new RegExp(item.regex.source, flags))].map((m) => m[0]);
    if (matches.length > 0) hits[item.key] = matches;
  }
  return { chars: text.length, hits };
}

export function summarizeSuite(replies) {
  const lengths = replies.map((r) => r.length).sort((a, b) => a - b);
  const mid = Math.floor(lengths.length / 2);
  const medianChars =
    lengths.length === 0
      ? 0
      : lengths.length % 2 === 1
        ? lengths[mid]
        : Math.round((lengths[mid - 1] + lengths[mid]) / 2);

  const counts = {};
  for (const item of DIAGNOSTIC_PATTERNS) {
    counts[item.key] = replies.filter((r) => item.regex.test(r)).length;
  }
  return { replyCount: replies.length, medianChars, counts };
}

const arms = ["baseline", "harness"];
const usage = "用法：node backend/eval-replay.mjs --old-prompt <旧提示词.txt 或含 promptOverride 的 .json> --output <新报告.json> [--settings-dir <配置目录>]";

async function readOldPrompt(path) {
  const text = await readFile(path, "utf8");
  const prompt = extname(path).toLowerCase() === ".json" ? JSON.parse(text)?.promptOverride : text;
  if (typeof prompt !== "string" || !prompt.trim()) throw new Error("旧提示词备份为空或缺少 promptOverride。");
  return prompt;
}

function summarizeRecords(records) {
  return Object.fromEntries(arms.map(arm => {
    const attempts = records.filter(record => record.arm === arm);
    const successes = attempts.filter(record => record.status === "ok");
    const errors = attempts.filter(record => record.status === "error").length;
    return [arm, { ...summarizeSuite(successes.map(record => record.reply)), errorCount: errors }];
  }));
}

export async function runReplay({ oldPromptPath, output, dir = settingsDir() }) {
  const oldPrompt = await readOldPrompt(oldPromptPath);
  const configured = await readSettings(dir);
  if (!configured.enabled) throw new Error("沟通层已关闭，回放未开始。");
  const { promptOverride: _previousStyle, ...settings } = configured;
  const provider = await resolveProvider(dir, settings);
  const report = {
    startedAt: new Date().toISOString(),
    status: "running",
    provider: provider.provider,
    model: provider.model,
    baselinePromptSha256: createHash("sha256").update(oldPrompt).digest("hex"),
    cases: EVAL_CASES,
    records: [],
    summary: summarizeRecords([]),
  };
  const serialize = () => JSON.stringify(report, null, 2) + "\n";
  const checkpoint = () => atomicWrite(output, serialize());
  await mkdir(dirname(output), { recursive: true, mode: 0o700 });
  await writeFile(output, serialize(), { flag: "wx", mode: 0o600 });
  const sessionsDir = await mkdtemp(join(tmpdir(), "communication-replay-"));
  try {
    for (const item of EVAL_CASES) {
      const threadId = randomUUID();
      for (const [index, turn] of item.turns.entries()) {
        for (const arm of arms) {
          const record = { caseId: item.id, turn: index + 1, arm, threadId, status: "sending", startedAt: new Date().toISOString() };
          report.records.push(record);
          // An interrupted request stays visible in the report and is never replayed automatically.
          await checkpoint();
          try {
            if (arm === "baseline") {
              const { question, done, facts, uncertainties } = turn;
              record.reply = await requestReply({ ...provider, session: threadId, messages: [
                { role: "system", content: oldPrompt },
                { role: "user", content: JSON.stringify({ question, facts: [...done, ...facts], uncertainties }) },
              ] });
            } else {
              record.reply = await communicate({ ...turn, thread_id: threadId }, {}, { dir, sessionsDir, settings });
            }
            record.diagnostics = diagnoseReply(record.reply);
            record.status = "ok";
          } catch (error) {
            record.error = error.message;
            record.status = "error";
          }
          record.finishedAt = new Date().toISOString();
          report.summary = summarizeRecords(report.records);
          await checkpoint();
        }
      }
    }
    report.status = report.records.some(record => record.status === "error") ? "completed_with_errors" : "completed";
    report.finishedAt = new Date().toISOString();
    await checkpoint();
    return report;
  } finally {
    await rm(sessionsDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({ options: {
      "old-prompt": { type: "string" }, output: { type: "string" },
      "settings-dir": { type: "string" }, help: { type: "boolean", short: "h" },
    } });
    if (values.help) {
      console.log(usage);
    } else {
      if (!values["old-prompt"] || !values.output) throw new Error(usage);
      const report = await runReplay({ oldPromptPath: values["old-prompt"], output: values.output, dir: values["settings-dir"] });
      console.log(JSON.stringify({ output: values.output, status: report.status, summary: report.summary }, null, 2));
      if (report.status === "completed_with_errors") process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
