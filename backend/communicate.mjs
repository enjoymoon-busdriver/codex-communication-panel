import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { buildMessages } from "./harness.mjs";
import { appendTurn, isSessionId, readHistory } from "./session.mjs";

const fixedEndpoints = {
  go: "https://opencode.ai/inference/go/openai/v1/chat/completions",
  deepseek: "https://api.deepseek.com/chat/completions",
};
const goModels = ["glm-5.3", "glm-5.3-flash", "deepseek-v4.1-flash"];
export const prompt = (await readFile(new URL("./prompt.txt", import.meta.url), "utf8")).trim();

async function readOptional(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

export async function readSettings(dir) {
  const text = await readOptional(join(dir, "communication-settings.json"));
  if (text === undefined) {
    const legacy = (await readOptional(join(dir, "communication-model")))?.trim() ?? "glm-5.3";
    return { enabled: legacy !== "off", provider: "go", models: { go: legacy } };
  }
  try {
    const settings = JSON.parse(text);
    if (typeof settings?.enabled !== "boolean") throw new Error();
    return settings;
  } catch {
    throw new Error("沟通层配置格式无效。");
  }
}

export function customEndpoint(base) {
  let url;
  try { url = new URL(base); } catch { throw new Error("自定义服务地址无效。"); }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))) {
    throw new Error("自定义服务需要 HTTPS（本地回环支持 HTTP），不能包含凭据、查询或片段。");
  }
  url.pathname = url.pathname.replace(/\/+$/, "");
  if (!url.pathname.endsWith("/chat/completions")) url.pathname = url.pathname.replace(/\/$/, "") + "/chat/completions";
  return url;
}

async function providerKey(dir, provider, endpoint) {
  const raw = await readOptional(join(dir, provider + "-key"));
  if (provider !== "custom") {
    if (!raw?.trim()) throw new Error("此服务商尚未设置密钥。");
    return raw.trim();
  }
  if (!raw?.trim()) return ""; // Local compatible servers can operate without authentication.
  let credential;
  try { credential = JSON.parse(raw); } catch { throw new Error("自定义服务密钥格式无效。"); }
  if (credential?.origin !== endpoint.origin || (credential.endpoint && credential.endpoint !== endpoint.href) || typeof credential.key !== "string") {
    throw new Error("此密钥与自定义服务地址不匹配，请重新保存密钥。");
  }
  return credential.key.trim();
}

// Transport adapted from forge-delegate 1.2.4 lib.mjs::callDirect (MIT, see LICENSE).
export function settingsDir() {
  return process.env.CODEX_COMMUNICATION_HOME || join(homedir(), ".forge-delegate");
}

export async function resolveProvider(dir, {provider, models, customBaseUrl}) {
  if (!["go", "deepseek", "custom"].includes(provider)) throw new Error("服务商设置无效。");
  const model = models?.[provider];
  if (typeof model !== "string" || !model.trim() || (provider === "go" && !goModels.includes(model))) {
    throw new Error("沟通模型设置无效。");
  }
  const endpoint = provider === "custom" ? customEndpoint(customBaseUrl) : new URL(fixedEndpoints[provider]);
  return { provider, model, endpoint, key: await providerKey(dir, provider, endpoint) };
}

const hidden = "[已隐藏]";
// Quoted field values may contain spaces or escaped quotes. For a bare value,
// leave surrounding prose and common query/JSON delimiters in the message.
const fieldValue = /"(?:\\[^\r\n]|[^"\\\r\n])*"|'(?:\\[^\r\n]|[^'\\\r\n])*'|`[^`\r\n]*`|[^\s"'`&,;，。；、！？（）【】]+/;
const credentialField = new RegExp(
  String.raw`(?<![\w-])((?:--?)?(["']?)(authorization|(?:x[-_])?api[-_]?key|access[-_]?token|refresh[-_]?token|token|password|secret)\2[ \t]*[:=][ \t]*)((?:Bearer|Basic)[ \t]+)?(` +
    fieldValue.source + ")", "gi");
const standaloneScheme = /\b(Bearer|Basic)([ \t]+["'`]?)([A-Za-z0-9._~+/=-]+)/gi;
const base64 = /^(?:[a-zA-Z0-9+/]{4})*(?:[a-zA-Z0-9+/]{2}(?:==)?|[a-zA-Z0-9+/]{3}=?)?$/;

// Keep unmatched closing delimiters from an enclosing sentence or JSON object.
// Balanced delimiters inside an unquoted password belong to the credential.
function closingSyntax(raw) {
  const suffix = /[)\]}>]+$/.exec(raw);
  if (!suffix) return "";
  const opening = { ")": "(", "]": "[", "}": "{", ">": "<" };
  const stack = [];
  for (const char of raw.slice(0, suffix.index)) {
    if ("([{<".includes(char)) stack.push(char);
    else if (opening[char] && opening[char] === stack.at(-1)) stack.pop();
  }
  for (let i = suffix.index; i < raw.length; i++) {
    if (opening[raw[i]] !== stack.pop()) return raw.slice(i);
  }
  return "";
}

function redact(text, key) {
  const withoutKey = key ? text.replaceAll(key, hidden) : text;
  return withoutKey
    .replace(credentialField, (whole, field, _nameQuote, name, scheme = "", raw) => {
      const quote = /^["'`]/.test(raw) ? raw[0] : "";
      const suffix = quote ? "" : closingSyntax(raw);
      const value = quote ? raw.slice(1, -1) : raw.slice(0, raw.length - suffix.length);
      const generic = /^(?:token|password|secret)$/i.test(name);
      if (!value || (generic && (scheme || !/^[\x21-\x7e]{12,}$/.test(value)))) return whole;
      const quotedScheme = /^(?:Bearer|Basic)[ \t]+(?=\S)/i.exec(value)?.[0] ?? "";
      return field + scheme + quote + quotedScheme + hidden + quote + suffix;
    })
    .replace(standaloneScheme, (whole, scheme, space, raw) => {
      const value = raw.replace(/\.+$/, "");
      const sensitive = scheme.toLowerCase() === "basic"
        ? value.length >= 16 && base64.test(value)
        : value.length >= 12 && /^[A-Za-z0-9._~+/-]+=*$/.test(value);
      return sensitive ? scheme + space + hidden + raw.slice(value.length) : whole;
    })
    .replace(/\b(?:sk[-_][\w-]{8,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[\w]{12,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g, hidden);
}

async function errorSummary(res, key) {
  // Providers can return an HTML proxy page, or echo a credential inside JSON.
  // Bound the bytes read before parsing, and expose only a named message field.
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 16384) {
        await reader.cancel();
        return "";
      }
      chunks.push(value);
    }
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const reason = data?.error?.message ?? data?.message ?? data?.error;
    if (typeof reason !== "string") return "";
    return redact(reason.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " "), key).replace(/\s+/g, " ").trim().slice(0, 200);
  } catch {
    return "";
  } finally {
    reader.releaseLock();
  }
}

export async function requestReply({provider, model, endpoint, key, session, messages}) {
  const headers = { "Content-Type": "application/json", "User-Agent": "codex-communication-panel/0.1.0 (MCP)" };
  if (provider === "go") {
    if (!isSessionId(session)) throw new Error("OpenCode Go 需要当前 Codex 聊天的真实 UUID。");
    headers["x-opencode-session"] = session;
  }
  if (key) headers.Authorization = `Bearer ${key}`;
  const res = await fetch(endpoint, {
    method: "POST", headers, redirect: "error", signal: AbortSignal.timeout(90000),
    body: JSON.stringify({ model, messages }),
  }).catch(error => {
    const code = error.cause?.code || error.name;
    throw new Error(`服务商网络请求失败（${code}）。`);
  });
  if (!res.ok) {
    const summary = await errorSummary(res, key);
    throw new Error(`${provider} HTTP ${res.status}${summary ? " · " + summary : ""}`);
  }
  let data;
  try { data = await res.json(); } catch { throw new Error("服务商未返回有效的 JSON。"); }
  const reply = data?.choices?.[0]?.message?.content;
  if (typeof reply !== "string" || !reply.trim()) throw new Error("服务商未返回可用正文。");
  return reply;
}

export async function communicate(input, meta = {}, { dir = settingsDir(), sessionsDir = dir, settings } = {}) {
  const config = settings ?? await readSettings(dir);
  if (!config.enabled) return "沟通层已关闭，本次未发送请求。请由主控直接回复。";
  const target = await resolveProvider(dir, config);
  const session = meta["codex/thread-id"] || meta["openai/codexThreadId"] || input.thread_id || process.env.CODEX_THREAD_ID;
  const history = await readHistory(sessionsDir, session);
  const messages = buildMessages(input, config.promptOverride || prompt, history)
    .map(({role, content}) => ({role, content: redact(content, target.key)}));
  const reply = await requestReply({ ...target, session, messages });
  await appendTurn(sessionsDir, session, {
    user: messages.at(-1).content,
    assistant: redact(reply, target.key),
    timestamp: new Date().toISOString(),
    scene: input.scene ?? "casual",
    model: target.model,
  });
  return reply;
}
