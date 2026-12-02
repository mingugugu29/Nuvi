// Claude 호출: (1) 대화 → 구조화 정보 추출 (2) 답변 문장 생성 (3) 라벨 사진 인식
// 안전 판단(차단·경고·용량)은 rules.js가 하고, LLM은 이해와 말투만 맡는다.
// 개인정보(PRD FR-34 v1.0): 동의한 경우에만 대화 원문·라벨 사진을 보내고, 보내기 전에 식별정보를 가린다. 앱은 원문·사진을 저장하지 않는다.
import Anthropic from "@anthropic-ai/sdk";
import { config } from "./env.js";
import { SYMPTOMS } from "./rules.js";

let client = null;
export function llmAvailable() { return !!config().anthropicKey; }
function getClient() { if (!client) client = new Anthropic({ apiKey: config().anthropicKey }); return client; }
export function resetClient() { client = null; }

// 키 연결 확인: 모델 정보 조회 (토큰을 쓰지 않음)
export async function testKey() {
  try { const m = await getClient().models.retrieve(config().model); return { ok: true, model: m.id }; }
  catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return { ok: false, reason: "키가 올바르지 않아요" };
    if (e instanceof Anthropic.NotFoundError) return { ok: false, reason: "모델(" + config().model + ")을 찾을 수 없어요" };
    if (e instanceof Anthropic.APIError) return { ok: false, reason: "API 오류 " + e.status };
    return { ok: false, reason: "연결 실패" };
  }
}

// 보내기 전에 식별정보 가리기 (전화번호·이메일·주민번호)
export function scrubPII(text) {
  return String(text || "")
    .replace(/\b\d{6}\s*-?\s*[1-8]\d{6}\b/g, "[주민번호]")
    .replace(/\b01[016789][-\s]?\d{3,4}[-\s]?\d{4}\b/g, "[전화번호]")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[이메일]");
}

async function call(params) {
  const c = getClient();
  const res = await c.beta.messages.create({
    model: config().model,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    ...params,
  });
  if (res.stop_reason === "refusal") throw new Error("refusal");
  const text = res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  return text;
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

export async function extract(text, stageHint) {
  const sys = "너는 영양제 상담 앱의 입력 해석기다. 사용자의 한국어 메시지에서 정보를 뽑아 스키마에 맞춰 JSON만 낸다. 말하지 않은 정보는 비우거나 0으로 둔다. 추측하지 말 것. 증상 id 목록: " + SYMPTOMS.map((s) => s.id + "=" + s.name).join(", ") + ". 현재 대화 단계: " + stageHint;
  const out = await call({
    max_tokens: 2000,
    system: sys,
    output_config: { effort: "low", format: { type: "json_schema", schema: EXTRACT_SCHEMA } },
    messages: [{ role: "user", content: scrubPII(text) }],
  });
  return JSON.parse(out);
}

export async function compose({ stage, profileText, facts, chunks, userText, instruction }) {
  const sys = [
    "너는 '영양제도우미' 상담 챗봇이다. 따뜻하고 짧게(최대 3문장) 한국어 존댓말로 답한다.",
    "규칙: (1) 아래 [확정 사실]과 [근거]에 있는 내용만 말한다. (2) 용량·차단·경고는 [확정 사실]을 그대로 따르고 바꾸거나 더하지 않는다. (3) 진단하거나 치료를 약속하지 않는다. (4) 카드(화면)는 앱이 따로 보여주므로 카드 내용을 길게 반복하지 않는다. (5) 근거에 없는 질문이면 모른다고 하고 약사·의사 상담을 권한다.",
  ].join("\n");
  const ctx = `[대화 단계] ${stage}\n[사용자 기준] ${profileText || "미확인"}\n[이번에 할 일] ${instruction}\n[확정 사실]\n${facts || "없음"}\n[근거]\n${(chunks || []).map((c, i) => `(${i + 1}) ${c.title}: ${c.text.replace(/\s+/g, " ").slice(0, 400)}`).join("\n") || "없음"}`;
  return call({
    max_tokens: 1500,
    system: sys,
    output_config: { effort: "low" },
    messages: [{ role: "user", content: ctx + "\n\n[사용자 메시지]\n" + scrubPII(userText || "") }],
  });
}

const LABEL_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["readable", "productName", "brand", "servingText", "ingredients", "notes"],
  properties: {
    readable: { type: "boolean", description: "영양·기능정보(성분표)를 읽을 수 있었으면 true" },
    productName: { type: "string" },
    brand: { type: "string" },
    servingText: { type: "string", description: "1회 섭취량 표기 그대로 (예: 1일 1회 1정)" },
    ingredients: { type: "array", items: { type: "object", additionalProperties: false, required: ["name", "amount", "unit"], properties: { name: { type: "string" }, amount: { type: "number", description: "숫자를 못 읽으면 0" }, unit: { type: "string" } } } },
    notes: { type: "string", description: "흐리거나 잘린 부분 등 읽기 한계" },
  },
};

export async function readLabel(base64, mediaType) {
  const out = await call({
    max_tokens: 3000,
    system: "너는 영양제 라벨 판독기다. 사진에 실제로 보이는 글자만 옮긴다. 안 보이거나 확실하지 않은 숫자는 0으로 두고 notes에 적는다. 추측 금지. 사람 이름·얼굴·주소·전화번호·처방 정보 같은 개인정보는 읽거나 옮기지 않는다(출력 필드는 제품 정보만).",
    output_config: { effort: "medium", format: { type: "json_schema", schema: LABEL_SCHEMA } },
    messages: [{ role: "user", content: [
      { type: "image", source: { type: "base64", media_type: mediaType, data: base64 } },
      { type: "text", text: "이 영양제 라벨의 제품명, 1회 섭취량, 성분별 함량(1일 섭취량 기준)을 JSON으로 옮겨 주세요." },
    ] }],
  });
  return JSON.parse(out);
}
