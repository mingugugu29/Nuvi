// 배포용 데이터 번들: MR_project의 근거 문서·시드 데이터를 mvp_chatbot/data/ 로 복사한다.
// 사용법: node scripts/sync-data.js          (복사)
//         node scripts/sync-data.js --check  (원본과 번들이 다르면 종료 코드 1)
// 원본이 없는 환경(배포 서버)에서는 아무것도 하지 않고 번들을 그대로 쓴다.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = {
  refs: path.resolve(root, "..", "..", "07_레퍼런스", "영양학_근거자료"),
  seed: path.resolve(root, "..", "nutrimind", "tools", "firestore_seed", "data"),
};
const EXT = { refs: ".md", seed: ".json" };
const check = process.argv.includes("--check");
let diffs = 0, copied = 0;

for (const [name, src] of Object.entries(SRC)) {
  if (!fs.existsSync(src)) { console.log(`[${name}] 원본 폴더 없음 → 번들을 그대로 사용`); continue; }
  const dst = path.join(root, "data", name);
  fs.mkdirSync(dst, { recursive: true });
  for (const f of fs.readdirSync(src).filter((f) => f.endsWith(EXT[name])).sort()) {
    const a = fs.readFileSync(path.join(src, f));
    const p = path.join(dst, f);
    const same = fs.existsSync(p) && Buffer.compare(a, fs.readFileSync(p)) === 0;
    if (same) continue;
    if (check) { diffs++; console.log(`다름: data/${name}/${f}`); } else { fs.writeFileSync(p, a); copied++; console.log(`복사: data/${name}/${f}`); }
  }
}
if (check) { console.log(diffs ? `원본과 다른 파일 ${diffs}개 — npm run sync-data 를 실행하세요.` : "번들이 원본과 같습니다."); process.exit(diffs ? 1 : 0); }
console.log(`완료: ${copied}개 파일 복사`);
