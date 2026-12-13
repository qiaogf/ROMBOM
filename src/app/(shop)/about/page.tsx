import type { Metadata } from "next";
import { getPage } from "@/lib/content";
import { MarkdownBody } from "@/components/markdown/MarkdownBody";

const SITE_URL = "https://mrobom.com";

export const revalidate = 86400;

export const metadata: Metadata = {
  // 标题已含品牌词，用 absolute 跳过根布局的 "%s | MROBOM-TECH" 模板，避免品牌重复
  title: { absolute: "About MROBOM | MRO Parts, BOM Supply & Technical Support Partner" },
  description:
    "MROBOM supplies MRO parts, BOM materials and custom products with selection support, local warehousing and technical service for design, production and maintenance.",
  alternates: { canonical: `${SITE_URL}/about` },
};

export default async function AboutPage() {
  const { value } = await getPage("about");

  return (
    <div className="flex-1 min-h-0 overflow-y-auto main-scrollbar">
      <div className="h-0.5 bg-amber-400 shrink-0"></div>
      <div className="px-6 py-10 text-left">
        {/* 正文首行已由 Markdown 的绿色标签承担视觉标题，这里保留一个供搜索引擎识别的 H1（视觉隐藏） */}
        <h1 className="sr-only">About MROBOM</h1>
        <MarkdownBody content={value} />
      </div>
    </div>
  );
}
