import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

let server;
let baseUrl;
let tempRoot;

async function getFreePort() {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

async function requestJson(url, options) {
  const response = await fetch(`${baseUrl}${url}`, options);
  let body = null;
  try {
    body = await response.json();
  } catch {
    // 非 JSON 响应保持 null
  }
  return { response, body };
}

before(async () => {
  tempRoot = await mkdtemp(path.join(os.tmpdir(), "ai-gap-http-test-"));
  process.env.LOCALAPPDATA = tempRoot;
  process.env.LLM_MODE = "mock";
  process.env.PORT = String(await getFreePort());

  const imported = await import("../src/server.js");
  server = imported.server;
  if (!server.listening) {
    await new Promise((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
  }
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) {
    await new Promise(resolve => server.close(resolve));
  }
  if (tempRoot) {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("config endpoint reports mock mode", async () => {
  const { response, body } = await requestJson("/api/config");
  assert.equal(response.status, 200);
  assert.equal(body.llmMode, "mock");
  assert.equal(body.realAnalysisEnabled, false);
});

test("task creation and mock analysis flow", async () => {
  const task = await requestJson("/api/tasks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ consentAccepted: true })
  });
  assert.equal(task.response.status, 201);
  assert.equal(typeof task.body.task.taskId, "string");

  const analysis = await requestJson("/api/demo/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scenario: "normal" })
  });
  assert.equal(analysis.response.status, 200);
  assert.equal(analysis.body.mode, "mock");
  assert.equal(analysis.body.gaps.length, 4);
  assert.equal(analysis.body.clues.length, 1);
});

test("mock topic generation and task analysis rejection", async () => {
  const task = await requestJson("/api/tasks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ consentAccepted: true })
  });
  const taskId = task.body.task.taskId;

  const topics = await requestJson("/api/demo/topics", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      gapIds: ["G-01", "G-02"],
      constraints: {
        interest: "BIM",
        dataCase: "项目资料与访谈",
        time: "3–6 个月"
      }
    })
  });
  assert.equal(topics.response.status, 200);
  assert.equal(topics.body.mode, "mock");
  assert.ok(topics.body.topics.length >= 2 && topics.body.topics.length <= 3);
  for (const topic of topics.body.topics) {
    assert.ok(["G-01", "G-02"].includes(topic.gapId));
    assert.equal(topic.feasibility.interest, "BIM");
    assert.equal(topic.feasibility.data, "项目资料与访谈");
    assert.equal(topic.feasibility.time, "3–6 个月");
  }

  const taskAnalysis = await requestJson(`/api/tasks/${taskId}/analyze`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({})
  });
  assert.equal(taskAnalysis.response.status, 409);
});

test("DOCX export returns a valid Office package", async () => {
  const text = "# 合成测试报告\n\n- 模拟内容\n";
  const response = await fetch(`${baseUrl}/api/export-word`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text })
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /wordprocessingml\.document/);
  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.ok(bytes.length > 100);
  assert.equal(String.fromCharCode(bytes[0], bytes[1]), "PK");
});

test("static page exposes Markdown and DOCX export controls", async () => {
  const response = await fetch(`${baseUrl}/`);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /id="downloadMd"/);
  assert.match(html, /id="downloadWord"/);
  assert.match(html, /text\/markdown/);
});
