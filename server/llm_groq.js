// Groq 호출(OpenAI 호환 chat completions): (1) 대화 → 구조화 추출 (2) 답변 문장 생성 (3) 라벨 사진 인식
// 안전 판단은 rules.js가 하고 LLM은 이해와 말투만 맡는다. 어떤 LLM 오류도 agent.js가 받아서 규칙·고정 문구로 대체한다.
// 개인정보: 동의한 경우에만 호출되고, 보내기 전에 식별정보를 가린다. 앱은 원문·사진을 저장하지 않는다.
// 키는 환경변수/.env 에서만 읽고 로그·오류 메시지에 넣지 않는다.
// 근거(2026-12-02 Groq 문서 확인): 엔드포인트 https://api.groq.com/openai/v1/chat/completions, Bearer 인증,
//   openai/gpt-oss-120b 등은 json_schema strict 지원, 이미지 입력 모델(qwen/qwen3.8-27b, 프리뷰)은 json_object 모드와 함께 사용.
//   이미지+json_schema 동시 사용은 문서에 없어서 json_object로 받고 코드에서 검증한다.
import { config } from "./env.js";
import { scrubPII } from "./pii.js";
import { SYMPTOMS } from "./rules.js";

const BASE = "https://api.groq.com/openai/v1";
export const llmAvailable = () => !!config().groqKey;
export function resetClient() { /* 상태 없음 */ }

async function http(method, path, body, timeoutMs = 45000) {
  const key = config().groqKey;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(BASE + path, { method, headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined, signal: ctrl.signal });
  } catch { throw new Error("groq_network"); } finally { clearTimeout(timer); }
  if (res.status === 401 || res.status === 403) throw new Error("groq_auth");
  if (res.status === 429) {
    const e = new Error("groq_rate_limited"); e.retryAfter = Number(res.headers.get("retry-after")) || 0;
    e.limits = { tokensLimit: res.headers.get("x-ratelimit-limit-tokens"), tokensLeft: res.headers.get("x-ratelimit-remaining-tokens"), requestsLimit: res.headers.get("x-ratelimit-limit-requests"), requestsLeft: res.headers.get("x-ratelimit-remaining-requests") };
    throw e;
  }
  if (!res.ok) { const j = await res.json().catch(() => null); const e = new Error("groq_" + res.status); e.detail = String((j && j.error && j.error.message) || "").slice(0, 200); throw e; }
  return res.json();
}

// 일부 모델이 모르는 선택 파라미터(reasoning_effort)나 형식 때문에 400이 나면 한 단계씩 줄여서 다시 시도한다.
async function chat(params, { fallbacks = [] } = {}) {
  const attempts = [params, ...fallbacks.map((f) => f(params))];
  let last;
  for (const p of attempts) {
    try {
      let j;
      try { j = await http("POST", "/chat/completions", p); }
      catch (e) {
        // 분당 한도에 걸리면 안내된 시간(최대 20초)만 기다렸다가 한 번만 다시 시도한다
        if (e.message === "groq_rate_limited" && e.retryAfter > 0 && e.retryAfter <= 20) { await new Promise((r) => setTimeout(r, e.retryAfter * 1000 + 300)); j = await http("POST", "/chat/completions", p); }
        else throw e;
      }
      const ch = j.choices && j.choices[0];
      const out = ch && ch.message && ch.message.content;
      if (!out) throw new Error("groq_empty");
      return String(out);
    } catch (e) {
      last = e;
      if (!/^groq_400$/.test(e.message)) throw e; // 400만 형식 문제로 보고 재시도
    }
  }
  throw last;
}
const dropReasoning = (p) => { const { reasoning_effort, ...rest } = p; return rest; };
const toJsonObject = (schemaHint) => (p) => {
  const rest = dropReasoning(p);
  return { ...rest, response_format: { type: "json_object" }, messages: rest.messages.map((m, i) => (i === 0 && m.role === "system" ? { ...m, content: m.content + "\n반드시 다음 JSON 형식만 출력: " + schemaHint } : m)) };
};

// 키 연결 확인: 모델 목록 조회(토큰을 쓰지 않음)
export async function testKey() {
  try {
    const j = await http("GET", "/models", null, 10000);
    const ids = (j.data || []).map((m) => m.id);
    const c = config();
    const missing = [c.groqModel, c.groqVisionModel].filter((m) => !ids.includes(m));
    if (missing.length) return { ok: true, model: c.groqModel, reason: "연결됨 · 이 계정에서 보이지 않는 모델: " + missing.join(", ") };
    return { ok: true, model: c.groqModel + " / " + c.groqVisionModel };
  } catch (e) {
    if (e.message === "groq_auth") return { ok: false, reason: "키가 올바르지 않아요" };
    if (e.message === "groq_rate_limited") return { ok: false, reason: "사용 한도에 걸렸어요(잠시 후 다시)" };
    if (e.message === "groq_network") return { ok: false, reason: "연결 실패" };
    return { ok: false, reason: "API 오류 " + e.message.replace("groq_", "") };
  }
}

const EXTRACT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["symptoms", "age", "ageDecade", "sex", "lifeStage", "meds", "drugNames", "current", "intent", "pairItems", "redFlags"],
  properties: {
    symptoms: { type: "array", items: { type: "string", enum: SYMPTOMS.map((s) => s.id) } },
    age: { type: "integer", description: "만 나이. 말하지 않았으면 0" },
    ageDecade: { type: "integer", description: "'30대'처럼 연대만 말하면 30, 아니면 0" },
    sex: { type: "string", enum: ["F", "M", ""] },
    lifeStage: { type: "string", enum: ["pregnant", "lactating", "planning", "none", "unknown", ""] },
    meds: { type: "array", items: { type: "string", enum: ["none", "anticoagulant", "thyroid", "bp", "diabetes", "antibiotic", "statin", "ssri", "unknown", "other"] } },
    drugNames: { type: "array", items: { type: "string" }, description: "사용자가 말한 약 이름 그대로 (없으면 빈 배열)" },
    current: { type: "string", enum: ["none", "some", "photo", "manual", "manualDone", ""], description: "지금 먹는 영양제에 대한 답" },
    intent: { type: "string", enum: ["share", "pair", "timing", "dose", "side", "why", "thanks", "yes", "no", "other"] },
    pairItems: { type: "array", items: { type: "string" }, description: "같이 먹어도 되는지 물은 대상. 영양소 id(vitamin_d, vitamin_b12, magnesium, omega_3, calcium, iron, zinc, vitamin_c, folate, vitamin_k, glucosamine, probiotic) 또는 약물(dg_warfarin, dg_levothyroxine, dg_quinolone_tetracycline, drug_unknown)" },
    redFlags: { type: "array", items: { type: "string", enum: ["chest_pain", "dyspnea", "syncope", "stroke_sign", "gi_bleed", "jaundice", "preg_bleeding", "preg_abdominal_pain", "self_harm"] } },
  },
};
const EXTRACT_HINT = '{"symptoms":[],"age":0,"ageDecade":0,"sex":"","lifeStage":"","meds":[],"drugNames":[],"current":"","intent":"other","pairItems":[],"redFlags":[]} (필드 값은 스키마 허용 값만)';

export async function extract(text, stageHint) {
  const sys = "너는 영양제 상담 앱의 입력 해석기다. 사용자의 한국어 메시지에서 정보를 뽑아 스키마에 맞춰 JSON만 낸다. 말하지 않은 정보는 비우거나 0으로 둔다. 추측하지 말 것. 증상 id 목록: " + SYMPTOMS.map((s) => s.id + "=" + s.name).join(", ") + ". 현재 대화 단계: " + stageHint;
  const out = await chat({
    model: config().groqModel,
    temperature: 0,
    max_completion_tokens: 1000,
    reasoning_effort: "low",
    response_format: { type: "json_schema", json_schema: { name: "extract", strict: true, schema: EXTRACT_SCHEMA } },
    messages: [{ role: "system", content: sys }, { role: "user", content: scrubPII(text) }],
  }, { fallbacks: [dropReasoning, toJsonObject(EXTRACT_HINT)] });
  const j = JSON.parse(out);
  if (!j || typeof j !== "object") throw new Error("groq_bad_json");
  return j;
}

export async function compose({ stage, profileText, facts, chunks, userText, instruction }) {
  const sys = [
    "너는 'Nuvi' 영양제 상담 챗봇이다. 따뜻하고 짧게(최대 3문장) 한국어 존댓말로 답한다.",
    "규칙: (1) 아래 [확정 사실]과 [근거]에 있는 내용만 말한다. (2) 용량·차단·경고는 [확정 사실]을 그대로 따르고 바꾸거나 더하지 않는다. (3) 진단하거나 치료를 약속하지 않는다. (4) 카드(화면)는 앱이 따로 보여주므로 카드 내용을 길게 반복하지 않는다. (5) 질문에 관련된 근거가 일부만 있으면 확인되는 부분을 답하고 부족한 맥락을 한 가지만 묻는다. 관련 근거가 전혀 없으면 지어내지 말고 질문 대상을 구체적으로 물어본다. 안전 판단이 필요한 경우 의사·약사 상담을 안내한다.",
  ].join("\n");
  const ctx = `[대화 단계] ${stage}\n[사용자 기준] ${profileText || "미확인"}\n[이번에 할 일] ${instruction}\n[확정 사실]\n${facts || "없음"}\n[근거]\n${(chunks || []).map((c, i) => `(${i + 1}) ${c.title}: ${c.text.replace(/\s+/g, " ").slice(0, 400)}`).join("\n") || "없음"}`;
  const out = await chat({
    model: config().groqModel,
    temperature: 0.3,
    max_completion_tokens: 600,
    reasoning_effort: "low",
    messages: [{ role: "system", content: sys }, { role: "user", content: ctx + "\n\n[사용자 메시지]\n" + scrubPII(userText || "") }],
  }, { fallbacks: [dropReasoning] });
  return out.trim();
}

const LABEL_HINT = '{"readable":true,"productName":"","brand":"","servingText":"","ingredients":[{"name":"","amount":0,"unit":""}],"notes":""}';
function normalizeLabel(j) {
  if (!j || typeof j !== "object") throw new Error("groq_bad_json");
  const ing = Array.isArray(j.ingredients) ? j.ingredients : [];
  return {
    readable: !!j.readable,
    productName: String(j.productName || ""),
    brand: String(j.brand || ""),
    servingText: String(j.servingText || ""),
    ingredients: ing.filter((x) => x && x.name).slice(0, 40).map((x) => ({ name: String(x.name), amount: Number.isFinite(Number(x.amount)) ? Number(x.amount) : 0, unit: String(x.unit || "") })),
    notes: String(j.notes || ""),
  };
}

export async function readLabel(base64, mediaType) {
  const sys = "너는 영양제 라벨 판독기다. 사진에 실제로 보이는 글자만 옮긴다. 안 보이거나 확실하지 않은 숫자는 0으로 두고 notes에 적는다. 추측 금지. 사람 이름·얼굴·주소·전화번호·처방 정보 같은 개인정보는 읽거나 옮기지 않는다(출력 필드는 제품 정보만). readable은 성분표를 읽을 수 있었으면 true. 반드시 JSON만 출력: " + LABEL_HINT;
  const out = await chat({
    model: config().groqVisionModel,
    temperature: 0,
    max_completion_tokens: 1500,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: sys },
      { role: "user", content: [
        { type: "text", text: "이 영양제 라벨의 제품명, 1회 섭취량, 성분별 함량(1일 섭취량 기준)을 JSON으로 옮겨 주세요." },
        { type: "image_url", image_url: { url: `data:${mediaType};base64,${base64}` } },
      ] },
    ],
  });
  return normalizeLabel(JSON.parse(out));
}
