// HS Code inference — match 6-digit category codes by keywords in product name/model/description.
// Purpose: give consistent defaults for admin to confirm or edit in Sales detail.
// Returns "" when no match; the system never fabricates a specific commodity code.

const HS_RULES: Array<{ keywords: string[]; code: string }> = [
  { keywords: ["pump"], code: "8413.70" },
  { keywords: ["compressor"], code: "8414.30" },
  { keywords: ["fan"], code: "8414.59" },
  { keywords: ["cylinder"], code: "8412.21" },
  { keywords: ["valve"], code: "8481.80" },
  { keywords: ["bearing"], code: "8482.10" },
  { keywords: ["gear", "reducer"], code: "8483.40" },
  { keywords: ["coupling"], code: "8483.60" },
  { keywords: ["seal", "gasket", "o-ring"], code: "8484.20" },
  { keywords: ["filter"], code: "8421.23" },
  { keywords: ["motor"], code: "8501.10" },
  { keywords: ["inverter"], code: "8504.40" },
  { keywords: ["transformer"], code: "8504.31" },
  { keywords: ["battery"], code: "8507.60" },
  { keywords: ["sensor"], code: "9026.20" },
  { keywords: ["cable", "wire"], code: "8544.42" },
  { keywords: ["connector"], code: "8536.69" },
  { keywords: ["switch"], code: "8536.50" },
  { keywords: ["relay"], code: "8536.41" },
  { keywords: ["pcb", "circuit board"], code: "8534.00" },
  { keywords: ["led"], code: "8539.50" },
  { keywords: ["screw", "bolt", "nut"], code: "7318.15" },
  { keywords: ["spring"], code: "7320.20" },
  { keywords: ["chain"], code: "7315.11" },
  { keywords: ["belt"], code: "4010.39" },
  { keywords: ["flange"], code: "7307.21" },
  { keywords: ["pipe", "tube"], code: "7304.31" },
  { keywords: ["display", "monitor"], code: "8528.52" },
  { keywords: ["camera"], code: "8525.89" },
  { keywords: ["keyboard", "mouse"], code: "8471.60" },
  { keywords: ["laptop", "computer"], code: "8471.30" },
  { keywords: ["tool", "drill"], code: "8207.50" },
  { keywords: ["magnet"], code: "8505.11" },
];

/** Infer HS Code from text fragments; returns "" when no match */
export function inferHsCode(...parts: Array<string | null | undefined>): string {
  const text = parts.filter(Boolean).join(" ").toLowerCase();
  if (!text) return "";
  for (const rule of HS_RULES) {
    if (rule.keywords.some((keyword) => text.includes(keyword))) return rule.code;
  }
  return "";
}
