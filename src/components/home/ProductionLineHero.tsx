"use client";

/**
 * 首页主视觉：一张整图 + 隐形热区。
 * · 图片与热点数据全部来自 Hotspot Manager（DB），无静态兜底
 * · 菜单层级（4 级，由热点 Priority 决定前两级顺序）
 *     BRAND_FIRST  : Brand → Product → Series → Model
 *     PRODUCT_FIRST: Product → Brand → Series → Model
 * · PC（hover 精确指针）：悬停热区 → 级联面板（向左展开时整列反向）；悬停型号 = 加购
 * · 手机 / 触屏：点击热区 → 底部抽屉，各列从左往右逐级展开（不占满行），末级型号点击加购；
 *   无顶部栏与返回/关闭按钮，点非菜单区域即关闭，图片不变暗
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useCart } from "@/components/cart/CartProvider";
import type {
  PublicMenuGroup as MenuGroup,
  PublicMenuNode,
} from "@/app/actions/hotspots/public";

// =================================================================
// Props
// =================================================================

interface Props {
  dbData: {
    imagePath: string;
    width: number;
    height: number;
    /** 服务端生成的模糊占位图，懒加载完成前先显示轮廓 */
    blurDataURL?: string | null;
    groups: MenuGroup[];
  };
  /** 图片替代文本（取板块名称，利于 SEO 与无障碍） */
  alt?: string;
  /** 首屏图传 "eager" 立即加载；缺省为 next/image 默认 "lazy"（滚动到附近才拉取） */
  loading?: "eager" | "lazy";
  /** 首屏图传 "high" 提升调度优先级；缺省 auto */
  fetchPriority?: "high" | "low" | "auto";
}

// =================================================================
// Constants
// =================================================================

const DESKTOP_PANEL = "hidden [@media(hover:hover)_and_(pointer:fine)]:flex";
const CLOSE_DELAY = 160;
/** 单列限高（超出后列内滚动）；列宽自适应字符宽度，min/max 兜底 */
const COL_MIN_W = 64;
const COL_MAX_W = 200;
const COL_MAX_H = 300;

function hasHoverPointer(): boolean {
  if (typeof window === "undefined") return true;
  return window.matchMedia("(hover: hover) and (pointer: fine)").matches;
}

/** 根节点 + 展开路径 → 级联各列（首列为根，随后每列为路径节点的 children） */
function buildColumns(root: PublicMenuNode[], path: string[]): PublicMenuNode[][] {
  const cols: PublicMenuNode[][] = [root];
  let nodes = root;
  for (const id of path) {
    const found = nodes.find((n) => n.id === id);
    if (!found?.children?.length) break;
    nodes = found.children;
    cols.push(nodes);
  }
  return cols;
}

// =================================================================
// Component
// =================================================================

export default function ProductionLineHero({ dbData, alt, loading, fetchPriority }: Props) {
  const router = useRouter();
  const { addToCartByModelPrice, pushToast } = useCart();

  const [openGroupId, setOpenGroupId] = useState<string | null>(null);
  const [hoverPath, setHoverPath] = useState<string[]>([]);
  const [drawerGroupId, setDrawerGroupId] = useState<string | null>(null);
  const [drawerPath, setDrawerPath] = useState<string[]>([]);
  const [addingId, setAddingId] = useState<string | null>(null);
  const closeTimer = useRef<number | null>(null);

  const groups = dbData.groups;

  const cancelClose = useCallback(() => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);

  const closeSoon = useCallback(() => {
    cancelClose();
    closeTimer.current = window.setTimeout(() => {
      setOpenGroupId(null);
      setHoverPath([]);
    }, CLOSE_DELAY);
  }, [cancelClose]);

  useEffect(() => cancelClose, [cancelClose]);

  const openGroup = useMemo(
    () => groups.find((g) => g.id === openGroupId) ?? null,
    [groups, openGroupId],
  );

  /** PC 级联面板的各列节点（随 hoverPath 展开） */
  const columns = useMemo<PublicMenuNode[][]>(
    () => (openGroup ? buildColumns(openGroup.children ?? [], hoverPath) : []),
    [openGroup, hoverPath],
  );

  const drawerGroup = useMemo(
    () => groups.find((g) => g.id === drawerGroupId) ?? null,
    [groups, drawerGroupId],
  );

  /** 手机抽屉的各列节点（随 drawerPath 逐级向右展开） */
  const drawerColumns = useMemo<PublicMenuNode[][]>(
    () => (drawerGroup ? buildColumns(drawerGroup.children ?? [], drawerPath) : []),
    [drawerGroup, drawerPath],
  );

  const closeDrawer = useCallback(() => {
    setDrawerGroupId(null);
    setDrawerPath([]);
  }, []);

  useEffect(() => {
    if (!drawerGroupId) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setDrawerPath((p) => (p.length ? p.slice(0, -1) : p));
      setDrawerGroupId((g) => (drawerPath.length ? g : null));
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [drawerGroupId, drawerPath.length]);

  /** 节点激活：型号 → 加购；链接 → 跳转；分组 → 展开 */
  const activateNode = useCallback(
    async (node: PublicMenuNode, closeAfter: boolean) => {
      if (node.kind === "model") {
        // 售价为 0 的型号（询价）不可加购：前台置灰且点击无效
        if (node.purchasable === false) return;
        if (!node.modelPriceId || addingId) return;
        setAddingId(node.id);
        try {
          const res = await addToCartByModelPrice(node.modelPriceId, 1);
          if (!res.ok) {
            pushToast("error", res.error || "Failed to add to cart");
            return;
          }
          // 游客加购由 CartProvider 内部提示；登录路径在这里补一条
          if (res.cart) pushToast("info", `Added ${node.label} to cart`);
          if (closeAfter) closeDrawer();
        } finally {
          setAddingId(null);
        }
        return;
      }
      if (node.kind === "link" && node.href) {
        if (closeAfter) closeDrawer();
        router.push(node.href);
      }
    },
    [addToCartByModelPrice, addingId, closeDrawer, pushToast, router],
  );

  const onNodeEnter = (depth: number, node: PublicMenuNode) => {
    if (node.kind === "group" && (node.children?.length ?? 0) > 0) {
      setHoverPath((prev) => [...prev.slice(0, depth), node.id]);
    } else {
      setHoverPath((prev) => prev.slice(0, depth));
    }
  };

  const handleHotspotClick = (group: MenuGroup) => {
    if (hasHoverPointer()) return;
    setDrawerPath([]);
    setDrawerGroupId(group.id);
  };

  // 主视觉 Image 唯一实例：空状态与热点态共用，仅 alt 默认值随有无热点而不同
  const heroImage = (
    <Image
      src={dbData.imagePath}
      alt={
        alt ||
        (groups.length === 0
          ? "Flexible automated production line"
          : "Flexible automated production line with conveyor loop, CNC machining cells, robots, pneumatic and hydraulic units, and machine vision sensors")
      }
      width={dbData.width || 1600}
      height={dbData.height || 900}
      loading={loading}
      fetchPriority={fetchPriority}
      sizes="(max-width: 1024px) 100vw, 1100px"
      placeholder={dbData.blurDataURL ? "blur" : "empty"}
      blurDataURL={dbData.blurDataURL ?? undefined}
      className="block h-auto w-full"
    />
  );

  // Empty state: image uploaded but no hotspots yet — render the image alone
  if (groups.length === 0) {
    return (
      <div className="relative w-full select-none bg-white">{heroImage}</div>
    );
  }

  return (
    <div className="relative w-full select-none bg-white">
      {heroImage}

      {groups.map((group) => {
        const isOpen = openGroupId === group.id;
        const panelLeft = group.hotspot.x + group.hotspot.w / 2 > 50;
        const panelBottom = group.hotspot.y + group.hotspot.h / 2 > 55;

        return (
          <div
            key={group.id}
            className="absolute"
            style={{
              left: `${group.hotspot.x}%`,
              top: `${group.hotspot.y}%`,
              width: `${group.hotspot.w}%`,
              height: `${group.hotspot.h}%`,
            }}
            onMouseEnter={() => {
              cancelClose();
              setOpenGroupId(group.id);
              setHoverPath([]);
            }}
            onMouseLeave={closeSoon}
          >
            <button
              type="button"
              onClick={() => handleHotspotClick(group)}
              onFocus={() => {
                cancelClose();
                setOpenGroupId(group.id);
                setHoverPath([]);
              }}
              onBlur={closeSoon}
              aria-label={group.label}
              aria-haspopup="menu"
              className={`absolute inset-0 rounded-md outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[#336633] ${
                isOpen ? "bg-emerald-400/15 ring-2 ring-[#336633]/70" : "hover:bg-emerald-300/10"
              }`}
            />

            {isOpen ? (
              <div
                role="menu"
                aria-label={group.label}
                onMouseEnter={cancelClose}
                onMouseLeave={closeSoon}
                className={`${DESKTOP_PANEL} ${
                  panelLeft ? "right-full mr-1" : "left-full ml-1"
                } ${panelBottom ? "bottom-0" : "top-0"} absolute z-30 ${
                  panelBottom ? "items-end" : "items-start"
                } ${panelLeft ? "flex-row-reverse" : ""}`}
                >
                {/* Each level is its own card: background and border wrap only that level's actual options,
                    so a level with few options doesn't leave blank space below; empty levels are not rendered.
                    Columns keep natural height: top-aligned when panel expands downward, bottom-aligned when upward;
                    the parent column does not stretch with the child column height; left-expand uses row-reverse so the parent stays near the hotspot.
                    On left-expand the border is drawn only on the gap side to avoid a double line between two adjacent columns */}
                {columns.map((nodes, depth) =>
                  nodes.length === 0 ? null : (
                    <div
                      key={depth}
                      className={`w-max shrink-0 overflow-y-auto border border-slate-200 bg-white/90 py-0.5 backdrop-blur-sm ${
                        depth === 0 ? "" : panelLeft ? "-mr-px" : "-ml-px"
                      } ${
                        panelLeft
                          ? depth === 0
                            ? "rounded-r-md"
                            : "rounded-l-md"
                          : depth === 0
                            ? "rounded-l-md"
                            : "rounded-r-md"
                      }`}
                      style={{
                        minWidth: COL_MIN_W,
                        maxWidth: COL_MAX_W,
                        maxHeight: COL_MAX_H,
                      }}
                    >
                      {nodes.map((node) => {
                        const isLeaf = node.kind === "model";
                        const isLink = node.kind === "link";
                        // 售价为 0 的型号：灰底 + 禁止点击（询价）
                        const isDisabled = isLeaf && node.purchasable === false;
                        // 系列节点：本系列含有可加购型号 → 淡绿底提示可直接加购
                        const cartableSeries = node.kind === "group" && node.hasPurchasable === true;
                        const active = hoverPath[depth] === node.id;
                        return (
                          <button
                            key={node.id}
                            type="button"
                            aria-disabled={isDisabled || undefined}
                            onMouseEnter={() => onNodeEnter(depth, node)}
                            onClick={() => {
                              if (isDisabled) return;
                              if (isLeaf || isLink) void activateNode(node, false);
                              else onNodeEnter(depth, node);
                            }}
                            className={`flex w-full items-center justify-between gap-1.5 px-2 py-[3px] text-left text-[12px] leading-4 transition-colors ${
                              isDisabled
                                ? "cursor-not-allowed bg-slate-100 text-slate-400"
                                : active
                                  ? "bg-emerald-100/80 font-semibold text-[#336633]"
                                  : cartableSeries
                                    ? "bg-emerald-50 text-slate-800 hover:bg-emerald-100/60"
                                    : "text-slate-700 hover:bg-emerald-100/50"
                            }`}
                          >
                            <span className="truncate">{node.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  ),
                )}
              </div>
            ) : null}
          </div>
        );
      })}

      {/* ---------- 手机端底部抽屉（逐级下钻） ---------- */}
      {drawerGroup && typeof document !== "undefined"
        ? createPortal(
            <div
              className="fixed inset-0 z-[2000] flex flex-col justify-end"
              onClick={closeDrawer}
              role="presentation"
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label={drawerGroup.label}
                onClick={(e) => e.stopPropagation()}
                className="max-h-[82dvh] w-max max-w-full overflow-hidden"
              >
                {/* No top bar / back / close button: click outside the menu (transparent overlay) to close, consistent with desktop hover-leave close */}

                {/* Columns expand level by level left to right, width auto-fits content, does not fill the row;
                    each level is its own card, background wraps only that level's actual options, empty levels not rendered;
                    bottom drawer anchors to the screen bottom edge, all columns bottom-aligned */}
                <div className="max-h-[64dvh] overflow-x-auto">
                  <div className="flex w-max items-end p-1">
                    {drawerColumns.map((nodes, depth) =>
                      nodes.length === 0 ? null : (
                        <div
                          key={depth}
                          className={`max-h-[60dvh] w-max shrink-0 overflow-y-auto border border-slate-200 bg-white/90 backdrop-blur-sm ${
                            depth === 0 ? "" : "-ml-px"
                          } ${depth === 0 ? "rounded-l-md" : "rounded-r-md"}`}
                          style={{ minWidth: COL_MIN_W, maxWidth: COL_MAX_W }}
                        >
                        {nodes.map((node) => {
                          const isLeaf = node.kind === "model";
                          // 售价为 0 的型号：灰底 + 禁止点击（询价），不再显示 Inquiry 字样
                          const isDisabled = isLeaf && node.purchasable === false;
                          // 系列节点：本系列含有可加购型号 → 淡绿底提示可直接加购
                          const cartableSeries = node.kind === "group" && node.hasPurchasable === true;
                          const active = drawerPath[depth] === node.id;
                          return (
                            <button
                              key={node.id}
                              type="button"
                              aria-disabled={isDisabled || undefined}
                              onClick={() => {
                                if (isDisabled) return;
                                if (node.kind === "group" && (node.children?.length ?? 0) > 0) {
                                  setDrawerPath((p) => [...p.slice(0, depth), node.id]);
                                  return;
                                }
                                void activateNode(node, true);
                              }}
                              className={`flex w-full items-center justify-between gap-1.5 px-2.5 py-2 text-left text-[12px] ${
                                isDisabled
                                  ? "cursor-not-allowed bg-slate-100 text-slate-400"
                                  : active
                                    ? "bg-emerald-100/80 font-semibold text-[#336633]"
                                    : cartableSeries
                                      ? "bg-emerald-50 text-slate-800 active:bg-emerald-100/60"
                                      : "text-slate-700 active:bg-emerald-100/60"
                              }`}
                            >
                              <span className="truncate">{node.label}</span>
                              {!isDisabled && isLeaf && addingId === node.id ? (
                                <span className="shrink-0 text-[10px] text-slate-400">Adding...</span>
                              ) : null}
                            </button>
                          );
                        })}
                        </div>
                      ),
                    )}
                  </div>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
