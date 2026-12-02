// LLM 공급자 선택(Groq / DeepSeek / 모의). 안전 판단은 rules.js가 하고, LLM은 이해와 말투만 맡는다.
//   LLM_PROVIDER=groq|deepseek|mock  (비우면: GROQ_API_KEY가 있으면 groq, 없고 DEEPSEEK_API_KEY가 있으면 deepseek, 둘 다 없으면 모의)
import * as G from "./llm_groq.js";
import { config, activeProvider } from "./env.js";
export { scrubPII } from "./pii.js";

export const provider = () => activeProvider();

export const llmAvailable = () => provider() !== "mock";
// 동의 화면에 보여줄 외부 서비스 이름 (실제로 보내는 곳과 같아야 한다)
export const providerLabel = () => ({ groq: "Groq, 미국", deepseek: "DeepSeek, 중국", mock: "외부 AI 서비스" }[provider()]);
export function resetClient() { G.resetClient(); }
export const testKey = () => G.testKey();
export const extract = (...a) => G.extract(...a);
export const compose = (...a) => G.compose(...a);
export const readLabel = (...a) => G.readLabel(...a);
export const modelName = () => { const c = config(); const p = provider(); return p === "groq" ? c.groqModel + " / " + c.groqVisionModel : p === "deepseek" ? c.deepseekModel : ""; };
