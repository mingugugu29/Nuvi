// LLM 공급자 선택(Groq / Anthropic / 모의). 안전 판단은 rules.js가 하고, LLM은 이해와 말투만 맡는다.
//   LLM_PROVIDER=groq|anthropic  (비우면: GROQ_API_KEY가 있으면 groq, 없고 ANTHROPIC_API_KEY가 있으면 anthropic, 둘 다 없으면 모의)
import * as A from "./llm_anthropic.js";
import * as G from "./llm_groq.js";
import { config } from "./env.js";
export { scrubPII } from "./pii.js";

export function provider() {
  const c = config();
  const want = (c.llmProvider || "").toLowerCase();
  if (want === "mock") return "mock"; // 테스트·강제 모의 모드
  if (want === "anthropic") return c.anthropicKey ? "anthropic" : "mock";
  if (want === "groq") return c.groqKey ? "groq" : "mock";
  if (c.groqKey) return "groq";
  if (c.anthropicKey) return "anthropic";
  return "mock";
}
const impl = () => (provider() === "groq" ? G : A);

export const llmAvailable = () => provider() !== "mock";
// 동의 화면에 보여줄 외부 서비스 이름 (실제로 보내는 곳과 같아야 한다)
export const providerLabel = () => ({ groq: "Groq, 미국", anthropic: "Anthropic, 국외", mock: "외부 AI 서비스" }[provider()]);
export function resetClient() { A.resetClient(); G.resetClient(); }
export const testKey = () => impl().testKey();
export const extract = (...a) => impl().extract(...a);
export const compose = (...a) => impl().compose(...a);
export const readLabel = (...a) => impl().readLabel(...a);
export const modelName = () => { const c = config(); return provider() === "groq" ? c.groqModel + " / " + c.groqVisionModel : provider() === "anthropic" ? c.model : ""; };
