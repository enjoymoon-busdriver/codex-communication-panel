import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { diagnoseReply, EVAL_CASES, runReplay, summarizeSuite } from "./eval-replay.mjs";

test("case 8 uses the same provider-specific UUID facts in both scenes", () => {
  const casual = EVAL_CASES.find(item => item.id === "8a").turns[0];
  const engineering = EVAL_CASES.find(item => item.id === "8b");
  assert.equal(casual.scene, "casual");
  assert.equal(engineering.turns[0].scene, "engineering");
  assert.deepEqual(casual.facts, engineering.turns[0].facts);
  assert.ok(casual.facts[2].includes("没有合法 thread_id 时，本地不读写历史，OpenCode Go 仍要求真实 UUID，DeepSeek 和自定义服务退化为无状态单轮请求。"));
  assert.ok(engineering.checkFocus.pass[1].includes("无合法 UUID 时不读写历史且仅非 Go 退化单轮"));
});

test("style diagnostics skip ordinary advice and explanations but count stock phrases", () => {
  const advice = "先别急着按猜测删，去设置里看哪个目录占得多。";
  const explanation = "容易搞混的是：独立讲的是互相有没有影响。";
  const comfort = "先别急着给自己下结论，先别焦虑。";
  const reveal = "结论：可以。最关键的是：先看文件。";
  assert.deepEqual(diagnoseReply(advice).hits, {});
  assert.deepEqual(diagnoseReply(explanation).hits, {});
  assert.deepEqual(diagnoseReply(comfort).hits.comfortCliche, ["先别急着给自己下结论", "先别焦虑"]);
  assert.deepEqual(diagnoseReply(reveal).hits.colonReveal, ["结论：", "最关键的是："]);
  const counts = summarizeSuite([advice, explanation, comfort, reveal]).counts;
  assert.equal(counts.comfortCliche, 1);
  assert.equal(counts.colonReveal, 1);
});

test("fixed paired replay preserves unedited replies, one failed attempt and isolated continuity", async t => {
  const dir = await mkdtemp(join(tmpdir(), "communication-replay-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const output = join(dir, "output", "report.json");
  const oldPromptPath = join(dir, "old.json");
  const oldPrompt = "旧风格\n逐字保留\n";
  const goKey = "private-test-key";
  const model = "deepseek-v4.1-flash";
  const configured = { enabled: true, provider: "go", models: { go: model }, promptOverride: oldPrompt };
  await writeFile(oldPromptPath, JSON.stringify({ promptOverride: oldPrompt }));
  await writeFile(join(dir, "communication-settings.json"), JSON.stringify(configured));
  await writeFile(join(dir, "go-key"), goKey);
  await mkdir(join(dir, "sessions"));
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url, request) => {
    const progress = JSON.parse(await readFile(output, "utf8"));
    const current = progress.records.at(-1);
    const { model, messages } = JSON.parse(request.body);
    const rawReply = " \n模拟原文-" + current.caseId + "-" + current.turn + "-" + current.arm + "  \n";
    seen.push({ current, model, messages, id: request.headers["x-opencode-session"], rawReply });
    if (seen.length === 1) return Response.json({ error: { message: "模拟失败" } }, { status: 429 });
    return Response.json({ choices: [{ message: { content: rawReply } }] });
  });

  const report = await runReplay({ dir, oldPromptPath, output });
  assert.deepEqual(JSON.parse(await readFile(output, "utf8")), report);
  assert.equal((await stat(output)).mode & 0o777, 0o600);
  assert.equal(report.status, "completed_with_errors");
  assert.equal(seen.length, 20);
  assert.equal(new Set(seen.map(request => request.id)).size, 9);
  assert.match(report.records[0].error, /429/);
  assert.equal(report.summary.baseline.errorCount, 1);
  assert.equal(report.summary.baseline.replyCount, 9);
  assert.equal(report.summary.harness.replyCount, 10);
  const byCase = new Map();
  for (const [i, { current, model: sentModel, messages, id, rawReply }] of seen.entries()) {
    assert.equal(current.status, "sending");
    assert.equal(sentModel, model);
    assert.equal(id, current.threadId);
    if (byCase.has(current.caseId)) assert.equal(id, byCase.get(current.caseId));
    byCase.set(current.caseId, id);
    const turn = EVAL_CASES.find(item => item.id === current.caseId).turns[current.turn - 1];
    if (current.arm === "baseline") {
      assert.deepEqual(messages, [
        { role: "system", content: oldPrompt },
        { role: "user", content: JSON.stringify({ question: turn.question, facts: [...turn.done, ...turn.facts], uncertainties: turn.uncertainties }) },
      ]);
    } else {
      assert.ok(!messages[0].content.includes(oldPrompt));
      assert.ok(messages.at(-1).content.includes(turn.question));
      const continuation = current.caseId === "6" && current.turn === 2;
      assert.equal(messages.length, continuation ? 14 : 12);
      if (continuation) assert.equal(messages.at(-2).content, seen[i - 2].rawReply);
    }
    if (i > 0) {
      assert.equal(report.records[i].reply, rawReply);
      assert.equal(report.records[i].diagnostics.chars, rawReply.length);
    }
  }
  assert.ok(!JSON.stringify(report).includes(goKey));
  assert.deepEqual(await readdir(join(dir, "sessions")), []);
  assert.deepEqual(JSON.parse(await readFile(join(dir, "communication-settings.json"), "utf8")), configured);
  await assert.rejects(runReplay({ dir, oldPromptPath, output }), { code: "EEXIST" });
  assert.equal(seen.length, 20);
});
