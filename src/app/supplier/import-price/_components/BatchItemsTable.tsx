// Batch staged-items table — presentational server component extracted from
// supplier/import-price page.tsx (Phase 15). Pure rendering, no data fetching.

import type { Prisma } from "@/../prisma/generated/client";
import { formatLeadtime } from "@/lib/cart-display";
import { formatUSD } from "@/lib/price";

type StagedItemRow = Prisma.ImportBatchItemGetPayload<{
  select: {
    itemId: true;
    model: true;
    productName: true;
    brandName: true;
    sellPrice: true;
    moq: true;
    condition: true;
    leadTime: true;
    seriesId: true;
  };
}>;

type ItemSeriesInfo = Prisma.SeriesGetPayload<{
  select: { seriesId: true; seriesName: true; brand: { select: { brandName: true } } };
}>;

interface BatchItemsTableProps {
  stagedItems: StagedItemRow[];
  itemSeriesMap: Map<string, ItemSeriesInfo>;
}

// 列宽紧凑自适应：table 不按容器拉伸、不截断内容，各列随内容定宽；
// 总宽超出容器时由外层 overflow-x-auto 提供左右滑动条。
export function BatchItemsTable({ stagedItems, itemSeriesMap }: BatchItemsTableProps) {
  return (
    <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-auto text-xs whitespace-nowrap">
          <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase tracking-wide">
            <tr>
              <th className="px-1.5 py-1 text-left">Brand</th>
              <th className="px-1.5 py-1 text-left">Series</th>
              <th className="px-1.5 py-1 text-left">Model</th>
              <th className="px-1.5 py-1 text-right">Unit Price</th>
              <th className="px-1.5 py-1 text-left">Condition</th>
              <th className="px-1.5 py-1 text-left">Leadtime</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {stagedItems.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-2 py-6 text-center text-slate-400">
                  No rows in this batch.
                </td>
              </tr>
            ) : (
              stagedItems.map((it) => {
                const series = it.seriesId ? (itemSeriesMap.get(it.seriesId) ?? null) : null;
                // Brand 优先取系列归属品牌，回退到 CSV 行内 Brand 列（无系列行也能显示）
                const brandName = series?.brand?.brandName ?? it.brandName ?? null;
                // Leadtime 统一文本（空值回退 In Stock）
                const leadtimeText = formatLeadtime(it.leadTime);
                return (
                  <tr key={it.itemId} className="hover:bg-slate-50">
                    <td className="px-1.5 py-1 text-slate-600">
                      {brandName ?? <span className="text-slate-400 italic">—</span>}
                    </td>
                    <td className="px-1.5 py-1 text-slate-600">
                      {series ? series.seriesName : <span className="text-slate-400 italic">—</span>}
                    </td>
                    <td className="px-1.5 py-1 font-medium text-slate-800">{it.model}</td>
                    <td className="px-1.5 py-1 text-right text-slate-700 tabular-nums">{formatUSD(it.sellPrice)}</td>
                    <td className="px-1.5 py-1 text-slate-600">
                      {it.condition ?? <span className="text-slate-400 italic">—</span>}
                    </td>
                    <td className="px-1.5 py-1 text-slate-700">{leadtimeText}</td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
