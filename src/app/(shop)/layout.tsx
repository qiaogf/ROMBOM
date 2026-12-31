import type { ReactNode } from "react";
import { Suspense } from "react";
import { Header } from "@/components/layout/Header";
import { Footer } from "@/components/layout/Footer";
import { Sidebar } from "@/components/layout/Sidebar";
import { getAllCategoriesWithSlug, getAllBrandsWithSlug } from "@/lib/db/navigation";
import { getCurrentUser } from "@/lib/auth";

// Sidebar categories/brands change rarely — cache at build time and revalidate hourly.
export const revalidate = 3600;

export default async function ShopLayout({ children }: { children: ReactNode }) {
  const [categories, brands, user] = await Promise.all([
    getAllCategoriesWithSlug(),
    getAllBrandsWithSlug(),
    getCurrentUser(),
  ]);

  return (
    <>
      <Header />
      {/* 会员审核中提示：弹窗图片/视频需超级管理员审批通过后才可见 */}
      {user?.membershipStatus === "pending" && (
        <div className="bg-amber-50 border-b border-amber-200 text-[11px] text-amber-800 px-3 py-1.5 text-center">
          Your membership is pending approval. Popup images &amp; videos will unlock once approved.
        </div>
      )}
      <div className="flex flex-row flex-1 min-h-0 h-full bg-white">
        <Suspense fallback={<div className="w-40 sm:w-[152px] bg-slate-50 shrink-0 animate-pulse max-sm:hidden" />}>
          <Sidebar categories={categories} brands={brands} />
        </Suspense>
        <main className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {children}
        </main>
      </div>
      <Footer />
    </>
  );
}
