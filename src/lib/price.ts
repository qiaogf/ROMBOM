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
  if (typeof value.toString === "function") {
    return value.toString();
  }
  return "0";
}

/**
 * 安全取数：Prisma.Decimal 经 RSC 序列化后可能退化为 {s,e,d} 平面对象（原型丢失，
 * Number() 会得 NaN）。兼容 数字 / 字符串 / 真Decimal / 序列化退化对象 四种形态。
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
    const obj = value as { s?: number; e?: number; d?: number[] };
    if (Array.isArray(obj.d) && typeof obj.e === "number") {
      const sign = obj.s === -1 ? -1 : 1;
      const digits = obj.d.join("");
      return sign * Number(digits) * Math.pow(10, obj.e - (obj.d.length - 1));
    }
    if (typeof obj === "object" && "toString" in obj) {
      const n = parseFloat(String(value));
      return Number.isNaN(n) ? 0 : n;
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