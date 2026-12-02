// Groq 연동 단위 테스트: 실제 네트워크 없이 fetch를 가짜로 바꿔 요청 모양과 오류 처리를 확인한다. 실행: npm run test:groq
process.env.LLM_PROVIDER = "";
process.env.GROQ_API_KEY = "gsk_test_key_not_real";
process.env.ANTHROPIC_API_KEY = "";
import assert from "node:assert/strict";
const G = await import("../server/llm_groq.js");
const L = await import("../server/llm.js");
let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; console.log("  ✓", name); } catch (e) { fail++; console.log("  ✗", name, "\n     ", e.message); } }

const realFetch = globalThis.fetch;
let calls = [];
function stub(...responses) {
  calls = []; let i = 0;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init && init.method, headers: init && init.headers, body: init && init.body ? JSON.parse(init.body) : null });
    const r = responses[Math.min(i++, responses.length - 1)];
    return { status: r.status ?? 200, ok: (r.status ?? 200) < 400, headers: { get: (k) => (r.headers || {})[k.toLowerCase()] ?? null }, json: async () => r.json ?? {} };
  };
}
const answer = (content) => ({ json: { choices: [{ message: { content } }] } });
const EX = { symptoms: ["fatigue"], age: 28, ageDecade: 0, sex: "F", lifeStage: "none", meds: ["none"], drugNames: [], current: "none", intent: "other", pairItems: [], redFlags: [] };

try {
  await t("공급자 선택: 키가 있으면 groq, 강제 지정·모의 지정 존중", () => {
    assert.equal(L.provider(), "groq"); assert.equal(L.providerLabel(), "Groq, 미국");
    process.env.LLM_PROVIDER = "mock"; assert.equal(L.provider(), "mock"); assert.equal(L.llmAvailable(), false);
    process.env.LLM_PROVIDER = "anthropic"; assert.equal(L.provider(), "mock"); // anthropic 지정인데 키 없음
    process.env.LLM_PROVIDER = "";
  });
  await t("추출: 올바른 주소·Bearer·모델·json_schema strict, 식별정보는 가려서 전송", async () => {
    stub(answer(JSON.stringify(EX)));
    const out = await G.extract("저는 28살이고 전화번호는 010-1234-5678 이메일 a.b@c.com 피곤해요", "profile");
    assert.deepEqual(out, EX);
    const c = calls[0];
    assert.equal(c.url, "https://api.groq.com/openai/v1/chat/completions"); assert.equal(c.method, "POST");
    assert.equal(c.headers.Authorization, "Bearer gsk_test_key_not_real");
    assert.equal(c.body.model, "openai/gpt-oss-120b");
    assert.equal(c.body.response_format.type, "json_schema"); assert.equal(c.body.response_format.json_schema.strict, true);
    const sent = JSON.stringify(c.body.messages);
    assert.ok(!sent.includes("1234-5678") && !sent.includes("a.b@c.com")); assert.ok(sent.includes("[전화번호]") && sent.includes("[이메일]"));
    assert.ok(!JSON.stringify(c.body).includes("gsk_test_key"), "요청 본문에 키가 없어야 함");
  });
  await t("400이면 reasoning 제거 → json_object 순서로 다시 시도해 성공", async () => {
    stub({ status: 400, json: { error: { message: "unsupported" } } }, { status: 400, json: { error: { message: "unsupported" } } }, answer(JSON.stringify(EX)));
    const out = await G.extract("피곤해요", "profile");
    assert.deepEqual(out, EX); assert.equal(calls.length, 3);
    assert.ok("reasoning_effort" in calls[0].body); assert.ok(!("reasoning_effort" in calls[1].body));
    assert.equal(calls[2].body.response_format.type, "json_object");
  });
  await t("429(retry-after 1초) → 한 번 기다렸다 다시 시도해 성공", async () => {
    stub({ status: 429, headers: { "retry-after": "1" } }, answer(JSON.stringify(EX)));
    const out = await G.extract("피곤해요", "profile");
    assert.deepEqual(out, EX); assert.equal(calls.length, 2);
  });
  await t("429가 계속되면 재시도는 1번뿐 → groq_rate_limited (retry-after 보존)", async () => {
    stub({ status: 429, headers: { "retry-after": "1" } }, { status: 429, headers: { "retry-after": "1", "x-ratelimit-remaining-tokens": "0" } });
    await assert.rejects(() => G.extract("x", "profile"), (e) => e.message === "groq_rate_limited" && e.retryAfter === 1 && e.limits.tokensLeft === "0");
    assert.equal(calls.length, 2);
  });
  await t("429(retry-after 30초)는 오래 기다리지 않고 바로 오류로 올려 agent가 안내하게 한다", async () => {
    stub({ status: 429, headers: { "retry-after": "30" } });
    await assert.rejects(() => G.extract("x", "profile"), (e) => e.message === "groq_rate_limited" && e.retryAfter === 30);
    assert.equal(calls.length, 1);
  });
  await t("401 → groq_auth, 네트워크 오류 → groq_network (키 값은 메시지에 없음)", async () => {
    stub({ status: 401 }); await assert.rejects(() => G.compose({ stage: "s", facts: "f", instruction: "i", userText: "u" }), (e) => e.message === "groq_auth" && !e.message.includes("gsk_"));
    globalThis.fetch = async () => { throw new Error("boom gsk_test_key_not_real"); };
    await assert.rejects(() => G.compose({ stage: "s", facts: "f", instruction: "i", userText: "u" }), (e) => e.message === "groq_network" && !e.message.includes("gsk_"));
  });
  await t("답변 생성: 확정 사실·근거를 보내고 앞뒤 공백 제거", async () => {
    stub(answer("  안녕하세요, 확인했어요.  "));
    const out = await G.compose({ stage: "result", profileText: "30대 여성", facts: "FACT_ABC", chunks: [{ title: "T", text: "근거 본문" }], userText: "전화 010-1234-5678", instruction: "요약" });
    assert.equal(out, "안녕하세요, 확인했어요.");
    const sent = JSON.stringify(calls[0].body.messages); assert.ok(sent.includes("FACT_ABC") && sent.includes("근거 본문")); assert.ok(!sent.includes("1234-5678"));
  });
  await t("라벨 사진: 이미지 모델 + data URL + json_object, 결과는 검증·정규화", async () => {
    stub(answer(JSON.stringify({ readable: true, productName: "비타민 D 제품", brand: "X", servingText: "1일 1정", ingredients: [{ name: "비타민 D", amount: "50", unit: "μg" }, { name: "", amount: 1, unit: "mg" }, { name: "아연", amount: "읽을수없음", unit: "mg" }], notes: "" })));
    const out = await G.readLabel("QUJDRA==", "image/jpeg");
    const c = calls[0];
    assert.equal(c.body.model, "qwen/qwen3.8-27b"); assert.equal(c.body.response_format.type, "json_object");
    const img = c.body.messages[1].content.find((p) => p.type === "image_url");
    assert.equal(img.image_url.url, "data:image/jpeg;base64,QUJDRA==");
    assert.equal(out.ingredients.length, 2); assert.equal(out.ingredients[0].amount, 50); assert.equal(out.ingredients[1].amount, 0);
  });
  await t("라벨 사진: JSON이 아닌 응답은 오류로 올려 agent가 직접 입력으로 안내하게 한다", async () => {
    stub(answer("죄송합니다 읽을 수 없습니다")); await assert.rejects(() => G.readLabel("QUJDRA==", "image/png"));
  });
  await t("키 확인: 모델 목록 조회(토큰 미사용), 인증 실패 문구", async () => {
    stub({ json: { data: [{ id: "openai/gpt-oss-120b" }, { id: "qwen/qwen3.8-27b" }] } });
    const ok = await G.testKey(); assert.equal(ok.ok, true); assert.equal(calls[0].url, "https://api.groq.com/openai/v1/models"); assert.equal(calls[0].method, "GET");
    stub({ status: 401 }); const bad = await G.testKey(); assert.equal(bad.ok, false); assert.match(bad.reason, /키가 올바르지/);
  });
} finally { globalThis.fetch = realFetch; }
console.log(`\n결과: ${pass} 통과, ${fail} 실패`);
process.exit(fail ? 1 : 0);
