import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { formatUserTurn } from "./harness.mjs";
import { communicate } from "./communicate.mjs";

const material = { question: "样例完成了吗？", facts: ["样例已归档"], uncertainties: ["尚未核对内容"] };
const settings = (provider, extra = {}) => ({
  enabled: true, provider, models: { go: "glm-5.3", deepseek: "deepseek-flash", custom: "test-model" }, ...extra,
});

async function isolated(t) {
  const dir = await mkdtemp(join(tmpdir(), "communication-test-"));
  const old = process.env.CODEX_COMMUNICATION_HOME;
  process.env.CODEX_COMMUNICATION_HOME = dir;
  t.after(async () => {
    if (old === undefined) delete process.env.CODEX_COMMUNICATION_HOME;
    else process.env.CODEX_COMMUNICATION_HOME = old;
    await rm(dir, { recursive: true, force: true });
  });
  const put = (file, value) => writeFile(join(dir, file), value, "utf8");
  return { dir, put, configure: (s) => put("communication-settings.json", JSON.stringify(s)) };
}

test("Go defaults and legacy off work without migrating files", async t => {
  const { put } = await isolated(t);
  await put("go-key", "go-test-key");
  const id = randomUUID();
  const network = t.mock.method(globalThis, "fetch", async (url, req) => {
    assert.equal(url.href, "https://opencode.ai/inference/go/openai/v1/chat/completions");
    assert.equal(req.headers["x-opencode-session"], id);
    assert.equal(req.headers.Authorization, "Bearer go-test-key");
    assert.equal(JSON.parse(req.body).model, "glm-5.3");
    return Response.json({choices: [{message: {content: "归档完成"}}]});
  });
  assert.equal(await communicate({...material, thread_id:id}), "归档完成");
  await put("communication-model", "off");
  assert.match(await communicate(material), /已关闭/);
  assert.equal(network.mock.callCount(), 1);
});

test("DeepSeek uses its own key and receives only public request material", async t => {
  const { put, configure } = await isolated(t);
  await put("go-key", "unrelated-go-key");
  await put("deepseek-key", "deepseek-test-key");
  await configure(settings("deepseek"));
  t.mock.method(globalThis, "fetch", async (url, req) => {
    assert.equal(url.href, "https://api.deepseek.com/chat/completions");
    assert.equal(req.headers.Authorization, "Bearer deepseek-test-key");
    assert.equal(req.headers["x-opencode-session"], undefined);
    const body = JSON.parse(req.body);
    assert.equal(body.model, "deepseek-flash");
    assert.equal(body.messages.at(-1).content, formatUserTurn(material));
    assert.equal(body.messages.length, 12);
    assert.doesNotMatch(req.body, /unrelated-go-key|deepseek-test-key/);
    return Response.json({choices:[{message:{content:"ok"}}]});
  });
  assert.equal(await communicate({...material,thread_id:randomUUID()}), "ok");
});

test("custom server supports a path, has isolated credentials, and never follows redirects", async t => {
  const { configure, put } = await isolated(t);
  let redirected = false;
  const srv = createServer((req, res) => {
    if (req.url === "/elsewhere") { redirected = true; res.end(); return; }
    assert.equal(req.url, "/v1/chat/completions");
    assert.equal(req.headers.authorization, "Bearer local-test-key");
    assert.equal(req.headers["x-opencode-session"], undefined);
    res.writeHead(302, { Location: "/elsewhere" }).end();
  });
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  t.after(() => {srv.closeAllConnections(); srv.close();});
  const origin = "http://127.0.0.1:" + srv.address().port;
  await configure(settings("custom", {customBaseUrl:origin+"/v1/"}));
  await put("custom-key", JSON.stringify({origin:"https://other.example", key:"wrong-origin-key"}));
  await assert.rejects(communicate(material), /不匹配/);
  await put("custom-key", JSON.stringify({origin, key:"local-test-key"}));
  await assert.rejects(communicate(material), /网络请求失败/);
  assert.equal(redirected,false);
});

test("disabled makes no request even with incomplete configuration", async t => {
  const { configure } = await isolated(t);
  await configure({ enabled:false });
  const network = t.mock.method(globalThis,"fetch",() => assert.fail("unexpected network"));
  assert.match(await communicate(material), /已关闭/);
  assert.equal(network.mock.callCount(),0);
});

test("a compatible local server can return a final reply without a key", async t => {
  const { configure } = await isolated(t);
  await configure(settings("custom", {customBaseUrl:"http://localhost:11434/v1/chat/completions"}));
  t.mock.method(globalThis, "fetch", async (url, req) => {
    assert.equal(url.href, "http://localhost:11434/v1/chat/completions");
    assert.equal(req.headers.Authorization, undefined);
    assert.equal(req.headers["x-opencode-session"], undefined);
    assert.equal(JSON.parse(req.body).model, "test-model");
    return Response.json({ choices: [{ message: { content: "已收到。" } }] });
  });
  assert.equal(await communicate(material), "已收到。");
});

test("a valid host thread retains exact turns; another thread starts independently", async t => {
  const {dir, configure} = await isolated(t);
  await configure(settings("custom", {customBaseUrl:"http://localhost/v1", promptOverride:"用两句话"}));
  const session = randomUUID();
  const other = randomUUID();
  const sent = [];
  const reply = " 收到了。\n";
  t.mock.method(globalThis, "fetch", async (_url, req) => {
    sent.push(JSON.parse(req.body).messages);
    return Response.json({choices:[{message:{content:reply}}]});
  });
  const first = {question:"重测一下", done:["接口已恢复"], scene:"engineering", thread_id:other};
  const second = {question:"那之前呢？", thread_id:session};
  assert.equal(await communicate(first, {"codex/thread-id":session}), reply);
  await communicate(second);
  await communicate({question:"另一个会话", thread_id:other});
  assert.equal(sent[0].length, 12);
  assert.match(sent[0][0].content, /用户补充的表达偏好[\s\S]+用两句话/);
  assert.deepEqual(sent[1].slice(11, -1), [
    {role:"user", content:formatUserTurn(first)}, {role:"assistant", content:reply},
  ]);
  assert.equal(sent[2].length, 12);
  assert.doesNotMatch(await readFile(join(dir, "sessions", session + ".json"), "utf8"), /用两句话|另一个会话/);
});

test("credential redaction preserves technical prose in requests, stored replies, and replayed history", async t => {
  const {dir, configure, put} = await isolated(t);
  await configure(settings("deepseek"));
  await put("deepseek-key", "selected-credential");
  const session = randomUUID();
  const unchanged = [
    "HTTP Basic auth 怎么配？", "Basic 认证", "本轮消耗 token: 1500", "max_token=2048", "字段 password: 不能为空",
    "max_token=abcdefghijklmnop", "my-secret=abcdefghijklmnop", "tokenize=abcdefghijklmnop",
    'password: "这是一段写给调用者的中文说明"', "secret='several ordinary words'",
    "token=12345678901", "Bearer 12345678901", "Basic YWJjZGVmZ2hp",
    "Basic abcdefghijklm-opq", "password: Basic authentication", 'api_key=""，请先填写',
  ];
  const masked = [
    ["当前密钥 selected-credential。", "当前密钥 [已隐藏]。"],
    ["Bearer 123456789012", "Bearer [已隐藏]"],
    ["Basic dXNlcjpwYXNzd29yZA==.", "Basic [已隐藏]."],
    ['Bearer "abc.def.1234"，保留这句', 'Bearer "[已隐藏]"，保留这句'],
    ["Authorization: Bearer short，后续说明", "Authorization: Bearer [已隐藏]，后续说明"],
    ["Authorization: Basic 'short'；其余保留", "Authorization: Basic '[已隐藏]'；其余保留"],
    ['{"authorization":"Bearer short","name":"ok"}', '{"authorization":"Bearer [已隐藏]","name":"ok"}'],
    ['{"api_key":"short\\"key","name":"ok"}', '{"api_key":"[已隐藏]","name":"ok"}'],
    ["x-api-key=test&keep=1", "x-api-key=[已隐藏]&keep=1"],
    ["accessToken=x refresh_token='two words'", "accessToken=[已隐藏] refresh_token='[已隐藏]'"],
    ["(api_key=abc(def)ghi)，后面保留", "(api_key=[已隐藏])，后面保留"],
    ["password=Abc(def)123456789", "password=[已隐藏]"],
    ["x_api_key=[ab]{cd}<ef>(gh)", "x_api_key=[已隐藏]"],
    ['[{"apiKey":123}]', '[{"apiKey":[已隐藏]}]'],
    ["--api-key=42；继续", "--api-key=[已隐藏]；继续"],
    ["token=123456789012", "token=[已隐藏]"],
    ['password="abcdefgh1234"，secret=tok.ab-c_12345', 'password="[已隐藏]"，secret=[已隐藏]'],
    ["sk-demoKey012345 ghp_abcdefghijkl gho_abcdefghijkl ghu_abcdefghijkl ghs_abcdefghijkl ghr_abcdefghijkl github_pat_abcdefghijkl eyJabc.def.ghi",
      Array(8).fill("[已隐藏]").join(" ")],
  ];
  const question = [...unchanged, ...masked.map(([raw]) => raw)].join("\n");
  const safeText = [...unchanged, ...masked.map(([,safe]) => safe)].join("\n");
  const sent = [];
  t.mock.method(globalThis, "fetch", async (_url, req) => {
    sent.push(JSON.parse(req.body).messages);
    return Response.json({choices:[{message:{content:question}}]});
  });
  assert.equal(await communicate({question, thread_id:session}), question);
  const expectedUser = formatUserTurn({question:safeText});
  assert.equal(sent[0].at(-1).content, expectedUser);
  const [saved] = JSON.parse(await readFile(join(dir, "sessions", session + ".json"), "utf8"));
  assert.equal(saved.user, expectedUser);
  assert.equal(saved.assistant, safeText);
  await communicate({question:"接着说", thread_id:session});
  assert.deepEqual(sent[1].slice(-3, -1), [
    {role:"user", content:expectedUser}, {role:"assistant", content:safeText},
  ]);
});

test("HTTP errors expose a bounded single-line reason without credentials or failed history", async t => {
  const {dir, configure, put} = await isolated(t);
  await configure(settings("go"));
  await put("go-key", "this-is-the-selected-secret");
  const session = randomUUID();
  const responses = [
    Response.json({error:{message:'invalid region\nBearer hidden-test-value, API_KEY="other secret", this-is-the-selected-secret '+"a".repeat(240)}}, {status:400}),
    Response.json({message:"try later"}, {status:429}),
    new Response("<html>private internal page</html>", {status:502}),
    new Response('{"message":"' + "x".repeat(17000) + '"}', {status:500}),
  ];
  t.mock.method(globalThis, "fetch", async () => responses.shift());
  const run = () => communicate({question:"查一下", thread_id:session});
  await assert.rejects(run, e => {
    assert.match(e.message, /^go HTTP 400 · invalid region/);
    assert.doesNotMatch(e.message, /hidden-test-value|other secret|this-is-the-selected-secret|\n/);
    return e.message.length <= "go HTTP 400 · ".length + 200;
  });
  await assert.rejects(run, {message:"go HTTP 429 · try later"});
  await assert.rejects(run, {message:"go HTTP 502"});
  await assert.rejects(run, {message:"go HTTP 500"});
  await assert.rejects(readFile(join(dir, "sessions", session + ".json")), {code:"ENOENT"});
});

test("an invalid UUID leaves custom requests stateless and Go still requires its session header", async t => {
  const {dir, put, configure} = await isolated(t);
  await configure(settings("custom", {customBaseUrl:"http://localhost/v1"}));
  const calls = t.mock.method(globalThis, "fetch", async (_url, req) => {
    assert.equal(JSON.parse(req.body).messages.length, 12);
    return Response.json({choices:[{message:{content:"ok"}}]});
  });
  const input = {question:"再试下", thread_id:"invalid"};
  await communicate(input);
  await communicate(input);
  await assert.rejects(readdir(join(dir, "sessions")), {code:"ENOENT"});
  await configure(settings("go"));
  await put("go-key", "test-key");
  await assert.rejects(communicate(input), /真实 UUID/);
  assert.equal(calls.mock.callCount(), 2);
});
