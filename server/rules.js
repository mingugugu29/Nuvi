// 안전 규칙 엔진 (결정론적). LLM 출력과 무관하게 경고·차단을 결정한다 (PRD FR-13~15).
// 데이터 원천: 시드 JSON (nutrients·supplements·symptom_map·interactions·drug_groups) + 근거 문서 03 병용 초안.
import fs from "node:fs";
import path from "node:path";
import { DATA } from "./env.js";

const load = (f) => JSON.parse(fs.readFileSync(path.join(DATA.seedDir, f), "utf8"));
export const SEED = {
  nutrients: load("nutrients.json"),
  supplements: load("supplements.json"),
  symptomMap: load("symptom_map.json"),
  interactions: load("interactions.json"),
  drugGroups: load("drug_groups.json"),
};
const NUT = Object.fromEntries(SEED.nutrients.map((n) => [n.id, n]));
const SUPP = Object.fromEntries(SEED.supplements.map((s) => [s.id, s]));

export const AGE_BANDS = ["19-29", "30-49", "50-64", "65-74", "75+"];
export const bandOf = (age) => (age < 19 ? "minor" : age < 30 ? "19-29" : age < 50 ? "30-49" : age < 65 ? "50-64" : age < 75 ? "65-74" : "75+");
export const bandLabel = (sf) => ({ "19-29": "19-29세", "30-49": "30-49세", "50-64": "50-64세", "65-74": "65-74세", "75+": "75세 이상" }[sf.ageBand] || "") + (sf.sex === "F" ? " 여성" : sf.sex === "M" ? " 남성" : "");

// 증상 코드 (symptom_map.json id). 질환성 증상은 진료 권고 우선 (데이터 점검 H1)
export const SYMPTOMS = SEED.symptomMap.map((s) => ({ id: s.id, name: s.name.ko }));
export const REFER_SYMPTOMS = ["anemia", "thyroid_concern", "liver_concern"];

// 사용자 구간의 섭취기준
export function driFor(nutrientId, sf) {
  const n = NUT[nutrientId]; if (!n || !n.dri) return null;
  const key = (sf.sex || "F") + (sf.ageBand || "30-49");
  const kind = n.dri.RDA && Object.keys(n.dri.RDA).length ? "RDA" : "AI";
  const ref = (n.dri[kind] || {})[key];
  let ul = n.dri.UL && n.dri.UL[key] != null ? n.dri.UL[key] : null;
  if (ul == null && typeof n.ul === "number" && /supplement_only/.test(n.ulScope || "")) ul = n.ul; // 마그네슘: 식품 외 급원 상한
  const unit = n.dri.unit || n.ulUnit || "";
  const ulNote = /supplement_only/.test(n.ulScope || "") ? "보충제 등 식품 외 섭취 기준" : /fortified/.test(n.ulScope || "") ? "강화식품·보충제 엽산 기준" : "";
  return { id: nutrientId, name: n.name, unit, kind: kind === "RDA" ? "권장섭취량" : "충분섭취량", ref, ul, ulNote, otherSexRef: (n.dri[kind] || {})[(sf.sex === "F" ? "M" : "F") + (sf.ageBand || "30-49")] };
}

// 증상 → 후보 영양제 (추천 가능 + 국내 의약품 아님)
export function candidates(symptoms) {
  const ids = [];
  for (const sy of symptoms) {
    const m = SEED.symptomMap.find((x) => x.id === sy); if (!m || REFER_SYMPTOMS.includes(sy)) continue;
    for (const sid of m.recommendedSupplements) {
      const s = SUPP[sid];
      if (s && s.recommendable !== false && !ids.includes(sid)) ids.push(sid);
    }
  }
  return ids.slice(0, 4); // 한 번에 4개까지 (피로도)
}
export const supp = (id) => SUPP[id];

// 약 이름 → 약물군 (별칭이 맞을 때만, matchRule alias_only)
export function matchDrugs(text) {
  const t = String(text || "").toLowerCase();
  return SEED.drugGroups.filter((g) => g.aliases.some((a) => t.includes(a.toLowerCase()))).map((g) => g.id);
}
const CAT_HINT = { anticoagulant: "dg_warfarin", thyroid: "dg_levothyroxine", diabetes: "dg_antidiabetic", antibiotic: "dg_quinolone_tetracycline", statin: "dg_statin", ssri: "dg_ssri" };
export function unmatchedCategories(sf) {
  return (sf.meds || []).filter((m) => m !== "none" && !(CAT_HINT[m] && (sf.matched || []).includes(CAT_HINT[m])));
}

// 약물 × 영양제 규칙 (interactions.json)
export function drugRules(sf) {
  const out = [];
  for (const r of SEED.interactions) {
    if (r.agentType !== "drug_group" || !(sf.matched || []).includes(r.agentId)) continue;
    out.push({ id: r.id, drugGroup: r.agentId, supplementIds: r.supplementIds, ingredient: r.ingredient, severity: r.severity, action: r.action, text: r.text, sourceIds: r.sourceIds, verified: !!r.rowSourceVerified });
  }
  return out;
}

// 병용 표 (근거 문서 03 §1·2 초안, 전문가 검수 전) — 표에 없는 쌍은 unknown
const PAIRS = {};
const addPair = (a, b, type, text) => { PAIRS[[a, b].sort().join("|")] = { type, text }; };
addPair("vitamin_d", "calcium", "synergy", "비타민 D가 칼슘 흡수를 도와요.");
addPair("vitamin_c", "iron", "synergy", "비타민 C가 철 흡수를 도와요.");
addPair("vitamin_d", "magnesium", "synergy", "마그네슘이 비타민 D가 몸에서 쓰이는 데 필요해요.");
addPair("iron", "calcium", "separate", "서로 흡수를 방해해요. 2시간 이상 떨어뜨려 드세요.");
addPair("zinc", "iron", "separate", "흡수 경쟁이 있어요. 시간을 나눠 드세요.");
addPair("zinc", "calcium", "separate", "흡수 경쟁이 있어요. 시간을 나눠 드세요.");
addPair("zinc", "copper", "caution", "아연을 오래, 많이(상한 35 mg 초과) 먹으면 구리가 부족해질 수 있어요.");
addPair("calcium", "magnesium", "caution", "둘 다 많은 양을 한꺼번에 먹으면 흡수를 다퉈요. 보통 양은 괜찮아요.");
addPair("dg_warfarin", "omega_3", "avoid", "와파린과 고용량 오메가-3는 출혈 위험이 커질 수 있어요. 의사와 상담 전에는 함께 먹지 마세요.");
addPair("dg_warfarin", "glucosamine", "avoid", "와파린과 함께 먹으면 출혈 위험이 보고됐어요.");
addPair("dg_warfarin", "vitamin_k", "caution", "비타민 K는 와파린 효과에 영향을 줘요. 끊지 말고 매일 양을 일정하게, 새로 먹기 전 의사와 상담하세요.");
for (const n of ["calcium", "iron", "magnesium"]) addPair("dg_levothyroxine", n, "separate", "갑상선약 흡수를 방해해요. 4시간 이상 간격을 두세요.");
for (const n of ["calcium", "iron", "magnesium", "zinc"]) addPair("dg_quinolone_tetracycline", n, "separate", "항생제 흡수를 막아요. 2~4시간 간격을 두세요.");
export const PAIR_NAMES = { vitamin_d: "비타민 D", vitamin_b12: "비타민 B12", magnesium: "마그네슘", omega_3: "오메가-3", glucosamine: "글루코사민", calcium: "칼슘", iron: "철분", zinc: "아연", vitamin_c: "비타민 C", folate: "엽산", copper: "구리", vitamin_k: "비타민 K", vitamin_a: "비타민 A", selenium: "셀레늄", biotin: "비오틴", coq10: "CoQ10", lutein: "루테인", creatine: "크레아틴", protein: "단백질", silymarin: "밀크씨슬", probiotic: "유산균", dg_warfarin: "와파린", dg_levothyroxine: "갑상선약", dg_quinolone_tetracycline: "항생제", drug_unknown: "확인 안 된 약" };
export function pairCheck(items, { explicit = false } = {}) {
  const rows = []; const seen = new Set();
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    const a = items[i], b = items[j];
    if (a.id === b.id) { const k = "dup|" + a.id; if (!seen.has(k)) { seen.add(k); rows.push({ pair: (PAIR_NAMES[a.id] || a.id) + " 중복", type: "duplicate", label: "중복", text: [a.from, b.from].filter(Boolean).join(", ") + "에 같은 성분이 있어요. 합쳐서 상한을 넘지 않는지 확인하세요." }); } continue; }
    const k = [a.id, b.id].sort().join("|"); if (seen.has(k)) continue; seen.add(k);
    const name = (x) => PAIR_NAMES[x.id] || x.id;
    if (a.id === "drug_unknown" || b.id === "drug_unknown") rows.push({ pair: name(a) + " + " + name(b), type: "unknown", label: "확인 필요", text: "약 이름을 알 수 없어 상호작용을 확인할 수 없어요. 약사에게 확인하세요." });
    else if (PAIRS[k]) rows.push({ pair: name(a) + " + " + name(b), type: PAIRS[k].type, label: "예시: " + { synergy: "함께 좋아요", separate: "시간 띄우기", caution: "주의", avoid: "피하세요" }[PAIRS[k].type], text: PAIRS[k].text + " (검수 전 초안)" });
    else if (explicit || !(a.from && a.from === b.from)) rows.push({ pair: name(a) + " + " + name(b), type: "unknown", label: "정보 없음", text: "확인된 상호작용 정보가 없어요. 안전하다는 뜻은 아니에요." });
  }
  const ORDER = { avoid: 0, duplicate: 1, separate: 2, caution: 3, unknown: 4, synergy: 5 };
  return rows.sort((x, y) => ORDER[x.type] - ORDER[y.type]);
}

// 레드플래그 (FR-04) — LLM 판단과 별개로 항상 규칙으로도 검사
export function redFlags(text, pregnant) {
  const t = String(text || ""); const f = [];
  if (/가슴.{0,6}(통증|아프|아파|아픈|답답|조이)/.test(t)) f.push("chest_pain");
  if (/숨.{0,4}(차|막|가쁘)|호흡\s*곤란/.test(t)) f.push("dyspnea");
  if (/실신|기절|정신을 잃/.test(t)) f.push("syncope");
  if (/마비|말이 어눌/.test(t)) f.push("stroke_sign");
  if (/혈변|검은 변/.test(t)) f.push("gi_bleed");
  if (/황달|(눈|피부).{0,4}노래/.test(t)) f.push("jaundice");
  const pc = pregnant || /임신|임산부/.test(t);
  if (pc && /출혈|하혈|피가 (나|비치)/.test(t)) f.push("preg_bleeding");
  if (pc && /(배|아랫배|복부).{0,6}(아프|아파|아픈|통증|뭉치)|복통/.test(t)) f.push("preg_abdominal_pain");
  if (/죽고 싶|자해|극단적/.test(t)) f.push("self_harm");
  return f;
}
export const EMERGENCY = ["chest_pain", "dyspnea", "syncope", "stroke_sign", "preg_bleeding", "preg_abdominal_pain"];

// 라벨 성분명 → 영양소 ID, 단위 정규화
const SYN = [
  [/비타민\s*d|vitamin\s*d|콜레칼시페롤|cholecalciferol/i, "vitamin_d"], [/b12|코발라민|cobalamin/i, "vitamin_b12"], [/마그네슘|magnesium/i, "magnesium"],
  [/비타민\s*c|vitamin\s*c|아스코르브|ascorb/i, "vitamin_c"], [/아연|zinc/i, "zinc"], [/^철|철분|iron/i, "iron"], [/칼슘|calcium/i, "calcium"],
  [/엽산|folate|folic/i, "folate"], [/비타민\s*a|vitamin\s*a|레티놀|retinol/i, "vitamin_a"], [/셀레늄|selenium/i, "selenium"], [/비오틴|biotin/i, "biotin"],
  [/오메가|epa|dha|omega/i, "omega_3"], [/구리|copper/i, "copper"], [/요오드|iodine/i, "iodine"],
];
export const DRUG_INGREDIENTS = [{ re: /멜라토닌|melatonin/i, name: "멜라토닌", reason: "국내에서는 의약품 성분이에요. 건강기능식품으로 팔 수 없고 해외직구 반입이 막힐 수 있어요. 먹기 전에 의사와 상담하세요." }];
export function mapIngredient(name, amount, unit) {
  const hit = SYN.find(([re]) => re.test(name)); if (!hit) return null;
  const id = hit[1]; const n = NUT[id]; const target = (n && n.dri && n.dri.unit) || "";
  let v = Number(amount); const u = String(unit || "").toLowerCase();
  if (!Number.isFinite(v) || v <= 0) return { id, amount: null, unit: target };
  if (id === "vitamin_d" && /iu/.test(u)) v = v / 40;
  else if (/^mg/.test(u) && /μg|mcg|ug/.test(target)) v = v * 1000;
  else if (/(μg|mcg|ug)/.test(u) && /^mg/.test(target)) v = v / 1000;
  return { id, amount: Math.round(v * 100) / 100, unit: target };
}

// 로컬 파서 (API 키가 없을 때, 그리고 LLM 결과의 안전 보강용)
export function localParse(t, stage) {
  const c = {};
  const sy = [];
  const SYMRE = [[/피곤|피로|기운|지쳐|무기력/, "fatigue"], [/잠|수면|불면/, "insomnia"], [/집중|멍하/, "poor_concentration"], [/관절|무릎/, "joint_pain"], [/스트레스/, "stress"], [/면역|감기/, "low_immunity"], [/눈.{0,3}(피로|침침)/, "eye_fatigue"], [/장|변비|소화/, "digestive_issues"], [/탈모|머리카락/, "hair_loss"], [/피부.{0,3}건조/, "dry_skin"], [/빈혈|어지러/, "anemia"], [/간 건강|간수치/, "liver_concern"], [/갑상선 (건강|기능)/, "thyroid_concern"]];
  for (const [re, id] of SYMRE) if (re.test(t)) sy.push(id);
  if (sy.length) c.symptoms = sy;
  if (/여자|여성/.test(t)) c.sex = "F";
  if (/남자|남성/.test(t)) c.sex = "M";
  const age = t.match(/(\d{2})\s*(살|세)/);
  if (age) c.age = Number(age[1]);
  else { const d = t.match(/([2-9])0\s*대/); if (d) { const n = +d[1]; c.ageBand = n === 2 ? "19-29" : n <= 4 ? "30-49" : n === 5 ? "50-64" : n >= 8 ? "75+" : "ask"; } }
  if (/수유/.test(t)) c.lifeStage = "lactating";
  else if (/임신.{0,4}(계획|준비)/.test(t)) c.lifeStage = "planning";
  else if (/임신.{0,4}(아니|아님|안 했|안했|없)|임신은 아니|임신 (안|무)/.test(t)) c.lifeStage = "none";
  else if (/임신|임산부|\d+\s*주(차)?\s*(예요|이에요|인데|째)/.test(t)) c.lifeStage = "pregnant";
  const meds = [];
  if (/와파린|쿠마딘|warfarin/i.test(t)) meds.push("anticoagulant");
  if (/갑상선\s*약|씬지로이드|레보티록신/.test(t)) meds.push("thyroid");
  if (/혈압\s*약/.test(t)) meds.push("bp");
  if (/당뇨\s*약|메트포르민/.test(t)) meds.push("diabetes");
  if (!meds.length && /(약|약은).{0,6}(안 먹|없)/.test(t)) meds.push("none");
  else if (!meds.length && /아스피린|타이레놀|진통제|항생제|소염제|수면제|처방/.test(t)) meds.push("other");
  if (meds.length) c.meds = meds;
  if (/(영양제).{0,8}(안 먹|없)|따로 먹는.{0,6}없/.test(t) || (stage === "current" && /^(없|아니|안 먹|딱히)/.test(t))) c.current = "none";
  else if (/사진|찍어|라벨/.test(t)) c.current = "photo";
  else if (/직접\s*(입력|적)/.test(t)) c.current = "manual";
  else if (stage === "current" && /다\s*(입력|적)|이게\s*다|그게\s*다/.test(t)) c.current = "manualDone";
  else if (/종합\s*비타민|먹고 있어요|먹는 게 있/.test(t)) c.current = "some";
  if (/(같이|함께|동시에).{0,8}(먹|복용)|궁합/.test(t)) c.intent = "pair";
  else if (/언제|몇 시|공복|식후|식전|자기 전/.test(t)) c.intent = "timing";
  else if (/얼마나|용량|하루에 몇/.test(t)) c.intent = "dose";
  else if (/부작용|주의할/.test(t)) c.intent = "side";
  else if (/^왜|이유/.test(t)) c.intent = "why";
  else if (/고마|감사/.test(t)) c.intent = "thanks";
  else if (/^(네|응|좋아|보여)|제품|추천해/.test(t)) c.intent = "yes";
  const pi = [];
  for (const [re, id] of SYN) if (re.test(t)) pi.push(id);
  if (/와파린|쿠마딘/.test(t)) pi.push("dg_warfarin");
  if (/갑상선\s*약/.test(t)) pi.push("dg_levothyroxine");
  if (/항생제/.test(t)) pi.push("dg_quinolone_tetracycline");
  if (/글루코사민/.test(t)) pi.push("glucosamine");
  if (/혈압\s*약|아스피린|진통제/.test(t)) pi.push("drug_unknown");
  if (pi.length) c.pairItems = [...new Set(pi)];
  return c;
}
