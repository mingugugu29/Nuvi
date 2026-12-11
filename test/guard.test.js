// 배포 보호 장치 테스트: 접근 코드, HTTPS 출처, 사용량 한도, 키 설정 라우트 차단. 실행: npm run test:guard
// 서버를 별도 프로세스로 띄워서(모의 모드, 키 없음) 실제 HTTP로 확인한다.
import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; console.log("  ✓", name); } catch (e) { fail++; console.log("  ✗", name, "\n     ", e.message); } }

function req(port, method, p, { headers = {}, body } = {}) {
  return new Promise((ok, bad) => {
    const data = body ? JSON.stringify(body) : undefined;
    const r = http.request({ host: "127.0.0.1", port, method, path: p, headers: { ...(data ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {}), ...headers } }, (res) => {
      const parts = []; res.on("data", (c) => parts.push(c));
      res.on("end", () => { const txt = Buffer.concat(parts).toString("utf8"); let json = null; try { json = JSON.parse(txt); } catch { /* html 등 */ } ok({ status: res.statusCode, json, headers: res.headers, text: txt }); });
    });
    r.on("error", bad); if (data) r.write(data); r.end();
  });
}

async function startServer(port, env) {
  const child = spawn(process.execPath, ["server/index.js"], { cwd: root, env: { ...process.env, LLM_PROVIDER: "mock", GROQ_API_KEY: "", FOODSAFETY_API_KEY: "", PORT: String(port), ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = ""; child.stdout.on("data", (d) => (out += d)); child.stderr.on("data", (d) => (out += d));
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try { const h = await req(port, "GET", "/api/health"); if (h.status === 200) return { child, out: () => out }; } catch { /* 아직 기동 중 */ }
  }
  child.kill(); throw new Error("서버가 기동하지 않음: " + out.slice(-300));
}

// ── 1. 접근 코드 + 출처 + 설정 라우트 ─────────────────────────────
let S = await startServer(18801, { ACCESS_CODE: "beta-test-code", TRUST_PROXY: "1", RATE_PER_MIN: "1000", SESSIONS_PER_HOUR: "1000" });
try {
  await t("health는 코드 없이 열린다", async () => { const r = await req(18801, "GET", "/api/health"); assert.equal(r.status, 200); assert.equal(r.json.ok, true); });
  await t("코드 없이 새 대화 → 401 access_required", async () => { const r = await req(18801, "POST", "/api/session", { headers: { "X-Forwarded-For": "10.0.0.1" } }); assert.equal(r.status, 401); assert.equal(r.json.error, "access_required"); });
  await t("틀린 코드 → 401", async () => { const r = await req(18801, "POST", "/api/session", { headers: { "X-Forwarded-For": "10.0.0.2", "X-Access-Code": "wrong" } }); assert.equal(r.status, 401); });
  await t("맞는 코드 → 200 + 동의 카드", async () => { const r = await req(18801, "POST", "/api/session", { headers: { "X-Forwarded-For": "10.0.0.3", "X-Access-Code": "beta-test-code" } }); assert.equal(r.status, 200); assert.ok(r.json.sessionId); });
  await t("HTTPS 프록시 뒤: Origin https://같은 host → 통과", async () => {
    const r = await req(18801, "POST", "/api/session", { headers: { Host: "nuvi.example.test", Origin: "https://nuvi.example.test", "X-Forwarded-For": "10.0.0.4", "X-Access-Code": "beta-test-code" } });
    assert.equal(r.status, 200);
  });
  await t("다른 사이트의 Origin → 403 cross_origin", async () => {
    const r = await req(18801, "POST", "/api/session", { headers: { Host: "nuvi.example.test", Origin: "https://evil.example.test", "X-Forwarded-For": "10.0.0.5", "X-Access-Code": "beta-test-code" } });
    assert.equal(r.status, 403); assert.equal(r.json.error, "cross_origin");
  });
  await t("코드를 8번 틀리면 해당 IP는 잠긴다(429), 다른 IP는 영향 없음", async () => {
    let last; for (let i = 0; i < 9; i++) last = await req(18801, "POST", "/api/session", { headers: { "X-Forwarded-For": "10.0.0.9", "X-Access-Code": "bad" + i } });
    assert.equal(last.status, 429);
    const ok = await req(18801, "POST", "/api/session", { headers: { "X-Forwarded-For": "10.0.0.10", "X-Access-Code": "beta-test-code" } });
    assert.equal(ok.status, 200);
  });
  await t("프록시 주소(X-Forwarded-For)가 붙은 키 설정 요청은 거부 — 외부에서 키를 못 바꾼다", async () => {
    const r = await req(18801, "GET", "/api/settings", { headers: { "X-Forwarded-For": "203.0.113.5" } }); assert.equal(r.status, 403);
    const r2 = await req(18801, "POST", "/api/settings", { headers: { "X-Forwarded-For": "203.0.113.5" }, body: { groqKey: "x" } }); assert.equal(r2.status, 403);
  });
  await t("브랜드 이미지(히어로·아바타)가 올바른 형식으로 제공된다", async () => {
    const a = await req(18801, "GET", "/assets/nuvi-hero.webp"); assert.equal(a.status, 200); assert.equal(a.headers["content-type"], "image/webp");
    const b = await req(18801, "GET", "/assets/nuvi-avatar.png"); assert.equal(b.status, 200); assert.equal(b.headers["content-type"], "image/png");
  });
  await t("정적 화면과 보안 헤더", async () => { const r = await req(18801, "GET", "/"); assert.equal(r.status, 200); assert.equal(r.headers["x-content-type-options"], "nosniff"); });
  await t("로그에 접근 코드가 남지 않는다", () => { assert.ok(!S.out().includes("beta-test-code")); });
} finally { S.child.kill(); }

// ── 2. 사용량 한도 ────────────────────────────────────────────────
S = await startServer(18802, { RATE_PER_MIN: "6", SESSIONS_PER_HOUR: "1000", DAILY_CAP: "3", PHOTO_PER_DAY: "1", SESSION_MAX: "3" });
try {
  await t("분당 한도 초과 → 429 rate_limited", async () => {
    let last; for (let i = 0; i < 8; i++) last = await req(18802, "POST", "/api/session"); assert.equal(last.status, 429); assert.equal(last.json.error, "rate_limited");
  });
}  finally { S.child.kill(); }
S = await startServer(18803, { RATE_PER_MIN: "1000", SESSIONS_PER_HOUR: "1000", DAILY_CAP: "3", PHOTO_PER_DAY: "1", SESSION_MAX: "3" });
try {
  const sid = async () => (await req(18803, "POST", "/api/session")).json.sessionId;
  await t("하루 총량(DAILY_CAP) 초과 → 429 daily_cap", async () => {
    const id = await sid(); const res = [];
    for (let i = 0; i < 4; i++) res.push((await req(18803, "POST", "/api/chat", { body: { sessionId: id, text: "안녕", dataModels: {} } })).status);
    assert.deepEqual(res.slice(0, 3).map((s) => s !== 429), [true, true, true]); assert.equal(res[3], 429);
  });
} finally { S.child.kill(); }
S = await startServer(18804, { RATE_PER_MIN: "1000", SESSIONS_PER_HOUR: "1000", DAILY_CAP: "1000", SESSION_MAX: "3" });
try {
  await t("대화 보관 수 상한(3): 오래된 대화는 정리되고 최근 대화는 유지된다", async () => {
    const ids = []; for (let i = 0; i < 5; i++) ids.push((await req(18804, "POST", "/api/session")).json.sessionId);
    const oldest = await req(18804, "POST", "/api/chat", { body: { sessionId: ids[0], text: "안녕", dataModels: {} } });
    assert.equal(oldest.status, 404); assert.equal(oldest.json.error, "session_not_found");
    const newest = await req(18804, "POST", "/api/chat", { body: { sessionId: ids[4], text: "안녕", dataModels: {} } });
    assert.equal(newest.status, 200);
  });
} finally { S.child.kill(); }

// 다른 사이트 안에 띄우기: 기본은 금지, FRAME_ANCESTORS에 적은 사이트만 허용
S = await startServer(18805, { FRAME_ANCESTORS: "https://mingugugu29.github.io http://127.0.0.1:5180 javascript:alert(1)" });
try {
  await t("FRAME_ANCESTORS: 적은 사이트만 frame-ancestors로 허용, 이상한 값은 버린다", async () => {
    const r = await req(18805, "GET", "/");
    assert.equal(r.headers["x-frame-options"], undefined);
    assert.equal(r.headers["content-security-policy"], "frame-ancestors 'self' https://mingugugu29.github.io http://127.0.0.1:5180");
  });
} finally { S.child.kill(); }
S = await startServer(18806, {});
try {
  await t("FRAME_ANCESTORS 없으면 다른 사이트 안에 띄우기 금지(DENY)", async () => {
    const r = await req(18806, "GET", "/api/health");
    assert.equal(r.headers["x-frame-options"], "DENY");
    assert.equal(r.headers["content-security-policy"], undefined);
  });
} finally { S.child.kill(); }

console.log(`\n결과: ${pass} 통과, ${fail} 실패`);
process.exit(fail ? 1 : 0);
