/**
 * Shared CSV/Excel parsing + header resolution helpers for import-price routes.
 *
 * Used by:
 *   - src/app/api/admin/import-price/route.ts   (product_info + price batches)
 *   - src/app/api/supplier/import-price/route.ts (price batches only)
 *
 * Server-safe: no React/next imports. Pure data parsing.
 * `slugify` lives in @/lib/db/types — both routes import it from there directly.
 */

/** RFC-4180 compliant CSV parser (handles quoted fields, embedded commas/newlines). */
export function parseCsv(input: string): string[][] {
  const rows: string[][] = [];
  let field = "";
  let row: string[] = [];
  let inQuotes = false;
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"') { inQuotes = true; i++; continue; }
    if (ch === ",") { row.push(field); field = ""; i++; continue; }
    if (ch === "\r") { if (input[i + 1] === "\n") i++; row.push(field); field = ""; rows.push(row); row = []; i++; continue; }
    if (ch === "\n") { row.push(field); field = ""; rows.push(row); row = []; i++; continue; }
    field += ch; i++;
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  if (rows.length > 0) { const last = rows[rows.length - 1]; if (last.length === 1 && last[0] === "") rows.pop(); }
  return rows;
}

/** exceljs 单元格值归一化为文本，避免对象被 String() 成 "[object Object]"：
 *  - 公式单元格 { formula, result } → 计算结果
 *  - 超链接单元格 { text, hyperlink } → 取真实链接（Excel 常把 URL 自动存成超链接）
 *  - 富文本单元格 { richText: [{ text }] } → 拼接纯文本
 *  - 其余原始值直接转字符串
 */
function excelCellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v !== "object") return String(v);
  const o = v as {
    result?: unknown;
    text?: unknown;
    hyperlink?: unknown;
    richText?: Array<{ text?: unknown }>;
  };
  if ("result" in o) return String(o.result ?? "");
  if (o.hyperlink) return String(o.hyperlink);
  if (Array.isArray(o.richText)) return o.richText.map((t) => String(t?.text ?? "")).join("");
  if ("text" in o) return String(o.text ?? "");
  return String(v);
}

/** Excel (.xlsx/.xls) parser via exceljs. Returns rows as string[][]. */
export async function parseExcel(buffer: Buffer): Promise<string[][]> {
  const { Workbook } = await import("exceljs");
  const wb = new Workbook();
  await wb.xlsx.load(buffer as unknown as Parameters<typeof wb.xlsx.load>[0]);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error("No worksheet found in Excel file.");
  const rows: string[][] = [];
  ws.eachRow({ includeEmpty: false }, (row: { eachCell: (opts: { includeEmpty: boolean }, cb: (cell: { value: unknown }) => void) => void }) => {
    const vals: string[] = [];
    row.eachCell({ includeEmpty: true }, (cell: { value: unknown }) => {
      vals.push(excelCellText(cell.value));
    });
    rows.push(vals);
  });
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/**
 * Header alias map — canonical name → list of accepted aliases.
 * Union of admin and supplier templates. Canonical keys not used by a route
 * (e.g. "qty" for admin) are simply ignored by that route's REQUIRED check.
 */
const HEADER_ALIASES: Record<string, string[]> = {
  productname: ["productname", "name", "product"],
  model: ["model", "modelno", "modelnumber", "partnumber"],
  description: ["description", "desc"],
  origin: ["origin", "placeoforigin", "countryoforigin"],
  certification: ["certification", "certifications", "cert", "certificate"],
  brandname: ["brand", "brandname"],
  category: ["category", "categoryname", "productcategory"],
  series: ["series"],
  condition: ["productcondition", "condition"],
  length: ["length"],
  width: ["width"],
  height: ["height"],
  diameter: ["diameter"],
  dimensionunit: ["dimensionunit", "dimension"],
  weight: ["weight"],
  packingweight: ["packingweight", "packing"],
  weightunit: ["weightunit"],
  batteryattributes: ["batteryattributes", "battery"],
  datasheetlink: ["datasheetlink", "datasheet"],
  costprice: ["costprice", "cost"],
  unitprice: ["unitprice", "price"],
  sellprice: ["sellprice"],
  markup: ["markup"],
  moq: ["moq", "quantity", "qty"],
  qty: ["qty"],
  unit: ["unit", "uom"],
  stockstatus: ["stockstatus", "status", "stock"],
  leadtime: ["leadtime", "deliverytime", "delivery"],
  popuptext: ["popuptext", "popup"],
  popupimage: ["popupimage", "popupimg"],
  popupvideo: ["popupvideo"],
};

/** Normalize header text: lowercase + strip whitespace/underscores/punct. */
function normHeader(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s_\-()（）:：/]/g, "");
}

/**
 * Resolve a raw header cell to its canonical name.
 * Exact match on normalized alias; falls back to the normalized key itself
 * (so unknown headers like "foobar" stay as "foobar" and are simply ignored).
 */
export function resolveHeader(raw: string): string {
  const key = normHeader(raw);
  for (const [canonical, aliases] of Object.entries(HEADER_ALIASES)) {
    if (aliases.some((a) => normHeader(a) === key)) return canonical;
  }
  return key;
}

/**
 * Parse a numeric string, stripping currency symbols / thousands separators / unit suffixes.
 * "$1,234.56" → 1234.56; "15.00 USD" → 15.00; "" → null; "abc" → null.
 */
export function toDecimal(value: string | undefined): number | null {
  if (!value) return null;
  // 剥离货币符号/千分位/单位后缀
  const cleaned = value.replace(/[^0-9.\-]/g, "");
  if (!cleaned || cleaned === "-" || cleaned === ".") return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

/**
 * Leadtime 列归一化（stockStatus + leadTime 合并为单一 leadTime 后的导入口径）：
 *   空 → "In Stock"；含 "out of stock"/"缺货" → "Out of Stock"；
 *   含 "in stock"/"现货"/"stock" → "In Stock"；否则保留原文（如 "3-5 days"）。
 */
export function normalizeLeadtime(value: string | null | undefined): string {
  const v = (value ?? "").trim();
  if (!v) return "In Stock";
  const t = v.toLowerCase();
  if (t.includes("out of stock")) return "Out of Stock";
  if (t.includes("stock")) return "In Stock";
  return v;
}

// ── 字段长度上限（字符）—— 超限行在导入时拒绝 ──
// Category 不在此列：它必须匹配导航已有类目（存在性校验已覆盖，且已存在类目名可超 15 字符）
// Model 放宽到 60：Danfoss 等品牌的长型号编码可达 40 字符（如 FC-302P2K2T5E20H1XXXXXSXXXXAL）
// Description 放宽到 200：Danfoss 功率规格描述可达 154 字符；展示端均有截断保护（line-clamp-2 / truncate）
const FIELD_LIMITS = {
  brandname: 15,
  series: 50,
  model: 60,
  productname: 50,
  description: 200,
} as const;

/**
 * 校验单行字段长度。返回首个超限字段的错误消息；全部合规返回 null。
 * 仅校验将写入/新建的名称字段；匹配到系统已有系列的行无需校验 Series 长度。
 */
export function validateFieldLengths(fields: {
  brandname?: string | null;
  series?: string | null;
  model?: string | null;
  productname?: string | null;
  description?: string | null;
}): string | null {
  const checks: Array<[keyof typeof FIELD_LIMITS, string, string | null | undefined]> = [
    ["brandname", "Brand", fields.brandname],
    ["series", "Series", fields.series],
    ["model", "Model", fields.model],
    ["productname", "Product", fields.productname],
    ["description", "Description", fields.description],
  ];
  for (const [key, label, value] of checks) {
    if (value && value.length > FIELD_LIMITS[key]) {
      return `${label} "${value.slice(0, 30)}${value.length > 30 ? "…" : ""}" exceeds the ${FIELD_LIMITS[key]}-character limit (${value.length} chars).`;
    }
  }
  return null;
}

/** Brand 缺失时的自动填充品牌名（有 Series 无 Brand 的行归此品牌；复用系统已有的 Generic 品牌） */
export const GENERIC_BRAND_NAME = "Generic";

/** 特殊类目判定：`<xxx>` / `(xxx)` 格式（点击跳过系列选择，直接展示公开价表） */
export function isSpecialCategoryName(name: string): boolean {
  return /[()<>]/.test(name);
}

// ── 报价行唯一键 / 批次内去重辅助 ──

/** 文本归一化：去首尾空格 + 转小写（唯一键/去重键统一口径） */
export function normQuoteText(v: string | null | undefined): string {
  return (v ?? "").trim().toLowerCase();
}

/** 交期排序权重：越小越快。空值视同现货；Out of Stock 视为最慢 */
export function leadTimeRank(lt: string | null | undefined): number {
  const s = (lt ?? "").trim().toLowerCase();
  if (!s) return 0;
  if (s.includes("out of stock")) return 99999;
  if (s.includes("in stock")) return 0;
  const m = s.match(/\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : 10000;
}

interface QuoteKeyParts {
  categoryId: string;
  model: string;
  condition: string | null;
  supplierId: string | null;
  brandId: string | null;
}

/** 报价行唯一键：Category + Model + Condition + 供应商键（供应商 > 品牌 > none） */
export function buildModelPriceQuoteKey(p: QuoteKeyParts): string {
  const supplierKey = p.supplierId ? `s:${p.supplierId}` : p.brandId ? `b:${p.brandId}` : "none";
  return [p.categoryId, normQuoteText(p.model), normQuoteText(p.condition), supplierKey].join("|");
}

/** 产品属性行唯一键（product_info 批次），与价格/报价行分离 */
export function buildBaseQuoteKey(categoryId: string, model: string): string {
  return ["base", categoryId, normQuoteText(model)].join("|");
}

/** 批次内去重键：Category + Model + Condition + Leadtime */
export function buildBatchDedupeKey(p: {
  category: string | null;
  model: string;
  condition: string | null;
  leadTime: string | null;
}): string {
  return [
    normQuoteText(p.category),
    normQuoteText(p.model),
    normQuoteText(p.condition),
    normQuoteText(p.leadTime),
  ].join("|");
}
