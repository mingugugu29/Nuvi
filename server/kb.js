// RAG 지식 베이스: 근거 문서(07_레퍼런스) + 시드 데이터를 청크로 나누고 BM25로 검색한다.
// 설계(RAG_A2UI_설계안 §4): 코퍼스가 작으므로 임베딩 없이 키워드(BM25) + 구조화 조회로 시작.
import fs from "node:fs";
import path from "node:path";
import { DATA, ROOT } from "./env.js";

const chunks = [];

function tokenize(text) {
  const t = String(text).toLowerCase().replace(/[^0-9a-z가-힣μ+.\-\s]/g, " ");
  const words = t.split(/\s+/).filter((w) => w.length > 0);
  const out = [];
  for (const w of words) {
    out.push(w);
    // 한국어는 조사 때문에 정확 일치가 어려워 2글자 조각도 색인한다
    if (/[가-힣]/.test(w) && w.length > 2) for (let i = 0; i < w.length - 1; i++) out.push(w.slice(i, i + 2));
  }
  return out;
}

function addChunk(c) {
  const tokens = tokenize(c.title + " " + c.text);
  const tf = new Map();
  for (const tk of tokens) tf.set(tk, (tf.get(tk) || 0) + 1);
  chunks.push({ ...c, len: tokens.length, tf });
}

function chunkMarkdown(file) {
  const src = fs.readFileSync(path.join(DATA.refDir, file), "utf8").replace(/\r\n/g, "\n");
  const lines = src.split("\n");
  let h2 = "", h3 = "", buf = [], tableHeader = null, idx = 0;
  const flush = () => {
    const text = buf.join("\n").trim();
    if (text.length > 20) addChunk({ id: file + "#" + idx++, source: file, title: [h2, h3].filter(Boolean).join(" > ") || file, text: text.slice(0, 900) });
    buf = [];
  };
  for (const line of lines) {
    if (/^##\s/.test(line)) { flush(); h2 = line.replace(/^#+\s*/, ""); h3 = ""; tableHeader = null; continue; }
    if (/^###\s/.test(line)) { flush(); h3 = line.replace(/^#+\s*/, ""); tableHeader = null; continue; }
    if (/^\|/.test(line)) {
      // 표는 행 단위로 쪼개고 머리행을 붙인다 (설계 §4.2)
      if (!tableHeader) { flush(); tableHeader = line; continue; }
      if (/^\|[\s\-:|]+\|$/.test(line)) continue;
      addChunk({ id: file + "#" + idx++, source: file, title: [h2, h3].filter(Boolean).join(" > "), text: tableHeader + "\n" + line });
      continue;
    }
    tableHeader = null;
    buf.push(line);
  }
  flush();
}

function chunkSeed() {
  const supps = JSON.parse(fs.readFileSync(path.join(DATA.seedDir, "supplements.json"), "utf8"));
  for (const s of supps) {
    const warn = (s.warnings && s.warnings.ko) || [];
    const ben = (s.benefits && s.benefits.ko) || [];
    addChunk({
      id: "supplements.json#" + s.id, source: "supplements.json", title: s.name + " (" + s.id + ")",
      text: `${s.name}(${s.nameEn}) 근거수준 ${s.evidenceLevel}. 효능: ${ben.join(", ")}. 주의: ${warn.join(", ")}. 맞지 않는 경우: ${(s.notSuitableFor || []).join(", ")}.` + (s.recommendable === false ? " 국내 의약품 성분이라 추천하지 않음." : ""),
    });
  }
}

function chunkCatalog() {
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "iherb_catalog.json"), "utf8"));
  for (const p of catalog.products) {
    addChunk({
      id: "iherb#" + p.id, source: "iherb_catalog.json", title: p.name,
      text: [p.brand, ...p.categories, ...p.ingredients.map((i) => `${i.name} ${i.amount ?? "함량 미표기"} ${i.unit || ""}`)].filter(Boolean).join(" · ").slice(0, 900),
      productId: p.id, url: p.url,
    });
  }
}

export function buildKB() {
  chunks.length = 0;
  for (const f of fs.readdirSync(DATA.refDir).filter((f) => f.endsWith(".md")).sort()) chunkMarkdown(f);
  chunkSeed();
  chunkCatalog();
  return chunks.length;
}

export function search(query, k = 6, catalogOnly = false) {
  const q = tokenize(query);
  if (!q.length || !chunks.length) return [];
  const corpus = chunks.filter((c) => catalogOnly ? c.source === "iherb_catalog.json" : c.source !== "iherb_catalog.json");
  const N = corpus.length;
  if (!N) return [];
  const avg = corpus.reduce((a, c) => a + c.len, 0) / N;
  const df = new Map();
  for (const tk of new Set(q)) df.set(tk, corpus.filter((c) => c.tf.has(tk)).length);
  const k1 = 1.4, b = 0.75;
  const scored = corpus.map((c) => {
    let s = 0;
    for (const tk of q) {
      const f = c.tf.get(tk); if (!f) continue;
      const idf = Math.log(1 + (N - df.get(tk) + 0.5) / (df.get(tk) + 0.5));
      s += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * c.len / avg));
    }
    return { c, s };
  }).filter((x) => x.s > 0).sort((a, b2) => b2.s - a.s).slice(0, k);
  return scored.map(({ c, s }) => ({ id: c.id, source: c.source, title: c.title, text: c.text, productId: c.productId, url: c.url, score: Math.round(s * 100) / 100 }));
}
