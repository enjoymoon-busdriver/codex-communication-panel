import { randomUUID } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { atomicWrite } from "./atomic-write.mjs";

export function isSessionId(value) {
  return typeof value === "string" && value.length === 36 &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}

function historyPath(dir, session) {
  return join(dir, "sessions", session.toLowerCase() + ".json");
}

async function readTurns(path) {
  let text;
  try { text = await readFile(path, "utf8"); }
  catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  try {
    const turns = JSON.parse(text);
    if (Array.isArray(turns) && turns.every(turn =>
      typeof turn?.user === "string" && typeof turn.assistant === "string")) return turns;
  } catch { /* Report the damaged file without quoting private message content. */ }
  throw new Error("传声筒会话历史格式无效，请检查 " + path);
}

export async function readHistory(dir, session) {
  if (!isSessionId(session)) return [];
  const turns = await readTurns(historyPath(dir, session));
  return turns.slice(-8).flatMap(({ user, assistant }) => [
    { role: "user", content: user }, { role: "assistant", content: assistant },
  ]);
}

async function removeEmptyDirectory(path) {
  try { await rmdir(path); }
  catch (error) {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
  }
}

function ownerExited(owner) {
  const match = /^(\d+)-/.exec(owner);
  if (!match) throw new Error("传声筒会话写锁格式无效。");
  try { process.kill(Number(match[1]), 0); }
  catch (error) {
    if (error.code === "ESRCH") return true;
    if (error.code !== "EPERM") throw error;
  }
  return false;
}

// rename publishes a directory already containing its unique owner marker. Competing
// writers cannot replace a nonempty directory. After a crash, only the dead owner's
// marker is removed, so two waiters cannot accidentally unlock a later writer.
async function withWriteLock(path, update) {
  const lock = path + ".lock";
  const owner = process.pid + "-" + randomUUID();
  const staging = lock + "." + owner;
  await mkdir(join(staging, owner), { recursive: true, mode: 0o700 });
  try {
    const deadline = Date.now() + 10000;
    while (true) {
      try { await rename(staging, lock); break; }
      catch (error) {
        if (!["ENOTEMPTY", "EEXIST"].includes(error.code) &&
            !(process.platform === "win32" && error.code === "EPERM")) throw error;
      }
      let current;
      try { [current] = await readdir(lock); }
      catch (error) { if (error.code === "ENOENT") continue; throw error; }
      if (!current || ownerExited(current)) {
        if (current) await removeEmptyDirectory(join(lock, current));
        await removeEmptyDirectory(lock);
        continue;
      }
      if (Date.now() >= deadline) throw new Error("等待传声筒会话写入超时。");
      await delay(10 + Math.random() * 20);
    }
    try { return await update(); }
    finally {
      await rmdir(join(lock, owner));
      await removeEmptyDirectory(lock);
    }
  } finally { await rm(staging, { recursive: true, force: true }); }
}

export async function appendTurn(dir, session, turn) {
  if (!isSessionId(session)) return;
  const sessions = join(dir, "sessions");
  await mkdir(sessions, { recursive: true, mode: 0o700 });
  await chmod(sessions, 0o700);
  const path = historyPath(dir, session);
  const { user, assistant, timestamp, scene, model } = turn;
  await withWriteLock(path, async () => {
    const turns = await readTurns(path);
    turns.push({ user, assistant, timestamp, scene, model });
    await atomicWrite(path, JSON.stringify(turns.slice(-20), null, 2) + "\n");
  });
}
