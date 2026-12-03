import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { appendTurn, readHistory } from "./session.mjs";

const exec = promisify(execFile);
const moduleUrl = new URL("./session.mjs", import.meta.url).href;
async function isolated(t) {
  const dir = await mkdtemp(join(tmpdir(), "communication-history-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const turn = user => ({ user, assistant: " " + user + "\n", timestamp: "2026-12-01T12:34:56Z",
  scene: "casual", model: "test-model" });

test("missing and unsafe session IDs leave the filesystem untouched", async t => {
  const dir = await isolated(t);
  for (const id of [undefined, null, "", [], "../" + randomUUID(), randomUUID() + "\n"]) {
    assert.deepEqual(await readHistory(dir, id), []);
    await appendTurn(dir, id, turn("invalid"));
  }
  assert.deepEqual(await readHistory(dir, randomUUID()), []);
  assert.deepEqual(await readdir(dir), []);
});

test("history retains 20 private turns and returns the last 8 for the same UUID", async t => {
  const dir = await isolated(t);
  const id = randomUUID();
  const sessions = join(dir, "sessions");
  await mkdir(sessions);
  await chmod(sessions, 0o755);
  const turns = Array.from({ length: 23 }, (_, i) => turn("轮" + i));
  for (const entry of turns) await appendTurn(dir, id, { ...entry, extra: "omit" });
  const path = join(sessions, id + ".json");
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), turns.slice(-20));
  assert.equal((await stat(sessions)).mode & 0o777, 0o700);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.deepEqual(await readHistory(dir, id.toUpperCase()), turns.slice(-8).flatMap(entry => [
    { role: "user", content: entry.user }, { role: "assistant", content: entry.assistant },
  ]));
  assert.deepEqual(await readHistory(dir, randomUUID()), []);
});

test("overlapping writes across MCP processes preserve every turn and recover an abandoned lock", async t => {
  const dir = await isolated(t);
  const id = randomUUID();
  const path = join(dir, "sessions", id + ".json");
  const { stdout: deadPid } = await exec(process.execPath, ["-e", "process.stdout.write(String(process.pid))"]);
  await mkdir(join(path + ".lock", deadPid + "-" + randomUUID()), { recursive: true });
  const writer = `
    import { appendTurn } from ${JSON.stringify(moduleUrl)};
    const [dir, id, json] = process.argv.slice(1);
    await Promise.all(JSON.parse(json).map(turn => appendTurn(dir, id, turn)));
  `;
  const turns = Array.from({ length: 20 }, (_, i) => turn("并发" + i));
  const writers = [0, 4, 8, 12].map(i => exec(process.execPath, ["--input-type=module", "-e",
    writer, dir, id, JSON.stringify(turns.slice(i, i + 4))]));
  await Promise.all([...writers, ...turns.slice(16).map(entry => appendTurn(dir, id, entry))]);
  const saved = JSON.parse(await readFile(path, "utf8"));
  const sort = all => [...all].sort((a, b) => a.user.localeCompare(b.user));
  assert.deepEqual(sort(saved), sort(turns));
  assert.deepEqual(await readdir(join(dir, "sessions")), [id + ".json"]);
});

test("a damaged history is preserved and the next writer can acquire the lock", async t => {
  const dir = await isolated(t);
  const id = randomUUID();
  const path = join(dir, "sessions", id + ".json");
  await mkdir(join(dir, "sessions"));
  await writeFile(path, "{");
  await assert.rejects(appendTurn(dir, id, turn("failed")), /历史格式无效/);
  assert.equal(await readFile(path, "utf8"), "{");
  await writeFile(path, "[]");
  await appendTurn(dir, id, turn("retried"));
  assert.equal((await readHistory(dir, id))[0].content, "retried");
});
