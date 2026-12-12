import type { Metadata } from "next";
import { getPage } from "@/lib/content";
import { MarkdownBody } from "@/components/markdown/MarkdownBody";

const SITE_URL = "https://mrobom.com";

export const revalidate = 86400;

export const metadata: Metadata = {
  title: "Terms | Privacy | Shipping | Returns & Refunds",
  description:
    "MROBOM terms of sale, privacy policy, shipping and delivery terms, and returns & refunds policy.",
  alternates: { canonical: `${SITE_URL}/terms` },
};

export default async function TermsPage() {
  const { value } = await getPage("terms");

  return (
    <div className="flex-1 min-h-0 overflow-y-auto main-scrollbar">
      <div className="h-0.5 bg-amber-400 shrink-0"></div>
      <div className="px-6 py-10 text-left">
        {/* 正文首行已由 Markdown 的绿色标签承担视觉标题，这里保留一个供搜索引擎识别的 H1（视觉隐藏） */}
        <h1 className="sr-only">Terms | Privacy | Shipping | Returns &amp; Refunds</h1>
        <MarkdownBody content={value} />
      </div>
    </div>
  );
}
