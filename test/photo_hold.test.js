// 라벨 사진 기능 보류(PHOTO_ENABLED 꺼짐) 상태 테스트. 실행: npm run test:photo-hold
process.env.LLM_PROVIDER = "mock";
process.env.GROQ_API_KEY = "";
process.env.ANTHROPIC_API_KEY = "";
process.env.FOODSAFETY_API_KEY = "";
process.env.PHOTO_ENABLED = "";
process.env.NUTRIMIND_TEST = "1";
const { buildKB } = await import("../server/kb.js");
const A = await import("../server/agent.js");
import assert from "node:assert/strict";
buildKB();
let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; console.log("  ✓", name); } catch (e) { fail++; console.log("  ✗", name, "\n     ", e.message); } }
const texts = (ev) => ev.filter((e) => e.type === "text").map((e) => e.text).join(" | ");
const quicks = (ev) => ev.filter((e) => e.type === "quick").flatMap((e) => e.items);
const comps = (ev) => ev.filter((e) => e.type === "a2ui" && e.message.updateComponents).flatMap((e) => e.message.updateComponents.components);
async function consented() {
  const r = A.newSession(); const s = A.getSession(r.sessionId);
  await A.handleAction(s, { name: "acceptConsent", surfaceId: "consent_1", context: { health: true, ai: true } });
  return { s, first: r };
}

await t("동의 문구에 라벨 사진 언급이 없다 (보류 중)", () => {
  const r = A.newSession(); const all = JSON.stringify(r.events);
  assert.ok(!all.includes("라벨 사진"), "동의 문구에 사진이 남아 있음"); assert.ok(all.includes("대화 내용"));
});
await t("사진을 직접 보내도 준비 중 안내 + 직접 입력 카드, 판독은 하지 않는다", async () => {
  const { s } = await consented();
  const ev = await A.handlePhoto(s, "QUJD".repeat(40), "image/jpeg");
  assert.match(texts(ev), /준비 중/); assert.ok(!ev.some((e) => e.type === "a2ui" && JSON.stringify(e.message).includes("LabelAnalysisCard")));
  assert.ok(comps(ev).some((c) => c.component === "TextField"), "직접 입력 카드가 없음");
});
await t("동의 전 사진은 준비 중 안내만(카드 없음)", async () => {
  const r = A.newSession(); const s = A.getSession(r.sessionId);
  const ev = await A.handlePhoto(s, "QUJD".repeat(40), "image/jpeg");
  assert.match(texts(ev), /준비 중/); assert.equal(comps(ev).length, 0);
});
await t("영양제 질문 단계: 빠른 답변에 사진 선택지가 없다", async () => {
  const { s } = await consented();
  const ev = await A.handleChat(s, "28살 여자이고 요즘 피곤해요. 약은 안 먹어요", {});
  const all = JSON.stringify(ev);
  assert.ok(!/사진으로 보여줄게요/.test(all), "사진 선택지가 보임");
});
await t("'사진으로 보여줄게요'라고 말해도 사진 카드 대신 직접 입력으로 이어진다", async () => {
  const { s } = await consented();
  await A.handleChat(s, "28살 여자이고 요즘 피곤해요. 약은 안 먹어요", {});
  const ev = await A.handleChat(s, "있어요, 사진으로 보여줄게요", {});
  assert.ok(!comps(ev).some((c) => c.component === "PhotoCapture"), "사진 업로드 카드가 나옴");
});
await t("프로필 확인 직후 질문(빠른 답변·문구)에도 사진이 없다", async () => {
  const { s } = await consented();
  await A.handleChat(s, "요즘 피곤해요", {});
  const ev = await A.handleAction(s, { name: "submitProfile", surfaceId: s.profileSurface, context: { profile: { age: ["19-29"], sex: ["F"], life: ["none"], meds: ["none"] } } });
  const all = JSON.stringify(ev);
  assert.ok(ev.some((e) => e.type === "quick"), "다음 질문(빠른 답변)이 나오지 않음");
  assert.ok(!/사진으로 보여줄게요|라벨 사진/.test(all), "프로필 확인 후에도 사진 안내가 남아 있음: " + (all.match(/.{0,30}사진.{0,30}/) || [""])[0]);
});
console.log(`\n결과: ${pass} 통과, ${fail} 실패`);
process.exit(fail ? 1 : 0);
