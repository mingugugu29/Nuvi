// 제품: (1) 사진에서 읽은 제품명으로 국내 신고 제품 조회 (식품안전나라 I0030)
//       (2) 추천 성분에 맞는 예시 제품 (실제 카탈로그는 R3, 지금은 예시 데이터)
import { config } from "./env.js";

// 식품안전나라 Open API: http://openapi.foodsafetykorea.go.kr/api/{key}/I0030/json/{start}/{end}/PRDLST_NM={이름}
// 응답 필드(공개 샘플로 확인): PRDLST_NM 품목명, BSSH_NM 업소명, PRDLST_REPORT_NO 신고번호, PRIMARY_FNCLTY 주된 기능성,
// NTK_MTHD 섭취방법, IFTKN_ATNT_MATR_CN 섭취 주의사항, RAWMTRL_NM 원재료. 이름 검색 파라미터는 키 발급 후 실제 응답으로 확인 필요.
export async function searchDomestic(productName) {
  const key = config().foodsafetyKey;
  if (!key) return { status: "no_key", items: [] };
  const name = String(productName || "").trim();
  if (!name) return { status: "no_name", items: [] };
  const url = `http://openapi.foodsafetykorea.go.kr/api/${encodeURIComponent(key)}/I0030/json/1/5/PRDLST_NM=${encodeURIComponent(name)}`;
  try {
    const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(url, { signal: ctrl.signal }); clearTimeout(timer);
    const j = await res.json();
    const body = j && j.I0030; const code = (body && body.RESULT && body.RESULT.CODE) || (j && j.RESULT && j.RESULT.CODE) || "";
    const rows = (body && body.row) || [];
    if (!rows.length && code && code !== "INFO-200" && code !== "INFO-000") return { status: "error", items: [], error: code };
    return {
      status: rows.length ? "found" : "not_found",
      items: rows.slice(0, 3).map((r) => ({ name: r.PRDLST_NM, company: r.BSSH_NM, reportNo: r.PRDLST_REPORT_NO, function: r.PRIMARY_FNCLTY, howToTake: r.NTK_MTHD, caution: r.IFTKN_ATNT_MATR_CN })),
    };
  } catch (e) {
    return { status: "error", items: [], error: e.name };
  }
}

// 예시 제품 — 실제 판매 제품 아님 (PRD R3 전까지)
export const SAMPLE_PRODUCTS = {
  vitamin_d: { name: "비타민 D3 25 μg (1,000 IU)", per: 25 },
  vitamin_b12: { name: "비타민 B12 25 μg", per: 25 },
  magnesium: { name: "마그네슘 200 mg", per: 200 },
  vitamin_c: { name: "비타민 C 500 mg", per: 500 },
  zinc: { name: "아연 8 mg", per: 8 },
  omega_3: { name: "오메가-3 EPA+DHA 500 mg", per: 500 },
};

// 사진 없이 시험할 때 쓰는 예시 라벨 (키가 없거나 시연용)
export const SAMPLE_LABELS = {
  multi: { productName: "예시 종합비타민", brand: "예시", servingText: "1일 1회 1정", readable: true, ingredients: [{ name: "비타민 D", amount: 25, unit: "μg" }, { name: "비타민 B12", amount: 10, unit: "μg" }, { name: "비타민 C", amount: 100, unit: "mg" }, { name: "아연", amount: 8.5, unit: "mg" }, { name: "엽산", amount: 400, unit: "μg" }, { name: "마그네슘", amount: 50, unit: "mg" }], notes: "예시 라벨" },
  highd: { productName: "예시 고함량 비타민 D", brand: "예시", servingText: "1일 1캡슐", readable: true, ingredients: [{ name: "비타민 D3", amount: 5000, unit: "IU" }], notes: "예시 라벨" },
  sleep: { productName: "예시 수면 보조제", brand: "예시", servingText: "1일 1정", readable: true, ingredients: [{ name: "멜라토닌", amount: 3, unit: "mg" }, { name: "마그네슘", amount: 100, unit: "mg" }], notes: "예시 라벨" },
};
