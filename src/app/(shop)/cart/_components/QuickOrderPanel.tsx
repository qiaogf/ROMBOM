"use client";

import { useRef, useState } from "react";
import { lookupCartModels } from "@/app/actions/cartActions";
import type { CartModelLookupInput } from "@/app/actions/cartActions";
import type { CartPageActions } from "./useCartPageActions";

const MAX_EXCEL_SIZE = 2 * 1024 * 1024;
const MAX_QUANTITY = 9999;

function parseQuantity(raw: string, rowLabel: string): number | undefined {
  const value = raw.trim();
  if (!value) return undefined;
  if (!/^\d+$/.test(value)) throw new Error(`${rowLabel}: quantity must be a positive integer`);
  const quantity = Number(value);
  if (quantity < 1 || quantity > MAX_QUANTITY) {
    throw new Error(`${rowLabel}: quantity must be between 1 and 9999`);
  }
  return quantity;
}

function formatModelAndQuantity(model: string, quantity?: number): string {
  return quantity === undefined ? model : `${model} ${quantity}`;
}

function parseTextLine(line: string, index: number): CartModelLookupInput {
  const input = line.trim();
  // 最后一个空格或 Tab 后为数量，前面的订货号允许包含空格。
  const match = input.match(/^(.*\S)[ \t]+([^ \t]+)$/);
  if (!match) return { input, model: input };
  const model = match[1].trim();
  const quantity = parseQuantity(match[2], `Line ${index + 1}`);
  return { input, model, quantity };
}

async function readExcelEntries(file: File): Promise<CartModelLookupInput[]> {
  const XLSX = await import("xlsx");
  const workbook = XLSX.read(await file.arrayBuffer(), { type: "array" });
  const firstSheet = workbook.SheetNames[0];
  if (!firstSheet) throw new Error("The Excel file contains no worksheets");

  const rows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[firstSheet], {
    header: 1,
    raw: false,
    defval: "",
  });
  const textRows = rows.map((row) => row.map((cell) => String(cell ?? "")));
  const isModelHeader = (cell: string) => /^(model|model\s*no\.?|型号|订货号)$/i.test(cell.trim());
  const isQuantityHeader = (cell: string) => /^(qty|quantity|数量|采购数量)$/i.test(cell.trim());
  const headerRow = textRows.findIndex((row) => row.some((cell) => isModelHeader(cell)));
  const modelColumn = headerRow >= 0 ? textRows[headerRow].findIndex(isModelHeader) : 0;
  const quantityColumn = headerRow >= 0 ? textRows[headerRow].findIndex(isQuantityHeader) : 1;
  const startRow = headerRow >= 0 ? headerRow + 1 : 0;
  const entries: CartModelLookupInput[] = [];

  for (let rowIndex = startRow; rowIndex < textRows.length; rowIndex++) {
    const row = textRows[rowIndex];
    const model = (row[modelColumn] ?? "").trim();
    if (!model) continue;
    const quantity = parseQuantity(row[quantityColumn] ?? "", `Excel row ${rowIndex + 1}`);
    entries.push({
      input: formatModelAndQuantity(model, quantity),
      model,
      quantity,
    });
  }
  return entries;
}

export function QuickOrderPanel({ actions }: { actions: CartPageActions }) {
  const [text, setText] = useState("");
  const [pending, setPending] = useState<"query" | "excel" | null>(null);
  const [status, setStatus] = useState("");
  const [statusDetail, setStatusDetail] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const lookupAndAdd = async (inputs: CartModelLookupInput[], source: "text" | "excel") => {
    const result = await lookupCartModels(inputs);
    if (!result.success) {
      setStatus("Import failed");
      setStatusDetail(result.message);
      return;
    }

    // 命中行回写数据库标准型号并保留数量；未命中行保留用户原始内容。
    const standardByInput = new Map(
      result.matches.map((match) => [
        match.input,
        formatModelAndQuantity(match.model, match.quantity),
      ])
    );
    if (source === "excel") {
      setText(inputs.map((entry) => standardByInput.get(entry.input) ?? entry.input).join("\n"));
    } else {
      setText((current) =>
        current
          .split(/\r?\n/)
          .map((line) => standardByInput.get(line.trim()) ?? line)
          .join("\n")
      );
    }

    const added = await actions.addMatchedModels(result.matches);
    const failedInputs = added.failed.map((failure) => failure.input);
    const skipped = [...result.unmatched, ...failedInputs];
    setStatus(`Added ${added.added} · Not added ${skipped.length}`);
    setStatusDetail(
      [
        result.unmatched.length > 0 ? `Unmatched: ${result.unmatched.join(", ")}` : "",
        ...added.failed.map((failure) => `${failure.input}: ${failure.message}`),
      ]
        .filter(Boolean)
        .join("\n")
    );
  };

  const handleQuery = async () => {
    if (pending) return;
    setPending("query");
    setStatus("Importing…");
    setStatusDetail("");
    try {
      const inputs = text
        .split(/\r?\n/)
        .map(parseTextLine)
        .filter((entry) => entry.model.length > 0);
      await lookupAndAdd(inputs, "text");
    } catch (error) {
      setStatus("Import failed");
      setStatusDetail(error instanceof Error ? error.message : "Model import failed. Please try again.");
    } finally {
      setPending(null);
    }
  };

  const handleExcel = async (file: File) => {
    if (pending) return;
    if (file.size > MAX_EXCEL_SIZE) {
      setStatus("Import failed");
      setStatusDetail("The Excel file cannot exceed 2 MB");
      return;
    }

    setPending("excel");
    setStatus("Importing…");
    setStatusDetail("");
    try {
      const entries = await readExcelEntries(file);
      if (entries.length === 0) {
        setStatus("No models found");
        setStatusDetail("Use Model / Qty columns in the first worksheet, or the first two columns");
        return;
      }
      await lookupAndAdd(entries, "excel");
    } catch (error) {
      setStatus("Import failed");
      setStatusDetail(error instanceof Error ? error.message : "Unable to parse the Excel file. Please check the file format.");
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="mt-2 shrink-0 rounded border border-slate-200 bg-white p-2">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-5">
        <textarea
          rows={4}
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Model  Quantity (one per line)"
          aria-label="Quick order model list"
          className="h-[104px] resize-none rounded border border-slate-300 px-2 py-1.5 text-[12px] leading-5 text-slate-800 outline-none placeholder:text-slate-400 focus:border-[#336633] sm:col-span-4"
        />
        <div className="grid h-[104px] grid-rows-4 gap-1 sm:col-span-1">
          <div className="flex items-center justify-center text-[12px] font-bold text-slate-900">
            Quick Order
          </div>
          <button
            type="button"
            onClick={() => void handleQuery()}
            disabled={pending !== null}
            className="rounded border border-emerald-300 bg-emerald-100 text-[11px] font-bold text-emerald-800 transition-colors hover:bg-emerald-200 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {pending === "query" ? "Importing…" : "Model Import"}
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={pending !== null}
            className="rounded border border-sky-300 bg-sky-100 text-[11px] font-bold text-sky-800 transition-colors hover:bg-sky-200 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {pending === "excel" ? "Importing…" : "Excel Import"}
          </button>
          <div
            className="flex min-w-0 items-center justify-center px-1 text-center text-[10px] leading-tight text-slate-500"
            title={statusDetail || status}
          >
            <span className="line-clamp-2 whitespace-pre-line">{statusDetail || status}</span>
          </div>
        </div>
      </div>
      <input
        ref={fileInputRef}
        type="file"
        accept=".xlsx,.xls"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void handleExcel(file);
        }}
      />
    </div>
  );
}
