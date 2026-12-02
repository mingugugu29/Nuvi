// HTTP 서버 (의존성 없이 node:http). 전송 방식: A2UI 요청-응답 패턴 (HTTP POST, spec "Transport Interaction Patterns 1").
// POST /api/session            → 새 대화 (동의 카드)
// POST /api/chat   {sessionId, text, dataModels}
// POST /api/action {sessionId, action: A2UI v1.0 action, dataModels}
// POST /api/photo  {sessionId, imageBase64, mediaType}
// DELETE /api/session {sessionId} → 대화 지우기
// 로그 원칙(FR-34): 채팅 원문·사진·약 이름은 콘솔에 남기지 않는다.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { loadEnv, config, ROOT } from "./env.js";
loadEnv();
if (process.env.RENDER === "true" && !process.env.ACCESS_CODE?.trim()) throw new Error("ACCESS_CODE is required on Render");
const { buildKB } = await import("./kb.js");
const A = await import("./agent.js");
const { llmAvailable, resetClient, testKey, provider, modelName } = await import("./llm.js");
const SET = await import("./settings.js");
const G = await import("./guard.js");

const n = buildKB();
const cfg = config();
// 오래된 대화는 주기적으로 지운다 (메모리·개인정보 보관 최소화)
setInterval(() => A.sweepSessions({ ttlMs: G.limits().sessionTtlMs, max: G.limits().sessionMax }), 5 * 60 * 1000).unref();
const PUB = path.join(ROOT, "public");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".ico": "image/x-icon" };

function send(res, code, obj) { res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...G.SEC_HEADERS }); res.end(JSON.stringify(obj)); }
async function body(req, limit = 12 * 1024 * 1024) {
  return new Promise((ok, fail) => {
    let size = 0; const parts = [];
    req.on("data", (c) => { size += c.length; if (size > limit) { fail(new Error("too_large")); req.destroy(); } else parts.push(c); });
    req.on("end", () => { try { ok(JSON.parse(Buffer.concat(parts).toString("utf8") || "{}")); } catch { fail(new Error("bad_json")); } });
  });
}
const audit = (route, sid, events) => console.log(new Date().toISOString(), route, sid.slice(0, 8), "events:", events.map((e) => e.type === "a2ui" ? Object.keys(e.message).find((k) => k !== "version") : e.type).join(","));

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    if (req.method === "GET" && url.pathname === "/api/health") return send(res, 200, { ok: true, mode: llmAvailable() ? "llm" : "mock", provider: provider(), photo: config().photoEnabled, chunks: n, foodsafety: !!config().foodsafetyKey });
    // API 키 설정 — 키 값은 응답·로그에 남기지 않는다
    if (url.pathname.startsWith("/api/settings")) {
      if (!SET.isLocal(req)) return send(res, 403, { error: "local_only", message: "API 키는 이 컴퓨터에서 http://localhost:" + cfg.port + " 로 연 화면에서만 바꿀 수 있어요." });
      if (req.method === "GET" && url.pathname === "/api/settings") return send(res, 200, { ...SET.status(), canEdit: true, csrf: SET.CSRF_TOKEN });
      if (req.method === "POST" && !SET.sameOriginWrite(req)) return send(res, 403, { error: "csrf" });
      if (req.method === "POST" && url.pathname === "/api/settings") {
        const b = await body(req, 10 * 1024);
        try { const st = SET.save(b); resetClient(); console.log(new Date().toISOString(), "settings updated", "groq:", st.groq.set, "anthropic:", st.anthropic.set, "foodsafety:", st.foodsafety.set); return send(res, 200, { ...st, canEdit: true }); }
        catch (e) { return send(res, 400, { error: e.message }); }
      }
      if (req.method === "POST" && url.pathname === "/api/settings/test") {
        const [a, f] = await Promise.all([llmAvailable() ? testKey() : Promise.resolve({ ok: false, reason: "AI 키가 없어요" }), SET.testFoodsafety()]);
        return send(res, 200, { llm: { ...a, provider: provider() }, foodsafety: f });
      }
      return send(res, 404, { error: "not_found" });
    }
    if (url.pathname.startsWith("/api/")) {
      // 보호 장치: 출처 → 접근 코드 → 사용량 한도 (순서 고정)
      if (!G.originOk(req)) return send(res, 403, { error: "cross_origin" });
      const ip = G.clientIp(req);
      const acc = G.checkAccess(req, ip);
      if (!acc.ok) return send(res, acc.status, { error: acc.error });
      const kind = url.pathname === "/api/session" ? "session" : url.pathname === "/api/photo" ? "photo" : (url.pathname === "/api/chat" || url.pathname === "/api/action") ? "chat" : "other";
      const rl = G.rate(ip, kind);
      if (!rl.ok) return send(res, rl.status, { error: rl.error });
    }
    if (req.method === "POST" && url.pathname === "/api/session") {
      A.sweepSessions({ ttlMs: G.limits().sessionTtlMs, max: G.limits().sessionMax - 1 });
      const r = A.newSession(); audit("session", r.sessionId, r.events); return send(res, 200, r);
    }
    if (url.pathname.startsWith("/api/")) {
      const b = await body(req);
      const s = A.getSession(b.sessionId);
      if (!s) return send(res, 404, { error: "session_not_found" });
      let events = [];
      if (req.method === "DELETE" && url.pathname === "/api/session") { A.deleteSession(s.id); return send(res, 200, { ok: true }); }
      if (req.method === "POST" && url.pathname === "/api/chat") events = await A.handleChat(s, b.text, b.dataModels || {});
      else if (req.method === "POST" && url.pathname === "/api/action") {
        const a = b.action && b.action.action;
        if (!a || b.action.version !== "1.0") return send(res, 400, { error: "invalid_action" });
        events = await A.handleAction(s, a, b.dataModels || {});
      } else if (req.method === "POST" && url.pathname === "/api/photo") {
        if (!/^image\/(png|jpeg|webp|gif)$/.test(b.mediaType || "")) return send(res, 400, { error: "unsupported_image" });
        const b64 = String(b.imageBase64 || "");
        if (!/^[A-Za-z0-9+/]+=*$/.test(b64) || b64.length < 100 || b64.length > 11 * 1024 * 1024) return send(res, 400, { error: "invalid_image" });
        const head = Buffer.from(b64.slice(0, 32), "base64");
        const magic = { "image/jpeg": (h) => h[0] === 0xff && h[1] === 0xd8, "image/png": (h) => h.slice(0, 4).toString("hex") === "89504e47", "image/gif": (h) => h.slice(0, 4).toString() === "GIF8", "image/webp": (h) => h.slice(0, 4).toString() === "RIFF" && h.slice(8, 12).toString() === "WEBP" };
        if (!magic[b.mediaType](head)) return send(res, 400, { error: "invalid_image" });
        events = await A.handlePhoto(s, String(b.imageBase64 || ""), b.mediaType);
      } else return send(res, 404, { error: "not_found" });
      audit(url.pathname, s.id, events);
      return send(res, 200, { events, mode: llmAvailable() ? "llm" : "mock" });
    }
    // 정적 파일
    const p = path.normalize(path.join(PUB, url.pathname === "/" ? "index.html" : url.pathname));
    if (!p.startsWith(PUB) || !fs.existsSync(p)) { res.writeHead(404); return res.end("not found"); }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(p)] || "application/octet-stream", ...(url.pathname.startsWith("/assets/") ? { "Cache-Control": "public, max-age=86400" } : {}), ...G.SEC_HEADERS });
    fs.createReadStream(p).pipe(res);
  } catch (e) {
    console.error("error", e.message);
    send(res, e.message === "too_large" ? 413 : 500, { error: e.message === "too_large" ? "too_large" : "server_error" });
  }
});

server.listen(cfg.port, () => {
  console.log(`Nuvi(영양제 추천) MVP: http://localhost:${cfg.port}`);
  console.log(`모드: ${llmAvailable() ? "LLM " + provider() + " (" + modelName() + ")" : "모의 (GROQ_API_KEY·ANTHROPIC_API_KEY 없음)"} · 지식 청크 ${n}개 · 국내 제품 DB 키 ${cfg.foodsafetyKey ? "있음" : "없음"}`);
});
