// A2UI v1.0 메시지 빌더 (spec: a2ui-project/a2ui specification/v1_0)
// 에이전트→앱: createSurface, updateComponents. 앱→에이전트: action.
export const CATALOG_ID = "urn:nutrimind:a2ui:catalog:v1";

export const txt = (id, text, variant = "body") => ({ id, component: "Text", text, variant });
export const btn = (id, label, name, context = {}, userMessage, variant = "primary") => [
  { id: id + "_label", component: "Text", text: label },
  { id, component: "Button", child: id + "_label", variant, action: { event: { name, context, userMessage } } },
];
export const pick = (id, label, variant, options, path) => ({ id, component: "ChoicePicker", label, variant, options, value: { "@path": path } });

// 화면(surface) 하나 = createSurface + updateComponents. root는 Column.
export function surface(surfaceId, items, dataModel = {}) {
  const comps = []; const top = [];
  for (const it of items) {
    if (Array.isArray(it)) { comps.push(...it); top.push(it[it.length - 1].id); }
    else { comps.push(it); top.push(it.id); }
  }
  comps.unshift({ id: "root", component: "Column", children: top });
  return [
    { version: "1.0", createSurface: { surfaceId, catalogId: CATALOG_ID, sendDataModel: true, dataModel } },
    { version: "1.0", updateComponents: { surfaceId, components: comps } },
  ];
}
