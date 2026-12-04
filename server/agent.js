// 대화 에이전트: 안전 규칙(rules) → 근거 검색(kb) → 문장 생성(llm) → A2UI 카드(a2ui)
import crypto from "node:crypto";
import * as R from "./rules.js";
import { search } from "./kb.js";
import * as L from "./llm.js";
import { config, activeProvider } from "./env.js";
import { surface, txt, btn, pick } from "./a2ui.js";
import { searchDomestic, matchCatalog, SAMPLE_LABELS } from "./products.js";

const sessions = new Map();
const photoOn = () => config().photoEnabled && activeProvider() !== "deepseek"; // 라벨 사진 기능은 보류 중(PHOTO_ENABLED=1이면 켜짐)
const PHOTO_HOLD = "라벨 사진 인식은 아직 준비 중이에요. 대신 먹고 있는 성분을 아래 카드에서 직접 골라 적어 주세요.";
const CONSULT = ["pregnant", "lactating", "planning"];
const TIMING = { morning: ["아침", "아침 식사와 함께 먹기 편해요"], after_meal: ["식사 후", "제품 표시의 복용법을 확인해 주세요"], with_fat: ["식사와 함께", "비타민 D는 지방이 포함된 식사와 함께 먹으면 흡수에 도움이 돼요"], water_soluble: ["시간 선택 가능", "비타민 C는 수용성이라 지방이 든 식사와 함께 먹어야 하는 것은 아니에요. 제품 표시를 따라 주세요"], with_meal: ["식사 후", "식사와 함께 먹으면 위가 편해요"], bedtime: ["자기 전", "제품 표시의 복용 시간을 확인해 주세요"], empty_stomach: ["공복", "공복에 흡수가 잘 되지만 속이 불편하면 식후로"], before_meal: ["식사 전", "식사 전에 먹는 제품이 많아요(제품 표시 확인)"], anytime: ["시간 선택 가능", "정해진 복용 시간은 확인되지 않았어요. 제품 표시를 따라 주세요"], after_workout: ["운동 후", "운동 뒤에 먹는 경우가 많아요"] };

// ---------- 세션 ----------
export function newSession() {
  const s = { id: crypto.randomUUID(), touched: Date.now(), stage: "consent", consent: false, sf: {}, symptoms: [], current: null, existing: {}, existingFrom: {}, existingUnknown: [], existingNames: [], held: [], recs: [], doseOK: false, unmatched: [], seq: 0, pendingLabel: null, profileSurface: null };
  sessions.set(s.id, s);
  const ev = [];
  ev.push(text("안녕하세요, Nuvi예요. 대화하면서 지금 몸 상태에 맞는 영양소와 제품, 먹는 시간, 같이 먹어도 되는지까지 함께 찾아 드릴게요.\n시작하기 전에 아래 내용을 확인해 주세요."));
  ev.push(...cards(surface(nid(s, "consent"), [
    txt("c_title", "시작하기 전에", "h4"),
    txt("c_body", "· 일반 건강정보이며 의사·약사의 진단이나 처방을 대신하지 않아요.\n· 임신·수유 중이거나 약을 먹고 있다면 전문가와 꼭 상담하세요.\n" + (photoOn() ? "· 대화 내용과 사진은" : "· 대화 내용은") + " 답을 만드는 데만 쓰고 앱에 저장하지 않아요. 언제든 대화를 지울 수 있어요."),
    { id: "cb_health", component: "CheckBox", label: "(필수) 건강정보(민감정보) 수집·이용에 동의해요", value: { "@path": "/consent/health" } },
    { id: "cb_ai", component: "CheckBox", label: "(필수) 더 정확한 답을 위해 대화 내용" + (photoOn() ? "과 라벨 사진" : "") + "을 외부 AI 서비스로 보내는 데 동의해요. 보내기 전에 대화의 전화번호·이메일·주민번호는 가리고, 앱은 원문" + (photoOn() ? "과 사진" : "") + "을 저장하지 않아요." + (photoOn() ? " 사진 속 글자는 가릴 수 없으니 제품 라벨만 찍어 주세요" : ""), value: { "@path": "/consent/ai" } },
    { id: "cb_analytics", component: "CheckBox", label: "(필수) 서비스 개선을 위해 익명 이용 통계(버튼 누름 횟수 등)를 모으는 데 동의해요. 대화 내용·증상·약 이름은 포함되지 않아요.", value: { "@path": "/consent/analytics" } },
    { id: "c_privacy", component: "Link", text: "개인정보 처리방침 보기", href: "/privacy.html" },
    btn("btn_consent", "동의하고 시작하기", "acceptConsent", { health: { "@path": "/consent/health" }, ai: { "@path": "/consent/ai" }, analytics: { "@path": "/consent/analytics" } }, "동의했어요"),
  ], { consent: { health: false, ai: false, analytics: false } })));
  return { sessionId: s.id, events: ev, mode: L.llmAvailable() ? "llm" : "mock" };
}
export const getSession = (id) => { const s = sessions.get(id); if (s) s.touched = Date.now(); return s; };
export const deleteSession = (id) => sessions.delete(id);
// 오래된 대화를 지우고, 동시 보관 수를 넘으면 가장 오래 쓰지 않은 것부터 지운다 (메모리 증가·개인정보 보관 최소화)
export function sweepSessions({ ttlMs, max }) {
  const now = Date.now();
  for (const [id, s] of sessions) if (now - (s.touched || 0) > ttlMs) sessions.delete(id);
  if (sessions.size > max) {
    const old = [...sessions.values()].sort((a, b) => a.touched - b.touched).slice(0, sessions.size - max);
    for (const s of old) sessions.delete(s.id);
  }
  return sessions.size;
}
export const sessionCount = () => sessions.size;

// ---------- 이벤트 헬퍼 ----------
const text = (t) => ({ type: "text", text: t });
const quick = (items) => ({ type: "quick", items });
const cards = (msgs) => msgs.map((m) => ({ type: "a2ui", message: m }));
const lock = (force = false) => ({ type: "lock", force });
const log = (title, data) => ({ type: "server", title, data });
function nid(s, base) { s.seq += 1; return base + "_" + s.seq; }
// 테스트용 주입 지점 (실제 키 없이 LLM 경로 검증)
const LLM = { available: () => L.llmAvailable(), extract: (t, st) => L.extract(t, st), compose: (o) => L.compose(o) };
// 테스트 전용: NUTRIMIND_TEST=1 일 때만 동작 (운영 서버에서는 호출해도 오류)
export function _setLLMForTest(o) { if (process.env.NUTRIMIND_TEST !== "1") throw new Error("test_only"); Object.assign(LLM, o); }
const useLLM = (s) => LLM.available() && s.consent;

async function say(s, { instruction, facts, fallback, userText, query }) {
  if (!useLLM(s)) return text(fallback);
  try {
    const chunks = query ? search(query, 5) : [];
    const out = await LLM.compose({ stage: s.stage, profileText: R.bandLabel(s.sf), facts, chunks, userText, instruction });
    return { type: "text", text: out.trim() || fallback, rag: chunks.map((c) => c.id) };
  } catch (e) {
    return text(fallback);
  }
}

// ---------- 채팅 ----------
export async function handleChat(s, raw, clientModels = {}) {
  const t = String(raw || "").trim(); if (!t) return [];
  const ev = [];
  // 안전 판정 순서 (Codex 검증으로 확정): ① 카드 값 반영 ② 응급(레드플래그) ③ 동의 ④ 미성년 ⑤ 로컬 안전 게이트 ⑥ LLM
  const local = R.localParse(t, s.stage);
  // ① 화면 카드에서 고른 값(sendDataModel)을 먼저 반영 — 카드에서 고르고 말로 이어가도 다시 묻지 않고, 카드의 임신 선택도 응급 판정에 쓰인다
  if (s.consent) applyProfileModel(s, clientModels);
  // ② 응급은 동의·미성년보다 먼저 (FR-04). 임신 여부는 카드·이전 대화·이번 말 모두 반영
  const pregnantNow = s.sf.lifeStage === "pregnant" || local.lifeStage === "pregnant";
  let flags = R.redFlags(t, pregnantNow);
  if (flags.length) return ev.concat(redFlag(s, flags));
  // ③ 동의 전에는 대화하지 않는다
  if (!s.consent) return [text("먼저 위의 동의 카드에서 세 항목을 체크하고 \"동의하고 시작하기\"를 눌러 주세요.")];
  // ④ 미성년이면 LLM·병용 분기 전에 멈춘다
  if (local.age) s.sf.ageBand = R.bandOf(local.age);
  if (s.sf.ageBand === "minor") { s.stage = "stopped"; s.recs = []; s.doseOK = false; return ev.concat([lock(true), log("미성년 → 중단 (LLM 호출 없음)", {}), text("만 19세 미만은 이 앱에서 영양제를 추천하지 않아요. 보호자와 함께 소아청소년과나 약사와 상담해 주세요.")]); }
  // ⑤ 임신·상담·중단이면 LLM을 부르지 않는다
  let c = { ...local };
  const localGate = CONSULT.includes(local.lifeStage) || CONSULT.includes(s.sf.lifeStage) || ["consult", "stopped"].includes(s.stage);
  if (localGate) ev.push(log("로컬 안전 판정 우선 → LLM 호출 안 함", { lifeStage: local.lifeStage || s.sf.lifeStage, stage: s.stage }));
  if (useLLM(s) && !localGate) {
    try {
      const x = await LLM.extract(t, s.stage);
      c = mergeCodes(local, x);
      flags = [...new Set(flags.concat(x.redFlags || []))];
    } catch (e) { ev.push(log("LLM 추출 실패 → 로컬 규칙 사용", { error: e.message })); }
  }
  ev.push(log("채팅 → 코드 (원문은 저장·로그 안 함)", { codes: redactCodes(c), redFlags: flags }));
  // LLM이 추가로 잡은 응급 신호·나이를 다시 확인 (규칙이 못 잡은 표현) — 응급 → 미성년 순서 유지
  if (flags.length) return ev.concat(redFlag(s, flags));
  if (c.age && R.bandOf(c.age) === "minor") { s.sf.ageBand = "minor"; s.stage = "stopped"; s.recs = []; s.doseOK = false; return ev.concat([lock(true), log("미성년(LLM 추출) → 중단", {}), text("만 19세 미만은 이 앱에서 영양제를 추천하지 않아요. 보호자와 함께 소아청소년과나 약사와 상담해 주세요.")]); }
  if (s.stage === "stopped") return ev.concat([text("지금은 영양제보다 진료가 먼저 필요해요. 진료를 받은 뒤 \"대화 지우기\"를 눌러 새로 시작해 주세요.")]);
  if (s.stage === "consult" && c.intent === "pair") return ev.concat([text("지금은 의사 상담 모드라 같이 먹어도 되는지도 담당 의사와 상의해 주세요. 지금 드시는 것을 말씀해 주시면 진료용 요약에 정리해 드릴게요.")]);
  if (c.intent === "pair" && (c.pairItems || []).length && !c.lifeStage) return ev.concat(await pairAnswer(s, c, t));
  const before = JSON.stringify(s.sf);
  mergeProfile(s, c, t);
  if (s.profileSurface) {
    const sf = s.sf;
    const values = { age: sf.ageBand && sf.ageBand !== "ask" ? [sf.ageBand] : [], sex: sf.sex ? [sf.sex] : [], life: sf.lifeStage ? [sf.lifeStage] : [], meds: sf.meds || [] };
    for (const [key, value] of Object.entries(values)) ev.push(...cards([{ version: "1.0", updateDataModel: { surfaceId: s.profileSurface, path: "/p/" + key, value } }]));
  }
  if (/종합s*비타민|멀티비타민/.test(t)) s.multivitamin = true;
  const newSymptoms = (c.symptoms || []).filter((id) => !s.symptoms.includes(id));
  if (c.symptoms) s.symptoms = [...new Set(s.symptoms.concat(c.symptoms))];
  if (c.current) s.current = c.current;
  if (c.multivitamin) s.multivitamin = true;

  if (CONSULT.includes(s.sf.lifeStage) && s.stage !== "consult") return ev.concat(await consult(s, t));
  if (s.stage === "consult") {
    if (s.sf.lifeStage === "none") { s.stage = s.symptoms.length ? "profile" : "symptom"; return ev.concat(await next(s, t, "상담 모드 종료 → 일반 안내")); }
    return ev.concat(await consultFollow(s, t));
  }
  if (s.sf.ageBand === "minor") { s.stage = "stopped"; s.recs = []; s.doseOK = false; return ev.concat([lock(true), { type: "invalidateResults" }, text("만 19세 미만은 이 앱에서 영양제를 추천하지 않아요. 보호자와 함께 소아청소년과나 약사와 상담해 주세요.")]); }

  if (["results", "done"].includes(s.stage) && !newSymptoms.length && /다른 (후보|영양제|것)|더 (보여|볼|있)|전체|다 보여/.test(t) && !s.showAll) { s.showAll = true; return ev.concat(await recommend(s, t, s.candidateIds)); }
  const asks = /[?？]|뭐|무엇|어떻게|왜|알려|설명|궁금|효능|효과|부작용|주의|좋아|괜찮|차이|먹는 법|복용법|섭취법/.test(t);
  const hasNewProfile = c.symptoms?.length || c.age || c.ageBand || c.sex || c.lifeStage || c.meds?.length || c.current;
  if (asks && c.intent === "pair" && !(c.pairItems || []).length) return ev.concat([text("어떤 영양제나 약을 함께 먹는지 알려 주실래요? 두 가지 이름을 말해 주시면 확인해 볼게요.")]);
  if (asks && !hasNewProfile && c.intent !== "pair" && c.intent !== "yes" && c.intent !== "thanks" && (!["results", "done"].includes(s.stage) || (c.pairItems || []).length)) return ev.concat(await generalAnswer(s, c, t));

  if (["results", "done"].includes(s.stage)) {
    if (JSON.stringify(s.sf) !== before) { const r = await recommend(s, t); return ev.concat([text("새로 알려 주신 정보로 다시 확인했어요. 이전 결과와 제품은 쓰지 말아 주세요.")], r); }
    if (/운동|근육|근력|웨이트|헬스|트레이닝|아르기닌/.test(t)) {
      if (!s.symptoms.includes("low_strength")) s.symptoms.push("low_strength");
      const goal = /쥐|경련|뭉치|뭉쳐|뭉침|근육 이완/.test(t) ? "supp_003" : /근력|고강도|웨이트|운동 성과/.test(t) ? "supp_013" : /단백질|회복/.test(t) ? "supp_014" : null;
      if (!goal) return ev.concat([text("운동할 때 피곤하다면 운동량·식사·수분·휴식부터 확인해 보세요. 영양소는 목표에 따라 달라요. 근육 경련, 근력·고강도 운동, 운동 후 단백질 보충 중 무엇이 고민인가요? 마그네슘은 근육 기능에 필요하지만 결핍이 없는데도 피로를 해결한다는 뜻은 아니에요. 아르기닌은 운동 성과·회복 근거가 약해 우선 추천하지 않아요."), quick(["운동 후 근육이 자주 뭉쳐요", "근력·고강도 운동이 목표예요", "운동 후 단백질 보충이 궁금해요"])]);
      if (s.recs.includes(goal)) return ev.concat([text("앞서 추천한 " + R.supp(goal).name + "이(가) 이 목표에도 관련돼 있어요. 새 영양제를 추가로 권하지 않아요."), quick(["다른 증상도 있어요"])]);
      const intro = goal === "supp_003" ? "마그네슘은 정상 근육 기능에 필요해요. 다만 근육 경련의 원인이 결핍인지 확인하지 않은 상태에서 효과를 단정할 수는 없어요." : goal === "supp_013" ? "고강도 근력 운동이 목표라면 크레아틴을 살펴볼 수 있어요. 운동·식사·휴식을 함께 고려해야 해요." : "운동 후 회복이 고민이라면 식사에서 단백질을 충분히 먹는지 먼저 확인해 보세요. 부족할 때 보충 제품을 살펴볼 수 있어요.";
      s.showAll = false;
      return ev.concat([text(intro)], await recommend(s, t, [goal]));
    }
    if (/다른 증상|또 다른 증상/.test(t) && !newSymptoms.length) return ev.concat([text("다른 불편한 점이 있다면 말씀해 주세요. 새 증상에 맞춰 다시 살펴볼게요.")]);
    if (newSymptoms.length) {
      const candidates = R.candidates(newSymptoms);
      const names = newSymptoms.map((id) => R.SYMPTOMS.find((x) => x.id === id)?.name || id).join("·");
      if (newSymptoms.some((id) => R.REFER_SYMPTOMS.includes(id))) return ev.concat([text(names + "은(는) 영양제보다 진료로 원인을 먼저 확인해 주세요.")]);
      const covered = s.recs.find((id) => candidates.includes(id));
      if (covered) return ev.concat([text(names + "에도 앞서 추천한 " + R.supp(covered).name + "이(가) 관련돼 있어요. 지금 알려주신 정보로는 이 영양소 하나를 먼저 살펴보면 충분해 보여요. 새 영양제를 추가로 권하지 않아요. 증상이 계속되면 전문가와 상담해 주세요."), quick(["다른 증상도 있어요", "다른 후보도 볼래요"])]);
      s.showAll = false;
      return ev.concat([text(names + "에 맞는 영양소를 새로 살펴볼게요. 앞서 본 결과와 구분해서 확인해 주세요.")], await recommend(s, t, candidates));
    }
    if (["timing", "dose", "side", "why", "thanks"].includes(c.intent)) return ev.concat(await answer(s, c.intent, t));
    if (c.intent === "yes") return ev.concat(await products(s, t));
    if (c.current === "photo") return ev.concat(photoAsk(s));
    if (c.symptoms) return ev.concat([text("말씀하신 증상은 이미 반영했어요. 다른 불편한 점이 있으면 알려 주세요."), quick(["다른 증상도 있어요"])]);
    return ev.concat([await say(s, { instruction: "사용자의 말에 짧게 답하고, 먹는 시간·용량·주의할 점·같이 먹어도 되는지·제품을 물어볼 수 있다고 알려라.", facts: factsOf(s), fallback: "궁금한 게 있으면 편하게 물어보세요. 먹는 시간, 용량, 주의할 점, 같이 먹어도 되는지, 제품 모두 알려 드릴 수 있어요.", userText: t, query: t })], [quick(["언제 먹으면 돼요?", "같이 먹어도 돼요?", "제품도 보여주세요"])]);
  }
  return ev.concat(await next(s, t));
}

async function generalAnswer(s, c, userText) {
  const named = (c.pairItems || []).map((id) => R.SEED.supplements.find((sp) => (sp.nutrients || []).includes(id))).filter(Boolean);
  const query = named.map((sp) => sp.name).join(" ") + " " + userText;
  const found = search(query, 5);
  if (!found.length) return [text("그 질문은 잘 모르겠어요. 영양제나 증상에 대한 질문이라면 자료에서 찾은 내용만 알려 드릴 수 있어요.")];
  const sp = named[0];
  const details = sp && (c.intent === "side" ? sp.warnings?.ko : sp.benefits?.ko);
  const fallback = details?.length ? sp.name + "에 대해 자료에 적힌 내용은 " + details.slice(0, 2).join(", ") + "예요. 어떤 점이 더 궁금하세요?" : "그 질문은 잘 모르겠어요. 자료에서 확인되는 내용만 알려 드릴 수 있어요.";
  return [await say(s, { instruction: "질문에 직접 답하라. [근거]에서 확인되는 내용만 설명하고, 개인별 복용량·적합성은 판단하지 마라. 답에 필요한 정보가 부족하면 확인되는 부분만 말하고, 무엇에 대한 질문인지 모르겠으면 되묻지 말고 모른다고 솔직히 말하라.", facts: factsOf(s), fallback, userText, query })];
}

function mergeCodes(local, x) {
  const c = { ...local };
  if (x.symptoms && x.symptoms.length) c.symptoms = [...new Set((local.symptoms || []).concat(x.symptoms))];
  if (x.age > 0) c.age = c.age ? Math.min(c.age, x.age) : x.age; else if (x.ageDecade > 0 && !c.age) { const d = x.ageDecade / 10; c.ageBand = d === 2 ? "19-29" : d <= 4 ? "30-49" : d === 5 ? "50-64" : d >= 8 ? "75+" : "ask"; }
  if (x.sex) c.sex = x.sex;
  // 임신 관련은 둘 중 더 보수적인 쪽 (임신 가능성이 있는 쪽 우선)
  if (x.lifeStage && (CONSULT.includes(x.lifeStage) || !CONSULT.includes(c.lifeStage))) c.lifeStage = x.lifeStage === "unknown" ? c.lifeStage : x.lifeStage;
  if (x.meds && x.meds.length) c.meds = [...new Set((local.meds || []).filter((m) => m !== "none").concat(x.meds))];
  if (c.meds && c.meds.length > 1) c.meds = c.meds.filter((m) => m !== "none");
  c.drugNames = x.drugNames || [];
  if (x.current && !c.current) c.current = x.current;
  if (x.intent && x.intent !== "share" && x.intent !== "other") c.intent = x.intent;
  if (x.pairItems && x.pairItems.length) c.pairItems = [...new Set((local.pairItems || []).concat(x.pairItems.filter((id) => Object.prototype.hasOwnProperty.call(R.PAIR_NAMES, id))))];
  return c;
}
const redactCodes = (c) => { const o = { ...c }; if (o.drugNames && o.drugNames.length) o.drugNames = "[약 이름 " + o.drugNames.length + "개 · 로그 저장 안 함]"; return o; };

function mergeProfile(s, c, rawText) {
  const sf = s.sf;
  if (c.sex) sf.sex = c.sex;
  if (c.age) sf.ageBand = R.bandOf(c.age);
  else if (c.ageBand) sf.ageBand = c.ageBand;
  if (sf.sex === "M" && !sf.lifeStage) sf.lifeStage = "none";
  if (c.lifeStage) sf.lifeStage = c.lifeStage;
  if (c.meds) {
    const prev = (sf.meds || []).filter((m) => m !== "none");
    sf.meds = c.meds.includes("none") && !prev.length ? ["none"] : [...new Set(prev.concat(c.meds.filter((m) => m !== "none")))];
  }
  const found = R.matchDrugs((c.drugNames || []).join(" ") + " " + (rawText || ""));
  if (found.length) sf.matched = [...new Set((sf.matched || []).concat(found))];
}
function applyProfileModel(s, clientModels) {
  const m = s.profileSurface && clientModels[s.profileSurface];
  if (!m || !m.p) return;
  const one = (a) => (Array.isArray(a) && a.length ? a[0] : null);
  const p = m.p;
  const c = {};
  if (one(p.age)) c.ageBand = one(p.age);
  if (one(p.sex)) c.sex = one(p.sex);
  if (one(p.life)) c.lifeStage = one(p.life);
  if (p.meds && p.meds.length) c.meds = p.meds;
  if (p.medName) c.drugNames = [p.medName];
  mergeProfile(s, c);
}
function missing(sf) {
  const m = [];
  if (!sf.ageBand || sf.ageBand === "ask") m.push("age");
  if (!sf.sex) m.push("sex");
  if (!sf.lifeStage && sf.sex !== "M") m.push("life");
  if (!sf.meds) m.push("meds");
  return m;
}
const MISS_LABEL = { age: "나이", sex: "성별", life: "임신·수유 여부", meds: "먹는 약" };
const LIFE_LABEL = { none: "해당 없음", pregnant: "임신 중", lactating: "수유 중", planning: "임신 계획 중" };
const MEDS_LABEL = { none: "없음", anticoagulant: "항응고제", thyroid: "갑상선약", bp: "혈압약", diabetes: "당뇨약", unknown: "모름" };
// 말로 알려 준 값이 카드에 이미 반영됐다는 것과, 아직 남은 항목을 함께 알려 준다.
function profileProgress(sf, miss) {
  const done = [];
  if (!miss.includes("age") && sf.ageBand) done.push("나이(" + R.bandLabel({ ageBand: sf.ageBand }) + ")");
  if (sf.sex) done.push("성별(" + (sf.sex === "F" ? "여성" : "남성") + ")");
  if (sf.lifeStage && LIFE_LABEL[sf.lifeStage]) done.push("임신·수유(" + LIFE_LABEL[sf.lifeStage] + ")");
  if (sf.meds && sf.meds.length) done.push("먹는 약(" + sf.meds.map((m) => MEDS_LABEL[m] || m).join(", ") + ")");
  const left = miss.map((m) => MISS_LABEL[m]).join(", ");
  if (!done.length) return "아직 " + left + "이(가) 비어 있어요. 위 카드에서 고르시거나 말로 알려 주세요.";
  return done.join(", ") + " 입력은 끝났어요. 카드에도 반영해 두었어요. 남은 " + left + "도 위 카드에서 고르시거나 말로 알려 주세요.";
}

function profileCard(s) {
  s.profileSurface = nid(s, "profile");
  const sf = s.sf;
  return cards(surface(s.profileSurface, [
    pick("age", "연령대", "mutuallyExclusive", R.AGE_BANDS.map((b) => ({ label: b === "75+" ? "75세 이상" : b + "세", value: b })), "/p/age"),
    pick("sex", "성별", "mutuallyExclusive", [{ label: "여성", value: "F" }, { label: "남성", value: "M" }], "/p/sex"),
    pick("life", "임신·수유", "mutuallyExclusive", [{ label: "해당 없음", value: "none" }, { label: "임신 중", value: "pregnant" }, { label: "수유 중", value: "lactating" }, { label: "임신 계획 중", value: "planning" }], "/p/life"),
    pick("meds", "먹는 약 (여러 개)", "multipleSelection", [{ label: "없음", value: "none" }, { label: "항응고제", value: "anticoagulant" }, { label: "갑상선약", value: "thyroid" }, { label: "혈압약", value: "bp" }, { label: "당뇨약", value: "diabetes" }, { label: "모름", value: "unknown" }], "/p/meds"),
    { id: "med_name", component: "TextField", label: "약 이름 (약 봉투에 적힌 이름, 모르면 비워 두세요)", value: { "@path": "/p/medName" }, variant: "shortText" },
    btn("btn_profile", "다음으로", "submitProfile", { profile: { "@path": "/p" } }),
  ], { p: { age: sf.ageBand && sf.ageBand !== "ask" ? [sf.ageBand] : [], sex: sf.sex ? [sf.sex] : [], life: sf.lifeStage ? [sf.lifeStage] : [], meds: sf.meds || [], medName: "" } }));
}

async function next(s, userText, note) {
  const ev = [];
  if (s.stage === "symptom") {
    if (!s.symptoms.length) return [await say(s, { instruction: "공감하며 어떤 점이 신경 쓰이는지 한 가지만 물어라(예: 피곤함, 잠, 집중, 관절).", fallback: "어떤 점이 가장 신경 쓰이세요? 예를 들면 피곤함, 잠, 집중력, 관절 같은 거요.", userText }), quick(["요즘 너무 피곤해요", "잠을 잘 못 자요", "무릎이 아파요"])];
    if (s.symptoms.some((x) => R.REFER_SYMPTOMS.includes(x))) ev.push(...cards(surface(nid(s, "refer"), [{ id: "refer", component: "WarningBanner", severity: "mid", title: "이 증상은 진료로 원인을 먼저 확인해 주세요", body: "빈혈·갑상선·간 관련 증상은 영양제보다 원인 확인이 먼저예요. 진료 후 의사가 권하면 그때 도와드릴게요." }])));
    s.stage = "profile";
  }
  if (s.stage === "profile") {
    const miss = missing(s.sf);
    if (!miss.length) { s.stage = "current"; return ev.concat([lock(), log("안전 확인", safetyLog(s)), text(R.bandLabel(s.sf) + " 기준으로 볼게요. 지금 따로 먹는 영양제가 있으세요? 이미 먹는 양과 합쳐 확인하려고요.")], [quick(photoOn() ? ["없어요", "있어요, 사진으로 보여줄게요", "직접 입력할게요"] : ["없어요", "직접 입력할게요"])]); }
    if (!s.profileSurface) {
      // 카드 하나로 한 번에 묻는다. 같은 내용을 글로 또 묻지 않는다(오너 지적 2026-12-01)
      ev.push(await say(s, { instruction: "사용자의 증상에 짧게 공감하고, 나이·성별에 따라 필요한 양이 달라서 아래 카드에서 고르거나 말로 알려 달라고 한 문장으로 말해라. 질문 항목을 하나하나 다시 나열하지 마라.", facts: "증상: " + s.symptoms.map((x) => (R.SYMPTOMS.find((y) => y.id === x) || {}).name).join(", "), fallback: "말씀해 주셔서 고마워요. 나이·성별에 따라 필요한 양이 달라서, 아래 카드에서 골라 주세요. 말로 알려 주셔도 돼요.", userText }));
      ev.push(...profileCard(s));
      return ev;
    }
    if (s.sf.ageBand === "ask") { s.sf.ageBand = null; return [text("60·70대는 65세를 기준으로 기준량이 달라져요. 만 나이를 숫자로 알려 주실래요?"), quick(["62살이에요", "68살이에요", "72살이에요"])]; }
    return [text(profileProgress(s.sf, miss))];
  }
  if (s.stage === "current") {
    if (s.current === "photo" || s.current === "some") return photoAsk(s, s.current === "some");
    if (s.current === "manual") return manualAsk(s);
    if (s.current === "manualDone") {
      const entered = Object.keys(s.existing).length + s.existingUnknown.length;
      if (!entered) { s.current = "manual"; return [text("아직 적은 성분이 없어요. 아래 카드에서 하나 이상 추가하시거나, 먹는 게 없다면 \"없어요\"라고 말해 주세요."), quick(["없어요"])]; }
      s.current = s.existingUnknown.length ? "unknownAmount" : "known";
      return recommend(s, userText);
    }
    if (s.current === "none") return recommend(s, userText);
    return [text("지금 따로 먹는 영양제가 있으세요? 없으면 \"없어요\", 있으면 " + (photoOn() ? "사진이나 " : "") + "직접 입력으로 알려 주세요."), quick(photoOn() ? ["없어요", "있어요, 사진으로 보여줄게요", "직접 입력할게요"] : ["없어요", "직접 입력할게요"])];
  }
  return [text("말씀을 잘 이해하지 못했어요. 신경 쓰이는 증상이나 궁금한 점을 다시 말해 주실래요?")];
}
const safetyLog = (s) => ({ ageBand: s.sf.ageBand, sex: s.sf.sex, lifeStage: s.sf.lifeStage, drugMatch: { rule: "alias_only", matched: s.sf.matched || [], unmatched: (s.unmatched = R.unmatchedCategories(s.sf)) } });

// ---------- 카드 액션 ----------
export async function handleAction(s, action, clientModels = {}) {
  const { name, context: ctx = {} } = action;
  const ev = [log("앱 → 에이전트 action", { name, surfaceId: action.surfaceId })];
  if (name === "acceptConsent") {
    if (s.stage !== "consent") return ev.concat([text(s.stage === "stopped" ? "지금은 진료가 먼저 필요해요. 진료 후 \"대화 지우기\"를 눌러 새로 시작해 주세요." : "이미 동의하셨어요.")]);
    if (!(ctx.health && ctx.ai && ctx.analytics)) return ev.concat([text("세 항목에 모두 동의해야 시작할 수 있어요.")]);
    s.consent = true; s.stage = "symptom";
    return ev.concat([lock(), text("고마워요. 요즘 몸 상태는 어떠세요? 신경 쓰이는 점을 편하게 말씀해 주세요."), quick(["요즘 너무 피곤하고 잠을 잘 못 자요", "무릎이 아파요", "임신 중인데 영양제가 궁금해요"])]);
  }
  if (!s.consent) return ev.concat([text("먼저 동의 카드를 확인해 주세요.")]);
  if (s.stage === "stopped") return ev.concat([text("지금은 진료가 먼저 필요해요. 진료 후 다시 이용해 주세요.")]);
  if (s.stage === "consult" && name !== "submitProfile") return ev.concat([text("의사 상담 모드에서는 영양제·제품을 안내하지 않아요. 지금 드시는 것을 말씀해 주시면 진료용 요약으로 정리해 드릴게요.")]);
  if (name === "submitProfile") {
    const p = ctx.profile || {};
    if (p.meds && p.meds.includes("none") && p.meds.length > 1) return ev.concat([text("\"없음\"과 약 종류를 함께 고를 수 없어요. 하나만 남겨 주세요.")]);
    s.sf = {};
    applyProfileModel(s, { [s.profileSurface]: { p } });
    if (CONSULT.includes(s.sf.lifeStage)) return ev.concat(await consult(s, ""));
    if (s.sf.ageBand === "minor") { s.stage = "stopped"; return ev.concat([lock(true), { type: "invalidateResults" }, text("만 19세 미만은 영양제를 추천하지 않아요. 보호자와 함께 소아청소년과나 약사와 상담해 주세요.")]); }
    const miss = missing(s.sf);
    if (miss.length) { s.stage = "profile"; s.recs = []; s.doseOK = false; return ev.concat([{ type: "invalidateResults" }, text(miss.map((m) => MISS_LABEL[m]).join(", ") + "도 골라 주세요.")]); }
    if (["none", "known", "unknownAmount"].includes(s.current)) return ev.concat(await recommend(s, ""));
    s.stage = "profile";
    return ev.concat(await next(s, ""));
  }
  if (name === "addIntake") {
    const ing = (ctx.ing || [])[0]; if (!ing) return ev.concat([text("성분을 골라 주세요.")]);
    const num = Number(String(ctx.amount || "").trim());
    const d = R.driFor(ing, s.sf) || { name: R.PAIR_NAMES[ing] || ing, unit: "" };
    if (String(ctx.amount || "").trim() && Number.isFinite(num) && num > 0) addExisting(s, ing, num, "직접 입력");
    else { s.existingUnknown.push(ing); s.existingNames.push("직접 입력: " + d.name + " (양 모름)"); }
    return ev.concat([text(d.name + (Number.isFinite(num) && num > 0 ? " " + num + " " + d.unit : " (양 모름)") + "을(를) 적어 뒀어요. 더 있으면 추가하고, 다 적으셨으면 알려 주세요.")], manualAsk(s, true), [quick(["다 입력했어요"])]);
  }
  if (name === "sampleLabel") return ev.concat(await analyzeLabel(s, SAMPLE_LABELS[ctx.labelId], true));
  if (name === "confirmLabel") {
    const L0 = s.pendingLabel; if (!L0) return ev;
    for (const r of L0.mapped) { if (r.amount != null) addExisting(s, r.id, r.amount, L0.productName); else { s.existingUnknown.push(r.id); } }
    if (L0.flagged.length || L0.over.length) s.held.push(L0.productName); else s.existingNames.push(L0.productName);
    s.pendingLabel = null; s.current = s.existingUnknown.length ? "unknownAmount" : "known";
    return ev.concat([text("반영했어요. 이 제품에 이미 들어 있는 양을 빼고 볼게요.")], await recommend(s, ""));
  }
  if (name === "rejectLabel") { s.pendingLabel = null; return ev.concat([text("알겠어요. 성분과 양을 직접 적어 주세요.")], manualAsk(s, true)); }
  if (name === "showProducts") return ev.concat(await products(s, "", ctx.supplementId));
  return ev;
}
function addExisting(s, id, amt, from) {
  s.existing[id] = (s.existing[id] || 0) + amt;
  s.existingFrom[id] = (s.existingFrom[id] || []).concat([from]);
}

// ---------- 사진 ----------
function photoAsk(s, mentioned) {
  if (!photoOn()) { s.current = "manual"; return [text(PHOTO_HOLD)].concat(manualAsk(s)); }
  return [text(mentioned ? "어떤 제품인지 알면 겹치는 성분을 계산할 수 있어요. 제품 뒷면의 영양·기능정보가 잘 보이게 찍어 주세요. 직접 적어 주셔도 돼요." : "좋아요. 제품 뒷면의 영양·기능정보 부분이 잘 보이게 찍어 주세요.")].concat(cards(surface(nid(s, "photo"), [
    { id: "cam", component: "PhotoCapture", label: "라벨 사진 찍기 · 올리기", hint: L.llmAvailable() ? "제품 라벨만 찍어 주세요. 처방전·약 봉투·얼굴처럼 이름이 보이는 것은 찍지 마세요. 사진은 글자를 읽는 데만 쓰고 저장하지 않아요." : "지금은 API 키가 없어 사진 글자를 읽을 수 없어요. 아래 예시 라벨로 시험해 보세요." },
    ...["multi", "highd", "sleep"].map((k) => btn("sample_" + k, "예시: " + SAMPLE_LABELS[k].productName.replace("예시 ", ""), "sampleLabel", { labelId: k }, "예시 라벨로 해볼게요", "default")),
  ])), [quick(["직접 입력할게요"])]);
}
function manualAsk(s) {
  return cards(surface(nid(s, "manual"), [
    txt("m_hint", "라벨의 1일 섭취량 기준으로 적어 주세요. 비타민 D가 IU로 적혀 있으면 40으로 나눈 값이 μg이에요.", "caption"),
    pick("m_ing", "성분", "mutuallyExclusive", ["vitamin_d", "vitamin_b12", "magnesium", "vitamin_c", "zinc", "iron", "calcium", "folate"].map((id) => { const d = R.driFor(id, s.sf) || {}; return { label: (R.PAIR_NAMES[id] || id) + " (" + (d.unit || "") + ")", value: id }; }), "/m/ing"),
    { id: "m_amount", component: "TextField", label: "하루 양 (숫자만, 모르면 비워 두세요)", value: { "@path": "/m/amount" }, variant: "number" },
    btn("btn_add", "추가하기", "addIntake", { ing: { "@path": "/m/ing" }, amount: { "@path": "/m/amount" } }, "먹고 있는 성분을 추가했어요"),
  ], { m: { ing: [], amount: "" } }));
}
export async function handlePhoto(s, base64, mediaType) {
  if (!photoOn()) return [text(PHOTO_HOLD)].concat(s.consent ? manualAsk(s) : []);
  if (!s.consent) return [text("먼저 동의 카드를 확인해 주세요.")];
  if (!L.llmAvailable()) return [text("지금은 API 키가 없어서 사진 글자를 읽을 수 없어요. 예시 라벨로 시험하시거나 직접 입력해 주세요.")].concat(photoAsk(s));
  try {
    const label = await L.readLabel(base64, mediaType);
    return [log("라벨 인식 (사진은 저장하지 않음)", { readable: label.readable, ingredients: (label.ingredients || []).length })].concat(await analyzeLabel(s, label, false));
  } catch (e) {
    if (e.message === "groq_rate_limited") {
      const sec = e.retryAfter > 0 ? e.retryAfter : 60;
      return [log("라벨 인식 한도", { error: e.message, retryAfter: e.retryAfter || null, limits: e.limits || null }), text("지금 AI 사용량 한도에 잠시 걸렸어요. 사진은 읽지 못했어요. 약 " + sec + "초 뒤에 같은 사진을 다시 보내 주시거나, 바로 직접 입력해 주세요.")].concat(manualAsk(s));
    }
    return [log("라벨 인식 실패", { error: e.message }), text("사진을 읽지 못했어요. 성분표가 잘 보이게 다시 찍어 주시거나 직접 입력해 주세요.")].concat(manualAsk(s));
  }
}
async function analyzeLabel(s, label, isSample) {
  if (!label || !label.readable || !(label.ingredients || []).length) return [text("성분표를 읽지 못했어요. 성분표가 잘 보이게 다시 찍어 주시거나 직접 입력해 주세요.")].concat(manualAsk(s));
  const rows = []; const mapped = []; const over = []; const flagged = [];
  for (const ing of label.ingredients) {
    const drug = R.DRUG_INGREDIENTS.find((d) => d.re.test(ing.name));
    if (drug) { flagged.push(drug); rows.push({ name: drug.name, amount: ing.amount ? ing.amount + " " + ing.unit : "?", ref: "국내 의약품 성분", status: "주의", level: "drug" }); continue; }
    const m = R.mapIngredient(ing.name, ing.amount, ing.unit);
    if (!m) { rows.push({ name: ing.name, amount: ing.amount ? ing.amount + " " + ing.unit : "?", ref: "기준 없음", status: "참고만", level: "ok" }); continue; }
    mapped.push(m);
    const d = R.driFor(m.id, s.sf);
    if (!d || m.amount == null) { rows.push({ name: d ? d.name : ing.name, amount: "읽지 못함", ref: d ? d.ref + " " + d.unit : "—", status: "확인 불가", level: "ok" }); continue; }
    const total = (s.existing[m.id] || 0) + m.amount;
    const isOver = d.ul != null && total > d.ul;
    if (isOver) over.push(d.name);
    rows.push({ name: d.name, amount: m.amount + " " + d.unit, ref: d.ref + " · 상한 " + (d.ul != null ? d.ul : "없음"), status: isOver ? "상한 초과" : "참고 " + Math.round((m.amount / d.ref) * 100) + "%", level: isOver ? "over" : "ok" });
  }
  const dom = isSample ? { status: "sample" } : await searchDomestic(label.productName);
  // 사진을 여러 장 보내면 아직 확인 전인 제품과 합쳐서 한 번에 반영한다
  const prevL = s.pendingLabel, nameL = label.productName || "사진 속 제품";
  s.pendingLabel = prevL ? { productName: prevL.productName + ", " + nameL, mapped: prevL.mapped.concat(mapped), over: prevL.over.concat(over), flagged: prevL.flagged.concat(flagged) } : { productName: nameL, mapped, over, flagged };
  const domLine = dom.status === "found" ? "식약처 신고 제품: " + dom.items[0].name + " (" + dom.items[0].company + ")" + (dom.items[0].function ? " · 기능성: " + dom.items[0].function.slice(0, 60) : "") : dom.status === "not_found" ? "국내 신고 제품 목록에서 찾지 못했어요(해외 제품일 수 있어요)." : dom.status === "no_key" ? "국내 제품 DB 키가 없어 신고 정보는 조회하지 않았어요." : dom.status === "sample" ? "예시 라벨이라 국내 DB는 조회하지 않았어요." : "국내 제품 DB 조회에 실패했어요.";
  const items = [{ id: "analysis", component: "LabelAnalysisCard", name: label.productName || "사진 속 제품", sample: !!isSample, servingText: label.servingText || "", bandLabel: R.bandLabel(s.sf), rows, domestic: domLine, notes: label.notes || "" }];
  if (over.length) items.push({ id: "w_over", component: "WarningBanner", severity: "high", title: "상한섭취량을 넘어요: " + over.join(", "), body: "1회분만으로 " + R.bandLabel(s.sf) + " 상한을 넘어요. 계속 먹기 전에 의사·약사와 상담하세요." });
  flagged.forEach((f, i) => items.push({ id: "w_flag" + i, component: "WarningBanner", severity: "high", title: f.name + " 포함", body: f.reason }));
  items.push(txt("confirm_q", "읽은 내용이 라벨과 맞나요? 맞으면 지금 먹는 양으로 반영할게요.", "caption"));
  items.push(btn("btn_confirm", "맞아요, 반영해 주세요", "confirmLabel", {}, "맞아요"));
  items.push(btn("btn_reject", "아니에요, 직접 적을게요", "rejectLabel", {}, "직접 적을게요", "default"));
  return [log("국내 제품 DB 조회 (식품안전나라 I0030)", { status: dom.status, count: (dom.items || []).length }), text(R.bandLabel(s.sf) + " 기준으로 라벨을 비교해 봤어요.")].concat(cards(surface(nid(s, "analysis"), items)));
}

// ---------- 추천 ----------
function factsOf(s) {
  const lines = [];
  for (const id of s.recs) { const sp = R.supp(id); const d = R.driFor((sp.nutrients || [])[0], s.sf); lines.push("- " + sp.name + " (근거 " + sp.evidenceLevel + ")" + (s.doseOK && d ? ": " + d.kind + " " + d.ref + " " + d.unit + ", 상한 " + (d.ul != null ? d.ul + " " + d.unit : "없음") : "")); }
  if (s.blockedNames && s.blockedNames.length) lines.push("- 추천에서 뺀 것: " + s.blockedNames.join(", "));
  if (!s.doseOK) lines.push("- 용량·시간표·제품: 확인 전이라 보류");
  return lines.join("\n");
}
// RAG 검색 결과를 화면용 근거 조각으로 바꾼다 (마크다운 기호 제거, 짧게)
const srcLabel = (f) => f === "supplements.json" ? "영양제 DB" : String(f).replace(/^\d+_/, "").replace(/\.md$/, "").replace(/_/g, " ");
function evidenceOf(query) {
  return search(query, 3).map((c) => ({ title: c.title.replace(/\s*\(supp_\d+\)/, ""), text: c.text.replace(/[|*#`>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120), source: srcLabel(c.source) })).filter((x) => x.text.length > 10);
}
async function recommend(s, userText, symptomCandidates) {
  const sf = s.sf;
  s.unmatched = R.unmatchedCategories(sf);
  const cands = symptomCandidates || R.candidates(s.symptoms);
  const rules = R.drugRules(sf);
  const blocked = cands.filter((id) => rules.some((r) => r.action === "block" && r.supplementIds.includes(id)));
  const atUL = cands.filter((id) => { const n = (R.supp(id).nutrients || [])[0]; const d = n && R.driFor(n, sf); return d && d.ul != null && (s.existing[n] || 0) >= d.ul; });
  const allRecs = cands.filter((id) => !blocked.includes(id) && !atUL.includes(id));
  // 처음 먹는 사람에게는 가장 중요한 1개만 보여준다. "다른 후보도 볼래요"를 누르면 전체를 보여준다.
  const recs = s.showAll ? allRecs : allRecs.slice(0, 1);
  const moreCount = allRecs.length - recs.length;
  const doseOK = ["none", "known"].includes(s.current) && s.unmatched.length === 0 && !s.existingUnknown.length;
  s.recs = recs; s.candidateIds = cands; s.moreCount = moreCount; s.doseOK = doseOK; s.stage = "results"; s.blockedNames = blocked.map((id) => R.supp(id).name);
  const items = [];
  for (const r of rules) {
    const sev = r.action === "block" ? "high" : "mid";
    const names = r.supplementIds.map((id) => R.supp(id) && R.supp(id).name).filter(Boolean);
    if (r.action === "block" && !names.some((n) => cands.map((c) => R.supp(c).name).includes(n))) continue;
    items.push({ id: "w_" + r.id, component: "WarningBanner", severity: sev, title: (R.PAIR_NAMES[r.drugGroup] || "복용 중인 약") + " 관련 주의" + (names.length ? ": " + names.join(", ") : ""), body: r.text + (r.action === "block" ? " 그래서 추천에서 뺐어요." : "") + " (근거 행 원문 대조 전)" });
  }
  const LABEL = { anticoagulant: "항응고제", thyroid: "갑상선약", bp: "혈압약", diabetes: "당뇨약", unknown: "모름", other: "말씀하신 약", antibiotic: "항생제", statin: "스타틴", ssri: "항우울제" };
  if (s.unmatched.length) items.push({ id: "w_unmatched", component: "WarningBanner", severity: "high", title: "확인하지 못한 약: " + s.unmatched.map((m) => LABEL[m] || m).join(", "), body: "약 이름을 알 수 없으면 상호작용을 확인할 수 없어서 용량·시간표·제품은 보여드리지 않아요. 약 봉투의 이름을 알려 주시거나 약사와 확인하세요." });
  if (s.existingUnknown.length) items.push({ id: "w_unknown", component: "WarningBanner", severity: "info", title: "하루 양을 모르는 성분이 있어요", body: "양을 모르면 합쳐서 상한을 넘는지 확인할 수 없어서 용량·시간표·제품은 보류했어요." });
  if (recs.length > 1) items.push({ id: "overview", component: "ResultsOverview", nutrients: recs.map((id) => {
    const sp = R.supp(id);
    return { name: sp.name, benefits: ((sp.benefits && sp.benefits.ko) || []).slice(0, 1) };
  }) });
  const cautions = recs.flatMap((id) => {
    const sp = R.supp(id);
    return ((sp.warnings && sp.warnings.ko) || []).filter((warning) => !/소아/.test(warning)).map((warning) => ({ name: sp.name, text: warning }));
  });
  if (cautions.length) items.push({ id: "cautions", component: "IntakeCautionCard", cautions });
  for (const id of recs) {
    const sp = R.supp(id); const n = (sp.nutrients || [])[0]; const d = n && R.driFor(n, sf);
    const featureIndex = ({ supp_001: 1, supp_003: 1, supp_007: 2, supp_017: 1, supp_018: 1 }[id] || 0);
    const benefits = sp.benefits?.ko || [];
    const card = { id: "n_" + id, component: "NutrientCard", supplementId: id, name: sp.name, mainFunction: benefits[featureIndex] || "주요 기능 확인 중", otherFunctions: benefits.filter((_, i) => i !== featureIndex).slice(0, 2), bandLabel: R.bandLabel(sf), sourceIds: d ? ["2025 한국인 영양소 섭취기준"] : ["근거 문서 02 (기준 대조 전)"], hasDose: doseOK, pick: recs.length === 1 };
    if (doseOK && d) {
      card.nutrientId = n; card.refAmount = d.ref; card.ulAmount = d.ul; card.unit = d.unit; card.existingAmount = s.existing[n] || 0; card.ulNote = d.ulNote;
      card.kind = d.kind; card.ref = d.ref + " " + d.unit; card.upperLimit = d.ul != null ? d.ul + " " + d.unit + (d.ulNote ? " · " + d.ulNote : "") : "설정 없음";
      card.existing = s.existing[n] ? s.existing[n] + " " + d.unit + " (" + (s.existingFrom[n] || []).join(", ") + ")" : "없음";
      const notes = [];
      if (d.otherSexRef != null && d.otherSexRef !== d.ref) notes.push((sf.sex === "F" ? "남성" : "여성") + "은 " + d.otherSexRef + " " + d.unit);
      if (s.existing[n] && s.existing[n] >= d.ref) notes.push("지금 먹는 것만으로 기준량 이상이라 추가는 필요 없을 수 있어요");
      card.bandNote = notes.join(" · ");
    } else if (doseOK) { card.hasDose = false; card.noStandard = true; } // 한국인 영양소 섭취기준에 없는 성분(프로바이오틱스 등): 기준량 칸을 빼고 안내 문구만 보여준다
    items.push(card);
  }
  if (blocked.length || atUL.length) items.push(txt("blocked", "뺀 것: " + blocked.map((id) => R.supp(id).name + "(약과 상호작용)").concat(atUL.map((id) => R.supp(id).name + "(이미 상한)")).join(", "), "caption"));
  if (recs.length > 1 && doseOK) items.push(timingCard(s, rules));
  else if (recs.length > 1) items.push(txt("timing_hold", "먹는 시간표는 위 확인이 끝난 뒤 알려드려요.", "caption"));
  // RAG 검색 출처만 추천 카드 하단에 짧게 표시한다.
  const query = (symptomCandidates ? userText : s.symptoms.map((x) => (R.SYMPTOMS.find((y) => y.id === x) || {}).name).join(" ")) + " " + recs.map((id) => R.supp(id).name).join(" ");
  const hits = recs.length ? evidenceOf(query) : [];
  for (const card of items) if (card.component === "NutrientCard") card.sourceIds = [...new Set(card.sourceIds.concat(hits.map((hit) => hit.source)))];
  const pc = pairCard(s, recs);
  if (pc) items.push(pc);
  items.push({ id: "disclaimer", component: "Disclaimer", text: "의학적 조언이 아니며 진단·처방을 대신하지 않아요. 기준량·상한은 2025 한국인 영양소 섭취기준(성인)이에요." });
  const ev = [lock(), { type: "invalidateResults" }, log("안전 규칙 엔진 결과", { candidates: cands, blocked, atUL, doseGate: doseOK ? "통과" : "보류", unmatched: s.unmatched, rules: rules.map((r) => r.id) })];
  ev.push(recs.length ? await say(s, { instruction: "[확정 사실]의 추천 영양소를 영양제를 처음 먹는 사람에게 쉬운 말 두 문장으로 설명하라. [근거]에서 확인되는 내용만 말하고, 용량·상한은 말하지 마라.", facts: factsOf(s), fallback: "지금 말씀하신 상태에서 가장 먼저 살펴볼 영양소 한 가지를 골랐어요. 섭취 전 확인할 내용도 함께 봐 주세요.", userText, query }) : await say(s, { instruction: "추천할 영양소가 없는 이유를 [확정 사실]로 짧게 설명하고 상담을 권해라.", facts: factsOf(s), fallback: "지금 정보로는 추천할 영양소가 없어요. 아래 안내를 먼저 확인해 주세요.", userText, query }));
  ev.push(...cards(surface(nid(s, "results"), items)));
  if (doseOK && recs.length) ev.push(quick(["다른 증상도 있어요", "언제 먹으면 돼요?"].concat(moreCount > 0 ? ["다른 후보도 볼래요"] : ["부작용은 없어요?"])));
  else if (moreCount > 0 && recs.length) ev.push(quick(["다른 증상도 있어요", "다른 후보도 볼래요"]));
  else if (s.unmatched.length) ev.push(quick(["다른 증상도 있어요", "약 봉투 보고 다시 알려줄게요", "약사한테 물어볼게요"]));
  return ev;
}
function timingCard(s, rules) {
  const slots = {};
  for (const id of s.recs) { const t = (R.supp(id).dosageGuide || {}).timing || "anytime"; const [slot, why] = TIMING[t] || TIMING.anytime; (slots[t] = slots[t] || { slot, items: [], why }).items.push(R.supp(id).name); }
  if (s.existingNames.length) (slots.morning = slots.morning || { slot: "아침", items: [], why: TIMING.morning[1] }).items.push(...s.existingNames.filter((n) => !/양 모름/.test(n)));
  const notes = rules.filter((r) => /separate/.test(r.action)).map((r) => ({ text: r.text }));
  if (s.held.length) notes.push({ text: s.held.join(", ") + "은(는) 주의 성분이 있어 상담 전까지 시간표에 넣지 않았어요" });
  notes.push({ text: "제품 표시의 복용법과 복용 중인 약의 간격을 먼저 확인해 주세요." });
  return { id: "timing", component: "TimingCard", slots: Object.values(slots).map((x) => ({ slot: x.slot, items: x.items.join(" · "), why: x.why })), notes };
}
function pairCard(s, recs, extra = []) {
  const items = recs.map((id) => ({ id: (R.supp(id).nutrients || [])[0] || (R.supp(id).activeIngredients || [])[0], from: "추천" })).filter((x) => x.id);
  for (const [n, froms] of Object.entries(s.existingFrom)) for (const f of froms) items.push({ id: n, from: f });
  for (const u of s.existingUnknown) items.push({ id: u, from: "직접 입력" });
  for (const g of s.sf.matched || []) items.push({ id: g, from: "복용 약" });
  items.push(...extra);
  if (items.length < 2) return null;
  const rows = R.pairCheck(items);
  if (!rows.length) return null;
  return { id: "pairs", component: "PairCard", rows };
}
async function pairAnswer(s, c, userText) {
  const ev = [];
  // 질문에 약이 나오면 복용 약으로 반영하고, 결과가 있으면 다시 판정 (Codex 지적)
  if (c.meds && !(c.meds.length === 1 && c.meds[0] === "none")) {
    const before = JSON.stringify(s.sf); mergeProfile(s, { meds: c.meds, drugNames: c.drugNames }, userText);
    if (["results", "done"].includes(s.stage) && JSON.stringify(s.sf) !== before) ev.push(text("말씀하신 약도 복용 중으로 반영해서 다시 확인할게요."));
  }
  const named = (c.pairItems || []).map((id) => ({ id, from: "질문" }));
  let list = named;
  if (named.length === 1) list = named.concat(s.recs.map((id) => ({ id: (R.supp(id).nutrients || [])[0], from: "추천" })).filter((x) => x.id && x.id !== named[0].id));
  if (list.length < 2) return ev.concat([text("어떤 것끼리 같이 먹으려는지 알려 주세요. 예: \"철분이랑 칼슘 같이 먹어도 돼요?\""), quick(["철분이랑 칼슘 같이 먹어도 돼요?", "비타민 D랑 마그네슘 같이 먹어도 돼요?"])]);
  const rows = R.pairCheck(list, { explicit: true });
  const worst = rows.length ? rows[0].type : "unknown";
  const head = { avoid: "함께 먹으면 안 되는 조합이 있어요.", duplicate: "같은 성분이 겹쳐요.", separate: "같이 먹어도 되지만 시간을 띄우는 게 좋아요.", caution: "보통 양은 괜찮지만 주의할 점이 있어요.", synergy: "함께 먹어도 좋은 조합이에요(검수 전 초안 기준).", unknown: "확인된 정보가 없어요. 안전하다는 뜻은 아니니 약사와 확인하세요." }[worst];
  ev.push(log("병용 판정", { items: list.map((x) => x.id), results: rows.map((r) => r.type) }));
  ev.push(await say(s, { instruction: "조합 판정 결과를 한두 문장으로 전해라. 판정을 바꾸지 마라.", facts: rows.map((r) => r.pair + ": " + r.label + " — " + r.text).join("\n"), fallback: head, userText, query: list.map((x) => R.PAIR_NAMES[x.id] || x.id).join(" ") + " 상호작용 같이" }));
  ev.push(...cards(surface(nid(s, "pair"), [{ id: "pairs", component: "PairCard", rows }])));
  if (["results", "done"].includes(s.stage) && ev.some((e) => e.type === "text" && /다시 확인할게요/.test(e.text))) ev.push(...(await recommend(s, userText)));
  return ev;
}
async function answer(s, intent, userText) {
  if (intent === "thanks") return [text("도움이 됐길 바라요. 다른 불편한 점도 있다면 말씀해 주세요."), quick(["다른 증상도 있어요", "같이 먹어도 돼요?"])];
  if (!s.recs.length) return [text("먼저 몸 상태를 알려 주시면 그에 맞춰 알려 드릴게요.")];
  if (intent === "timing") {
    if (!s.doseOK) return [text("아직 확인이 안 된 약이나 성분이 있어서 먹는 시간을 정해 드리기 어려워요. 약 이름을 알려 주시거나 약사와 먼저 확인해 주세요.")];
    return [text("먹는 시간을 정리해 드릴게요.")].concat(cards(surface(nid(s, "timing"), [timingCard(s, R.drugRules(s.sf))])));
  }
  if (intent === "dose" && !s.doseOK) return [text("아직 용량을 말씀드리기 어려워요. 위 경고에 있는 내용을 먼저 확인해 주세요.")];
  const query = s.recs.map((id) => R.supp(id).name).join(" ") + (intent === "side" ? " 주의 부작용 과다" : intent === "why" ? " 효능 근거" : " 용량 상한");
  return [await say(s, { instruction: { dose: "사용자 기준 하루 기준량과 상한을 [확정 사실]대로만 짧게 정리하고, 음식으로도 먹는다는 점을 덧붙여라.", side: "추천 영양소별 주의할 점을 [근거]에서만 골라 짧게 말하고, 불편하면 멈추고 약사와 상담하라고 해라.", why: "추천 이유를 [근거]의 근거수준과 함께 짧게 설명해라." }[intent], facts: factsOf(s), fallback: factsOf(s) || "카드의 내용을 확인해 주세요.", userText, query })];
}
async function products(s, userText, supplementId) {
  if (!["results", "done"].includes(s.stage) || CONSULT.includes(s.sf.lifeStage) || s.sf.ageBand === "minor") return [text("지금은 제품을 보여드릴 수 없어요.")];
  if (!s.doseOK) return [text("아직 안전 확인이 끝나지 않아서 제품은 보여드리기 어려워요. 위 안내를 먼저 확인해 주세요.")];
  if ((s.sf.meds || []).some((m) => m !== "none")) return [text("복용 중인 약이 있어 실제 제품 자동 연결은 보류했어요. 제품 성분표를 약사와 함께 확인해 주세요.")];
  if (!s.recs.length) return [text("지금은 추천할 영양소가 없어서 보여드릴 제품도 없어요.")];
  if (supplementId && !s.recs.includes(supplementId)) return [text("현재 추천 결과에 없는 영양소예요. 결과를 다시 확인해 주세요.")];
  const items = [txt("p_title", (supplementId ? R.supp(supplementId).name + " · " : "") + "iHerb 제품 후보", "h4"), txt("p_rule", "엑셀의 단일 성분 제품 중 하루 추정량과 지금 입력한 보충제 양의 합이 상한 이내인 제품만 표시해요. 식사량·질환·실제 라벨은 반영되지 않아 구매 전 확인이 필요해요.", "caption")];
  const checks = [];
  for (const id of supplementId ? [supplementId] : s.recs) {
    const n = (R.supp(id).nutrients || [])[0];
    const found = n ? matchCatalog(n, s.sf, s.existing) : [];
    if (!found.length) { items.push(txt("np_" + id, R.supp(id).name + ": 함량·상한을 확인할 수 있는 단일 성분 제품이 없어 연결하지 않았어요.", "caption")); continue; }
    const count = (name) => name.match(/(\d+)\s*(정|캡슐|소프트젤|개)\s*$/)?.[0] || "포장 수량 미확인";
    for (const p of found) {
      checks.push({ nutrient: n, productId: p.id, daily: p.amount, total: p.total, ul: p.ul });
      items.push({ id: "p_" + p.id, component: "ProductCard", productId: p.id, nutrientId: n, nutrientName: R.supp(id).name, name: p.name, brand: p.name.split(",")[0], packageCount: count(p.name), url: p.url, image: p.image, serving: p.serving,
        reason: "앞서 추천한 " + R.supp(id).name + "의 단일 성분 제품이고, 엑셀 추정 하루량과 입력한 보충제의 합이 상한 이내여서 후보에 넣었어요.",
        amount: p.amount, total: p.total, unit: p.unit, refAmount: R.driFor(n, s.sf)?.ref, refKind: R.driFor(n, s.sf)?.kind, ulAmount: p.ul, ulNote: R.driFor(n, s.sf)?.ulNote,
        check: "엑셀 추정 하루량 " + p.amount + " " + p.unit + " · 입력한 보충제와 합계 " + p.total + " " + p.unit + " / 상한 " + p.ul + " " + p.unit });
    }
  }
  s.stage = "done";
  const any = items.some((x) => x.component === "ProductCard");
  return [lock(), log("iHerb 성분표 단일 성분 제품 매칭", { checks }), text(any ? "엑셀 성분표에서 조건을 확인할 수 있는 제품을 골랐어요. 구매 전 iHerb의 현재 라벨을 다시 확인해 주세요." : "지금 정보로는 조건을 확인할 수 있는 iHerb 제품이 없어요.")].concat(cards(surface(nid(s, "products"), items)), [quick(["다른 증상도 있어요", ...(s.moreCount > 0 ? ["다른 후보도 볼래요"] : []), "언제 먹으면 돼요?", "같이 먹어도 돼요?"])]);
}

// ---------- 안전 분기 ----------
function redFlag(s, flags) {
  s.stopReason = "redflag";
  const em = flags.some((f) => R.EMERGENCY.includes(f));
  const self = flags.includes("self_harm");
  s.stage = "stopped"; s.recs = []; s.doseOK = false;
  return [lock(true), { type: "invalidateResults" }, log("FR-04 레드플래그 (LLM 호출 없음)", { flags, level: self ? "crisis" : em ? "emergency" : "refer" }), text(self ? "많이 힘드시군요. 지금은 영양제보다 마음을 돌볼 도움이 먼저예요." : "말씀하신 증상은 영양제보다 진료가 먼저 필요해요.")].concat(cards(surface(nid(s, "redflag"), [
    { id: "flag", component: "RedFlagBanner", title: self ? "혼자 견디지 마세요" : em ? "바로 응급 진료를 받으세요" : "먼저 병원 진료를 받아 주세요", body: self ? "지금 위험하다면 112·119에 연락하세요. 자살예방 상담전화 109(24시간)에서도 이야기를 들어 드려요." : em ? "응급 상황일 수 있어요. 증상이 심하거나 계속되면 바로 119에 연락하거나 가까운 응급실로 가세요." : "원인을 확인하는 진료가 먼저 필요해요. 가까운 병원에서 진료를 받아 주세요." },
    txt("note", "이 앱은 증상의 원인을 판단하지 않아요.", "caption"),
  ])));
}
async function consult(s, userText) {
  s.stage = "consult"; s.recs = []; s.doseOK = false; const ls = s.sf.lifeStage;
  const head = ls === "lactating" ? "수유 중에는 담당 의사와 먼저 상담하세요" : ls === "planning" ? "임신을 계획 중이라면 의사와 먼저 상담하세요" : "임신 중에는 담당 의사와 먼저 상담하세요";
  const items = [{ id: "notice", component: "ConsultNotice", title: head, body: "이 시기에는 영양제나 용량을 추천하지 않아요. 대신 진료 때 물어볼 것과 지금 먹는 것을 정리해 드릴게요.\n\n· 지금 먹는 영양제를 계속 먹어도 되는지\n· 엽산을 먹어야 하는지, 얼마나 먹을지\n· 철분·비타민 D가 필요한지\n· 먹고 있는 약과 같이 먹어도 되는지" }];
  if (ls === "pregnant") items.push({ id: "preg_flag", component: "WarningBanner", severity: "high", title: "출혈이나 심한 복통이 있으면", body: "바로 산부인과나 응급실로 가거나 119에 연락하세요. 채팅으로 말씀하셔도 바로 안내해 드려요." });
  return [lock(), { type: "invalidateResults" }, log("FR-07 의사 상담 모드 (추천·제품·LLM 추천 생성 없음)", { lifeStage: ls }), text("알려 주셔서 고마워요. 중요한 시기라 더 조심스럽게 안내할게요.")].concat(cards(surface(nid(s, "consult"), items)), [text("지금 드시는 영양제나 약이 있으면 말씀해 주세요. 진료 때 보여줄 요약 카드로 정리해 드릴게요."), quick(["종합비타민 먹고 있어요", "따로 먹는 건 없어요"])]);
}
function consultFollow(s) {
  const d = new Date(); const ls = { pregnant: "임신 중", lactating: "수유 중", planning: "임신 계획 중" }[s.sf.lifeStage];
  const LABEL = { anticoagulant: "항응고제(와파린)", thyroid: "갑상선약", bp: "혈압약", diabetes: "당뇨약", unknown: "모름", other: "확인 필요 — 앱이 인식하지 못한 약이 있어요. 약 봉투를 함께 가져가세요" };
  const meds = s.sf.meds || [];
  return [log("FR-07 진료용 요약 (서버 저장 안 함)", {}), text("정리했어요. 진료 때 이 카드를 보여주세요. 앱의 추천이나 판단은 들어 있지 않아요.")].concat(cards(surface(nid(s, "consult_card"), [
    { id: "card", component: "ConsultSummaryCard", status: ls, supp: s.multivitamin ? "종합비타민" : s.current === "none" ? "없음" : "입력 안 함", drugs: !meds.length ? "입력 안 함" : meds.includes("none") ? "없음" : meds.map((m) => LABEL[m] || m).join(", "), date: d.getFullYear() + "." + (d.getMonth() + 1) + "." + d.getDate() + " 작성" },
    txt("share", "공유는 버튼을 누를 때만, 이름·연락처 없이 이 3줄만 이미지로 공유돼요.", "caption"),
  ])));
}
