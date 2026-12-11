import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeSanitize from "rehype-sanitize";
import rehypeSlug from "rehype-slug";

/**
 * Site Markdown renderer
 *
 * Shared by /about, /terms and the admin preview, so preview output equals production.
 * Security: rehype-sanitize cleans user input first, then rehype-slug adds heading ids
 * (ids come from the plugin, not arbitrary user attributes). No dangerouslySetInnerHTML.
 * Note: react-markdown passes non-DOM props such as `node` to custom components, so only
 * the fields we need are forwarded to avoid leaking node="[object Object]" into the HTML.
 */

export function MarkdownBody({
  content,
  validAnchors,
  className = "text-[13px]",
}: {
  content: string;
  /**
   * 允许的页内锚点（不含 #）。传入后，指向不存在板块的 `#anchor` 链接会被降级为纯文本，
   * 用于首页：删除板块后自动清理无效锚链接，避免死链。
   */
  validAnchors?: string[];
  /** 基础字号覆盖（默认 13px）。首页简介卡片需要比正文略大时传入。 */
  className?: string;
}) {
  return (
    <div className={`${className} text-slate-600`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSanitize, rehypeSlug]}
        components={{
          // 页面级标题：与左侧导航 CATEGORY / BRAND 标签同一视觉（CATEGORY 13px → 此处 15px）
          // 字间距比 CATEGORY（tracking-wider 0.05em）更疏一档 → tracking-widest 0.1em
          h1: ({ children, id }) => (
            <h1
              id={id}
              className="mb-3 text-[15px] font-medium uppercase tracking-widest text-green-800 first:mt-0"
            >
              {children}
            </h1>
          ),
          h2: ({ children, id }) => (
            <h2
              id={id}
              className="mt-8 mb-3 text-2xl font-semibold text-emerald-800 scroll-mt-24 first:mt-0"
            >
              {children}
            </h2>
          ),
          h3: ({ children, id }) => (
            <h3 id={id} className="mt-6 mb-2 text-lg font-semibold text-slate-900">
              {children}
            </h3>
          ),
          p: ({ children }) => <p className="mb-4 leading-7">{children}</p>,
          strong: ({ children }) => (
            <strong className="font-semibold text-emerald-700">{children}</strong>
          ),
          a: ({ children, href, title }) => {
            const isAnchor = Boolean(href && href.startsWith("#"));
            // 首页：锚点目标板块不存在时降级为纯文本（无死链）
            if (isAnchor && validAnchors && !validAnchors.includes(href!.slice(1))) {
              return <span className="text-slate-500">{children}</span>;
            }
            return (
              <a
                href={href}
                title={title}
                className="text-emerald-700 underline underline-offset-2 hover:text-emerald-800"
                {...(isAnchor ? {} : { target: "_blank", rel: "noopener noreferrer" })}
              >
                {children}
              </a>
            );
          },
          ul: ({ children }) => (
            <ul className="mb-4 list-disc space-y-1.5 pl-5 leading-7">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="mb-4 list-decimal space-y-1.5 pl-5 leading-7">{children}</ol>
          ),
          li: ({ children }) => <li>{children}</li>,
          blockquote: ({ children }) => (
            <blockquote className="mb-4 border-l-4 border-emerald-600 bg-emerald-50/60 px-4 py-2 text-slate-700">
              {children}
            </blockquote>
          ),
          hr: () => <hr className="my-8 border-slate-200" />,
          table: ({ children }) => (
            <div className="mb-4 overflow-x-auto">
              <table className="w-full min-w-[420px] border-collapse border border-slate-300 text-left">
                {children}
              </table>
            </div>
          ),
          th: ({ children }) => (
            <th className="border border-slate-300 bg-slate-50 px-3 py-2 font-semibold text-slate-900">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="border border-slate-300 px-3 py-2 align-top">{children}</td>
          ),
          code: ({ children }) => (
            <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[12px] text-slate-800">
              {children}
            </code>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
