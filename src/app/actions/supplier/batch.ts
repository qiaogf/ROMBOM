"use server";

// Supplier batch actions — delete / view / update-purchase-order.
// All require an authenticated supplier session; ownership is checked against session.supplierId.

import { prisma } from "@/lib/prisma";
import { getSupplierSession } from "@/lib/auth-admin";
import { deleteBatchDeep } from "@/app/actions/admin/import-batch/lifecycle/delete";

// ── 供应商删除自己上传的导入批次 ──
// 权限：仅可删除 supplierId === session.supplierId 的批次。
// 实际深删复用 admin 侧 deleteBatchDeep：回滚线上 ModelPrice/Product/SupplierQuote，
// 并清理删除后不再被引用的孤儿 Series / CategoryBrand / Brand，同时刷新前台缓存
// （避免每删一次文件就在导航里残留一批空系列）。
export async function deleteSupplierImportBatch(formData: FormData): Promise<{ success: boolean; message: string }> {
  const importBatchId = (formData.get("importBatchId") as string)?.trim();
  if (!importBatchId) return { success: false, message: "Import batch ID is required." };

  const session = await getSupplierSession();
  if (!session) return { success: false, message: "Unauthorized. Supplier login required." };

  // 先做归属校验，再交给深删逻辑，防止越权删除他人批次
  const batch = await prisma.importBatch.findUnique({
    where: { importBatchId },
    select: { supplierId: true },
  });
  if (!batch) return { success: false, message: "Import batch not found." };
  if (batch.supplierId !== session.supplierId) {
    return { success: false, message: "You can only delete your own uploaded files." };
  }

  const res = await deleteBatchDeep(importBatchId);
  return res.success
    ? { success: true, message: "Your file and all its prices have been deleted." }
    : res;
}
