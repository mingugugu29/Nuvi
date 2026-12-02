// 외부 AI 서비스로 보내기 전에 식별정보 가리기 (전화번호·이메일·주민번호). 공급자와 무관하게 공통 사용.
export function scrubPII(text) {
  return String(text || "")
    .replace(/\b\d{6}\s*-?\s*[1-8]\d{6}\b/g, "[주민번호]")
    .replace(/\b01[016789][-\s]?\d{3,4}[-\s]?\d{4}\b/g, "[전화번호]")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[이메일]");
}
