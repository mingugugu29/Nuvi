// .env 로더 (의존성 없이). 이미 설정된 환경변수는 덮어쓰지 않는다.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, "..");

export function loadEnv() {
  const file = path.join(ROOT, ".env");
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const key = m[1];
    let val = m[2].replace(/^["']|["']$/g, "");
    if (process.env[key] === undefined || process.env[key] === "") process.env[key] = val;
  }
}

export const config = () => ({
  anthropicKey: process.env.ANTHROPIC_API_KEY || "",
  groqKey: process.env.GROQ_API_KEY || "",
  foodsafetyKey: process.env.FOODSAFETY_API_KEY || "",
  llmProvider: process.env.LLM_PROVIDER || "",
  photoEnabled: process.env.PHOTO_ENABLED === "1", // 라벨 사진 인식(보류 중). 1로 켜면 사진 업로드·판독 흐름이 다시 나타난다
  model: process.env.LLM_MODEL || "claude-opus-5-5",            // Anthropic 사용 시
  groqModel: process.env.GROQ_MODEL || "openai/gpt-oss-120b",     // Groq 텍스트(구조화 추출·답변)
  groqVisionModel: process.env.GROQ_VISION_MODEL || "qwen/qwen3.8-27b", // Groq 이미지(라벨 사진, 프리뷰 모델)
  port: Number(process.env.PORT || 8787),
});

// 데이터 위치: 배포용 번들(data/)이 있으면 그것을 쓰고, 없으면 MR_project 원본 폴더를 쓴다.
// 번들은 `npm run sync-data`로 만든다. 번들이 있어야 mvp_chatbot 폴더만으로 서버가 동작한다.
const bundled = { refDir: path.join(ROOT, "data", "refs"), seedDir: path.join(ROOT, "data", "seed") };
const source = {
  refDir: path.resolve(ROOT, "..", "..", "07_레퍼런스", "영양학_근거자료"),
  seedDir: path.resolve(ROOT, "..", "nutrimind", "tools", "firestore_seed", "data"),
};
export const DATA = {
  refDir: fs.existsSync(bundled.refDir) ? bundled.refDir : source.refDir,
  seedDir: fs.existsSync(bundled.seedDir) ? bundled.seedDir : source.seedDir,
};
