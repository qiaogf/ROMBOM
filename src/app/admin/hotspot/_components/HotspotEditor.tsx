"use client";

/**
 * 热点管理主组件
 * 左栏：上传图片（含水印遮挡）/ 图片列表（上下线、删除）
 * 右栏：Preview 大画布 —— 热点框选、拖动移位、拉边改大小、右上角 X 删除；
 *       点击热点弹出级联菜单（替代原 Hotspots 表格），配置即点即存。
 *
 * 级联菜单：
 *   L1 维度：Brand / Product 二选一（切换即清空全部选择）
 *   Product：L2 多选全部产品；点击产品聚焦该项，L3 多选其关联品牌，按产品分支保存
 *   Brand：L2 多选全部品牌；前台直接展开品牌 → 系列 → 型号，无需第三列
 *   选中项：淡绿背景 + 绿色文字，不使用勾选标记
 *
 * 热点之间不允许重叠（服务端校验，容差 0.3 %²）
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createHotspot,
  deleteHotspot,
  deleteImage,
  getCascadeOptions,
  listHotspots,
  listImages,
  setImageActive,
  setImageSortOrder,
  setHotspotBindings,
  setHotspotPriority,
  setHotspotSelection,
  updateHotspotRect,
  updateImageDimensions,
  uploadImage,
  type CascadeOptions,
  type HotspotImageRow,
  type HotspotPriorityValue,
  type HotspotRow,
} from "@/app/actions/admin/hotspots";
import {
  Image as ImageIcon,
  MapPin,
  Plus,
  Power,
  Trash2,
  Upload,
  X,
} from "lucide-react";

// =================================================================
// Types
// =================================================================

/** 热点矩形（百分比 0-100） */
interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface EditorRow extends Rect {
  hotspotId: string;
  hid: number;
  priority: HotspotPriorityValue;
  /** L2 已选主维度集合 */
  productNames: string[];
  brandIds: string[];
  /** 分支绑定：primaryId → secondaryIds */
  bindings: Record<string, string[]>;
}

interface Props {
  initialImages: HotspotImageRow[];
}

interface Msg {
  kind: "ok" | "err";
  text: string;
}

/** 框体拖拽 / 改大小状态（挂在 ref 上，mousemove 直改 rows） */
interface DragState {
  kind: "move" | "resize";
  handle: string;
  hotspotId: string;
  startX: number;
  startY: number;
  orig: Rect;
  moved: boolean;
  onMove: (e: MouseEvent) => void;
  onUp: (e: MouseEvent) => void;
}

/** 8 个改大小手柄：位置类名 + 对应光标 */
const HANDLES = [
  { id: "nw", cls: "-left-1 -top-1 cursor-nwse-resize" },
  { id: "n", cls: "left-1/2 -top-1 -translate-x-1/2 cursor-ns-resize" },
  { id: "ne", cls: "-right-1 -top-1 cursor-nesw-resize" },
  { id: "e", cls: "-right-1 top-1/2 -translate-y-1/2 cursor-ew-resize" },
  { id: "se", cls: "-right-1 -bottom-1 cursor-nwse-resize" },
  { id: "s", cls: "left-1/2 -bottom-1 -translate-x-1/2 cursor-ns-resize" },
  { id: "sw", cls: "-left-1 -bottom-1 cursor-nesw-resize" },
  { id: "w", cls: "-left-1 top-1/2 -translate-y-1/2 cursor-ew-resize" },
] as const;

const MENU_W = 380;
const MENU_ITEM_HEIGHT = 28;
const MENU_LIST_MAX_HEIGHT = MENU_ITEM_HEIGHT * 15 + 4;

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

function toggleValue(values: string[], id: string): string[] {
  return values.includes(id) ? values.filter((v) => v !== id) : [...values, id];
}

function toEditorRow(h: HotspotRow): EditorRow {
  return {
    hotspotId: h.hotspotId,
    hid: h.hid,
    x: h.x,
    y: h.y,
    w: h.w,
    h: h.h,
    priority: h.priority,
    productNames: h.productNames,
    brandIds: h.brandIds,
    bindings: h.bindings,
  };
}

/** 二级菜单单选后作为下级关联项来源的那个上级项 */

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new window.Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

/** 按首页顺序号升序排列（稳定排序，数字相同时保持服务端返回的上传先后） */
function sortImagesByOrder(list: HotspotImageRow[]): HotspotImageRow[] {
  return [...list].sort((a, b) => a.sortOrder - b.sortOrder);
}

/** 顺序号显示为两位数字 */
function padOrder(n: number): string {
  return String(n).padStart(2, "0");
}

// =================================================================
// Component
// =================================================================

export default function HotspotEditor({ initialImages }: Props) {
  const [images, setImages] = useState<HotspotImageRow[]>(initialImages);
  const [selectedImageId, setSelectedImageId] = useState<string | null>(
    initialImages[0]?.imageId ?? null,
  );
  const [rows, setRows] = useState<EditorRow[]>([]);
  const [loadingRows, setLoadingRows] = useState(false);
  const [drawMode, setDrawMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [savingHotspotId, setSavingHotspotId] = useState<string | null>(null);
  const [msg, setMsg] = useState<Msg | null>(null);

  // 级联菜单：当前展开的热点 + 选项缓存
  const [selectedHotspotId, setSelectedHotspotId] = useState<string | null>(null);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);
  /** 三级菜单当前聚焦的二级项（点击二级即切换，不落库） */
  const [focus, setFocus] = useState<string | null>(null);
  const [optionsCache, setOptionsCache] = useState<Record<string, CascadeOptions>>({});
  const [loadingKey, setLoadingKey] = useState<string | null>(null);

  // 上传：Images 行右侧唯一按钮，选文件 → 遮挡水印 → 直接上传
  const [uploading, setUploading] = useState(false);

  // 首页顺序号（两位数字）：编辑中的文本，失焦后保存并重排
  const [orderDraft, setOrderDraft] = useState<Record<string, string>>({});

  // 水印遮挡
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [pendingUrl, setPendingUrl] = useState<string | null>(null);
  const [wmRect, setWmRect] = useState<Rect | null>(null);
  const wmDragStart = useRef<{ x: number; y: number } | null>(null);
  const wmWrapRef = useRef<HTMLDivElement>(null);
  const [wmBusy, setWmBusy] = useState(false);

  // 预览圈选（新增热点）
  const imgWrapRef = useRef<HTMLDivElement>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragRect, setDragRect] = useState<Rect | null>(null);
  const dragRef = useRef<DragState | null>(null);

  // 最新 rows / 选中项的 ref（窗口级 mouseup 回调里读取，避免闭包过期与渲染期副作用）
  const rowsRef = useRef<EditorRow[]>(rows);
  useEffect(() => {
    rowsRef.current = rows;
  }, [rows]);
  /** 保存串行队列：跨境写入较慢，避免连续点击导致服务端写入乱序 */
  const saveChain = useRef<Promise<unknown>>(Promise.resolve());
  const runSave = (task: () => Promise<void>) => {
    saveChain.current = saveChain.current.then(task, task);
  };
  /** 局部更新单个热点行（其余行保持不变） */
  const patchRow = (hotspotId: string, patch: Partial<EditorRow>) =>
    setRows((cur) => cur.map((r) => (r.hotspotId === hotspotId ? { ...r, ...patch } : r)));
  /** 保存失败时用整行快照回滚 */
  const restoreRow = (row: EditorRow) =>
    setRows((cur) => cur.map((r) => (r.hotspotId === row.hotspotId ? row : r)));
  const selectedIdRef = useRef<string | null>(selectedHotspotId);
  useEffect(() => {
    selectedIdRef.current = selectedHotspotId;
  }, [selectedHotspotId]);
  // 卸载时清理窗口级拖拽监听
  useEffect(
    () => () => {
      if (dragRef.current) {
        window.removeEventListener("mousemove", dragRef.current.onMove);
        dragRef.current = null;
      }
    },
    [],
  );

  // =================================================================
  // 派生数据
  // =================================================================

  const currentImage = useMemo(
    () => images.find((i) => i.imageId === selectedImageId) ?? null,
    [images, selectedImageId],
  );

  const selectedRow = useMemo(
    () => rows.find((r) => r.hotspotId === selectedHotspotId) ?? null,
    [rows, selectedHotspotId],
  );

  // =================================================================
  // 数据加载
  // =================================================================

  // 切换图片时重置派生状态（React 推荐的「渲染期调整 state」写法，避免 effect 级联渲染）
  const [rowsForImage, setRowsForImage] = useState<string | null>(selectedImageId);
  if (rowsForImage !== selectedImageId) {
    setRowsForImage(selectedImageId);
    setRows([]);
    setDrawMode(false);
    setSelectedHotspotId(null);
    setMenuPos(null);
    setFocus(null);
    setOptionsCache({});
    setLoadingRows(Boolean(selectedImageId));
  }

  useEffect(() => {
    if (!selectedImageId) return;
    let alive = true;
    listHotspots(selectedImageId)
      .then((hs) => {
        if (alive) setRows(hs.map(toEditorRow));
      })
      .catch(() => {
        if (alive) setMsg({ kind: "err", text: "Failed to load hotspots" });
      })
      .finally(() => {
        if (alive) setLoadingRows(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedImageId]);

  useEffect(() => {
    if (!msg) return;
    const t = window.setTimeout(() => setMsg(null), 4000);
    return () => window.clearTimeout(t);
  }, [msg]);

  /** 级联选项缓存：key = `${hotspotId}|${priority}|${focused}`，多签名并存避免并发请求相互覆盖 */
  const ensureOptions = useCallback(
    async (hotspotId: string, priority: HotspotPriorityValue, focused: string | null) => {
      const key = `${hotspotId}|${priority}|${focused ?? ""}`;
      if (optionsCache[key]) return;
      setLoadingKey(key);
      try {
        const data = await getCascadeOptions({ priority, focused });
        setOptionsCache((prev) => ({ ...prev, [key]: data }));
      } catch {
        setMsg({ kind: "err", text: "Failed to load options" });
      } finally {
        setLoadingKey((cur) => (cur === key ? null : cur));
      }
    },
    [optionsCache],
  );

  // =================================================================
  // 级联菜单操作（即点即存）
  // =================================================================

  const openMenu = useCallback(
    (row: EditorRow) => {
      const wrap = imgWrapRef.current;
      if (!wrap) return;
      const box = wrap.getBoundingClientRect();
      const MENU_H = MENU_LIST_MAX_HEIGHT;
      let left = box.left + ((row.x + row.w) / 100) * box.width + 8;
      if (left + MENU_W > window.innerWidth - 8) {
        left = box.left + (row.x / 100) * box.width - MENU_W - 8;
      }
      left = Math.max(8, Math.min(left, window.innerWidth - MENU_W - 8));
      let top = box.top + (row.y / 100) * box.height;
      top = Math.max(8, Math.min(top, window.innerHeight - MENU_H - 8));
      setMenuPos({ left, top });
      setSelectedHotspotId(row.hotspotId);
      // Product 重新打开时聚焦首个已选产品；Brand 没有第三列
      const f = row.priority === "PRODUCT_FIRST" ? (row.productNames[0] ?? null) : null;
      setFocus(f);
      // 主列表（空聚焦键）与聚焦项关联列表（聚焦键）分别缓存，重开后两份都要确保存在，
      // 否则刷新页面后二级菜单会停留在 "No options"
      if (f) void ensureOptions(row.hotspotId, row.priority, f);
      void ensureOptions(row.hotspotId, row.priority, null);
    },
    [ensureOptions],
  );

  /** 从当前 rows + selectedHotspotId 查找热点行（避免 render 期传递整个 row 对象） */
  const getRow = (): EditorRow | null =>
    rows.find((r) => r.hotspotId === selectedHotspotId) ?? null;

  /** 一级菜单维度自由切换：切换即清空全部选择，重新从一级开始 */
  const switchDimension = async (priority: HotspotPriorityValue) => {
    const row = getRow();
    if (!row || row.priority === priority) return;
    setSavingHotspotId(row.hotspotId);
    try {
      const res = await setHotspotPriority(row.hotspotId, priority);
      if (!res.ok) {
        setMsg({ kind: "err", text: res.message ?? "Failed to switch dimension" });
        return;
      }
      patchRow(row.hotspotId, { priority, productNames: [], brandIds: [], bindings: {} });
      setFocus(null);
      void ensureOptions(row.hotspotId, priority, null);
    } finally {
      setSavingHotspotId(null);
    }
  };

  /**
   * 二级菜单点击（Product 三态）：
   *   未选中 → 选中并聚焦，三级菜单显示其关联品牌
   *   已选中但非当前聚焦 → 仅聚焦，查看 / 修改其已保存的品牌绑定（选择不变，不落库）
   *   已是当前聚焦项 → 再次点击取消选中，同步清理该分支绑定
   * Brand 模式无三级配置，保持点击即选中 / 取消。
   */
  const togglePrimary = async (id: string) => {
    const row = getRow();
    if (!row) return;
    const isBrand = row.priority === "BRAND_FIRST";
    const prevRow = row;
    const prevFocus = focus;
    const current = isBrand ? row.brandIds : row.productNames;
    const focusOnly = !isBrand && current.includes(id) && focus !== id;
    const next = focusOnly ? current : toggleValue(current, id);
    // 与服务端 setHotspotSelection 一致：取消选中的主维度项时，其分支绑定一并清理，
    // 否则重新选中该项时三级菜单会残留已失效的绿色选中态
    const nextBindings: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(row.bindings)) {
      if (next.includes(k)) nextBindings[k] = v;
    }
    patchRow(
      row.hotspotId,
      isBrand
        ? { brandIds: next, bindings: nextBindings }
        : { productNames: next, bindings: nextBindings },
    );

    if (row.priority === "PRODUCT_FIRST") {
      const nextFocus = next.includes(id) ? id : focus === id ? (next[0] ?? null) : focus;
      setFocus(nextFocus);
      void ensureOptions(row.hotspotId, row.priority, nextFocus);
    } else if (focus) {
      setFocus(null);
    }

    // 仅切换聚焦对象时选择未变，无需保存
    if (focusOnly) return;

    setSavingHotspotId(row.hotspotId);
    runSave(async () => {
      const revert = () => {
        restoreRow(prevRow);
        if (row.priority === "PRODUCT_FIRST") {
          setFocus(prevFocus);
          void ensureOptions(row.hotspotId, row.priority, prevFocus);
        }
      };
      try {
        const res = await setHotspotSelection(row.hotspotId, next);
        if (!res.ok) {
          revert();
          setMsg({ kind: "err", text: res.message ?? "Failed to save selection" });
        }
      } catch (e) {
        revert();
        setMsg({ kind: "err", text: (e as Error).message });
      } finally {
        setSavingHotspotId(null);
      }
    });
  };

  /** Product 三级菜单多选：写入当前聚焦产品的品牌绑定 */
  const toggleSecondary = async (secondaryId: string) => {
    const row = getRow();
    if (!row || row.priority !== "PRODUCT_FIRST") return;
    const focused = focus;
    if (!focused) return;
    const latest = row;
    const prevRow = latest;
    const next = toggleValue(latest.bindings[focused] ?? [], secondaryId);
    const nextBindings = { ...latest.bindings };
    if (next.length) nextBindings[focused] = next;
    else delete nextBindings[focused];
    patchRow(row.hotspotId, { bindings: nextBindings });
    setSavingHotspotId(row.hotspotId);
    runSave(async () => {
      try {
        const res = await setHotspotBindings(row.hotspotId, focused, next);
        if (!res.ok) {
          restoreRow(prevRow);
          setMsg({ kind: "err", text: res.message ?? "Failed to save binding" });
        }
      } catch (e) {
        restoreRow(prevRow);
        setMsg({ kind: "err", text: (e as Error).message });
      } finally {
        setSavingHotspotId(null);
      }
    });
  };

  // =================================================================
  // 热点框：单击开菜单 / 拖动移位 / 手柄改大小 / X 删除
  // =================================================================

  const percentOf = (e: { clientX: number; clientY: number }) => {
    const wrap = imgWrapRef.current;
    if (!wrap) return { x: 0, y: 0 };
    const box = wrap.getBoundingClientRect();
    return {
      x: ((e.clientX - box.left) / box.width) * 100,
      y: ((e.clientY - box.top) / box.height) * 100,
    };
  };

  const persistRect = async (hotspotId: string, rect: Rect, orig: Rect) => {
    setSavingHotspotId(hotspotId);
    try {
      const res = await updateHotspotRect({
        hotspotId,
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h,
      });
      if (!res.ok) {
        patchRow(hotspotId, orig);
        setMsg({ kind: "err", text: res.message ?? "Failed to save hotspot" });
      }
    } catch (e) {
      patchRow(hotspotId, orig);
      setMsg({ kind: "err", text: (e as Error).message });
    } finally {
      setSavingHotspotId(null);
    }
  };

  const startDrag = (e: React.MouseEvent, row: EditorRow, kind: "move" | "resize", handle: string) => {
    if (drawMode || busy || !imgWrapRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const start = percentOf(e);
    const applyRect = (rect: Rect) => patchRow(row.hotspotId, rect);

    const onMove = (ev: MouseEvent) => {
      const state = dragRef.current;
      if (!state) return;
      const p = percentOf(ev);
      const dx = p.x - state.startX;
      const dy = p.y - state.startY;
      if (!state.moved && Math.abs(dx) < 0.2 && Math.abs(dy) < 0.2) return;
      if (!state.moved) {
        // 首次确认移动：关闭菜单，避免框体移走后菜单位置失效
        state.moved = true;
        setSelectedHotspotId(null);
        setMenuPos(null);
      }
      let rect: Rect;
      if (state.kind === "move") {
        rect = {
          x: clamp(state.orig.x + dx, 0, 100 - state.orig.w),
          y: clamp(state.orig.y + dy, 0, 100 - state.orig.h),
          w: state.orig.w,
          h: state.orig.h,
        };
      } else {
        let { x, y, w, h } = state.orig;
        const hd = state.handle;
        if (hd.includes("e")) w = state.orig.w + dx;
        if (hd.includes("s")) h = state.orig.h + dy;
        if (hd.includes("w")) { x = state.orig.x + dx; w = state.orig.w - dx; }
        if (hd.includes("n")) { y = state.orig.y + dy; h = state.orig.h - dy; }
        const right = state.orig.x + state.orig.w;
        const bottom = state.orig.y + state.orig.h;
        x = clamp(x, 0, Math.max(0, right - 0.3));
        y = clamp(y, 0, Math.max(0, bottom - 0.3));
        w = clamp(w, 0.3, 100 - x);
        h = clamp(h, 0.3, 100 - y);
        if (hd.includes("w")) w = right - x;
        if (hd.includes("n")) h = bottom - y;
        rect = { x, y, w, h };
      }
      applyRect(rect);
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      const state = dragRef.current;
      dragRef.current = null;
      if (!state) return;
      if (!state.moved) {
        // 单击：开 / 关菜单
        if (selectedIdRef.current === state.hotspotId) {
          setSelectedHotspotId(null);
          setMenuPos(null);
        } else {
          openMenu(row);
        }
        return;
      }
      const latest = rowsRef.current.find((r) => r.hotspotId === state.hotspotId);
      if (latest) void persistRect(state.hotspotId, latest, state.orig);
    };

    dragRef.current = {
      kind,
      handle,
      hotspotId: row.hotspotId,
      startX: start.x,
      startY: start.y,
      orig: { x: row.x, y: row.y, w: row.w, h: row.h },
      moved: false,
      onMove,
      onUp,
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp, { once: true });
  };

  const onDeleteRow = async (row: EditorRow) => {
    if (!confirm(`Delete hotspot ${row.hid}? All of its selections will be cleared.`)) return;
    const res = await deleteHotspot(row.hotspotId);
    if (!res.ok) {
      setMsg({ kind: "err", text: res.message ?? "Failed to delete hotspot" });
      return;
    }
    setRows((cur) => cur.filter((r) => r.hotspotId !== row.hotspotId));
    if (selectedHotspotId === row.hotspotId) {
      setSelectedHotspotId(null);
      setMenuPos(null);
    }
    setOptionsCache((prev) => {
      const copy: Record<string, CascadeOptions> = {};
      Object.entries(prev).forEach(([k, v]) => {
        if (!k.startsWith(`${row.hotspotId}|`)) copy[k] = v;
      });
      return copy;
    });
  };

  // =================================================================
  // 新增热点：Add hotspot → 图片框选
  // =================================================================

  const onPreviewMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!drawMode || !selectedImageId || !imgWrapRef.current) return;
    e.preventDefault();
    const box = imgWrapRef.current.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * 100;
    const y = ((e.clientY - box.top) / box.height) * 100;
    setDragStart({ x, y });
    setDragRect({ x, y, w: 0, h: 0 });
  };

  const onPreviewMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!dragStart || !imgWrapRef.current) return;
    const box = imgWrapRef.current.getBoundingClientRect();
    const cx = ((e.clientX - box.left) / box.width) * 100;
    const cy = ((e.clientY - box.top) / box.height) * 100;
    const x = Math.min(dragStart.x, cx);
    const y = Math.min(dragStart.y, cy);
    setDragRect({
      x: clamp(x, 0, 100),
      y: clamp(y, 0, 100),
      w: clamp(Math.abs(cx - dragStart.x), 0.2, 100 - x),
      h: clamp(Math.abs(cy - dragStart.y), 0.2, 100 - y),
    });
  };

  const onPreviewMouseUp = async () => {
    const rect = dragRect;
    setDragStart(null);
    setDragRect(null);
    if (!drawMode || !rect || rect.w < 1 || rect.h < 1 || !selectedImageId || busy) return;

    setBusy(true);
    try {
      const res = await createHotspot({
        imageId: selectedImageId,
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h,
      });
      const created = res.data;
      if (!res.ok || !created) {
        setDrawMode(false);
        setMsg({ kind: "err", text: res.message ?? "Failed to create hotspot" });
        return;
      }
      const row = toEditorRow(created);
      setRows((cur) => [...cur, row]);
      setDrawMode(false);
      setMsg({ kind: "ok", text: `Hotspot ${created.hid} created` });
      openMenu(row);
    } catch (e) {
      setMsg({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  // =================================================================
  // 图片上传 / 上下线 / 删除
  // =================================================================

  /** 顺序号提交：两位数字 0-99，保存后按新数字重排；失败回滚 */
  const commitSortOrder = async (img: HotspotImageRow, raw: string) => {
    setOrderDraft((cur) => {
      const next = { ...cur };
      delete next[img.imageId];
      return next;
    });
    const digits = raw.replace(/\D/g, "").slice(0, 2);
    if (digits === "") return;
    const order = clamp(Number.parseInt(digits, 10), 0, 99);
    if (order === img.sortOrder) return;

    const prev = images;
    setImages((cur) =>
      sortImagesByOrder(
        cur.map((it) => (it.imageId === img.imageId ? { ...it, sortOrder: order } : it)),
      ),
    );
    const res = await setImageSortOrder(img.imageId, order);
    if (!res.ok) {
      setImages(prev);
      setMsg({ kind: "err", text: res.message ?? "Failed to update order" });
    }
  };

  const onToggleImageActive = async (imgId: string, next: boolean) => {
    const res = await setImageActive(imgId, next);
    if (!res.ok) {
      setMsg({ kind: "err", text: res.message ?? "Failed to update status" });
      return;
    }
    setImages((prev) => prev.map((it) => (it.imageId === imgId ? { ...it, isActive: next } : it)));
  };

  const onDeleteImage = async (imgId: string) => {
    if (!confirm("Delete this image and all of its hotspots?")) return;
    const res = await deleteImage(imgId);
    if (!res.ok) {
      setMsg({ kind: "err", text: res.message ?? "Failed to delete image" });
      return;
    }
    const remaining = await listImages();
    setImages(remaining);
    if (selectedImageId === imgId) setSelectedImageId(remaining[0]?.imageId ?? null);
  };

  // ------ 水印遮挡：选文件后先框选水印区域，用邻近像素覆盖再上传 ------
  const openMaskDialog = (file: File) => {
    setPendingFile(file);
    setPendingUrl(URL.createObjectURL(file));
    setWmRect({ x: 78, y: 88, w: 20, h: 10 });
  };

  const closeMaskDialog = () => {
    if (pendingUrl) URL.revokeObjectURL(pendingUrl);
    setPendingFile(null);
    setPendingUrl(null);
    setWmRect(null);
    wmDragStart.current = null;
  };

  const onWmMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!wmWrapRef.current) return;
    e.preventDefault();
    const box = wmWrapRef.current.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * 100;
    const y = ((e.clientY - box.top) / box.height) * 100;
    wmDragStart.current = { x, y };
    setWmRect({ x, y, w: 0, h: 0 });
  };

  const onWmMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!wmDragStart.current || !wmWrapRef.current) return;
    const box = wmWrapRef.current.getBoundingClientRect();
    const cx = ((e.clientX - box.left) / box.width) * 100;
    const cy = ((e.clientY - box.top) / box.height) * 100;
    const x = Math.min(wmDragStart.current.x, cx);
    const y = Math.min(wmDragStart.current.y, cy);
    setWmRect({
      x: clamp(x, 0, 100),
      y: clamp(y, 0, 100),
      w: clamp(Math.abs(cx - wmDragStart.current.x), 0.2, 100 - x),
      h: clamp(Math.abs(cy - wmDragStart.current.y), 0.2, 100 - y),
    });
  };

  const onWmMouseUp = () => {
    wmDragStart.current = null;
  };

  const applyWatermarkMask = async (keepOriginal: boolean): Promise<File | null> => {
    if (!pendingFile || !pendingUrl) return null;
    if (keepOriginal) return pendingFile;
    if (!wmRect || wmRect.w < 0.3 || wmRect.h < 0.3) return pendingFile;

    setWmBusy(true);
    try {
      const img = await loadImage(pendingUrl);
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return pendingFile;
      ctx.drawImage(img, 0, 0);

      const px = (wmRect.x / 100) * canvas.width;
      const py = (wmRect.y / 100) * canvas.height;
      const pw = (wmRect.w / 100) * canvas.width;
      const ph = (wmRect.h / 100) * canvas.height;

      // 优先从左侧同尺寸区域取样，其次上方，再次右侧 / 下方
      let sx = px - pw;
      let sy = py;
      if (sx < 0) {
        sx = px;
        sy = py - ph;
        if (sy < 0) {
          sx = px + pw;
          sy = py;
          if (sx + pw > canvas.width) {
            sx = px;
            sy = py + ph;
          }
        }
      }
      ctx.drawImage(canvas, sx, sy, pw, ph, px, py, pw, ph);

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), "image/webp", 0.92),
      );
      if (!blob) return pendingFile;
      const base = pendingFile.name.replace(/\.[^.]+$/, "");
      return new File([blob], `${base}.webp`, { type: "image/webp" });
    } catch {
      return pendingFile;
    } finally {
      setWmBusy(false);
    }
  };

  /** 遮挡水印后直接上传（名称取文件名，无需再填） */
  const finishMask = async (keepOriginal: boolean) => {
    const processed = await applyWatermarkMask(keepOriginal);
    closeMaskDialog();
    if (!processed) return;
    setUploading(true);
    try {
      const name = processed.name.replace(/\.[^.]+$/, "");
      const res = await uploadImage(name, processed);
      if (!res.ok || !res.data) {
        setMsg({ kind: "err", text: res.message ?? "Upload failed" });
        return;
      }
      const latest = await listImages();
      setImages(latest);
      setSelectedImageId(res.data.imageId);
      setMsg({ kind: "ok", text: "Image uploaded" });
    } catch (e) {
      setMsg({ kind: "err", text: (e as Error).message });
    } finally {
      setUploading(false);
    }
  };

  // =================================================================
  // Render
  // =================================================================

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex items-center gap-2">
        <MapPin className="h-4 w-4 text-slate-700" />
        <h1 className="text-sm font-bold text-slate-800">Hotspot Manager</h1>
        {msg ? (
          <span
            className={`ml-2 rounded px-2 py-0.5 text-[11px] ${
              msg.kind === "ok" ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-600"
            }`}
          >
            {msg.text}
          </span>
        ) : null}
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-[calc(360px_-_7ch)_1fr]">
        {/* ---------- LEFT：Images ---------- */}
        <div className="flex min-h-0 min-w-0 flex-col rounded border border-slate-200 bg-white">
          <div className="flex items-center justify-between border-b border-slate-100 px-2 py-1.5">
            <span className="text-[11px] font-bold text-slate-600">Images</span>
            <label
              className={`inline-flex cursor-pointer items-center gap-1 rounded border border-emerald-500 px-1.5 py-0.5 text-[11px] text-emerald-600 hover:bg-emerald-50 ${
                uploading ? "pointer-events-none opacity-50" : ""
              }`}
            >
              <Upload className="h-3 w-3" />
              {uploading ? "..." : "Upload"}
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) openMaskDialog(f);
                }}
              />
            </label>
          </div>
          {images.length === 0 ? (
            <div className="px-2 py-3 text-center text-[11px] text-slate-400">No images yet</div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <ul>
                {images.map((img) => {
                  const active = img.imageId === selectedImageId;
                  return (
                    <li
                      key={img.imageId}
                      className={`flex cursor-pointer items-center gap-2 border-b border-slate-100 px-2 py-1.5 hover:bg-slate-50 ${
                        active ? "border-l-2 border-l-emerald-500 bg-emerald-50" : ""
                      }`}
                      onClick={() => setSelectedImageId(img.imageId)}
                    >
                      <ImageIcon className="h-4 w-4 shrink-0 text-slate-400" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[11px] font-semibold text-slate-800">
                          {img.name}
                        </div>
                      </div>
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={2}
                        value={orderDraft[img.imageId] ?? padOrder(img.sortOrder)}
                        onChange={(e) => {
                          const v = e.target.value.replace(/\D/g, "").slice(0, 2);
                          setOrderDraft((cur) => ({ ...cur, [img.imageId]: v }));
                        }}
                        onBlur={(e) => void commitSortOrder(img, e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") e.currentTarget.blur();
                          if (e.key === "Escape") {
                            setOrderDraft((cur) => {
                              const next = { ...cur };
                              delete next[img.imageId];
                              return next;
                            });
                            e.currentTarget.blur();
                          }
                        }}
                        onClick={(e) => e.stopPropagation()}
                        onMouseDown={(e) => e.stopPropagation()}
                        className="h-5 w-8 shrink-0 rounded border border-slate-300 bg-white px-0.5 text-center text-[10px] tabular-nums text-slate-700 focus:border-emerald-500 focus:outline-none"
                        aria-label={`Homepage order for ${img.name}`}
                        title="Homepage order (00-99)"
                      />
                      <span
                        className={`shrink-0 rounded px-1 py-0.5 text-[9px] font-semibold ${
                          img.isActive
                            ? "bg-emerald-100 text-emerald-700"
                            : "bg-slate-100 text-slate-500"
                        }`}
                      >
                        {img.isActive ? "Online" : "Offline"}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void onToggleImageActive(img.imageId, !img.isActive);
                        }}
                        className={
                          img.isActive
                            ? "text-emerald-600 hover:text-slate-500"
                            : "text-slate-400 hover:text-emerald-600"
                        }
                        aria-label={img.isActive ? "Take offline" : "Bring online"}
                        title={img.isActive ? "Take offline" : "Bring online"}
                      >
                        <Power className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void onDeleteImage(img.imageId);
                        }}
                        className="text-slate-400 hover:text-rose-500"
                        aria-label="Delete image"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>

        {/* ---------- RIGHT：Preview ---------- */}
        <div className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded border border-slate-200 bg-white">
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-2 py-1.5">
            <div className="text-[11px] font-bold text-slate-600">
              Preview{" "}
              {selectedImageId ? <span className="font-normal text-slate-400">({rows.length})</span> : null}
            </div>
            {selectedImageId ? (
              <button
                type="button"
                onClick={() => {
                  setDrawMode((v) => !v);
                  setDragStart(null);
                  setDragRect(null);
                  setSelectedHotspotId(null);
                  setMenuPos(null);
                  setMsg(null);
                }}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-white ${
                  drawMode ? "bg-amber-600" : "bg-emerald-600"
                }`}
              >
                <Plus className="h-3 w-3" />
                {drawMode ? "Drawing... (click to cancel)" : "Add Hotspots"}
              </button>
            ) : null}
          </div>

          {!currentImage ? (
            <div className="py-8 text-center text-[11px] text-slate-400">
              Select or upload an image
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">
              {loadingRows ? (
                <div className="px-2 py-1 text-center text-[10px] text-slate-400">
                  Loading hotspots...
                </div>
              ) : null}
              <div className="min-h-0 flex-1 overflow-auto p-2">
                <div
                  ref={imgWrapRef}
                  className={`relative mx-auto w-fit max-w-full select-none bg-slate-100 ${
                    drawMode ? "cursor-crosshair" : "cursor-default"
                  }`}
                  style={{
                    aspectRatio: `${currentImage.width || 16}/${currentImage.height || 9}`,
                    width: "100%",
                  }}
                  onMouseDown={onPreviewMouseDown}
                  onMouseMove={onPreviewMouseMove}
                  onMouseUp={() => void onPreviewMouseUp()}
                  onMouseLeave={() => void onPreviewMouseUp()}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    key={currentImage.imageId}
                    src={currentImage.imagePath}
                    alt={currentImage.name}
                    draggable={false}
                    className="pointer-events-none absolute inset-0 h-full w-full object-contain"
                    onLoad={(e) => {
                      const img = e.currentTarget;
                      if (currentImage.width === 0 || currentImage.height === 0) {
                        const w = img.naturalWidth;
                        const h = img.naturalHeight;
                        if (w > 0 && h > 0) {
                          setImages((prev) =>
                            prev.map((i) =>
                              i.imageId === currentImage.imageId ? { ...i, width: w, height: h } : i,
                            ),
                          );
                          void updateImageDimensions(currentImage.imageId, w, h);
                        }
                      }
                    }}
                  />
                  {rows.map((r) => {
                    const selected = r.hotspotId === selectedHotspotId;
                    return (
                      <div
                        key={r.hotspotId}
                        className={`absolute border-2 ${
                          selected
                            ? "border-emerald-600 bg-emerald-500/15"
                            : "border-emerald-500 bg-emerald-500/10"
                        } ${r.hotspotId === savingHotspotId ? "opacity-60" : ""} ${
                          drawMode ? "pointer-events-none" : "cursor-move"
                        }`}
                        style={{
                          left: `${r.x}%`,
                          top: `${r.y}%`,
                          width: `${r.w}%`,
                          height: `${r.h}%`,
                        }}
                        onMouseDown={(e) => startDrag(e, r, "move", "")}
                      >
                        <span className="pointer-events-none absolute -left-1 -top-3 rounded bg-slate-800 px-1 text-[9px] text-white">
                          {r.hid}
                        </span>
                        <button
                          type="button"
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            void onDeleteRow(r);
                          }}
                          className="absolute -right-2.5 -top-3 flex h-4 w-4 items-center justify-center rounded-full bg-rose-500 text-white hover:bg-rose-600"
                          aria-label={`Delete hotspot ${r.hid}`}
                          title="Delete hotspot"
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                        {selected
                          ? HANDLES.map((hd) => (
                              <div
                                key={hd.id}
                                className={`absolute h-2.5 w-2.5 rounded-sm border border-emerald-600 bg-white ${hd.cls}`}
                                onMouseDown={(e) => startDrag(e, r, "resize", hd.id)}
                              />
                            ))
                          : null}
                      </div>
                    );
                  })}
                  {dragRect && dragRect.w >= 0.5 && dragRect.h >= 0.5 ? (
                    <div
                      className="pointer-events-none absolute border-2 border-dashed border-violet-600 bg-violet-500/10"
                      style={{
                        left: `${dragRect.x}%`,
                        top: `${dragRect.y}%`,
                        width: `${dragRect.w}%`,
                        height: `${dragRect.h}%`,
                      }}
                    />
                  ) : null}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ---------- 热点级联菜单：Product 3 列，Brand 2 列 ---------- */}
      {selectedRow && menuPos
        ? (() => {
            const keyBase = `${selectedRow.hotspotId}|${selectedRow.priority}`;
            return (
              <HotspotCascadeMenu
                row={selectedRow}
                pos={menuPos}
                primary={optionsCache[`${keyBase}|`] ?? null}
                related={focus ? (optionsCache[`${keyBase}|${focus}`] ?? null) : null}
                focus={focus}
                loadingPrimary={loadingKey === `${keyBase}|`}
                loadingRelated={focus ? loadingKey === `${keyBase}|${focus}` : false}
                onSwitchDimension={(p) => void switchDimension(p)}
                onTogglePrimary={(id) => void togglePrimary(id)}
                onToggleSecondary={(id) => void toggleSecondary(id)}
                onClose={() => {
                  setSelectedHotspotId(null);
                  setMenuPos(null);
                }}
              />
            );
          })()
        : null}

      {/* ---------- 水印遮挡对话框 ---------- */}
      {pendingFile && pendingUrl ? (
        <div className="fixed inset-0 z-[3000] flex items-center justify-center bg-black/50 p-4">
          <div className="flex max-h-[92vh] w-full max-w-2xl flex-col rounded-lg bg-white shadow-2xl">
            <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-3 py-2">
              <div className="text-[12px] font-bold text-slate-700">Mask watermark before upload</div>
              <button
                type="button"
                onClick={closeMaskDialog}
                className="text-slate-400 hover:text-slate-700"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-auto p-3">
              <p className="mb-2 text-[11px] text-slate-500">
                Drag a box over the watermark (e.g. bottom-right &quot;AI generated&quot;). It will be
                covered with the neighbouring background.
              </p>
              <div
                ref={wmWrapRef}
                onMouseDown={onWmMouseDown}
                onMouseMove={onWmMouseMove}
                onMouseUp={onWmMouseUp}
                onMouseLeave={onWmMouseUp}
                className="relative mx-auto w-fit max-w-full cursor-crosshair select-none overflow-hidden rounded border border-slate-200 bg-slate-50"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={pendingUrl}
                  alt="upload preview"
                  className="block h-auto max-h-[62vh] w-auto max-w-full"
                  draggable={false}
                />
                {wmRect ? (
                  <div
                    className="pointer-events-none absolute border-2 border-rose-500 bg-rose-400/20"
                    style={{
                      left: `${wmRect.x}%`,
                      top: `${wmRect.y}%`,
                      width: `${wmRect.w}%`,
                      height: `${wmRect.h}%`,
                    }}
                  />
                ) : null}
              </div>
            </div>
            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-slate-200 px-3 py-2">
              <button
                type="button"
                onClick={() => void finishMask(true)}
                disabled={wmBusy}
                className="rounded border border-slate-300 px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-50 disabled:opacity-40"
              >
                Use original
              </button>
              <button
                type="button"
                onClick={() => void finishMask(false)}
                disabled={wmBusy || !wmRect || wmRect.w < 0.3 || wmRect.h < 0.3}
                className="rounded bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white disabled:opacity-40"
              >
                {wmBusy ? "Processing..." : "Mask & use"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// =================================================================
// 热点级联菜单：Product 为维度 / 产品 / 关联品牌，Brand 为维度 / 品牌
// =================================================================

interface MenuItem {
  id: string;
  label: string;
}

/** 选中样式：淡绿背景 + 绿色文字；各级只标记本级的选中项 */
const ITEM_SELECTED = "bg-emerald-50 text-emerald-700 font-semibold";
const ITEM_NORMAL = "text-slate-700 hover:bg-slate-50";
/** 可上下滚动但不显示滚动条 */
const SCROLL_NO_BAR =
  "min-h-0 flex-1 overflow-y-auto py-0.5 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden";

function MenuColumn({
  items,
  selectedIds,
  loading,
  emptyText,
  onSelect,
}: {
  items: MenuItem[];
  /** 本级已选项集合 */
  selectedIds: Set<string>;
  loading?: boolean;
  emptyText?: string;
  onSelect: (id: string) => void;
}) {
  return (
    <div className="flex min-w-[96px] max-w-[150px] shrink-0 flex-col border-r border-slate-100 last:border-r-0">
      <div
        className={SCROLL_NO_BAR}
        style={items.length > 15 ? { maxHeight: MENU_LIST_MAX_HEIGHT } : undefined}
      >
        {loading ? (
          <div className="px-2 py-2 text-[10px] text-slate-400">Loading...</div>
        ) : items.length === 0 ? (
          <div className="px-2 py-2 text-[10px] text-slate-400">{emptyText ?? "No options"}</div>
        ) : (
          items.map((o) => (
            <button
              key={o.id}
              type="button"
              onClick={() => onSelect(o.id)}
              className={`flex h-7 w-full shrink-0 items-center px-2 text-left text-[10px] ${
                selectedIds.has(o.id) ? ITEM_SELECTED : ITEM_NORMAL
              }`}
              title={o.label}
            >
              <span className="truncate">{o.label}</span>
            </button>
          ))
        )}
      </div>
    </div>
  );
}

function HotspotCascadeMenu({
  row,
  pos,
  primary,
  related,
  focus,
  loadingPrimary,
  loadingRelated,
  onSwitchDimension,
  onTogglePrimary,
  onToggleSecondary,
  onClose,
}: {
  row: EditorRow;
  pos: { left: number; top: number };
  /** 主维度全量选项 */
  primary: CascadeOptions | null;
  /** 当前聚焦项的关联项 */
  related: CascadeOptions | null;
  /** 当前聚焦的二级项 */
  focus: string | null;
  loadingPrimary: boolean;
  loadingRelated: boolean;
  onSwitchDimension: (priority: HotspotPriorityValue) => void;
  onTogglePrimary: (id: string) => void;
  onToggleSecondary: (id: string) => void;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (panelRef.current?.contains(e.target as Node)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const isBrand = row.priority === "BRAND_FIRST";

  const primaryItems: MenuItem[] = isBrand
    ? (primary?.brands ?? []).map((b) => ({ id: b.brandId, label: b.brandName }))
    : (primary?.products ?? []).map((p) => ({ id: p, label: p }));

  const relatedItems: MenuItem[] = isBrand || !focus
    ? []
    : (related?.brands ?? []).map((b) => ({ id: b.brandId, label: b.brandName }));

  const selectedPrimary = isBrand ? row.brandIds : row.productNames;
  const relatedSelected = new Set(!isBrand && focus ? (row.bindings[focus] ?? []) : []);

  return (
    <div
      ref={panelRef}
      className="fixed z-[2500] flex w-max max-w-[calc(100vw-16px)] rounded border border-slate-200 bg-white shadow-xl"
      style={{ left: pos.left, top: pos.top, maxHeight: MENU_LIST_MAX_HEIGHT }}
    >
      {/* 维度二选一 */}
      <div className="flex min-w-[64px] shrink-0 flex-col border-r border-slate-100">
        <div className="flex flex-col py-0.5">
          {(
            [
              { value: "BRAND_FIRST" as const, label: "Brand" },
              { value: "PRODUCT_FIRST" as const, label: "Product" },
            ]
          ).map((d) => (
            <button
              key={d.value}
              type="button"
              onClick={() => onSwitchDimension(d.value)}
              title="Switching dimension clears all selections"
              className={`flex w-full items-center px-2 py-1.5 text-left text-[11px] ${
                row.priority === d.value ? ITEM_SELECTED : ITEM_NORMAL
              }`}
            >
              {d.label}
            </button>
          ))}
        </div>
      </div>

      {/* 二级：全量产品或品牌，多选；Product 点击项同时成为三级配置对象 */}
      <MenuColumn
        items={primaryItems}
        selectedIds={new Set(selectedPrimary)}
        loading={loadingPrimary}
        onSelect={onTogglePrimary}
      />

      {/* Product 三级：当前产品关联的品牌，多选；Brand 不渲染第三列 */}
      {!isBrand ? (
        <MenuColumn
          items={relatedItems}
          selectedIds={relatedSelected}
          loading={loadingRelated}
          emptyText={focus ? "No related brands" : "Pick a product"}
          onSelect={onToggleSecondary}
        />
      ) : null}
    </div>
  );
}
