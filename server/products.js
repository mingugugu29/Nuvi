// 제품: 국내 신고 제품 조회 + 제공된 iHerb 성분표에서 확인 가능한 단일 성분 제품 매칭.
import fs from "node:fs";
import path from "node:path";
import { config, ROOT } from "./env.js";
import { driFor, mapIngredient } from "./rules.js";

const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "iherb_catalog.json"), "utf8")).products;
const names = { vitamin_d: /^비타민\s*d$/i, magnesium: /^마그네슘$/i, iron: /^철(?:분)?$/i, vitamin_c: /^비타민\s*c$/i, zinc: /^아연$/i };
const images = {
  "77548": "cgn/cgn01179/r/191.jpg", "77549": "cgn/cgn01180/r/202.jpg",
  "157227": "qnl/qnl59354/r/8.jpg", "162643": "qnl/qnl00194/r/8.jpg",
  "10481": "now/now01443/r/53.jpg", "89592": "cgn/cgn01347/r/265.jpg",
  "61864": "cgn/cgn00931/r/383.jpg", "61865": "cgn/cgn00932/r/298.jpg",
  "109006": "swv/swv11113/r/80.jpg",
};
export function matchCatalog(nutrient, sf, existing) {
  const d = driFor(nutrient, sf);
  if (!d || d.ul == null || !names[nutrient] || (existing[nutrient] || 0) >= d.ref) return [];
  return catalog.flatMap((p) => {
    const i = p.ingredients[0];
    if (p.ingredients.length !== 1 || i.type !== "성분" || !names[nutrient].test(i.name) || !/^(mg|mcg|μg)$/i.test(i.unit || "") || /어린이|키즈|베이비|프리네이탈|임산부|수유/.test(p.name)) return [];
    if (!/^\d+$/.test(p.id) || !new RegExp(`^https://kr\\.iherb\\.com/pr/[a-z0-9-]+/${p.id}/?$`, "i").test(p.url || "")) return [];
    const per = Number(i.amount), daily = Number(i.dailyAmount);
    if (!Number.isFinite(per) || per <= 0 || !Number.isFinite(daily) || daily <= 0) return [];
    const amount = Math.max(per, daily);
    const mapped = mapIngredient(i.name, amount, i.unit);
    if (!mapped || mapped.id !== nutrient || mapped.amount == null || (existing[nutrient] || 0) + mapped.amount > d.ul) return [];
    return [{ id: p.id, name: p.name, url: p.url, image: images[p.id] ? "https://cloudinary.images-iherb.com/image/upload/f_auto,q_auto:eco/images/" + images[p.id] : null, serving: p.serving, amount: mapped.amount, unit: d.unit, total: (existing[nutrient] || 0) + mapped.amount, ul: d.ul }];
  }).sort((a, b) => a.amount - b.amount || Number(a.id) - Number(b.id)).slice(0, 2);
}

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

// 사진 없이 시험할 때 쓰는 예시 라벨 (키가 없거나 시연용)
export const SAMPLE_LABELS = {
  multi: { productName: "예시 종합비타민", brand: "예시", servingText: "1일 1회 1정", readable: true, ingredients: [{ name: "비타민 D", amount: 25, unit: "μg" }, { name: "비타민 B12", amount: 10, unit: "μg" }, { name: "비타민 C", amount: 100, unit: "mg" }, { name: "아연", amount: 8.5, unit: "mg" }, { name: "엽산", amount: 400, unit: "μg" }, { name: "마그네슘", amount: 50, unit: "mg" }], notes: "예시 라벨" },
  highd: { productName: "예시 고함량 비타민 D", brand: "예시", servingText: "1일 1캡슐", readable: true, ingredients: [{ name: "비타민 D3", amount: 5000, unit: "IU" }], notes: "예시 라벨" },
  sleep: { productName: "예시 수면 보조제", brand: "예시", servingText: "1일 1정", readable: true, ingredients: [{ name: "멜라토닌", amount: 3, unit: "mg" }, { name: "마그네슘", amount: 100, unit: "mg" }], notes: "예시 라벨" },
};
