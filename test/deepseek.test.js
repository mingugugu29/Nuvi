// DeepSeek 연동 단위 테스트: 실제 네트워크 없이 fetch 를 가짜로 바꿔 요청 모양과 오류 처리를 확인한다. 실행: npm run test:deepseek
process.env.LLM_PROVIDER = "deepseek";
process.env.GROQ_API_KEY = "gsk_other_key_not_real";
process.env.DEEPSEEK_API_KEY = "sk-test-fake-key";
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
  await t("공급자 선택: LLM_PROVIDER=deepseek 이면 Groq 키가 있어도 deepseek, 동의 화면 이름은 DeepSeek, 중국", () => {
    assert.equal(L.provider(), "deepseek"); assert.equal(L.providerLabel(), "DeepSeek, 중국"); assert.equal(L.llmAvailable(), true);
    process.env.LLM_PROVIDER = "groq"; assert.equal(L.provider(), "groq"); assert.equal(L.providerLabel(), "Groq, 미국");
    process.env.LLM_PROVIDER = ""; assert.equal(L.provider(), "groq"); // 자동: Groq 키가 있으면 Groq
    const g = process.env.GROQ_API_KEY; process.env.GROQ_API_KEY = ""; assert.equal(L.provider(), "deepseek"); // Groq 키만 없으면 DeepSeek
    process.env.DEEPSEEK_API_KEY = ""; assert.equal(L.provider(), "mock"); assert.equal(L.llmAvailable(), false);
    process.env.DEEPSEEK_API_KEY = "sk-test-fake-key"; process.env.GROQ_API_KEY = g; process.env.LLM_PROVIDER = "deepseek";
    process.env.LLM_PROVIDER = "deepseek"; process.env.DEEPSEEK_API_KEY = ""; assert.equal(L.provider(), "mock"); // 고른 공급자의 키가 없으면 모의
    process.env.DEEPSEEK_API_KEY = "sk-test-fake-key";
  });
  await t("추출: DeepSeek 주소·Bearer·모델, json_object(스키마 아님), max_tokens, 프롬프트에 JSON 안내, 한 번에 성공", async () => {
    stub(answer(JSON.stringify(EX)));
    const out = await G.extract("저는 28살이고 전화번호는 010-1234-5678 이메일 a.b@c.com 피곤해요", "profile");
    assert.deepEqual(out, EX); assert.equal(calls.length, 1);
    const c = calls[0];
    assert.equal(c.url, "https://api.deepseek.com/chat/completions"); assert.equal(c.method, "POST");
    assert.equal(c.headers.Authorization, "Bearer sk-test-fake-key");
    assert.equal(c.body.model, "deepseek-flash");
    assert.deepEqual(c.body.response_format, { type: "json_object" });
    assert.equal(c.body.max_tokens, 1000); assert.equal("max_completion_tokens" in c.body, false);
    assert.match(c.body.messages[0].content, /JSON/);
    const sent = JSON.stringify(c.body); assert.ok(!sent.includes("010-1234-5678") && !sent.includes("a.b@c.com"));
  });
  await t("답변 생성: max_tokens 사용, 모델은 DeepSeek 모델", async () => {
    stub(answer("  안녕하세요  "));
    const out = await G.compose({ stage: "s", facts: "f", instruction: "i", userText: "u" });
    assert.equal(out, "안녕하세요"); assert.equal(calls[0].body.max_tokens, 600); assert.equal(calls[0].body.model, "deepseek-flash");
  });
  await t("400이면 reasoning_effort 를 빼고 한 번 더 시도", async () => {
    stub({ status: 400, json: { error: { message: "bad" } } }, answer("네"));
    assert.equal(await G.compose({ stage: "s", facts: "f", instruction: "i", userText: "u" }), "네");
    assert.equal(calls.length, 2); assert.equal("reasoning_effort" in calls[1].body, false);
  });
  await t("응답이 공백뿐이면(JSON 아님) groq_empty 로 실패해 규칙·고정 문구로 대체된다", async () => {
    stub(answer("   "));
    await assert.rejects(() => G.extract("x", "profile"), (e) => e.message === "groq_empty");
  });
  await t("401 → groq_auth, 키 값은 오류 메시지에 없음", async () => {
    stub({ status: 401 }); await assert.rejects(() => G.compose({ stage: "s", facts: "f", instruction: "i", userText: "u" }), (e) => e.message === "groq_auth" && !e.message.includes("sk-"));
  });
  await t("라벨 사진 인식은 DeepSeek 에서 지원하지 않음(네트워크 호출 없음)", async () => {
    stub(answer("{}")); await assert.rejects(() => G.readLabel("AAAA", "image/jpeg"), (e) => e.message === "vision_unsupported"); assert.equal(calls.length, 0);
  });
  await t("연결 확인: /models 조회, 모델이 없으면 안내(DEEPSEEK_MODEL)", async () => {
    stub({ json: { data: [{ id: "deepseek-flash" }] } });
    let ok = await G.testKey(); assert.equal(ok.ok, true); assert.equal(calls[0].url, "https://api.deepseek.com/models"); assert.equal(calls[0].method, "GET"); assert.equal(ok.reason, undefined);
    stub({ json: { data: [{ id: "other" }] } });
    ok = await G.testKey(); assert.equal(ok.ok, true); assert.match(ok.reason, /DEEPSEEK_MODEL/);
  });
} finally { globalThis.fetch = realFetch; }
console.log(`\n결과: ${pass} 통과, ${fail} 실패`);
process.exit(fail ? 1 : 0);
