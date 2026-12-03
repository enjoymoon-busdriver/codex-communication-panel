import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerPanel, panelIcons } from "./sidebar.mjs";
import { z } from "zod";
import { communicate } from "./communicate.mjs";

export function createServer() {
  const server = new McpServer({ name: "forge-communication", title:"传声筒", icons:panelIcons, version: "0.1.0" });
  server.registerTool("compose_reply", {
    description: "为主会话拟一条面向用户的工作回复。传入用户当次原话、已完成的操作和相关一手材料，不附完整聊天或主控草稿。",
    inputSchema: {
      question: z.string().min(1).describe("用户当次消息的原话，保留措辞和语气，遵循项目隐私范围"),
      done: z.array(z.string()).optional().describe("本轮已完成的具体操作和直接结果"),
      facts: z.array(z.string()).default([]).describe("按相关度排序的关键事实与一手观察"),
      uncertainties: z.array(z.string()).default([]).describe("影响判断或下一步行动的证据缺口，可空"),
      scene: z.enum(["casual", "engineering", "analysis"]).default("casual").describe("日常速答、工程细节或方案分析"),
      thread_id: z.string().optional().describe("当前 Codex 主聊天的真实 UUID（可从 CODEX_THREAD_ID 取得），不可自行生成。"),
    },
  }, async (args, extra) => {
    try {
      return { content: [{ type: "text", text: await communicate(args, extra._meta) }] };
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: error.code === "ENOENT" ? "沟通层缺少本地凭据。" : error.message }] };
    }
  });
  registerPanel(server);
  return server;
}
