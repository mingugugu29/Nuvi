// 배포용 보호 장치: 접근 코드, 요청 출처 확인, 사용량·비용 한도.
// 공개 주소에 오너의 API 키가 붙어 있으므로, 이 세 가지 없이는 배포하지 않는다.
//   ACCESS_CODE        접근 코드 (비우면 접근 코드 검사 안 함 — 로컬 개발용. 배포에서는 반드시 설정)
//   TRUST_PROXY=1      프록시(Render 등) 뒤에서 X-Forwarded-For의 첫 주소를 클라이언트 주소로 사용
//   ALLOWED_ORIGINS    추가로 허용할 출처(쉼표 구분, 예: https://nuvi.example.com)
//   RATE_PER_MIN       IP당 분당 API 요청 수 (기본 40)
//   SESSIONS_PER_HOUR  IP당 시간당 새 대화 수 (기본 20)
//   PHOTO_PER_DAY      IP당 하루 사진 수 (기본 10)
//   DAILY_CAP          서버 전체 하루 대화·동작·사진 요청 상한 (기본 500, LLM 비용 상한 용도)
//   SESSION_MAX        동시 보관 대화 수 (기본 300), SESSION_TTL_MIN 대화 보관 분 (기본 120)
import crypto from "node:crypto";

const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
const cfg = () => ({
  accessCode: process.env.ACCESS_CODE || "",
  trustProxy: process.env.TRUST_PROXY === "1",
  allowedOrigins: String(process.env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean),
  ratePerMin: num(process.env.RATE_PER_MIN, 40),
  sessionsPerHour: num(process.env.SESSIONS_PER_HOUR, 20),
  photoPerDay: num(process.env.PHOTO_PER_DAY, 10),
  dailyCap: num(process.env.DAILY_CAP, 500),
  sessionMax: num(process.env.SESSION_MAX, 300),
  sessionTtlMs: num(process.env.SESSION_TTL_MIN, 120) * 60 * 1000,
});
export const limits = cfg;

const hits = new Map();   // key → [timestamps]
const fails = new Map();  // ip → [timestamps] (접근 코드 실패)
let day = { key: "", count: 0 };

function within(map, key, windowMs, now) {
  const arr = (map.get(key) || []).filter((t) => now - t < windowMs);
  map.set(key, arr);
  return arr;
}
// 오래된 키 정리 (메모리 증가 방지)
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > 25 * 3600 * 1000) hits.delete(k);
  for (const [k, v] of fails) if (!v.length || now - v[v.length - 1] > 3600 * 1000) fails.delete(k);
}, 10 * 60 * 1000).unref();

export function clientIp(req) {
  if (cfg().trustProxy) {
    const xf = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    if (xf) return xf;
  }
  return req.socket.remoteAddress || "unknown";
}

// 브라우저가 보낸 Origin의 host가 요청 Host와 같아야 한다(http/https 무관, 프록시 뒤 HTTPS 허용).
export function originOk(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (cfg().allowedOrigins.includes(origin)) return true;
  try { return new URL(origin).host === String(req.headers.host || ""); } catch { return false; }
}

const sha = (s) => crypto.createHash("sha256").update(String(s)).digest();

export function checkAccess(req, ip, now = Date.now()) {
  const code = cfg().accessCode;
  if (!code) return { ok: true };
  const f = within(fails, ip, 15 * 60 * 1000, now);
  if (f.length >= 8) return { ok: false, status: 429, error: "too_many_attempts" };
  const given = String(req.headers["x-access-code"] || "");
  if (given && crypto.timingSafeEqual(sha(given), sha(code))) return { ok: true };
  if (given) { f.push(now); fails.set(ip, f); }
  return { ok: false, status: 401, error: "access_required" };
}

// kind: "session" | "chat" | "photo" | 그 외 API
export function rate(ip, kind, now = Date.now()) {
  const c = cfg();
  const per = within(hits, "min:" + ip, 60 * 1000, now);
  if (per.length >= c.ratePerMin) return { ok: false, status: 429, error: "rate_limited" };
  if (kind === "session") {
    const s = within(hits, "ses:" + ip, 3600 * 1000, now);
    if (s.length >= c.sessionsPerHour) return { ok: false, status: 429, error: "rate_limited" };
    s.push(now);
  }
  let photoArr = null;
  if (kind === "photo") {
    photoArr = within(hits, "pho:" + ip, 24 * 3600 * 1000, now);
    if (photoArr.length >= c.photoPerDay) return { ok: false, status: 429, error: "photo_limit" };
  }
  if (kind === "chat" || kind === "photo") {
    const k = new Date(now).toISOString().slice(0, 10);
    if (day.key !== k) day = { key: k, count: 0 };
    if (day.count >= c.dailyCap) return { ok: false, status: 429, error: "daily_cap" };
    day.count += 1;
  }
  if (photoArr) photoArr.push(now);
  per.push(now);
  return { ok: true };
}

// 보안 헤더 (CSP는 인라인 스타일 사용 여부 확인 전이라 이번 범위에서 제외)
// 기본은 다른 사이트 안에 띄우기 금지(X-Frame-Options: DENY).
// FRAME_ANCESTORS 에 출처를 적으면(공백·쉼표 구분, 예: https://mingugugu29.github.io) 그 사이트 안에서만 띄울 수 있다.
//   포트폴리오 시연용(모의 모드) 배포에서만 쓴다. 실제 AI 키가 붙은 배포에는 넣지 않는다.
export function secHeaders() {
  const base = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
  const list = String(process.env.FRAME_ANCESTORS || "").split(/[\s,]+/).filter((s) => /^https?:\/\/[^\s;'"]+$/.test(s));
  if (!list.length) return { ...base, "X-Frame-Options": "DENY" };
  return { ...base, "Content-Security-Policy": `frame-ancestors 'self' ${list.join(" ")}` };
}
