// 클라이언트: 채팅 + A2UI v1.0 렌더러(앱 전용 카탈로그 urn:nutrimind:a2ui:catalog:v1)
// 사용자 입력은 모두 textContent로 넣는다 (innerHTML 금지).
import { icon } from "/icons.js";
const $ = (s) => document.querySelector(s);
const chat = $("#chat"), quickEl = $("#quick"), input = $("#input"), devlog = $("#devlog");
let sessionId = null;
const surfaces = new Map(); // surfaceId → { comps, model, active, el, sendDataModel }
const basket = new Map(); // 영양소 ID → 담은 실제 제품 ID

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
  $("#editProfileBtn").hidden = true;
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
  catch (e) { t.remove(); chat.append(el("div", { class: "bubble agent" }, /[가-힣]/.test(e.message) ? e.message : "연결에 문제가 있어요. 잠시 후 다시 시도해 주세요. (" + e.message + ")")); }
  scroll();
}
function sendText(text) {
  const t = String(text || "").trim(); if (!t) return;
  chat.append(el("div", { class: "bubble user" }, t)); input.value = ""; quickEl.textContent = "";
  withTyping(() => api("POST", "/api/chat", { sessionId, text: t, dataModels: dataModels() }));
}
function sendAction(sid, comp) {
  const s = surfaces.get(sid); if (!s || !s.active) return;
  const ev = comp.action.event;
  const action = { version: "1.0", action: { name: ev.name, surfaceId: sid, sourceComponentId: comp.id, timestamp: new Date().toISOString(), userMessage: ev.userMessage, context: resolve(ev.context || {}, s.model) } };
  dev("앱 → 에이전트", "action", action);
  if (ev.userMessage) chat.append(el("div", { class: "bubble user" }, ev.userMessage));
  lockSurface(sid);
  quickEl.textContent = "";
  withTyping(() => api("POST", "/api/action", { sessionId, action, dataModels: dataModels() }));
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
  for (const e of events) {
    if (e.type === "text") chat.append(el("div", { class: "arow" }, el("img", { class: "av", src: "/assets/nuvi-avatar.png", alt: "", width: 32, height: 32 }), el("div", { class: "bubble agent" }, e.text)));
    else if (e.type === "quick") renderQuick(e.items);
    else if (e.type === "lock") for (const id of surfaces.keys()) lockSurface(id);
    else if (e.type === "invalidateResults") { basket.clear(); for (const [id, s] of surfaces) if (/^(results|products|timing|pair)_/.test(id)) { s.el.remove(); surfaces.delete(id); } }
    else if (e.type === "server") dev("서버 내부", e.title, e.data);
    else if (e.type === "a2ui") applyMessage(e.message);
  }
  input.placeholder = "편하게 말해 주세요 (예: 요즘 너무 피곤해요)";
  scroll();
}
function renderQuick(items) { quickEl.textContent = ""; for (const q of items) quickEl.append(el("button", { type: "button", onclick: () => sendText(q) }, q)); }
function lockSurface(id) { const s = surfaces.get(id); if (!s || !s.active) return; s.active = false; s.el.classList.add("locked"); render(id); if (id.startsWith("profile_")) $("#editProfileBtn").hidden = false; }

const CATALOG_ID = "urn:nutrimind:a2ui:catalog:v1";
const KNOWN = ["Column", "Text", "CheckBox", "ChoicePicker", "TextField", "Button", "WarningBanner", "ResultsOverview", "IntakeCautionCard", "NutrientCard", "TimingCard", "PairCard", "PhotoCapture", "LabelAnalysisCard", "ProductCard", "RedFlagBanner", "ConsultNotice", "ConsultSummaryCard", "EvidenceCard", "Disclaimer"];
function applyMessage(m) {
  dev("에이전트 → 앱", Object.keys(m).find((k) => k !== "version"), m);
  if (m.version !== "1.0") return;
  if (m.createSurface) {
    const c = m.createSurface;
    if (c.surfaceId.startsWith("profile_")) $("#editProfileBtn").hidden = true;
    if (c.catalogId !== CATALOG_ID) { dev("앱", "거부: 모르는 catalogId", { catalogId: c.catalogId }); return; } const box = el("section", { class: "surface", "aria-label": "에이전트 카드" });
    surfaces.set(c.surfaceId, { comps: {}, model: structuredClone(c.dataModel || {}), active: true, el: box, sendDataModel: !!c.sendDataModel });
    chat.append(box);
  } else if (m.updateComponents) {
    const s = surfaces.get(m.updateComponents.surfaceId); if (!s) return;
    for (const c of m.updateComponents.components) s.comps[c.id] = c;
    render(m.updateComponents.surfaceId);
  } else if (m.deleteSurface) {
    const s = surfaces.get(m.deleteSurface.surfaceId); if (s) { s.el.remove(); surfaces.delete(m.deleteSurface.surfaceId); }
  }
}

// ---------- 그림 요소(Lucide 아이콘) ----------
// [이름 정규식, lucide 아이콘, 아이콘 색, 배경색]
// 영양제마다 다른 아이콘·색 (겹치지 않게). 순서 중요: "칼슘+D3"가 D3보다 먼저 걸려야 한다.
const NUTRIENT_ICONS = [
  [/칼슘/, "bone", "#475569", "#E9EDF5"], [/글루코사민/, "person-standing", "#0F766E", "#D9F5F0"],
  [/비타민 ?D|D3/i, "sun", "#B7791F", "#FFF3C4"], [/비타민 ?C/i, "citrus", "#C2410C", "#FFE3C2"],
  [/오메가|EPA|DHA/i, "fish", "#0369A1", "#D6F0FF"], [/철분|^철$/, "droplet", "#B91C1C", "#FFD9D9"],
  [/마그네슘/, "moon", "#5B21B6", "#E3DDFF"], [/B12|비타민 ?B/i, "zap", "#A16207", "#FFF0B8"],
  [/엽산/, "leaf", "#166534", "#DDF5DD"], [/아연/, "shield", "#1D4ED8", "#DCEBFF"],
  [/비타민 ?A(?![a-z])/i, "carrot", "#C2410C", "#FFE9CF"], [/루테인/, "eye", "#0E7490", "#D8F4FA"],
  [/셀레늄/, "sparkles", "#7E22CE", "#F1E4FF"], [/프로바이오/, "bug", "#047857", "#DFF5EA"],
  [/CoQ10|코엔자임|큐텐/i, "heart-pulse", "#BE123C", "#FFE0E6"], [/비오틴/, "scissors", "#BE185D", "#FFE0F0"],
  [/밀크씨슬/, "sprout", "#4D7C0F", "#EAF6D3"], [/단백질|유청/, "egg", "#92400E", "#FDEBD0"],
  [/크레아틴/, "dumbbell", "#1D4ED8", "#E4EEFF"], [/멜라토닌/, "bed", "#4338CA", "#E5E7FF"],
];
function nutrientIcon(name) {
  const hit = NUTRIENT_ICONS.find(([re]) => re.test(name || ""));
  const [, ic, color, bg] = hit || [null, "pill", "#0B5BD3", "#E1EEFF"];
  return el("span", { class: "nico", style: "background:" + bg + ";color:" + color, "aria-hidden": "true" }, icon(ic, 22));
}
const SLOT_ICONS = { "아침": "sunrise", "식사 후": "utensils", "식사 전": "utensils", "공복": "glass-water", "자기 전": "moon", "운동 후": "activity", "아무 때나": "clock" };
const titled = (ic, text, cls) => el("b", { class: "icb " + (cls || "") }, icon(ic, 18), el("span", {}, text));
const GRADE_TEXT = { A: "강함", B: "보통", C: "약함" };
const GRADE_HELP = { A: "여러 임상시험·메타분석이 뒷받침해요", B: "근거가 중간이거나 연구 결과가 엇갈려요", C: "근거가 제한적이에요" };

// ---------- 렌더러 ----------
function render(sid) {
  const s = surfaces.get(sid); const root = s.comps.root; if (!root) return;
  const off = !s.active;
  s.el.textContent = "";
  let productSlides = false;
  for (const cid of root.children) {
    const c = s.comps[cid];
    if (sid.startsWith("products_") && c?.component === "ProductCard") {
      if (productSlides) continue;
      productSlides = true;
      const cards = root.children.map((id) => s.comps[id]).filter((item) => item?.component === "ProductCard");
      const track = el("div", { class: "product-track" }, cards.map((item) => el("div", { class: "product-slide" }, comp(sid, s, item, off))));
      const status = el("span", { class: "product-count", "aria-live": "polite" });
      const prev = el("button", { type: "button", "aria-label": "이전 제품" }, "←");
      const next = el("button", { type: "button", "aria-label": "다음 제품" }, "→");
      const show = (index, smooth = true) => { s.slideIndex = Math.max(0, Math.min(index, cards.length - 1)); status.textContent = (s.slideIndex + 1) + " / " + cards.length; prev.disabled = s.slideIndex === 0; next.disabled = s.slideIndex === cards.length - 1; track.scrollTo({ left: track.children[s.slideIndex].offsetLeft - track.children[0].offsetLeft, behavior: smooth ? "smooth" : "instant" }); };
      prev.addEventListener("click", () => show((s.slideIndex || 0) - 1)); next.addEventListener("click", () => show((s.slideIndex || 0) + 1));
      track.addEventListener("scroll", () => { const index = Math.round(track.scrollLeft / (track.firstElementChild?.offsetWidth + 10 || 1)); if (index !== s.slideIndex) { s.slideIndex = index; status.textContent = (index + 1) + " / " + cards.length; prev.disabled = index <= 0; next.disabled = index >= cards.length - 1; } });
      s.el.append(el("div", { class: "product-carousel", role: "region", "aria-label": "제품 후보, 좌우로 넘기기" }, track, el("div", { class: "product-nav" }, prev, status, next)));
      requestAnimationFrame(() => show(s.slideIndex || 0, false));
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
      ...c.nutrients.map((n) => el("div", { class: "result-row" }, el("b", {}, n.name), el("span", {}, (n.benefits || []).join(" · ")))));
    case "IntakeCautionCard": {
      const groups = new Map();
      for (const x of c.cautions) groups.set(x.name, [...(groups.get(x.name) || []), x.text]);
      return el("section", { class: "intake-caution", "aria-label": "섭취 전 주의", role: "alert" },
        el("div", { class: "caution-head" }, el("span", { class: "caution-icon", "aria-hidden": "true" }, icon("triangle-alert", 22)), el("div", {}, el("small", {}, "복용 전에 확인"), el("h3", {}, "섭취 전 주의사항"))),
        el("p", {}, "해당하는 내용이 있다면 복용 전 의사·약사와 확인해 주세요."),
        ...[...groups].map(([name, notes]) => el("div", { class: "caution-group" }, el("b", {}, name), el("ul", {}, ...notes.map((note) => el("li", {}, note))))));
    }
    case "NutrientCard": {
      const grade = el("details", { class: "grade-help" }, el("summary", { "aria-label": c.name + " 근거 등급 설명" }, "ⓘ"),
        el("div", { class: "grade-tip" }, el("b", {}, "근거 " + c.evidenceLevel + " · " + (GRADE_TEXT[c.evidenceLevel] || "확인 중")), el("span", {}, GRADE_HELP[c.evidenceLevel] || "근거 설명을 확인 중이에요.")));
      const card = el("article", { class: "card" + (c.pick ? " pick" : "") }, c.pick ? el("span", { class: "pick-tag" }, "가장 먼저 추천") : null, el("div", { class: "head" }, el("div", { class: "ttl" }, nutrientIcon(c.name), el("h3", {}, c.name)), grade), el("div", { class: "why" }, c.reason));
      if (c.hasDose) {
        const dose = el("div", { class: "dose" }, el("div", { class: "lbl" }, c.bandLabel + " 기준 (2025 한국인 영양소 섭취기준)"),
          el("dl", {}, el("dt", {}, c.kind), el("dd", {}, el("b", {}, c.ref)), el("dt", {}, "상한섭취량"), el("dd", {}, c.upperLimit), el("dt", {}, "지금 섭취"), el("dd", {}, c.existing)));
        if (c.bandNote) dose.append(el("div", { class: "t-caption" }, c.bandNote));
        card.append(dose);
      } else card.append(el("div", { class: "hold" }, "용량은 위 확인이 끝난 뒤 알려드려요."));
      card.append(el("div", { class: "src" }, "출처: " + (c.sourceIds || []).join(", ")));
      return card;
    }
    case "EvidenceCard": return el("section", { class: "card evidence", "aria-label": "근거 자료" }, titled("book-open", "찾아본 근거 자료", "ctitle"),
      ...c.items.map((x) => el("div", { class: "ev" }, el("b", {}, x.title), el("span", {}, x.text), el("small", {}, "출처: " + x.source))));
    case "TimingCard": return el("article", { class: "card" }, titled("clock", "언제 먹으면 좋을까요", "ctitle"),
      ...c.slots.map((x) => el("div", { class: "slot" }, el("div", { class: "tag icb" }, icon(SLOT_ICONS[x.slot] || "clock", 14), el("span", {}, x.slot)), el("div", {}, el("b", {}, x.items), el("span", {}, x.why)))),
      ...c.notes.map((n) => el("div", { class: "note" }, "· " + n.text)));
    case "PairCard": return el("article", { class: "card" }, titled("handshake", "같이 먹어도 될까요", "ctitle"),
      ...c.rows.map((r) => el("div", { class: "pair" }, el("div", { class: "head" }, el("b", {}, r.pair), el("span", { class: "pchip " + r.type }, r.label)), el("p", {}, r.text))),
      el("div", { class: "src" }, c.note));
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
      const card = el("article", { class: "card" }, photo, el("h3", { class: "product-title" }, c.name), el("div", { class: "t-caption" }, "엑셀 1회분: " + c.serving),
        el("div", { class: "product-why" }, el("b", {}, "추천한 이유"), el("span", {}, c.reason)),
        el("div", { class: "product-why" }, el("b", {}, "다른 후보와 차이"), el("span", {}, c.difference)), el("div", { class: "hold" }, c.check),
        el("div", { class: "src" }, "엑셀의 하루 섭취량은 사용법에서 추정한 값이에요. 실제 라벨·복용 약·건강 상태를 확인해 주세요."),
        url ? el("a", { class: "btn product-link", href: url, target: "_blank", rel: "noopener noreferrer" }, "iHerb에서 확인하기") : null);
      const toggle = el("button", { class: "btn default", type: "button", "aria-pressed": String(selected) }, selected ? "담기 취소" : basket.has(c.nutrientId) ? "이 제품으로 바꾸기" : "이 제품 담기");
      toggle.addEventListener("click", () => { if (selected) basket.delete(c.nutrientId); else basket.set(c.nutrientId, c.productId); for (const [id] of surfaces) if (id.startsWith("products_")) render(id); });
      card.append(toggle);
      if (selected && Number.isFinite(c.refAmount) && c.refAmount > 0) {
        const pct = Math.round(c.total / c.refAmount * 100);
        const over = c.ulAmount != null && c.total > c.ulAmount;
        card.append(el("div", { class: "gauge-head" }, el("b", {}, over ? "상한 초과" : pct >= 100 ? "입력한 양은 기준량 이상" : "입력한 양은 기준량 미만"), el("span", {}, c.total + " / " + c.refAmount + " " + c.unit + " · " + pct + "%")));
        card.append(el("progress", { class: over ? "gauge over" : "gauge", max: Math.max(c.refAmount, c.ulAmount || 0), value: Math.min(c.total, Math.max(c.refAmount, c.ulAmount || 0)), "aria-label": c.name + "의 추정 섭취량" }));
        card.append(el("div", { class: "t-caption" }, "엑셀 추정 하루량과 입력한 보충제만 합산했어요. 식사량은 몰라 실제 충족·초과 여부를 확정할 수 없어요."));
      }
      return card;
    }
    case "RedFlagBanner": return el("div", { class: "flag", role: "alert" }, el("b", { class: "icb" }, icon("siren", 20), el("span", {}, c.title)), el("p", {}, c.body));
    case "ConsultNotice": return el("div", { class: "consult" }, el("small", {}, "의사 상담 모드"), el("b", {}, c.title), el("p", {}, c.body));
    case "ConsultSummaryCard": return el("article", { class: "card" }, el("div", { class: "head" }, el("b", {}, "진료용 요약"), el("span", { class: "src" }, c.date)),
      el("dl", {}, el("dt", {}, "상태"), el("dd", {}, el("b", {}, c.status)), el("dt", {}, "영양제"), el("dd", {}, c.supp), el("dt", {}, "약"), el("dd", {}, c.drugs)));
    case "Disclaimer": return el("div", { class: "disc" }, c.text);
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
  const g = $("#sGroq"), f = $("#sFood");
  g.textContent = st.groq.set ? "· 저장됨 " + st.groq.masked : "· 없음"; g.className = "kstat" + (st.groq.set ? " on" : "");
  f.textContent = st.foodsafety.set ? "· 저장됨 " + st.foodsafety.masked : "· 없음"; f.className = "kstat" + (st.foodsafety.set ? " on" : "");
}
async function openKeys() {
  kMsg.textContent = ""; $("#kGroq").value = ""; $("#kFood").value = "";
  try { const st = await api("GET", "/api/settings"); csrf = st.csrf || ""; showKeyStatus(st); dlg.showModal(); }
  catch (e) { alertInChat(e.message === "local_only" ? "API 키는 이 컴퓨터에서 http://localhost:8787 로 연 화면에서만 바꿀 수 있어요." : "설정을 불러오지 못했어요."); }
}
function alertInChat(t) { chat.append(el("div", { class: "bubble agent" }, t)); scroll(); }
async function saveKeys(payload, done) {
  kMsg.textContent = "저장하는 중…";
  try {
    const st = await api("POST", "/api/settings", payload);
    showKeyStatus(st); $("#kGroq").value = ""; $("#kFood").value = "";
    kMsg.textContent = done; const h = await api("GET", "/api/health"); setMode(h.mode);
  } catch (e) { kMsg.textContent = e.message === "invalid_key_format" ? "키 형식이 올바르지 않아요(공백·한글 없이 붙여 넣어 주세요)." : "저장하지 못했어요: " + e.message; }
}
$("#keyBtn").addEventListener("click", openKeys);
$("#keysClose").addEventListener("click", () => dlg.close());
$("#keysSave").addEventListener("click", () => {
  const g = $("#kGroq").value.trim(), f = $("#kFood").value.trim();
  if (!g && !f) { kMsg.textContent = "넣을 키를 입력해 주세요."; return; }
  saveKeys({ groqKey: g || null, foodsafetyKey: f || null }, "저장했어요. 바로 적용돼요. \"연결 확인\"으로 키가 맞는지 확인해 보세요.");
});
$("#clearG").addEventListener("click", () => saveKeys({ clear: ["groqKey"] }, "Groq 키를 지웠어요. 다른 AI 키가 없으면 모의 모드로 바뀌어요."));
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
$("#ctaBtn").addEventListener("click", enterChat);
$("#form").addEventListener("submit", (e) => { e.preventDefault(); sendText(input.value); });
$("#photo").addEventListener("change", (e) => { const fs = [...e.target.files]; e.target.value = ""; if (fs.length) sendPhotos(fs); });
$("#devBtn").addEventListener("click", (e) => { const d = $("#dev"); d.hidden = !d.hidden; e.currentTarget.setAttribute("aria-pressed", String(!d.hidden)); });
$("#menu nav").addEventListener("click", (e) => { if (e.target.closest("button")) $("#menu").open = false; });
document.addEventListener("click", (e) => { if (!e.target.closest("#menu")) $("#menu").open = false; });
$("#resetBtn").addEventListener("click", async () => { if (sessionId) await api("DELETE", "/api/session", { sessionId }).catch(() => {}); start(); });
$("#editProfileBtn").addEventListener("click", () => withTyping(() => api("POST", "/api/action", { sessionId, action: { version: "1.0", action: { name: "editProfile", timestamp: new Date().toISOString(), context: {} } } })));
start().catch((e) => chat.append(el("div", { class: "bubble agent" }, "서버에 연결하지 못했어요: " + e.message)));
