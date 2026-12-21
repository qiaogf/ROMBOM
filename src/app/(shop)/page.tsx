import type { Metadata } from "next";
import Link from "next/link";
import { Tag } from "lucide-react";
import ProductionLineHero from "@/components/home/ProductionLineHero";
import { ProductPriceTable } from "@/components/ProductPriceTable";
import { MarkdownBody } from "@/components/markdown/MarkdownBody";
import { getHeroHotspotSections } from "@/app/actions/hotspots/public";
import { getFlatPriceTableGroupsByCategorySlug } from "@/lib/db/products/queries";
import { getPage } from "@/lib/content";

const homeTitle = "MROBOM | Industrial MRO Spare Parts, BOM & Custom Components";
const homeDescription =
  "Global industrial MRO spare parts, BOM materials and custom components. Fast quotations and local warehousing for manufacturing maintenance.";

export const metadata: Metadata = {
  // 标题已含品牌词，用 absolute 跳过根布局的 "%s | MROBOM-TECH" 模板，避免品牌重复
  title: { absolute: homeTitle },
  description: homeDescription,
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    locale: "en_US",
    siteName: "MROBOM-TECH",
    url: "/",
    title: homeTitle,
    description: homeDescription,
    images: [
      {
        url: "/og-image.png",
        type: "image/png",
        width: 1200,
        height: 630,
        alt: "MROBOM-TECH flexible automation production line",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: homeTitle,
    description: homeDescription,
    images: [{ url: "/og-image.png", alt: "MROBOM-TECH flexible automation production line" }],
  },
};

const siteUrl = "https://mrobom.com";

// 首页内容由 Hotspot Manager 实时驱动（上下线/改名/改菜单需立即生效），
// 因此禁用静态预渲染，避免构建期快照导致后台改动要等 revalidate 周期。
export const dynamic = "force-dynamic";

export default async function RootPage() {
  // Load all online hotspot images (ordered by upload time) + editable homepage intro
  const [heroSections, homepage, onSaleGroups] = await Promise.all([
    getHeroHotspotSections(),
    getPage("homepage"),
    // On Sale 专区数据：独立类目（多品牌、无系列），与常规类目数据互不影响
    getFlatPriceTableGroupsByCategorySlug("on-sale"),
  ]);

  // 首页锚导航：Markdown 中若已写 `[..](#section-..)` 链接则以其为准，
  // 否则按当前板块自动生成原生锚链接（保证开箱即可跳转）
  const sectionAnchors = heroSections.map((section) => section.anchor);
  const hasCustomNav = /\]\(#[^)]+\)/.test(homepage.value);

  const jsonLd = [
    {
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: "MROBOM-TECH",
      url: siteUrl,
      inLanguage: "en",
      description: "Cross-Border MRO Industrial Supply Platform",
      potentialAction: {
        "@type": "EntryPoint",
        urlTemplate: `${siteUrl}/search?q={search_term_string}`,
      },
      "query-input": "required name=search_term_string",
    },
    {
      "@context": "https://schema.org",
      "@type": "Organization",
      name: "MROBOM-TECH",
      legalName: "MROBOM-TECH",
      url: siteUrl,
      logo: `${siteUrl}/og-image.png`,
      image: `${siteUrl}/og-image.png`,
      description:
        "Automation components, electrical parts, fluid power and sensors from trusted global manufacturers.",
    },
  ];

  return (
    <div className="flex-1 min-h-0 overflow-y-scroll main-scrollbar">
      {jsonLd.map((schema, i) => (
        <script
          key={i}
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }}
        />
      ))}
      <div className="h-0.5 bg-amber-400 shrink-0"></div>

      <div className="px-3 sm:px-4 py-6 text-left scroll-smooth">
        {/* 所有展示图统一由 Hotspot Manager 上下线：无已上线图片时显示欢迎词 */}
        {heroSections.length > 0 ? (
          <div className="flex flex-col">
            {/* 视觉隐藏的页面主标题：图片展示时不占版面，但为搜索引擎提供唯一 H1 */}
            <h1 className="sr-only">
              Flexible Automation Production Line — MROBOM-TECH Industrial MRO Supply
            </h1>

            {/* 静态业务介绍 + 页内锚导航（服务端渲染，运营可在 Admin → Content → Homepage 维护） */}
            <div className="mb-6 rounded border border-slate-200 bg-white px-4 py-4 sm:px-6">
              <MarkdownBody
                content={homepage.value}
                validAnchors={sectionAnchors}
                className="text-sm"
              />
              {!hasCustomNav && (
                <nav aria-label="Homepage sections" className="mt-4 border-t border-slate-200 pt-3">
                  <ul className="flex flex-wrap gap-2">
                    {heroSections.map((section) => (
                      <li key={section.anchor}>
                        <a
                          href={`#${section.anchor}`}
                          className="inline-block rounded-full border border-green-700 px-3 py-1 text-[12px] font-semibold text-green-800 hover:bg-green-50"
                        >
                          {section.name}
                        </a>
                      </li>
                    ))}
                  </ul>
                </nav>
              )}
            </div>

            {heroSections.map((section, idx) => {
              // 加载策略（Next.js 16：priority 已废弃，用 loading/fetchPriority 表达）：
              // · 前 2 张（首屏 + 次屏顶部）loading=eager + fetchPriority=high → 立即加载、最高调度
              // · 后 4 张不传 props → 走默认 loading=lazy + fetchPriority=auto，
              //   滚动到附近才拉取且不抢首屏带宽；blurDataURL 兜底模糊轮廓
              const isAboveFold = idx < 2;
              return (
                <section
                  key={section.imageId}
                  id={section.anchor}
                  aria-labelledby={`${section.anchor}-title`}
                  className="mb-6 scroll-mt-4"
                >
                  <h2
                    id={`${section.anchor}-title`}
                    className="sr-only"
                  >
                    {section.name}
                  </h2>
                  <div className="border border-slate-200 rounded bg-white overflow-hidden">
                    <ProductionLineHero
                      alt={section.name}
                      loading={isAboveFold ? "eager" : undefined}
                      fetchPriority={isAboveFold ? "high" : undefined}
                      dbData={{
                        imagePath: section.imagePath,
                        width: section.width || 1600,
                        height: section.height || 900,
                        blurDataURL: section.blurDataURL,
                        groups: section.groups,
                      }}
                    />
                  </div>
                </section>
              );
            })}
          </div>
        ) : (
          <div className="flex min-h-[60vh] items-center justify-center border border-slate-200 rounded bg-gradient-to-b from-white to-slate-50 px-6 py-16">
            <div className="max-w-xl text-center">
              <h1 className="font-logo text-4xl tracking-wider text-green-800 sm:text-5xl">
                Welcome to MROBOM-TECH!
              </h1>
            </div>
          </div>
        )}

        {/* On Sale 专区：独立于常规类目展示（多品牌、无系列），无数据时不渲染 */}
        {onSaleGroups.length > 0 && (
          <section id="on-sale" aria-labelledby="on-sale-title" className="scroll-mt-4">
            <div className="mb-2 flex items-baseline justify-between">
              <h2
                id="on-sale-title"
                className="flex items-center gap-1.5 text-sm font-semibold text-green-800"
              >
                <Tag className="h-4 w-4" />
                On Sale
              </h2>
              <Link
                href="/category/on-sale"
                className="text-[11px] font-medium text-green-700 hover:underline"
              >
                View all on-sale models
              </Link>
            </div>
            <ProductPriceTable
              seriesGroups={onSaleGroups}
              showSeriesHeader={true}
              stickyOffset={0}
            />
          </section>
        )}
      </div>
    </div>
  );
}
