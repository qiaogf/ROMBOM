export type DecimalLike = { toString: () => string };

function decimalToString(value: DecimalLike | string | number | null | undefined): string {
  if (value === null || value === undefined) {
    return "0";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    return value.toString();
  }
  if (typeof value.toString === "function" && value.toString !== Object.prototype.toString) {
    return value.toString();
  }
  // 序列化退化的 Decimal（{s,e,d} 平面对象）：先还原成数字再格式化
  return String(decimalToNumber(value));
}

/**
 * 安全取数：Prisma.Decimal 经 RSC 序列化后可能退化为 {s,e,d} 平面对象（原型丢失，
 * Number() 会得 NaN）。兼容 数字 / 字符串 / 真Decimal / 序列化退化对象 四种形态。
 *
 * 注意：decimal.js 的 d 是 base-1e7 分段（每段 7 位），不是逐位数字。
 * 例：52.1 → { s:1, e:1, d:[52, 1000000] }，旧实现按逐位拼接会得到 521000000。
 */
export function decimalToNumber(
  value: DecimalLike | string | number | null | undefined,
): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string") {
    const n = parseFloat(value);
    return Number.isNaN(n) ? 0 : n;
  }
  if (value && typeof value === "object") {
    // 真 Decimal / 自定义 toString：直接按字符串解析（精度最好）
    if (
      typeof value.toString === "function" &&
      value.toString !== Object.prototype.toString
    ) {
      const n = parseFloat(String(value));
      if (Number.isFinite(n)) return n;
    }
    // 序列化退化对象：按 base-1e7 分段还原
    const obj = value as { s?: number; e?: number; d?: number[] };
    if (
      Array.isArray(obj.d) &&
      obj.d.length > 0 &&
      typeof obj.e === "number" &&
      obj.d.every((chunk) => typeof chunk === "number")
    ) {
      const [head, ...rest] = obj.d;
      const digits = String(head) + rest.map((c) => String(c).padStart(7, "0")).join("");
      const exponent = obj.e - 7 * (obj.d.length - 1) - (String(head).length - 1);
      const magnitude = parseFloat(`${digits}e${exponent}`);
      if (Number.isFinite(magnitude)) return obj.s === -1 ? -magnitude : magnitude;
    }
  }
  return 0;
}

export function formatUSD(amount: number | string | DecimalLike | null | undefined): string {
  const str = decimalToString(amount);
  const num = normalizeAmount(str);
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num);
}

export function formatUSDWithoutSymbol(amount: number | string | DecimalLike | null | undefined): string {
  const str = decimalToString(amount);
  const num = normalizeAmount(str);
  return new Intl.NumberFormat("en-US", {
    style: "decimal",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    useGrouping: true,
  }).format(num);
}

function normalizeAmount(amount: number | string | null | undefined): number {
  if (amount === null || amount === undefined || amount === "") {
    return 0;
  }
  
  if (typeof amount === "string") {
    const cleaned = amount.replace(/[^0-9.-]/g, "");
    const parsed = parseFloat(cleaned);
    return isNaN(parsed) ? 0 : parsed;
  }
  
  if (typeof amount === "number") {
    if (isNaN(amount) || !isFinite(amount)) {
      return 0;
    }
    return amount;
  }
  
  return 0;
}