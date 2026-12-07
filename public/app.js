// 클라이언트: 채팅 + A2UI v1.0 렌더러(앱 전용 카탈로그 urn:nutrimind:a2ui:catalog:v1)
// 사용자 입력은 모두 textContent로 넣는다 (innerHTML 금지).
import { icon } from "/icons.js";
const $ = (s) => document.querySelector(s);
const chat = $("#chat"), quickEl = $("#quick"), input = $("#input"), devlog = $("#devlog");
let sessionId = null;
const surfaces = new Map(); // surfaceId → { comps, model, active, el, sendDataModel }
const basket = new Map(); // 영양소 ID → 담은 실제 제품 ID
// 이용 통계(GTM dataLayer). 대화 원문·증상·약 이름·프로필 값은 절대 담지 않는다: 이벤트 이름과 내부 코드(제품·영양소 ID)만 보낸다.
// 동의 기본값은 index.html에서 거부이고, 동의 카드의 (선택) 항목을 체크해야 granted 로 바뀐다.
function track(event, params = {}) { (window.dataLayer = window.dataLayer || []).push({ event, ...params }); }
function grantAnalytics() { if (typeof window.gtag === "function") window.gtag("consent", "update", { analytics_storage: "granted" }); }

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return e;
}
const scroll = () => { chat.scrollTop = chat.scrollHeight; };
// 새 답변이 길어도 맨 아래로 내리지 않고, 새 답변이 시작되는 곳이 보이게 맞춘다 (2차 수정 1: 응답 시작점을 놓치는 문제)
function scrollToNew(oldKids) {
  const first = [...chat.children].find((k) => !oldKids.has(k));
  if (!first) { scroll(); return; }
  const top = first.getBoundingClientRect().top - chat.getBoundingClientRect().top + chat.scrollTop - 8;
  chat.scrollTop = Math.max(0, top);
}

// ---------- 데이터 바인딩 ----------
const getPath = (o, p) => p.split("/").filter(Boolean).reduce((a, k) => (a == null ? undefined : a[k]), o);
function setPath(o, p, v) { const ks = p.split("/").filter(Boolean); let a = o; ks.slice(0, -1).forEach((k) => { if (a[k] == null || typeof a[k] !== "object") a[k] = {}; a = a[k]; }); a[ks[ks.length - 1]] = v; }
function resolve(v, model) {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    if (v["@path"]) return getPath(model, v["@path"]);
    const o = {}; for (const k of Object.keys(v)) o[k] = resolve(v[k], model); return o;
  }
  return v;
}
function dataModels() { const o = {}; for (const [id, s] of surfaces) if (s.active && s.sendDataModel) o[id] = s.model; return o; }

// ---------- 서버 호출 ----------
let csrf = "";
// 접근 코드(베타): 서버가 요구하면 한 번 물어보고 이 탭(세션 저장소)에만 기억한다.
const getCode = () => { try { return sessionStorage.getItem("nv_code") || ""; } catch { return ""; } };
const setCode = (c) => { try { sessionStorage.setItem("nv_code", c); } catch { /* 저장 불가 환경은 매번 묻는다 */ } };
const ERR_TEXT = {
  access_required: "접근 코드가 맞지 않아요. 새로고침해서 다시 입력해 주세요.",
  too_many_attempts: "코드를 여러 번 틀렸어요. 잠시 후 다시 시도해 주세요.",
  rate_limited: "요청이 너무 많아요. 1분쯤 뒤에 다시 시도해 주세요.",
  photo_limit: "오늘 보낼 수 있는 사진 수를 넘었어요. 직접 입력으로 이어가 주세요.",
  daily_cap: "오늘 베타 사용 한도에 도달했어요. 내일 다시 이용해 주세요.",
  session_not_found: "대화가 만료되었어요. '대화 지우기'를 눌러 새로 시작해 주세요.",
};
async function api(method, path, payload, retried = false) {
  const headers = { "Content-Type": "application/json" };
  if (csrf && path.startsWith("/api/settings")) headers["X-CSRF-Token"] = csrf;
  const code = getCode(); if (code) headers["X-Access-Code"] = code;
  const r = await fetch(path, { method, headers, body: payload ? JSON.stringify(payload) : undefined });
  if (!r.ok) {
    const err = (await r.json().catch(() => ({}))).error || String(r.status);
    if (err === "access_required" && !retried && !path.startsWith("/api/settings")) {
      const c = window.prompt("베타 접근 코드를 입력해 주세요", ""); // 코드를 받은 사람만 사용할 수 있어요
      if (c) { setCode(c.trim()); return api(method, path, payload, true); }
    }
    throw new Error(ERR_TEXT[err] || err);
  }
  return r.json();
}
async function start() {
  chat.textContent = ""; surfaces.clear(); basket.clear(); quickEl.textContent = ""; devlog.textContent = "";
  const r = await api("POST", "/api/session");
  try { const h = await api("GET", "/api/health"); const cam = document.querySelector("label.iconbtn"); if (cam) cam.hidden = !h.photo; } catch { /* 표시 실패는 무시 */ }
  sessionId = r.sessionId; setMode(r.mode); play(r.events);
}
// 표지 → 채팅 화면: 표지를 옆으로 밀어내고 동의 카드 첫 항목으로 포커스를 옮긴다
function enterChat() {
  const c = $("#cover"); c.classList.add("gone"); c.setAttribute("inert", "");
  setTimeout(() => { c.hidden = true; const first = chat.querySelector(".surface input:not([disabled])"); if (first) first.focus({ preventScroll: true }); }, 450);
}
function setMode(m) { const e = $("#mode"); e.textContent = m === "llm" ? "AI 연결됨" : "모의 모드 (API 키 없음)"; e.className = "mode " + (m === "llm" ? "llm" : ""); }
async function withTyping(fn) {
  const t = el("div", { class: "typing" }, el("img", { class: "tav", src: "/assets/nuvi-avatar.png", alt: "", width: 26, height: 26 }), "답을 준비하고 있어요…"); chat.append(t); scroll();
  try { const r = await fn(); t.remove(); setMode(r.mode); play(r.events); }
  catch (e) { t.remove(); chat.append(el("div", { class: "bubble agent" }, /[가-힣]/.test(e.message) ? e.message : "연결에 문제가 있어요. 잠시 후 다시 시도해 주세요. (" + e.message + ")")); scroll(); }
}
function sendText(text) {
  const t = String(text || "").trim(); if (!t) return;
  track("chat_message"); // 내용은 보내지 않는다
  chat.append(el("div", { class: "bubble user" }, t)); input.value = ""; quickEl.textContent = "";
  withTyping(() => api("POST", "/api/chat", { sessionId, text: t, dataModels: dataModels() }));
}
// "모두 동의하고 시작하기": 누르면 세 동의 항목을 모두 체크한 것으로 보고 바로 시작한다. 체크 상태는 카드에 그대로 보인다.
function agreeAll(s) { for (const k of ["health", "ai", "analytics"]) setPath(s.model, "/consent/" + k, true); }
function sendAction(sid, comp) {
  const s = surfaces.get(sid); if (!s || (!s.active && comp.action.event.name !== "showProducts")) return;
  const ev = comp.action.event;
  if (s.submitting) return;
  if (ev.name === "acceptConsent") { agreeAll(s); grantAnalytics(); track("consent_accept"); }
  else if (ev.name === "submitProfile") track("profile_submit");
  else if (ev.name === "showProducts") track("product_view", { supplement_id: ev.context?.supplementId });
  const action = { version: "1.0", action: { name: ev.name, surfaceId: sid, sourceComponentId: comp.id, timestamp: new Date().toISOString(), userMessage: ev.userMessage, context: resolve(ev.context || {}, s.model) } };
  dev("앱 → 에이전트", "action", action);
  if (ev.userMessage) chat.append(el("div", { class: "bubble user" }, ev.userMessage));
  if (ev.name === "submitProfile") { s.submitting = true; s.sendDataModel = false; } else if (ev.name !== "showProducts") lockSurface(sid);
  quickEl.textContent = "";
  withTyping(() => api("POST", "/api/action", { sessionId, action, dataModels: dataModels() })).finally(() => { s.submitting = false; if (s.active) render(sid); });
}
// 사진은 한 번에 최대 5장. 서버 한도·전송량 때문에 한 장씩 차례로 보내고, 서버가 확인 전 제품을 합쳐 준다.
const MAX_PHOTOS = 5;
async function sendPhotos(files) {
  const list = [...files].slice(0, MAX_PHOTOS);
  if (files.length > MAX_PHOTOS) alertInChat("사진은 한 번에 " + MAX_PHOTOS + "장까지 보낼 수 있어요. 앞의 " + MAX_PHOTOS + "장만 보낼게요.");
  const done = [];
  for (const f of list) { try { done.push(await shrink(f)); } catch { alertInChat("읽을 수 없는 사진은 건너뛰었어요."); } }
  if (!done.length) return;
  quickEl.textContent = "";
  chat.append(el("div", { class: "userimgs" }, ...done.map((d) => el("img", { class: "userimg", src: d.dataUrl, alt: "보낸 라벨 사진" }))));
  for (const d of done) await withTyping(() => api("POST", "/api/photo", { sessionId, imageBase64: d.dataUrl.split(",")[1], mediaType: d.mediaType }));
}
// 사진은 긴 변 1600px JPEG로 줄여 보낸다 (전송량·처리시간 절약)
function shrink(file) {
  return new Promise((ok, fail) => {
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => { const k = Math.min(1, 1600 / Math.max(img.width, img.height)); const c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k); c.getContext("2d").drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url); ok({ dataUrl: c.toDataURL("image/jpeg", 0.85), mediaType: "image/jpeg" }); };
    img.onerror = fail; img.src = url;
  });
}

// ---------- 이벤트 재생 ----------
function play(events) {
  const oldKids = new Set(chat.children);
  for (const e of events) {
    if (e.type === "text") chat.append(el("div", { class: "arow" }, el("img", { class: "av", src: "/assets/nuvi-avatar.png", alt: "", width: 32, height: 32 }), el("div", { class: "bubble agent" }, e.text)));
    else if (e.type === "quick") renderQuick(e.items);
    else if (e.type === "lock") for (const id of surfaces.keys()) lockSurface(id, e.force);
    else if (e.type === "invalidateResults") { basket.clear(); for (const [id, s] of surfaces) if (/^(results|products|timing|pair)_/.test(id)) { s.el.remove(); surfaces.delete(id); } }
    else if (e.type === "server") dev("서버 내부", e.title, e.data);
    else if (e.type === "a2ui") applyMessage(e.message);
  }
  input.placeholder = "편하게 말해 주세요 (예: 요즘 너무 피곤해요)";
  scrollToNew(oldKids);
}
function renderQuick(items) { quickEl.textContent = ""; for (const q of items) quickEl.append(el("button", { type: "button", onclick: () => sendText(q) }, q)); }
function lockSurface(id, force = false) { const s = surfaces.get(id); if (!s || !s.active) return; if (id.startsWith("profile_") && !force) { s.sendDataModel = false; return; } s.active = false; s.el.classList.add("locked"); render(id); }

const CATALOG_ID = "urn:nutrimind:a2ui:catalog:v1";
const KNOWN = ["Column", "Text", "CheckBox", "ChoicePicker", "TextField", "Button", "WarningBanner", "ResultsOverview", "IntakeCautionCard", "NutrientCard", "TimingCard", "PairCard", "PhotoCapture", "LabelAnalysisCard", "ProductCard", "RedFlagBanner", "ConsultNotice", "ConsultSummaryCard", "Disclaimer", "Link"];
function applyMessage(m) {
  dev("에이전트 → 앱", Object.keys(m).find((k) => k !== "version"), m);
  if (m.version !== "1.0") return;
  if (m.createSurface) {
    const c = m.createSurface;
    if (c.catalogId !== CATALOG_ID) { dev("앱", "거부: 모르는 catalogId", { catalogId: c.catalogId }); return; } const box = el("section", { class: "surface", "aria-label": "에이전트 카드" });
    surfaces.set(c.surfaceId, { comps: {}, model: structuredClone(c.dataModel || {}), active: true, el: box, sendDataModel: !!c.sendDataModel });
    chat.append(box);
  } else if (m.updateComponents) {
    const s = surfaces.get(m.updateComponents.surfaceId); if (!s) return;
    for (const c of m.updateComponents.components) s.comps[c.id] = c;
    render(m.updateComponents.surfaceId);
  } else if (m.updateDataModel) {
    const u = m.updateDataModel;
    const s = surfaces.get(u.surfaceId); if (!s) return;
    setPath(s.model, u.path, u.value);
    render(u.surfaceId);
  } else if (m.deleteSurface) {
    const s = surfaces.get(m.deleteSurface.surfaceId); if (s) { s.el.remove(); surfaces.delete(m.deleteSurface.surfaceId); }
  }
}

// ---------- 그림 요소(Lucide 아이콘) ----------
// [이름 정규식, lucide 아이콘]. 순서 중요: "칼슘+D3"가 D3보다 먼저 걸려야 한다.
const NUTRIENT_ICONS = [
  [/칼슘/, "bone"], [/글루코사민/, "person-standing"],
  [/비타민 ?D|D3/i, "sun"], [/비타민 ?C/i, "citrus"],
  [/오메가|EPA|DHA/i, "fish"], [/철분|^철$/, "droplet"],
  [/마그네슘/, "moon"], [/B12|비타민 ?B/i, "zap"],
  [/엽산/, "leaf"], [/아연/, "shield"],
  [/비타민 ?A(?![a-z])/i, "carrot"], [/루테인/, "eye"],
  [/셀레늄/, "sparkles"], [/프로바이오/, "bug"],
  [/CoQ10|코엔자임|큐텐/i, "heart-pulse"], [/비오틴/, "scissors"],
  [/밀크씨슬/, "sprout"], [/단백질|유청/, "egg"],
  [/크레아틴/, "dumbbell"], [/멜라토닌/, "bed"],
];
function nutrientIcon(name) {
  const hit = NUTRIENT_ICONS.find(([re]) => re.test(name || ""));
  const [, ic] = hit || [null, "pill"];
  return el("span", { class: "nico", "aria-hidden": "true" }, icon(ic, 22));
}
const SLOT_ICONS = { "아침": "sunrise", "식사 후": "utensils", "식사 전": "utensils", "공복": "glass-water", "자기 전": "moon", "운동 후": "activity", "아무 때나": "clock" };
const titled = (ic, text, cls) => el("b", { class: "icb " + (cls || "") }, icon(ic, 18), el("span", {}, text));

const BASKET_NOTE = "담기는 구매나 장바구니가 아니에요. 담은 제품의 하루 추정량을 섭취량 비교에만 써요.";
const GRADE_TEXT ={ A: "강함", B: "보통", C: "약함" };
const GRADE_HELP = { A: "여러 임상시험·메타분석이 뒷받침해요", B: "근거가 중간이거나 연구 결과가 엇갈려요", C: "근거가 제한적이에요" };
function productIntake(c) {
  if (!c || !Number.isFinite(c.refAmount) || c.refAmount <= 0) return null;
  const total = Number(c.total) || 0;
  const hasUl = c.ulAmount != null;
  const over = hasUl && total > c.ulAmount;
  const max = Math.max(hasUl ? c.ulAmount : c.refAmount, c.refAmount, total) || 1;
  const pct = (n) => Math.min(100, Math.max(0, n / max * 100)).toFixed(1);
  const fillPct = Number(pct(total));
  // 얇은 막대 하나. 값은 막대 위쪽 한 줄에 따로 적어 막대와 겹치지 않는다.
  const gauge = el("div", { class: "intake-gauge", role: "img", "aria-label": "보충제 " + total + c.unit + (hasUl ? ", 상한 " + c.ulAmount + c.unit : "") },
    el("div", { class: "gauge-labels" },
      el("span", { class: "gauge-val" + (over ? " over" : "") }, "보충제 " + total + " " + c.unit),
      hasUl ? el("span", { class: "gauge-cap" + (over ? " over" : "") }, "상한 " + c.ulAmount + " " + c.unit + (over ? " 초과" : "")) : null),
    el("div", { class: "gauge-track" },
      el("span", { class: "gauge-fill" + (over ? " over" : ""), style: "width:" + fillPct + "%" })));
  return el("section", { class: "product-intake", "aria-label": c.nutrientName + " 섭취량 비교" }, el("b", {}, "섭취량 비교"),
    gauge,
    hasUl && c.ulNote ? el("div", { class: "t-caption" }, "상한 기준: " + c.ulNote) : null,
    el("div", { class: "t-caption" }, "담은 제품의 엑셀 추정 하루량과 입력한 보충제만 합산했어요. 식사량은 몰라 실제 충족·초과 여부를 확정할 수 없어요."));
}

// ---------- 렌더러 ----------
function render(sid) {
  const s = surfaces.get(sid); const root = s.comps.root; if (!root) return;
  const off = !s.active;
  s.el.textContent = "";
  let productsRendered = false;
  for (const cid of root.children) {
    const c = s.comps[cid];
    if (sid.startsWith("consent_") && cid === "c_title") {
      s.el.append(el("div", { class: "consent-notice" }, comp(sid, s, c, off), comp(sid, s, s.comps.c_body, off)));
    } else if (sid.startsWith("consent_") && cid === "c_body") continue;
    else if (sid.startsWith("products_") && c?.component === "ProductCard") {
      if (productsRendered) continue;
      productsRendered = true;
      const groups = new Map();
      for (const item of root.children.map((id) => s.comps[id]).filter((item) => item?.component === "ProductCard")) groups.set(item.nutrientId, [...(groups.get(item.nutrientId) || []), item]);
      for (const cards of groups.values()) {
        if (cards.length === 1) { s.el.append(comp(sid, s, cards[0], off)); continue; }
        const [a, b] = cards;
        const row = (label, x, y) => el("tr", { class: x === y ? "same" : "different" }, el("th", { scope: "row" }, label), el("td", {}, x), el("td", {}, y));
        s.el.append(el("section", { class: "product-compare", "aria-label": cards[0].nutrientName + " 제품 비교" },
          el("div", { class: "compare-intro" }, el("b", {}, cards[0].nutrientName + " · 두 제품 비교"), el("p", {}, cards[0].reason)),
          el("div", { class: "compare-grid" }, ...cards.map((item, i) => comp(sid, s, { ...item, compact: true, choiceLabel: i ? "B" : "A" }, off))),
          el("div", { class: "t-caption basket-note" }, BASKET_NOTE),
          el("div", { class: "compare-summary" }, a.amount === b.amount ? "하루 추정량은 같아요. 포장 수량을 비교해 보세요." : "하루 추정량이 달라요. 기존 보충제와 합친 양을 확인해 주세요."),
          el("table", { class: "compare-table" }, el("thead", {}, el("tr", {}, el("th", { scope: "col" }, "비교"), el("th", { scope: "col" }, "A"), el("th", { scope: "col" }, "B"))),
            el("tbody", {}, row("하루 추정량", a.amount + " " + a.unit, b.amount + " " + b.unit), row("1회분", a.serving, b.serving), row("포장 수량", a.packageCount, b.packageCount))),
          productIntake(cards.find((item) => basket.get(item.nutrientId) === item.productId)),
          el("small", { class: "src" }, "엑셀에서 추정한 섭취량이에요. 식사량·실제 라벨은 반영되지 않았어요.")));
      }
    } else if (c && KNOWN.includes(c.component)) s.el.append(comp(sid, s, c, off)); else if (c) comp(sid, s, c, off);
  }
}
function comp(sid, s, c, off) {
  const val = (v) => resolve(v, s.model);
  switch (c.component) {
    case "Text": return el("div", { class: "t-" + (c.variant || "body") }, val(c.text));
    case "CheckBox": {
      const box = el("input", { type: "checkbox", disabled: off });
      box.checked = !!val(c.value);
      box.addEventListener("change", () => { setPath(s.model, c.value["@path"], box.checked); });
      return el("label", { class: "check" }, box, el("span", {}, c.label));
    }
    case "ChoicePicker": {
      const cur = val(c.value) || [];
      const chips = el("div", { class: "chips" });
      for (const o of c.options) {
        const b = el("button", { type: "button", class: "chip", "aria-pressed": String(cur.includes(o.value)), disabled: off }, o.label);
        b.addEventListener("click", () => {
          const now = getPath(s.model, c.value["@path"]) || [];
          const on = now.includes(o.value);
          setPath(s.model, c.value["@path"], c.variant === "mutuallyExclusive" ? (on ? [] : [o.value]) : on ? now.filter((x) => x !== o.value) : now.concat([o.value]));
          render(sid);
        });
        chips.append(b);
      }
      return el("fieldset", {}, el("legend", {}, c.label), chips);
    }
    case "TextField": {
      const id = sid + "_" + c.id;
      const f = el("input", { id, type: c.variant === "number" ? "number" : "text", inputmode: c.variant === "number" ? "decimal" : null, disabled: off });
      f.value = val(c.value) || "";
      f.addEventListener("input", () => setPath(s.model, c.value["@path"], f.value));
      return el("div", { class: "field" }, el("label", { for: id }, c.label), f);
    }
    case "Button": {
      const lab = s.comps[c.child];
      return el("button", { type: "button", class: "btn " + (c.variant === "primary" ? "" : "default"), disabled: off, onclick: () => sendAction(sid, c) }, lab ? val(lab.text) : "");
    }
    case "WarningBanner": return el("div", { class: "banner " + (c.severity || "info"), role: "alert" }, el("b", { class: "icb" }, icon(c.severity === "info" ? "info" : "triangle-alert", 18), el("span", {}, c.title)), el("p", {}, c.body));
    case "ResultsOverview": return el("section", { class: "card results-overview", "aria-label": "결과 요약" }, titled("sparkles", "살펴볼 영양소", "ctitle"),
      el("p", { class: "t-caption" }, "한눈에 살펴보고 아래에서 필요한 영양소를 펼쳐 보세요."),
      el("div", { class: "result-grid" }, ...c.nutrients.map((n) => el("div", { class: "result-row" }, el("b", {}, n.name), el("span", {}, (n.benefits || []).join(" · "))))));
    case "IntakeCautionCard": {
      const groups = new Map();
      for (const x of c.cautions) groups.set(x.name, [...(groups.get(x.name) || []), x.text]);
      return el("section", { class: "intake-caution", "aria-label": "섭취 전 주의", role: "alert" },
        el("div", { class: "caution-head" }, el("span", { class: "caution-icon", "aria-hidden": "true" }, icon("triangle-alert", 22)), el("div", {}, el("small", {}, "복용 전에 확인"), el("h3", {}, "섭취 전 주의사항"))),
        el("p", {}, "해당하는 내용이 있다면 복용 전 의사·약사와 확인해 주세요."),
        ...[...groups].map(([name, notes]) => el("div", { class: "caution-group" }, el("b", {}, name), el("ul", {}, ...notes.map((note) => el("li", {}, note))))));
    }
    case "NutrientCard": {
      const source = el("details", { class: "source-details" }, el("summary", {}, "출처 보기"),
        el("div", { class: "source-body" }, (c.sourceIds || []).join(" · ") || "출처를 확인 중이에요."));
      const card = el("details", { class: "card nutrient-detail", open: c.pick }, el("summary", {}, nutrientIcon(c.name), el("span", { class: "ttlText" }, el("em", { class: "kind-tag nutrient" }, "영양소 설명"), el("strong", {}, c.name), el("small", {}, c.mainFunction || "자세히 보기"))));
      if (c.pick) card.append(el("span", { class: "pick-tag" }, "가장 먼저 추천"));
      if (c.reason) card.append(el("div", { class: "why" }, c.reason));
      if (c.hasDose) {
        const dose = el("div", { class: "dose" }, el("div", { class: "lbl" }, c.bandLabel + " 기준 (2025 한국인 영양소 섭취기준)"),
          el("dl", {}, el("dt", {}, c.kind), el("dd", {}, el("b", {}, c.ref)), el("dt", {}, "상한섭취량"), el("dd", {}, c.upperLimit), el("dt", {}, "지금 섭취"), el("dd", {}, c.existing)));
        if (c.bandNote) dose.append(el("div", { class: "t-caption" }, c.bandNote));
        card.append(dose);
      } else card.append(el("div", { class: "hold" }, c.noStandard ? "이 성분은 한국인 영양소 섭취기준에 없어요. 제품 표시의 섭취량을 따르세요." : "용량은 위 확인이 끝난 뒤 알려드려요."));
      if (c.hasDose) card.append(el("button", { type: "button", class: "btn", onclick: () => sendAction(sid, { id: "product_" + c.supplementId, action: { event: { name: "showProducts", context: { supplementId: c.supplementId }, userMessage: c.name + " 제품 보기" } } }) }, c.name + " 제품 보기"));
      card.append(source);
      return card;
    }
    case "TimingCard": return el("article", { class: "card" }, titled("clock", "언제 먹으면 좋을까요", "ctitle"),
      ...c.slots.map((x) => el("div", { class: "slot" }, el("div", { class: "tag icb" }, icon(SLOT_ICONS[x.slot] || "clock", 14), el("span", {}, x.slot)), el("div", {}, el("b", {}, x.items), el("span", {}, x.why)))),
      ...c.notes.map((n) => el("div", { class: "note" }, "· " + n.text)));
    case "PairCard": return el("article", { class: "card" }, titled("handshake", "같이 먹어도 될까요", "ctitle"),
      ...c.rows.map((r) => el("div", { class: "pair" }, el("div", { class: "head" }, el("b", {}, r.pair), el("span", { class: "pchip " + r.type }, r.label)), el("p", {}, r.text))),
      c.note ? el("div", { class: "src" }, c.note) : null);
    case "PhotoCapture": {
      const f = el("input", { type: "file", accept: "image/*", multiple: true, class: "sr", disabled: off });
      f.addEventListener("change", () => { const fs = [...f.files]; if (fs.length) { lockSurface(sid); sendPhotos(fs); } });
      return el("div", { class: "field" }, el("label", { class: "upload" }, c.label, f), el("div", { class: "t-caption" }, c.hint || ""));
    }
    case "LabelAnalysisCard": {
      const lab0 = null;
      const t = el("div", { class: "tbl" }, el("div", { class: "h" }, "성분"), el("div", { class: "h" }, "1회분"), el("div", { class: "h" }, "하루 기준·상한"), el("div", { class: "h" }, "비교"));
      for (const r of c.rows) t.append(el("div", {}, el("b", {}, r.name)), el("div", {}, r.amount), el("div", {}, r.ref), el("div", { class: r.level === "ok" ? "good" : "bad" }, r.status));
      return el("article", { class: "card" }, c.sample ? el("div", { class: "tag-sample" }, "예시 라벨 · 실제 제품 아님") : null, titled("camera", c.name, "ctitle"), c.servingText ? el("div", { class: "t-caption" }, "섭취량 표기: " + c.servingText) : null,
        el("div", { class: "t-caption" }, c.bandLabel + "의 하루 기준(식사 포함)에 1회분이 몇 %인지 참고로 보여드려요. 적정 여부 판정이 아니에요."), t,
        el("div", { class: "t-caption" }, c.domestic), c.notes ? el("div", { class: "src" }, "판독 메모: " + c.notes) : null);
    }
    case "ProductCard": {
      const url = /^https:\/\/kr\.iherb\.com\/pr\/[a-z0-9-]+\/\d+\/?$/i.test(c.url || "") ? c.url : null;
      const image = /^https:\/\/cloudinary\.images-iherb\.com\/image\/upload\/[a-z0-9_,:%-]+\/images\/[a-z0-9/.-]+\.jpg$/i.test(c.image || "") ? c.image : null;
      const selected = basket.get(c.nutrientId) === c.productId;
      const photo = image ? el("img", { class: "product-photo", src: image, alt: c.name + " 제품 사진", loading: "lazy" }) : el("div", { class: "product-photo missing" }, "제품 이미지 준비 중");
      photo.addEventListener("error", () => { photo.replaceWith(el("div", { class: "product-photo missing" }, "제품 이미지 준비 중")); });
      const card = c.compact
        ? el("article", { class: "card product-compact" + (selected ? " selected" : "") }, el("span", { class: "compare-label" }, "후보 " + c.choiceLabel), photo, el("div", { class: "product-brand" }, c.brand), el("h3", {}, c.packageCount), el("div", { class: "product-dose" }, "하루 " + c.amount + " " + c.unit))
        : el("article", { class: "card" }, el("em", { class: "kind-tag product" }, "실제 제품 · " + (c.nutrientName || "")), photo, el("h3", { class: "product-title" }, c.name), el("div", { class: "t-caption" }, "엑셀 1회분: " + c.serving),
          el("div", { class: "product-why" }, el("b", {}, "추천한 이유"), el("span", {}, c.reason)), el("div", { class: "hold" }, c.check),
          el("div", { class: "src" }, "엑셀의 하루 섭취량은 사용법에서 추정한 값이에요. 실제 라벨·복용 약·건강 상태를 확인해 주세요."));
      // '담기'는 구매·장바구니가 아니라 섭취량 비교에 쓸 제품을 고르는 일이다 (2차 수정 2)
      const toggle = el("button", { class: "btn " + (selected ? "default" : ""), type: "button", "aria-label": c.name + (selected ? " 섭취량 계산에서 빼기" : " 섭취량 계산에 담기"), "aria-pressed": String(selected) }, selected ? "담기 취소" : basket.has(c.nutrientId) ? "이 제품으로 바꾸기" : "섭취량 계산에 담기");
      toggle.addEventListener("click", () => { if (selected) basket.delete(c.nutrientId); else { basket.set(c.nutrientId, c.productId); track("product_add", { product_id: c.productId, nutrient_id: c.nutrientId }); } for (const [id] of surfaces) if (id.startsWith("products_")) render(id); });
      if (!c.compact) card.append(el("div", { class: "t-caption basket-note" }, BASKET_NOTE));
      card.append(toggle);
      if (url) card.append(el("a", { class: "btn product-link" + (c.compact ? " default" : ""), href: url, target: "_blank", rel: "noopener noreferrer", "aria-label": c.name + " iHerb에서 확인하기", onclick: () => track("iherb_click", { product_id: c.productId, nutrient_id: c.nutrientId }) }, c.compact ? "제품 보기" : "iHerb에서 확인하기"));
      if (selected && !c.compact) card.append(productIntake(c));
      return card;
    }
    case "RedFlagBanner": return el("div", { class: "flag", role: "alert" }, el("b", { class: "icb" }, icon("siren", 20), el("span", {}, c.title)), el("p", {}, c.body));
    case "ConsultNotice": return el("div", { class: "consult" }, el("small", {}, "의사 상담 모드"), el("b", {}, c.title), el("p", {}, c.body));
    case "ConsultSummaryCard": return el("article", { class: "card" }, el("div", { class: "head" }, el("b", {}, "진료용 요약"), el("span", { class: "src" }, c.date)),
      el("dl", {}, el("dt", {}, "상태"), el("dd", {}, el("b", {}, c.status)), el("dt", {}, "영양제"), el("dd", {}, c.supp), el("dt", {}, "약"), el("dd", {}, c.drugs)));
    case "Disclaimer": return el("div", { class: "disc" }, c.text);
    case "Link": { const ok = /^\/[a-z0-9._-]+$/i.test(c.href || ""); return ok ? el("a", { class: "consent-link", href: c.href, target: "_blank", rel: "noopener noreferrer" }, c.text) : el("span"); } // 같은 사이트의 페이지로만 연결
    default: dev("앱", "카탈로그에 없는 컴포넌트는 그리지 않음", { component: c.component }); return document.createTextNode("");
  }
}

// ---------- 개발자 보기 ----------
const DEV_MASK = ["medName", "drugNames", "text", "amount"];
function scrubDev(v, k) {
  if (Array.isArray(v)) return v.map((x) => scrubDev(x));
  if (v && typeof v === "object") { const o = {}; for (const [kk, vv] of Object.entries(v)) o[kk] = scrubDev(vv, kk); return o; }
  return k && ["medName", "drugNames"].includes(k) && v ? "[가림]" : v;
}
function dev(dir, title, obj) {
  obj = scrubDev(obj);
  const color = { "에이전트 → 앱": "#E4F0EC", "앱 → 에이전트": "#E8EEFD", "서버 내부": "#FFF4E0" }[dir] || "#EEF0EE";
  devlog.append(el("div", { class: "e" }, el("span", { class: "k", style: "background:" + color }, dir), el("b", {}, title), el("pre", {}, JSON.stringify(obj, null, 2))));
  devlog.scrollTop = devlog.scrollHeight;
}

// ---------- API 키 설정 ----------
const dlg = $("#keys"), kMsg = $("#keysMsg");
function showKeyStatus(st) {
  const g = $("#sGroq"), f = $("#sFood"), d = $("#sDeep");
  d.textContent = st.deepseek.set ? "· 저장됨 " + st.deepseek.masked : "· 없음"; d.className = "kstat" + (st.deepseek.set ? " on" : "");
  $("#kProv").value = st.choice || "";
  $("#sProv").textContent = "지금 쓰는 AI: " + ({ groq: "Groq", deepseek: "DeepSeek", mock: "없음(모의 모드)" }[st.provider] || "-");
  g.textContent = st.groq.set ? "· 저장됨 " + st.groq.masked : "· 없음"; g.className = "kstat" + (st.groq.set ? " on" : "");
  f.textContent = st.foodsafety.set ? "· 저장됨 " + st.foodsafety.masked : "· 없음"; f.className = "kstat" + (st.foodsafety.set ? " on" : "");
}
async function openKeys() {
  kMsg.textContent = ""; $("#kGroq").value = ""; $("#kDeep").value = ""; $("#kFood").value = "";
  try { const st = await api("GET", "/api/settings"); csrf = st.csrf || ""; showKeyStatus(st); dlg.showModal(); }
  catch (e) { alertInChat(e.message === "local_only" ? "API 키는 이 컴퓨터에서 http://localhost:8787 로 연 화면에서만 바꿀 수 있어요." : "설정을 불러오지 못했어요."); }
}
function alertInChat(t) { chat.append(el("div", { class: "bubble agent" }, t)); scroll(); }
async function saveKeys(payload, done) {
  kMsg.textContent = "저장하는 중…";
  try {
    const st = await api("POST", "/api/settings", payload);
    showKeyStatus(st); $("#kGroq").value = ""; $("#kDeep").value = ""; $("#kFood").value = "";
    kMsg.textContent = done; const h = await api("GET", "/api/health"); setMode(h.mode);
  } catch (e) { kMsg.textContent = e.message === "invalid_key_format" ? "키 형식이 올바르지 않아요(공백·한글 없이 붙여 넣어 주세요)." : "저장하지 못했어요: " + e.message; }
}
$("#keyBtn").addEventListener("click", openKeys);
$("#keysClose").addEventListener("click", () => dlg.close());
$("#keysSave").addEventListener("click", () => {
  const g = $("#kGroq").value.trim(), d = $("#kDeep").value.trim(), f = $("#kFood").value.trim(), prov = $("#kProv").value;
  // 새 DeepSeek 키만 넣었고 사용할 AI를 건드리지 않았다면 DeepSeek 로 바꾼다(Groq 한도가 다 돼서 갈아타는 경우가 대부분이라서)
  const choice = d && !g && !prov ? "deepseek" : prov;
  saveKeys({ groqKey: g || null, deepseekKey: d || null, foodsafetyKey: f || null, llmProvider: choice }, "저장했어요. 바로 적용돼요. \"연결 확인\"으로 키가 맞는지 확인해 보세요.");
});
$("#clearG").addEventListener("click", () => saveKeys({ clear: ["groqKey"] }, "Groq 키를 지웠어요. 다른 AI 키가 없으면 모의 모드로 바뀌어요."));
$("#clearD").addEventListener("click", () => saveKeys({ clear: ["deepseekKey"] }, "DeepSeek 키를 지웠어요. 다른 AI 키가 없으면 모의 모드로 바뀌어요."));
$("#clearF").addEventListener("click", () => saveKeys({ clear: ["foodsafetyKey"] }, "식품안전나라 키를 지웠어요."));
$("#keysTest").addEventListener("click", async () => {
  kMsg.textContent = "확인하는 중…";
  try {
    const r = await api("POST", "/api/settings/test", {});
    kMsg.textContent = "AI(" + (r.llm.provider || "-") + "): " + (r.llm.ok ? "연결됨 (" + (r.llm.model || "") + ")" + (r.llm.reason ? " · " + r.llm.reason : "") : r.llm.reason) + " · 식품안전나라: " + (r.foodsafety.ok ? "연결됨" : r.foodsafety.reason);
  } catch (e) { kMsg.textContent = "확인하지 못했어요: " + e.message; }
});

// ---------- 음성 입력 ----------
// 브라우저 내장 음성 인식(Web Speech API)을 쓴다. 지원하지 않는 브라우저에서는 버튼을 숨긴다.
// 말한 내용은 입력창에만 채우고, 보내기는 사용자가 직접 누른다. (Chrome 등에서는 음성이 브라우저 제공사의 인식 서버로 전송돼요)
const mic = $("#micBtn"), SR = window.SpeechRecognition || window.webkitSpeechRecognition;
if (SR) {
  mic.hidden = false;
  let rec = null, base = "";
  const stop = () => { try { rec && rec.stop(); } catch { /* 이미 멈춤 */ } };
  mic.addEventListener("click", () => {
    if (rec) { stop(); return; }
    rec = new SR(); rec.lang = "ko-KR"; rec.interimResults = true; rec.continuous = false; base = input.value ? input.value.trim() + " " : "";
    rec.onstart = () => { mic.setAttribute("aria-pressed", "true"); input.placeholder = "듣고 있어요… 말씀해 주세요"; };
    rec.onresult = (e) => { let t = ""; for (const r of e.results) t += r[0].transcript; input.value = base + t; };
    rec.onerror = (e) => { if (e.error === "not-allowed" || e.error === "service-not-allowed") alertInChat("마이크 사용이 허용되지 않았어요. 주소창 옆 설정에서 마이크를 허용해 주세요."); else if (e.error === "no-speech") alertInChat("목소리가 들리지 않았어요. 다시 눌러 말씀해 주세요."); else if (e.error !== "aborted") alertInChat("음성 인식에 문제가 있어요. 글로 입력해 주세요."); };
    rec.onend = () => { rec = null; mic.setAttribute("aria-pressed", "false"); input.placeholder = "편하게 말해 주세요 (예: 요즘 너무 피곤해요)"; input.focus(); };
    try { rec.start(); } catch { rec = null; }
  });
}

// ---------- 시작 ----------
$("#ctaBtn").addEventListener("click", () => { track("start_click"); enterChat(); });
$("#form").addEventListener("submit", (e) => { e.preventDefault(); sendText(input.value); });
$("#photo").addEventListener("change", (e) => { const fs = [...e.target.files]; e.target.value = ""; if (fs.length) sendPhotos(fs); });
$("#devBtn").addEventListener("click", (e) => { const d = $("#dev"); d.hidden = !d.hidden; e.currentTarget.setAttribute("aria-pressed", String(!d.hidden)); });
$("#menu nav").addEventListener("click", (e) => { if (e.target.closest("button")) $("#menu").open = false; });
document.addEventListener("click", (e) => { if (!e.target.closest("#menu")) $("#menu").open = false; });
// 로고를 누르면 대화를 지우고 맨 처음 표지(추천받기) 화면으로 돌아간다
$("#homeBtn").addEventListener("click", async () => {
  const c = $("#cover"); if (!c.hidden) return; // 이미 표지면 할 일 없음
  track("home_click");
  if (sessionId) await api("DELETE", "/api/session", { sessionId }).catch(() => {});
  sessionId = null; start().catch(() => {});
  $("#menu").open = false; c.hidden = false; c.removeAttribute("inert");
  void c.offsetWidth; setTimeout(() => c.classList.remove("gone"), 30); // 숨김 해제 직후 한 박자 뒤에 밀려 들어오게 한다
  setTimeout(() => $("#ctaBtn").focus({ preventScroll: true }), 460);
});
$("#resetBtn").addEventListener("click", async () => { track("chat_reset"); if (sessionId) await api("DELETE", "/api/session", { sessionId }).catch(() => {}); start(); });
start().catch((e) => chat.append(el("div", { class: "bubble agent" }, "서버에 연결하지 못했어요: " + e.message)));
