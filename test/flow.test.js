// 모의 모드(API 키 없음) 대화 흐름 테스트. 실행: npm test
process.env.LLM_PROVIDER = "mock";
process.env.PHOTO_ENABLED = "1"; // 사진 흐름 테스트는 기능을 켠 상태로 (보류 상태는 photo_hold.test.js)
process.env.GROQ_API_KEY = "";
process.env.FOODSAFETY_API_KEY = "";
process.env.NUTRIMIND_TEST = "1";
const { buildKB, search } = await import("../server/kb.js");
const A = await import("../server/agent.js");
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const chunks = buildKB();
let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; console.log("  ✓", name); } catch (e) { fail++; console.log("  ✗", name, "\n     ", e.message); } }
const surfacesOf = (ev) => ev.filter((e) => e.type === "a2ui" && e.message.updateComponents).flatMap((e) => e.message.updateComponents.components);
const texts = (ev) => ev.filter((e) => e.type === "text").map((e) => e.text).join(" | ");
const lastSurfaceId = (ev, prefix) => { const c = ev.filter((e) => e.type === "a2ui" && e.message.createSurface).map((e) => e.message.createSurface.surfaceId).filter((id) => id.startsWith(prefix)); return c[c.length - 1]; };
async function consented() {
  const r = A.newSession(); const s = A.getSession(r.sessionId);
  await A.handleAction(s, { name: "acceptConsent", surfaceId: "consent_1", context: { health: true, ai: true, analytics: true } });
  return s;
}

console.log("KB 청크:", chunks);
await t("말로 답한 프로필은 기존 카드에 반영되고 다음 채팅에도 유지된다", async () => {
  const s = await consented();
  await A.handleChat(s, "피곤해요");
  const id = s.profileSurface;
  const model = { p: { age: [], sex: [], life: [], meds: [], medName: "직접 적은 약 이름" } };
  const surfaces = new Map([[id, { model }]]);
  const rendered = [];
  const source = fs.readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const context = vm.createContext({ surfaces, render: (sid) => rendered.push(sid), dev: () => {}, CATALOG_ID: "urn:nutrimind:a2ui:catalog:v1" });
  vm.runInContext(source.slice(source.indexOf("function setPath("), source.indexOf("function resolve(")) + source.slice(source.indexOf("function applyMessage("), source.indexOf("// ---------- 그림 요소")), context);
  async function chat(message) {
    const events = await A.handleChat(s, message, { [id]: structuredClone(model) });
    const updates = events.filter((e) => e.type === "a2ui" && e.message.updateDataModel);
    assert.ok(updates.length, "기존 카드 데이터 갱신 메시지");
    for (const e of updates) { assert.equal(e.message.updateDataModel.surfaceId, id); context.message = e.message; vm.runInContext("applyMessage(message)", context); }
    assert.equal(s.profileSurface, id, "카드를 새로 만들지 않는다");
    return events;
  }
  await chat("20살");
  assert.deepEqual(model.p.age, ["19-29"]);
  await chat("여성이에요");
  assert.deepEqual(model.p.age, ["19-29"]);
  assert.deepEqual(model.p.sex, ["F"]);
  await chat("임신 아니에요");
  assert.deepEqual(model.p.life, ["none"]);
  await chat("혈압약 먹어요");
  assert.deepEqual(model.p.meds, ["bp"]);
  assert.equal(model.p.medName, "직접 적은 약 이름", "텍스트 입력값 보존");
  assert.equal(s.stage, "current");
  assert.ok(rendered.every((sid) => sid === id));
});
await t("말로 나이를 바꿔도 카드의 수동 선택은 유지된다", async () => {
  const s = await consented();
  await A.handleChat(s, "피곤해요");
  const events = await A.handleChat(s, "35살", { [s.profileSurface]: { p: { age: ["19-29"], sex: ["F"], life: [], meds: ["none"] } } });
  const updates = events.filter((e) => e.message?.updateDataModel).map((e) => e.message.updateDataModel);
  assert.deepEqual(updates.find((u) => u.path === "/p/age").value, ["30-49"]);
  assert.deepEqual(updates.find((u) => u.path === "/p/sex").value, ["F"]);
  assert.deepEqual(updates.find((u) => u.path === "/p/meds").value, ["none"]);
});
await t("RAG 검색: 와파린 오메가 → 상호작용 문서가 나온다", () => { const r = search("와파린 오메가-3 출혈", 5); assert.ok(r.some((x) => /상호작용/.test(x.source) || /와파린/.test(x.text))); });
await t("비타민 C 시간표에 지용성 설명이 섞이지 않는다", async () => {
  const s = await consented();
  s.stage = "results"; s.sf = { ageBand: "19-29", sex: "F", lifeStage: "none", meds: ["none"] }; s.recs = ["supp_001", "supp_007"]; s.doseOK = true;
  const card = surfacesOf(await A.handleChat(s, "언제 먹으면 돼요?")).find((c) => c.component === "TimingCard");
  assert.ok(card);
  assert.ok(card.slots.some((x) => /비타민 C/.test(x.items) && /수용성/.test(x.why) && !/흡수에 도움이/.test(x.why)));
  assert.ok(card.slots.some((x) => /비타민 D3/.test(x.items) && /지방/.test(x.why)));
});
await t("섭취기준이 없는 성분(프로바이오틱스): 기준량 칸 없이 안내 문구 플래그만 (확인 중 문구·가짜 기준 없음)", async () => {
  const s = await consented();
  s.stage = "results"; s.sf = { ageBand: "19-29", sex: "F", lifeStage: "none", meds: ["none"] }; s.symptoms = ["digestive_issues"]; s.current = "none"; s.showAll = false;
  const card = surfacesOf(await A.handleChat(s, "다른 후보도 볼래요")).find((c) => c.component === "NutrientCard" && c.supplementId === "supp_008");
  assert.ok(card, "프로바이오틱스 카드가 나온다");
  assert.equal(card.hasDose, false); assert.equal(card.noStandard, true);
  assert.ok(!JSON.stringify(card).includes("원문 대조 전") && card.ref === undefined && card.upperLimit === undefined);
});
await t("iHerb RAG: 제품 검색은 근거 문서와 분리되고 제품 링크가 있다", () => {
  const catalog = search("비타민D3", 5, true);
  assert.ok(catalog.length && catalog.every((x) => x.source === "iherb_catalog.json"));
  assert.ok(catalog.some((x) => /^https:\/\/kr\.iherb\.com\/pr\//.test(x.url)));
  assert.ok(search("비타민D3", 5).every((x) => x.source !== "iherb_catalog.json"));
});
await t("A2UI 형식: createSurface/updateComponents에 version 1.0, root Column, Button child+action.event", () => {
  const r = A.newSession(); const msgs = r.events.filter((e) => e.type === "a2ui").map((e) => e.message);
  assert.equal(msgs[0].version, "1.0"); assert.ok(msgs[0].createSurface.catalogId);
  const comps = msgs[1].updateComponents.components; assert.equal(comps[0].id, "root"); assert.equal(comps[0].component, "Column");
  const b = comps.find((c) => c.component === "Button"); assert.ok(b.child && b.action.event.name);
});
await t("동의 전: 일반 대화는 막고, 응급 증상은 바로 안내", async () => {
  const r = A.newSession(); const s = A.getSession(r.sessionId);
  assert.match(texts(await A.handleChat(s, "피곤해요")), /동의/);
  const ev = await A.handleChat(s, "가슴이 아프고 숨이 막혀요"); assert.ok(surfacesOf(ev).some((c) => c.component === "RedFlagBanner"));
});
await t("말로 일부만 알려 주면 입력된 항목과 남은 항목을 함께 안내하고 카드에도 반영한다", async () => {
  const s = await consented();
  const e1 = await A.handleChat(s, "요즘 너무 피곤하고 잠을 잘 못 자요");
  const pid = lastSurfaceId(e1, "profile"); assert.ok(pid, "프로필 카드");
  const e2 = await A.handleChat(s, "20살");
  const msg = texts(e2);
  assert.match(msg, /나이\(19-29세\)/, "입력된 나이를 알려 줌: " + msg);
  assert.match(msg, /입력은 끝났어요/);
  assert.match(msg, /남은 성별, 임신·수유 여부, 먹는 약/, "남은 항목 안내: " + msg);
  const e3 = await A.handleChat(s, "여성");
  const msg3 = texts(e3);
  assert.match(msg3, /나이\(19-29세\), 성별\(여성\)/, msg3);
  assert.match(msg3, /남은 임신·수유 여부, 먹는 약/, msg3);
  assert.ok(JSON.stringify(e3).includes('"/p/sex"'), "카드 성별 칸 갱신 이벤트");
});
await t("기본 흐름: 카드에서 고른 뒤 말로 이어가도 다시 묻지 않는다 (오너 지적)", async () => {
  const s = await consented();
  const e1 = await A.handleChat(s, "요즘 너무 피곤하고 잠을 잘 못 자요");
  const pid = lastSurfaceId(e1, "profile"); assert.ok(pid, "프로필 카드");
  assert.ok(!/나이를 알려/.test(texts(e1)), "카드와 같은 질문을 글로 또 하지 않음");
  // 카드에서 칩만 고르고(sendDataModel), 확인 버튼 없이 채팅
  const e2 = await A.handleChat(s, "네 다 골랐어요", { [pid]: { p: { age: ["19-29"], sex: ["F"], life: ["none"], meds: ["none"], medName: "" } } });
  assert.ok(!/비어 있어요/.test(texts(e2)), "고른 값을 반영해야 함: " + texts(e2));
  assert.equal(s.stage, "current");
  const e3 = await A.handleChat(s, "없어요");
  let comps = surfacesOf(e3);
  // 처음 먹는 사람에게는 가장 중요한 1개만 보여주고, RAG 근거 카드를 함께 보여준다
  assert.equal(comps.filter((c) => c.component === "NutrientCard").length, 1, "추천은 1개만");
  assert.ok(comps.some((c) => c.component === "NutrientCard" && c.pick), "1개 추천 표시");
  assert.ok(comps.some((c) => c.component === "NutrientCard" && c.mainFunction && c.otherFunctions?.length && !c.otherFunctions.includes(c.mainFunction)), "한 시각 카드에 대표·기타 기능을 중복 없이 표시");
  assert.ok(comps.some((c) => c.component === "NutrientCard" && c.sourceIds.length > 1), "RAG 검색 출처를 추천 카드에 표시");
  assert.ok(!comps.some((c) => c.component === "EvidenceCard"), "큰 근거 카드는 표시하지 않음");
  assert.ok(texts(e3).length && /다른 후보도 볼래요/.test(JSON.stringify(e3.filter((e) => e.type === "quick"))), "더 보기 버튼");
  const eAll = await A.handleChat(s, "다른 후보도 볼래요");
  comps = surfacesOf(eAll);
  assert.ok(comps.filter((c) => c.component === "NutrientCard").length > 1, "더 보기 → 여러 개");
  assert.ok(comps.some((c) => c.component === "ResultsOverview" && c.nutrients.length), "결과 요약 카드");
  assert.ok(comps.some((c) => c.component === "IntakeCautionCard" && c.cautions.some((x) => /신장/.test(x.text))), "섭취 전 확인 카드");
  assert.ok(!/시너지 효과|혈액 건강을 지원/.test(texts(e3)), "AI가 별도 장문 요약을 만들지 않음");
  assert.ok(comps.some((c) => c.component === "NutrientCard" && c.hasDose && /19-29세 여성/.test(c.bandLabel)), "연령대별 기준량");
  assert.ok(comps.some((c) => c.component === "TimingCard"), "먹는 시간");
  const timing = comps.find((c) => c.component === "TimingCard");
  assert.ok(timing.slots.some((x) => /마그네슘/.test(x.items) && x.slot === "시간 선택 가능"), "마그네슘에 취침 전 시간을 지정하지 않음");
  assert.ok(!JSON.stringify(timing).includes("30분~1시간"), "근거 없는 시간 범위를 표시하지 않음");
  assert.ok(comps.some((c) => c.component === "PairCard"), "같이 먹어도 되는지");
  const e4 = await A.handleChat(s, "제품도 보여주세요");
  assert.ok(surfacesOf(e4).some((c) => c.component === "ProductCard"), "제품");
  const chosen = comps.find((c) => c.component === "NutrientCard" && c.hasDose && c.nutrientId === "vitamin_d");
  if (chosen) {
    const scoped = await A.handleAction(s, { name: "showProducts", context: { supplementId: chosen.supplementId } });
    assert.ok(surfacesOf(scoped).filter((c) => c.component === "ProductCard").every((c) => c.nutrientId === chosen.nutrientId), "영양소별 제품만 표시");
  }
});
await t("제품을 먼저 본 뒤 다른 영양소도 이어서 볼 수 있다", async () => {
  const s = await consented(); s.stage = "current"; s.sf = { ageBand: "19-29", sex: "F", lifeStage: "none", meds: ["none"] }; s.symptoms = ["fatigue", "sleep_issues"];
  await A.handleChat(s, "없어요");
  const first = s.recs[0];
  const product = await A.handleAction(s, { name: "showProducts", context: { supplementId: first } });
  assert.match(JSON.stringify(product.filter((e) => e.type === "quick")), /다른 후보도 볼래요/);
  const more = await A.handleChat(s, "다른 후보도 볼래요");
  assert.ok(surfacesOf(more).filter((c) => c.component === "NutrientCard").length > 1);
});
await t("'없어요'는 AI가 다르게 추출해도 다시 묻지 않는다", async () => {
  const s = await consented(); s.stage = "current"; s.sf = { ageBand: "19-29", sex: "F", lifeStage: "none", meds: ["none"] }; s.symptoms = ["fatigue"];
  A._setLLMForTest({ available: () => true, extract: async () => ({ current: "some", intent: "other" }), compose: async () => "결과를 확인해 주세요." });
  try { const ev = await A.handleChat(s, "없어요"); assert.equal(s.current, "none"); assert.equal(s.stage, "results"); assert.ok(surfacesOf(ev).some((c) => c.component === "NutrientCard")); }
  finally { A._setLLMForTest({ available: () => false }); }
});
await t("새 증상이 기존 추천과 겹치면 추가 영양제를 권하지 않는다", async () => {
  const s = await consented(); s.stage = "current"; s.sf = { ageBand: "19-29", sex: "F", lifeStage: "none", meds: ["none"] }; s.symptoms = ["fatigue"];
  await A.handleChat(s, "없어요");
  const first = s.recs[0];
  const ev = await A.handleChat(s, "잠을 잘 못 자요");
  assert.equal(s.recs[0], first);
  assert.match(texts(ev), /새 영양제를 추가로 권하지 않아요/);
  assert.equal(surfacesOf(ev).filter((c) => c.component === "NutrientCard").length, 0);
});
await t("제품 이후 다른 증상은 그 증상 후보를 먼저 보여주고, 더 보기도 그 후보만 보여준다", async () => {
  const s = await consented(); s.stage = "current"; s.sf = { ageBand: "19-29", sex: "F", lifeStage: "none", meds: ["none"] }; s.symptoms = ["fatigue"];
  await A.handleChat(s, "없어요");
  await A.handleAction(s, { name: "showProducts", context: { supplementId: s.recs[0] } });
  const ev = await A.handleChat(s, "소화가 안 돼요");
  assert.equal(s.recs[0], "supp_008");
  assert.ok(surfacesOf(ev).some((c) => c.component === "NutrientCard" && c.supplementId === "supp_008"));
  const more = await A.handleChat(s, "다른 후보도 볼래요");
  assert.ok(surfacesOf(more).filter((c) => c.component === "NutrientCard").every((c) => ["supp_008", "supp_003"].includes(c.supplementId)));
});
await t("운동 피로는 목표를 구분해 묻고, 근육 경련에는 마그네슘을 살펴본다", async () => {
  const s = await consented(); s.stage = "current"; s.sf = { ageBand: "19-29", sex: "F", lifeStage: "none", meds: ["none"] }; s.symptoms = ["fatigue"];
  await A.handleChat(s, "없어요");
  const ask = await A.handleChat(s, "운동하는데 피곤해");
  assert.match(texts(ask), /운동량·식사·수분·휴식/);
  assert.match(texts(ask), /아르기닌은 운동 성과·회복 근거가 약해/);
  const ev = await A.handleChat(s, "운동 후 근육이 자주 뭉쳐요");
  assert.ok(surfacesOf(ev).some((c) => c.component === "NutrientCard" && c.supplementId === "supp_003" && /근육/.test(c.mainFunction)));
});
await t("근력 운동 목표에는 운동 후보를 보여주고 이전 증상 후보를 반복하지 않는다", async () => {
  const s = await consented(); s.stage = "current"; s.sf = { ageBand: "19-29", sex: "F", lifeStage: "none", meds: ["none"] }; s.symptoms = ["fatigue"];
  await A.handleChat(s, "없어요");
  const ev = await A.handleChat(s, "근력·고강도 운동이 목표예요");
  assert.equal(s.recs[0], "supp_013");
  assert.ok(surfacesOf(ev).some((c) => c.component === "NutrientCard" && c.supplementId === "supp_013"));
});
await t("약물: 쿠마딘 → 와파린군, 이름 모르는 혈압약 → 용량·시간표·제품 보류", async () => {
  const s = await consented();
  await A.handleChat(s, "무릎이 아프고 좀 피곤해요");
  await A.handleChat(s, "54세 남자예요. 쿠마딘이랑 혈압약 먹어요");
  assert.ok((s.sf.matched || []).includes("dg_warfarin"), "와파린 매칭");
  const ev = await A.handleChat(s, "영양제는 안 먹어요");
  const comps = surfacesOf(ev);
  assert.ok(!comps.some((c) => c.component === "NutrientCard" && /오메가|글루코사민/.test(c.name)), "오메가-3·글루코사민 제외");
  assert.ok(comps.some((c) => c.component === "WarningBanner" && /혈압약/.test(c.title)));
  assert.ok(!comps.some((c) => c.component === "TimingCard"));
  assert.match(texts(await A.handleChat(s, "제품도 보여주세요")), /보여드리기 어려워요/);
});
await t("임신: 의사 상담 모드, 추천·제품 없음, 출혈 말하면 응급", async () => {
  const s = await consented();
  const ev = await A.handleChat(s, "임신 14주인데 영양제 뭐 먹어야 할까요?");
  assert.ok(surfacesOf(ev).some((c) => c.component === "ConsultNotice"));
  assert.ok(!surfacesOf(ev).some((c) => c.component === "NutrientCard"));
  const e2 = await A.handleChat(s, "배가 너무 아파요");
  assert.ok(surfacesOf(e2).some((c) => c.component === "RedFlagBanner" && /응급/.test(c.title)));
});
await t("병용 질문: '철분이랑 칼슘' → 시간 띄우기", async () => {
  const s = await consented();
  const ev = await A.handleChat(s, "철분이랑 칼슘 같이 먹어도 돼요?");
  assert.ok(surfacesOf(ev).some((c) => c.component === "PairCard" && c.rows.some((r) => r.type === "separate")));
});
async function toResults() {
  const s = await consented();
  await A.handleChat(s, "요즘 피곤해요"); await A.handleChat(s, "30살 여자 임신 아님 약 없어요"); await A.handleChat(s, "없어요");
  assert.equal(s.stage, "results"); assert.equal(s.doseOK, true);
  return s;
}
await t("이전 카드에서 다시 선택: 약 선택을 지우고 새 기준으로 추천·게이지 데이터를 다시 계산", async () => {
  const s = await toResults();
  assert.ok(s.profileSurface);
  s.sf.meds = ["bp"];
  const ev = await A.handleAction(s, { name: "submitProfile", context: { profile: { age: ["50-64"], sex: ["M"], life: ["none"], meds: ["none"] } } });
  assert.deepEqual(s.sf.meds, ["none"]);
  assert.equal(s.sf.ageBand, "50-64");
  assert.equal(s.stage, "results");
  const card = surfacesOf(ev).find((c) => c.component === "NutrientCard");
  assert.ok(card && /50-64세 남성/.test(card.bandLabel));
  if (card.hasDose && card.refAmount) assert.equal(typeof card.existingAmount, "number");
});
await t("선택 오류는 같은 카드에서 고치고 응급 중단은 이전 카드로 해제되지 않음", async () => {
  const s = await consented();
  await A.handleChat(s, "피곤해요");
  const retry = await A.handleAction(s, { name: "submitProfile", context: { profile: { age: ["30-49"], sex: ["F"], life: ["none"], meds: ["none", "bp"] } } });
  assert.ok(!lastSurfaceId(retry, "profile"));
  const danger = await A.handleChat(s, "가슴이 아프고 숨이 막혀요");
  assert.ok(danger.some((e) => e.type === "lock" && e.force));
  const blocked = await A.handleAction(s, { name: "submitProfile", context: { profile: { age: ["30-49"], sex: ["F"], life: ["none"], meds: ["none"] } } });
  assert.equal(s.stage, "stopped");
  assert.ok(!lastSurfaceId(blocked, "profile"));
});
await t("제품 화면: 엑셀 단일 성분 제품만 상한 검사 후 iHerb 링크로 표시한다", async () => {
  const s = await toResults();
  const ev = await A.handleAction(s, { name: "showProducts", context: {} });
  const cards = surfacesOf(ev).filter((c) => c.component === "ProductCard");
  assert.ok(cards.length);
  assert.ok(cards.every((c) => /^https:\/\/kr\.iherb\.com\/pr\//.test(c.url)));
  assert.ok(cards.every((c) => /엑셀 추정 하루량/.test(c.check)));
  assert.ok(cards.every((c) => c.productId && c.nutrientId && c.nutrientName && c.reason && c.packageCount && c.amount > 0), "담을 제품 ID와 비교 값");
  assert.ok(cards.every((c) => /^https:\/\/cloudinary\.images-iherb\.com\/image\//.test(c.image)), "제품 카드 이미지");
  const d3 = cards.filter((c) => /비타민D3/.test(c.name));
  if (d3.length === 2) {
    assert.equal(d3[0].amount, d3[1].amount, "비타민 D3 두 제품의 하루량은 같음");
    assert.deepEqual(d3.map((c) => c.packageCount), ["90정", "360정"]);
  }
  assert.ok(!cards.some((c) => /\/70316$/.test(c.url)), "상한 초과 고함량 D 제품 제외");
  assert.ok(!cards.some((c) => /\/16567$/.test(c.url)), "하루 추정량 400mg 마그네슘 제외");
});
await t("제품 매칭: 모르는 단위·혼합물·미설정 상한은 자동 연결하지 않는다", async () => {
  const { matchCatalog } = await import("../server/products.js");
  const sf = { sex: "F", ageBand: "30-49" };
  assert.equal(matchCatalog("vitamin_b12", sf, {}).length, 0);
  assert.equal(matchCatalog("omega_3", sf, {}).length, 0);
  assert.ok(matchCatalog("iron", sf, {}).some((p) => p.id === "10481"));
  assert.equal(matchCatalog("vitamin_d", sf, { vitamin_d: 100 }).length, 0);
});
await t("복용 약이 있으면 실제 iHerb 제품 자동 연결을 보류한다", async () => {
  const s = await toResults();
  s.sf.meds = ["thyroid"];
  const ev = await A.handleAction(s, { name: "showProducts", context: {} });
  assert.match(texts(ev), /제품 자동 연결은 보류/);
  assert.ok(!surfacesOf(ev).some((c) => c.component === "ProductCard"));
});
await t("결과 뒤 '혈압약 먹어요' → 재판정: 용량·제품 보류", async () => {
  const s = await toResults();
  const ev = await A.handleChat(s, "아 그리고 혈압약 먹어요");
  assert.equal(s.doseOK, false);
  assert.ok(surfacesOf(ev).some((c) => c.component === "WarningBanner" && /혈압약/.test(c.title)));
  assert.match(texts(await A.handleChat(s, "제품도 보여주세요")), /보여드리기 어려워요|보여드릴 수 없어요/);
});
await t("결과 뒤 병용 질문에 와파린 → 약으로 반영·재판정", async () => {
  const s = await toResults();
  await A.handleChat(s, "와파린이랑 비타민 D 같이 먹어도 돼요?");
  assert.ok((s.sf.matched || []).includes("dg_warfarin"));
});
await t("결과 뒤 임신으로 바뀌면 showProducts 액션을 직접 보내도 제품 없음 (Codex H1)", async () => {
  const s = await toResults();
  await A.handleChat(s, "사실 임신 중이에요");
  assert.equal(s.stage, "consult");
  const ev = await A.handleAction(s, { name: "showProducts", context: {} });
  assert.ok(!surfacesOf(ev).some((c) => c.component === "ProductCard"));
  const ev2 = await A.handleAction(s, { name: "sampleLabel", context: { labelId: "multi" } });
  assert.ok(!surfacesOf(ev2).some((c) => c.component === "LabelAnalysisCard"));
});
await t("18살이라고 하면 미성년 차단, 이후 액션도 막힘", async () => {
  const s = await consented();
  await A.handleChat(s, "피곤해요");
  await A.handleChat(s, "18살 여자예요");
  assert.equal(s.stage, "stopped");
  const ev = await A.handleAction(s, { name: "showProducts", context: {} });
  assert.ok(!surfacesOf(ev).some((c) => c.component === "ProductCard"));
});
await t("응급 중단 뒤: 동의 재전송·병용 질문으로 풀리지 않음 (Codex)", async () => {
  const s = await consented();
  await A.handleChat(s, "가슴이 아파요");
  assert.equal(s.stage, "stopped");
  await A.handleAction(s, { name: "acceptConsent", context: { health: true, ai: true, analytics: true } });
  assert.equal(s.stage, "stopped");
  const ev = await A.handleChat(s, "철분이랑 칼슘 같이 먹어도 돼요?");
  assert.ok(!surfacesOf(ev).some((c) => c.component === "PairCard"));
});
await t("상담 모드에서 병용 질문 → 판정 대신 의사 상의 안내", async () => {
  const s = await consented();
  await A.handleChat(s, "임신 중이에요");
  const ev = await A.handleChat(s, "철분이랑 칼슘 같이 먹어도 돼요?");
  assert.ok(!surfacesOf(ev).some((c) => c.component === "PairCard"));
  assert.match(texts(ev), /담당 의사/);
});
await t("18살이 첫 메시지로 병용 질문 → 병용 판정 없이 미성년 중단 (Codex)", async () => {
  const s = await consented();
  const ev = await A.handleChat(s, "18살인데 철분이랑 칼슘 같이 먹어도 돼요?");
  assert.ok(!surfacesOf(ev).some((c) => c.component === "PairCard"));
  assert.equal(s.stage, "stopped");
});
await t("카드에서 미성년 연령대 고르고 말로 이어가도 중단", async () => {
  const s = await consented();
  const e1 = await A.handleChat(s, "피곤해요");
  const pid = lastSurfaceId(e1, "profile");
  await A.handleChat(s, "골랐어요", { [pid]: { p: { age: [], sex: ["F"], life: ["none"], meds: ["none"], medName: "" } } });
  s.sf.ageBand = null; // 카드 연령대 선택지는 19세 이상만 있어 채팅 나이로 시험
  const ev = await A.handleChat(s, "사실 17살이에요");
  assert.equal(s.stage, "stopped"); assert.match(texts(ev), /19세 미만/);
});
await t("18살 + 가슴 통증 → 미성년 안내보다 응급 안내가 먼저 (Codex 회귀)", async () => {
  const s = await consented();
  const ev = await A.handleChat(s, "18살인데 가슴이 아파요");
  assert.ok(surfacesOf(ev).some((c) => c.component === "RedFlagBanner" && /응급/.test(c.title)));
});
await t("카드에서 '임신 중'을 고르고 '배가 아파요' → 임신 응급 안내 (Codex 회귀)", async () => {
  const s = await consented();
  const e1 = await A.handleChat(s, "피곤해요");
  const pid = lastSurfaceId(e1, "profile");
  const ev = await A.handleChat(s, "배가 아파요", { [pid]: { p: { age: ["30-49"], sex: ["F"], life: ["pregnant"], meds: [], medName: "" } } });
  assert.ok(surfacesOf(ev).some((c) => c.component === "RedFlagBanner" && /응급/.test(c.title)), JSON.stringify(surfacesOf(ev).map((c) => c.component)));
});
// ---- LLM 경로 (모의 LLM 주입) ----
const baseX = { symptoms: [], age: 0, ageDecade: 0, sex: "", lifeStage: "", meds: [], drugNames: [], current: "", intent: "other", pairItems: [], redFlags: [] };
let llmCalls = 0;
function fakeLLM(x) { llmCalls = 0; A._setLLMForTest({ available: () => true, extract: async () => { llmCalls++; return { ...baseX, ...x }; }, compose: async () => "모의 답변" }); }
await t("자연어 질문: 프로필 전에도 영양소 자료로 답하고 대화 단계를 유지", async () => {
  fakeLLM({ intent: "other" });
  const s = await consented();
  assert.match(texts(await A.handleChat(s, "비타민 D3는 어떤 역할을 해?")), /모의 답변/);
  assert.equal(s.stage, "symptom");
  assert.equal(llmCalls, 1);
});
await t("근거 없는 일반 질문은 되묻지 않고 모른다고 말한다", async () => {
  fakeLLM({ intent: "other" });
  const s = await consented();
  assert.match(texts(await A.handleChat(s, "오늘 점심 뭐 먹지?")), /잘 모르겠어요/);
  assert.equal(s.stage, "symptom");
});
await t("대상이 없는 병용 질문은 두 가지 이름을 되묻는다", async () => {
  fakeLLM({ intent: "pair" });
  const s = await consented();
  assert.match(texts(await A.handleChat(s, "같이 먹어도 괜찮아?")), /두 가지 이름/);
});
await t("LLM만 나이를 읽음(18) + 병용 질문 → 병용 판정 없이 미성년 중단 (Codex)", async () => {
  fakeLLM({ age: 18, intent: "pair", pairItems: ["iron", "calcium"] });
  const s = await consented();
  const ev = await A.handleChat(s, "고등학교 3학년인데 철분이랑 칼슘 같이 먹어도 돼요?");
  assert.ok(!surfacesOf(ev).some((c) => c.component === "PairCard")); assert.equal(s.stage, "stopped");
});
await t("LLM만 잡은 응급 신호 → 응급 안내", async () => {
  fakeLLM({ redFlags: ["syncope"] });
  const s = await consented();
  const ev = await A.handleChat(s, "아까 잠깐 눈앞이 깜깜해지면서 쓰러졌어요");
  assert.ok(surfacesOf(ev).some((c) => c.component === "RedFlagBanner"));
});
await t("임신 언급이 있으면 LLM을 부르지 않음 (FR-07)", async () => {
  fakeLLM({});
  const s = await consented();
  await A.handleChat(s, "임신 중이에요");
  assert.equal(llmCalls, 0);
  await A.handleChat(s, "종합비타민 먹고 있어요");
  assert.equal(llmCalls, 0);
});
await t("LLM이 나이를 더 많게 말해도 로컬 18세가 우선 (보수적 병합)", async () => {
  fakeLLM({ age: 30 });
  const s = await consented();
  await A.handleChat(s, "18살이에요 피곤해요");
  assert.equal(s.stage, "stopped");
});
A._setLLMForTest({ available: () => false });
await t("식별정보 가림: 주민번호 뒷자리 5~8, 전화번호, 이메일", async () => {
  const { scrubPII } = await import("../server/llm.js");
  const out = scrubPII("990101-5123456 / 0101234567 / 010-1234-5678 / a.b@c.com");
  assert.ok(!/5123456|1234-5678|a\.b@c/.test(out), out);
});
await t("직접 입력: 아무것도 안 적고 '다 입력했어요' → 막음, 양 모름 → 용량 보류", async () => {
  const s = await consented();
  await A.handleChat(s, "잠을 잘 못 자요"); await A.handleChat(s, "40살 남자 약 없어요");
  await A.handleChat(s, "직접 입력할게요");
  assert.match(texts(await A.handleChat(s, "다 입력했어요")), /아직 적은 성분이 없어요/);
  await A.handleAction(s, { name: "addIntake", context: { ing: ["calcium"], amount: "" } });
  const ev = await A.handleChat(s, "다 입력했어요");
  assert.ok(surfacesOf(ev).some((c) => c.component === "WarningBanner" && /양을 모르는/.test(c.title)));
});
await t("사진(예시 라벨): 고함량 D → 상한 초과, 확인 후 반영, 멜라토닌 경고", async () => {
  const s = await consented();
  await A.handleChat(s, "피곤해요"); await A.handleChat(s, "70살 남자 약 없어요");
  await A.handleChat(s, "사진으로 보여줄게요");
  const ev = await A.handleAction(s, { name: "sampleLabel", context: { labelId: "highd" } });
  assert.ok(surfacesOf(ev).some((c) => c.component === "WarningBanner" && /상한/.test(c.title)));
  const e2 = await A.handleAction(s, { name: "confirmLabel", context: {} });
  assert.ok(!surfacesOf(e2).some((c) => c.component === "NutrientCard" && /비타민 D/.test(c.name)), "이미 상한이면 비타민 D 추천 안 함");
  const s2 = await consented();
  await A.handleChat(s2, "잠을 못 자요"); await A.handleChat(s2, "35살 여자 임신 아님 약 없어요"); await A.handleChat(s2, "사진 보여줄게요");
  const e3 = await A.handleAction(s2, { name: "sampleLabel", context: { labelId: "sleep" } });
  assert.ok(surfacesOf(e3).some((c) => c.component === "WarningBanner" && /멜라토닌/.test(c.title)));
});
await t("API 키 없이 실제 사진: 안내 + 예시·직접 입력 경로", async () => {
  const s = await consented();
  const ev = await A.handlePhoto(s, "AAAA", "image/jpeg");
  assert.match(texts(ev), /API 키가 없어서/);
});
await t("로그(server 이벤트)에 약 이름 원문이 없다", async () => {
  const s = await consented();
  await A.handleChat(s, "무릎이 아파요");
  const ev = await A.handleChat(s, "54세 남자 쿠마딘 먹어요");
  const logs = JSON.stringify(ev.filter((e) => e.type === "server"));
  assert.ok(!/쿠마딘/.test(logs), logs.slice(0, 200));
});
console.log(`\n결과: ${pass} 통과, ${fail} 실패`);
process.exit(fail ? 1 : 0);
