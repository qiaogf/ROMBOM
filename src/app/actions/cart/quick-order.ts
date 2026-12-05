"use server";

import { prisma } from "@/lib/prisma";

const MAX_MODELS_PER_LOOKUP = 100;
const MAX_MODEL_LENGTH = 200;

export interface CartModelLookupInput {
  /** 原始行，用于命中后回写及结果提示 */
  input: string;
  /** 不含数量的型号部分 */
  model: string;
  /** 用户指定数量；省略时由加购流程采用 MOQ */
  quantity?: number;
}

export interface CartModelMatch {
  /** 用户原始输入，用于命中后回写标准型号及结果提示 */
  input: string;
  modelPriceId: string;
  model: string;
  moq: number;
  quantity?: number;
}

interface CartModelLookupResult {
  success: boolean;
  message: string;
  matches: CartModelMatch[];
  unmatched: string[];
}

interface ModelMatchRow {
  modelPriceId: string;
  model: string;
  moq: number;
  normalizedModel: string;
}

function normalizeModelForMatch(value: string): string {
  return value.replace(/[\s-]+/g, "");
}

/** 按型号批量查询可加购价格行；比较时忽略空白和短横，保留调用方原始输入。 */
export async function lookupCartModels(inputs: CartModelLookupInput[]): Promise<CartModelLookupResult> {
  const empty = { matches: [], unmatched: [] };
  try {
    if (
      !Array.isArray(inputs) ||
      inputs.some(
        (entry) =>
          !entry ||
          typeof entry.input !== "string" ||
          typeof entry.model !== "string" ||
          (entry.quantity !== undefined &&
            (!Number.isInteger(entry.quantity) || entry.quantity < 1 || entry.quantity > 9999))
      )
    ) {
      return { ...empty, success: false, message: "Invalid model or quantity list" };
    }
    if (inputs.length > MAX_MODELS_PER_LOOKUP) {
      return {
        ...empty,
        success: false,
        message: `You can import up to ${MAX_MODELS_PER_LOOKUP} models at a time`,
      };
    }

    const entries = inputs
      .map((entry) => ({
        input: entry.input,
        quantity: entry.quantity,
        normalized: normalizeModelForMatch(entry.model),
      }))
      .filter((entry) => entry.normalized.length > 0);
    if (entries.length === 0) {
      return { ...empty, success: false, message: "Enter at least one model" };
    }
    if (entries.some((entry) => entry.normalized.length > MAX_MODEL_LENGTH)) {
      return { ...empty, success: false, message: `Each model must be ${MAX_MODEL_LENGTH} characters or fewer` };
    }

    const normalizedModels = [...new Set(entries.map((entry) => entry.normalized))];
    const rows = await prisma.$queryRaw<ModelMatchRow[]>`
      SELECT
        "modelPriceId",
        "model",
        "moq",
        regexp_replace("model", '[[:space:]-]', '', 'g') AS "normalizedModel"
      FROM "ModelPrice"
      WHERE "isActive" = true
        AND "status" = 'on_sale'
        AND regexp_replace("model", '[[:space:]-]', '', 'g') IN (
          SELECT model_value
          FROM jsonb_array_elements_text(${JSON.stringify(normalizedModels)}::jsonb)
            AS input_models(model_value)
        )
      ORDER BY
        "isWinnerPrice" DESC,
        "isWinnerLeadTime" DESC,
        "sellPrice" ASC,
        "updatedAt" DESC
    `;

    const bestByModel = new Map<string, ModelMatchRow>();
    for (const row of rows) {
      if (!bestByModel.has(row.normalizedModel)) bestByModel.set(row.normalizedModel, row);
    }

    const matches: CartModelMatch[] = [];
    const unmatched: string[] = [];
    for (const entry of entries) {
      const row = bestByModel.get(entry.normalized);
      if (row) {
        matches.push({
          input: entry.input,
          modelPriceId: row.modelPriceId,
          model: row.model,
          moq: row.moq,
          quantity: entry.quantity,
        });
      } else {
        unmatched.push(entry.input);
      }
    }

    return { success: true, message: "OK", matches, unmatched };
  } catch (error) {
    console.error("Lookup cart models error:", error);
    return { ...empty, success: false, message: "Model import failed. Please try again." };
  }
}
