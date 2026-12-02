// LLM 공급자 선택(Groq / 모의). 안전 판단은 rules.js가 하고, LLM은 이해와 말투만 맡는다.
//   LLM_PROVIDER=groq|mock  (비우면: GROQ_API_KEY가 있으면 groq, 없으면 모의)
import * as G from "./llm_groq.js";
import { config } from "./env.js";
export { scrubPII } from "./pii.js";

export function provider() {
  const c = config();
  const want = (c.llmProvider || "").toLowerCase();
  if (want === "mock") return "mock"; // 테스트·강제 모의 모드
  return c.groqKey ? "groq" : "mock";
}

export const llmAvailable = () => provider() !== "mock";
// 동의 화면에 보여줄 외부 서비스 이름 (실제로 보내는 곳과 같아야 한다)
export const providerLabel = () => ({ groq: "Groq, 미국", mock: "외부 AI 서비스" }[provider()]);
export function resetClient() { G.resetClient(); }
export const testKey = () => G.testKey();
export const extract = (...a) => G.extract(...a);
export const compose = (...a) => G.compose(...a);
export const readLabel = (...a) => G.readLabel(...a);
export const modelName = () => { const c = config(); return provider() === "groq" ? c.groqModel + " / " + c.groqVisionModel : ""; };
