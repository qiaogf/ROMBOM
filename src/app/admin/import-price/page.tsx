import { Download, FileText } from "lucide-react";
import { getAdminSession } from "@/lib/auth-admin";
import { redirect } from "next/navigation";
import { ImportFormBase } from "@/components/import/ImportFormBase";
import { ImportBatchList } from "@/app/admin/_components/ImportBatchList";
import { ImportBatchDetail } from "@/app/admin/_components/ImportBatchDetail";
import { getListData, getDetailData } from "./_data/import-price-data";
import { toStr } from "@/lib/search-params";

export const dynamic = "force-dynamic";

// 产品表上传模板：与运营提供的 Excel 模板保持一致（25 列，仅表头，无示例行）
const TEMPLATE_XLSX = "/templates/product-import-template.xlsx";

export default async function AdminImportPricePage({
  searchParams,
}: {
  searchParams: Promise<{ batch?: string | string[] }>;
}) {
  const session = await getAdminSession();
  if (!session) redirect("/auth/admin-login");

  const sp = await searchParams;
  const batchId = toStr(sp.batch);

  // 左栏：product_info 批次列表（始终加载）
  const { listBatches } = await getListData();

  // 右栏：选中文件的具体内容
  const detail = batchId ? await getDetailData(batchId) : null;
  if (batchId && !detail) redirect("/admin/import-price");

  return (
    <div className="h-full">
      {/* 左右两栏 1:1：左 = 上传+已导入文件；右 = 文件具体内容。宽屏下各自独立滚动 */}
      <div className="grid grid-cols-1 grid-rows-2 lg:grid-cols-2 lg:grid-rows-1 gap-3 h-full">
        {/* 左半 */}
        <div className="min-w-0 flex flex-col gap-3 min-h-0 overflow-auto">
          {/* 上传区域（固定） */}
          <div className="shrink-0 bg-white border border-slate-200 rounded-lg p-3">
            <ImportFormBase
              batchType="product_info"
              title="Upload Products File"
              headerActions={
                <a
                  href={TEMPLATE_XLSX}
                  download="product-import-template.xlsx"
                  className="inline-flex flex-1 min-w-0 items-center justify-center gap-1 px-2 py-1 text-[11px] font-medium text-green-700 border border-green-300 rounded-md hover:bg-green-50"
                >
                  <Download className="w-3 h-3" />
                  Template
                </a>
              }
            />
          </div>

          {/* 文件列表（独立滚动） */}
          <div className="min-h-0 flex-1 flex flex-col">
            <div className="min-h-0 flex-1 overflow-auto">
              <ImportBatchList
                batches={listBatches}
                detailHref={(id) => `/admin/import-price?batch=${id}`}
                emptyHint="No imported files yet. Upload a file above."
              />
            </div>
          </div>
        </div>

        {/* 右半：文件具体内容（独立滚动）；未选文件时显示占位 */}
        <div className="min-w-0 flex flex-col min-h-0">
          {detail ? (
            <div className="min-h-0 flex-1 overflow-auto pr-1">
              <ImportBatchDetail
                batch={detail.batch}
                items={detail.items}
                modelPrices={detail.modelPrices}
                backHref="/admin/import-price"
              />
            </div>
          ) : (
            <div className="h-full flex flex-col items-center justify-center text-center border border-dashed border-slate-200 rounded-lg bg-white/50">
              <FileText className="w-8 h-8 text-slate-300 mb-2" />
              <p className="text-xs text-slate-400">Select a file from the list to view its contents.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
