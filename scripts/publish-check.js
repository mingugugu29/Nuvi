// 공개 저장소에 올리기 전 점검: API 키·비밀·개인정보가 들어 있으면 실패(종료 코드 1)한다.
// 사용법: node scripts/publish-check.js        (git이 추적 중이거나 새로 추가될 파일을 검사)
// 푸시 전에 자동으로 돌도록 .git/hooks/pre-push 에 연결해 두었다(`npm run install-hook`).
// 이 저장소가 공개이므로, 개인 식별 문구(이름·이메일 아이디·PC 계정명 등)는 이 파일이 아니라
// 커밋하지 않는 `.publish-denylist` 파일(한 줄에 하나)에 둔다. 이 파일에는 일반 패턴만 있다.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

// 허용(가짜 예시·자리표시자)
const ALLOW_EMAILS = [/noreply@anthropic\.com$/i, /@users\.noreply\.github\.com$/i, /^a\.b@c\.com$/i, /@example\.(com|test|org)$/i];
const ALLOW_PHONES = ["010-1234-5678", "0101234567"];
const ALLOW_SSN = ["990101-5123456"];
const PLACEHOLDER = /^(x+|\.{3,}|<.*>|your[_-]?.*|여기에.*|변경.*|example.*|test.*|beta-test-code|iso|.*(not_real|fake|dummy|placeholder|changeme).*)$/i;

const RULES = [
  { name: "Anthropic 키", re: /sk-ant-[A-Za-z0-9_-]{10,}/g, ok: (m) => /x{6,}|\.{3}/.test(m) },
  { name: "Groq 키", re: /gsk_[A-Za-z0-9]{20,}/g },
  { name: "Google API 키", re: /AIza[0-9A-Za-z_-]{20,}/g },
  { name: "GitHub 토큰", re: /(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g },
  { name: "개인 키(PEM)", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { name: "키/비밀 값 할당", re: /\b([A-Z][A-Z0-9_]*(?:API_KEY|ACCESS_CODE|SECRET|TOKEN|PASSWORD))\s*[=:]\s*["']?([^\s"'#]{6,})/g, ok: (m, g) => PLACEHOLDER.test(g[2]) || /process\.env|env\./.test(g[2]) || /[(){}]/.test(g[2]) /* 코드 표현식(함수 호출 등)은 값이 아님 */ },
  { name: "이메일", re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, ok: (m) => ALLOW_EMAILS.some((r) => r.test(m)) },
  { name: "전화번호", re: /\b0\d{1,2}-?\d{3,4}-?\d{4}\b/g, ok: (m) => ALLOW_PHONES.includes(m) },
  { name: "주민등록번호 형식", re: /\b\d{6}-[1-4]\d{6}\b/g, ok: (m) => ALLOW_SSN.includes(m) },
  { name: "내 PC 경로", re: /[A-Za-z]:\\Users\\[^\\\s]+/g },
];
const BAD_FILES = [/(^|\/)\.env($|\.(?!example))/, /google-services\.json$/, /GoogleService-Info\.plist$/, /serviceAccount[^/]*\.json$/, /firebase_options\.dart$/, /\.(pem|key|p12|jks|keystore)$/i, /(^|\/)node_modules\//];

const denyFile = path.join(root, ".publish-denylist");
const deny = fs.existsSync(denyFile) ? fs.readFileSync(denyFile, "utf8").split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith("#")) : [];
if (!deny.length) console.log("참고: .publish-denylist 가 없거나 비어 있어 개인 식별 문구(이름 등) 검사는 건너뜁니다.");

const files = [...new Set([
  ...git("ls-files", "-z").split("\0"),
  ...git("ls-files", "-z", "--others", "--exclude-standard").split("\0"),
])].filter(Boolean);

const problems = [];
const mask = (s) => (s.length <= 8 ? "***" : s.slice(0, 4) + "…(" + s.length + "자)");
for (const f of files) {
  if (BAD_FILES.some((r) => r.test(f))) { problems.push(`${f}: 올리면 안 되는 종류의 파일`); continue; }
  if (f === "package-lock.json") continue;
  const abs = path.join(root, f);
  let buf; try { buf = fs.readFileSync(abs); } catch { continue; }
  if (buf.includes(0)) continue; // 바이너리
  const lines = buf.toString("utf8").split(/\r?\n/);
  lines.forEach((line, i) => {
    for (const rule of RULES) {
      for (const m of line.matchAll(rule.re)) {
        if (rule.ok && rule.ok(m[0], m)) continue;
        problems.push(`${f}:${i + 1}: ${rule.name} 의심 → ${mask(m[0])}`);
      }
    }
    for (const d of deny) if (line.toLowerCase().includes(d.toLowerCase())) problems.push(`${f}:${i + 1}: 개인 식별 문구(denylist) 포함`);
  });
}

if (problems.length) {
  console.log(`\n✗ 공개 저장소에 올리면 안 될 수 있는 항목 ${problems.length}건 (값은 가려서 표시)`);
  for (const p of problems.slice(0, 60)) console.log("  - " + p);
  console.log("\n해결: 해당 줄을 지우거나 자리표시자로 바꾼 뒤 다시 실행하세요. 이미 커밋했다면 기록에서도 지워야 합니다.");
  process.exit(1);
}
console.log(`✓ 점검 통과: ${files.length}개 파일, 키·개인정보 의심 항목 없음`);
