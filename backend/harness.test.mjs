import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildMessages, buildSystemPrompt, formatUserTurn } from "./harness.mjs";

const digest = text => createHash("sha256").update(text).digest("hex");

test("the system templates, default style and five exchanges match the approved copy byte for byte", async () => {
  // SHA-256 of the corresponding UTF-8 text blocks in revision 1 of the approved brief.
  const plain = buildSystemPrompt();
  assert.equal(buildSystemPrompt(" \n"), plain);
  const base = plain.slice(0, plain.lastIndexOf("\n\n"));
  assert.equal(digest(base), "9af5f60f7e4f9c142f07b4155b749ac48cb1d0aba61e7825e81c5d85e9c31234");
  assert.equal(digest(plain), "c03414c9035084baa48d350844baedd76424c716e511335c3e4410b5bbc8e743");
  assert.equal(digest(buildSystemPrompt("  我想听原话。\n")), "8d667fe3448b5e0891580fd64275d975777b4886cdb0f55252b69c2a76e93b86");
  const style = await readFile(new URL("./prompt.txt", import.meta.url), "utf8");
  assert.equal(digest(style), "ce9a3edf1687a841b36e618b5cf1721645f30b6771e25bd8d20c4dbbb31b4dbf");

  const messages = buildMessages({ question: "今天呢？" }, style);
  assert.deepEqual(messages[0], { role: "system", content: buildSystemPrompt(style) });
  assert.equal(messages.length, 12);
  const examples = messages.slice(1, -1);
  assert.deepEqual(examples.map(m => m.role), Array(5).fill(["user", "assistant"]).flat());
  assert.equal(digest(JSON.stringify(examples.map(m => m.content))), "454cd28347184312a2e26eb1d38284328d9710602fd975caf1433b3b8ac6ad80");
});

test("current turn preserves the question and evidence in order, omitting blank sections", () => {
  const question = "那第一条呢？\n  给我看看。";
  const empty = formatUserTurn({ question, facts: [], uncertainties: [" ", "\t"] });
  assert.deepEqual(empty.split("\n\n"), [
    "[场景指引] 日常对话：用户随口问进度、能不能用，或想听大白话解释。顺着他的话直给答案，把最管用的说清就停，少铺垫背景。",
    "用户刚刚说：\n" + question,
  ]);
  const filled = formatUserTurn({
    question, done: ["查过日志"], facts: ["第一行\n  第二行", "", "重试成功"],
    uncertainties: ["还没确认耗时"],
    thread_id: "private-thread", draft: "private-draft",
  });
  assert.equal(filled, [
    empty, "已完成的操作与结果：\n- 查过日志",
    "本轮相关事实与一手材料：\n- 第一行\n  第二行\n- 重试成功",
    "需要注意的证据边界或未知项：\n- 还没确认耗时",
  ].join("\n\n"));
});

test("changing scenes changes only the current turn's guide", () => {
  const prefixes = { casual: "日常对话", engineering: "工程排查或实现追问", analysis: "方案取舍、对照分析或看法询问" };
  const baseline = buildMessages({ question: "进度如何？" }, "少铺垫");
  for (const [scene, prefix] of Object.entries(prefixes)) {
    const messages = buildMessages({ question: "进度如何？", scene }, "少铺垫");
    assert.deepEqual(messages.slice(0, -1), baseline.slice(0, -1));
    const current = messages.at(-1);
    assert.equal(current.role, "user");
    assert.ok(current.content.startsWith(`[场景指引] ${prefix}：`));
    assert.equal(current.content.split("\n\n")[1], "用户刚刚说：\n进度如何？");
  }
});

test("missing and unknown scenes use the casual guide, including inherited property names", () => {
  const input = { question: "进度如何？", facts: ["写完了"] };
  const casual = formatUserTurn({ ...input, scene: "casual" });
  for (const scene of [undefined, null, "", " ", "unknown", "__proto__", "constructor", "toString", ["engineering"]]) {
    assert.equal(formatUserTurn({ ...input, scene }), casual);
  }
});

test("only the most recent eight complete exchanges precede the current user message", () => {
  const history = Array.from({ length: 10 }, (_, n) => [
    { role: "user", content: "问 " + n },
    { role: "assistant", content: "答 " + n },
  ]).flat();
  const input = { question: "继续" };
  const messages = buildMessages(input, "", history);
  assert.deepEqual(messages.slice(11, -1), history.slice(4));
  assert.deepEqual(messages.at(-1), { role: "user", content: formatUserTurn(input) });
});
