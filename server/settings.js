// API 키 설정 (화면에서 입력 → 서버 .env에 저장). 키 값은 다시 내려보내지 않고 가린 형태만 보여준다.
import fs from "node:fs";
import path from "node:path";
import { ROOT, config, activeProvider } from "./env.js";

const ENV_FILE = path.join(ROOT, ".env");
const KEYS = { groqKey: "GROQ_API_KEY", deepseekKey: "DEEPSEEK_API_KEY", foodsafetyKey: "FOODSAFETY_API_KEY", llmProvider: "LLM_PROVIDER" };
const PROVIDERS = ["", "groq", "deepseek"]; // LLM_PROVIDER 로 허용하는 값(비우면 자동)

import crypto from "node:crypto";
export const CSRF_TOKEN = crypto.randomBytes(24).toString("hex");

// 변경 요청은 같은 출처에서 JSON으로, 커스텀 헤더 토큰과 함께 와야 한다
export function sameOriginWrite(req) {
  const origin = req.headers.origin;
  if (origin && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return false;
  const sfs = req.headers["sec-fetch-site"];
  if (sfs && !/^(same-origin|none)$/.test(sfs)) return false;
  if (!/^application\/json/.test(String(req.headers["content-type"] || ""))) return false;
  const tok = String(req.headers["x-csrf-token"] || "");
  return tok.length === CSRF_TOKEN.length && crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(CSRF_TOKEN));
}

export const mask = (v) => (!v ? "" : v.length <= 10 ? "••••" : v.slice(0, 6) + "…" + v.slice(-4));

export function status() {
  const c = config();
  return { provider: activeProvider(), choice: PROVIDERS.includes((c.llmProvider || "").toLowerCase()) ? (c.llmProvider || "").toLowerCase() : "", groq: { set: !!c.groqKey, masked: mask(c.groqKey) }, deepseek: { set: !!c.deepseekKey, masked: mask(c.deepseekKey) }, foodsafety: { set: !!c.foodsafetyKey, masked: mask(c.foodsafetyKey) } };
}

// 이 컴퓨터(localhost)에서 연 화면에서만 키를 바꿀 수 있다. 터널·외부 주소로 들어온 요청은 거부.
export function isLocal(req) {
  const ra = req.socket.remoteAddress || "";
  const host = String(req.headers.host || "").toLowerCase();
  const loop = ra === "127.0.0.1" || ra === "::1" || ra === "::ffff:127.0.0.1";
  const hostOk = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
  const xf = req.headers["x-forwarded-for"] || req.headers["cf-connecting-ip"];
  return loop && hostOk && !xf;
}

const valid = (v) => typeof v === "string" && v.length <= 300 && /^[\x21-\x7e]+$/.test(v);

export function save(body) {
  const updates = {};
  for (const [field, envName] of Object.entries(KEYS)) {
    if (field === "llmProvider") {
      if (body.llmProvider != null) { const v = String(body.llmProvider).trim().toLowerCase(); if (!PROVIDERS.includes(v)) throw new Error("invalid_provider"); updates[envName] = v; }
      continue;
    }
    if (body.clear && body.clear.includes(field)) updates[envName] = "";
    else if (body[field] != null && body[field] !== "") {
      const v = String(body[field]).trim();
      if (!valid(v)) throw new Error("invalid_key_format");
      updates[envName] = v;
    }
  }
  if (!Object.keys(updates).length) return status();
  // .env 갱신 (다른 줄은 그대로 둔다)
  const lines = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, "utf8").split(/\r?\n/) : fs.readFileSync(path.join(ROOT, ".env.example"), "utf8").split(/\r?\n/);
  for (const [k, v] of Object.entries(updates)) {
    const i = lines.findIndex((l) => new RegExp("^\\s*" + k + "\\s*=").test(l));
    if (i >= 0) lines[i] = k + "=" + v; else lines.push(k + "=" + v);
  }
  const tmp = ENV_FILE + "." + process.pid + ".tmp";
  try {
    fs.writeFileSync(tmp, lines.join("\n"), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, ENV_FILE);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* 없으면 무시 */ }
    throw new Error("env_write_failed");
  }
  // 디스크 교체가 끝난 뒤에만 실행 중 설정에 반영
  for (const [k, v] of Object.entries(updates)) process.env[k] = v;
  try { fs.chmodSync(ENV_FILE, 0o600); } catch { /* Windows: 권한 비트 무시 */ }
  return status();
}

export async function testFoodsafety() {
  const key = config().foodsafetyKey;
  if (!key) return { ok: false, reason: "키가 없어요" };
  try {
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 8000);
    const r = await fetch(`http://openapi.foodsafetykorea.go.kr/api/${encodeURIComponent(key)}/I0030/json/1/1`, { signal: ctrl.signal }); clearTimeout(t);
    const j = await r.json().catch(() => null);
    if (j && j.I0030 && j.I0030.row) return { ok: true };
    const code = j && j.I0030 && j.I0030.RESULT ? j.I0030.RESULT.CODE : j && j.RESULT ? j.RESULT.CODE : "";
    return { ok: false, reason: code ? "응답 코드 " + code + " (키 확인·서비스 이용 신청 필요)" : "알 수 없는 응답" };
  } catch (e) { return { ok: false, reason: "연결 실패" }; }
}
