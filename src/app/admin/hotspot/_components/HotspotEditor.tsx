"use client";

/**
 * 热点管理主组件
 * 左栏：上传图片（含水印遮挡）/ 图片列表（上下线、删除）/ 预览圈选
 * 右栏：热点表格  Hid | Popt | Ptxt | Bopt | Btxt | Priority | Del
 *
 * 交互约定：
 * · Add row —— 点击后进入绘制模式，在预览图上拖一个矩形 → 立即创建 1 个空白热点（纯人工，无智能识别）
 * · 多选下拉（Product / Brand）—— 选项来自真实产品表（ModelPrice），选中即保存并级联收敛
 * · 系列不在后台配置：前台由「产品 + 品牌」自动列出全部系列，再点系列展开型号
 * · 热点之间不允许重叠（服务端校验，容差 0.3 %²）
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
  updateHotspot,
  updateImageDimensions,
  uploadImage,
  type CascadeOptions,
  type HotspotImageRow,
  type HotspotPriorityValue,
  type HotspotRow,
} from "@/app/actions/admin/hotspots";
import {
  ChevronDown,
  Image as ImageIcon,
  MapPin,
  Plus,
  Power,
  Search,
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

/** 表格行：所有字段都可直接持久化 */
interface EditorRow extends Rect {
  hotspotId: string;
  hid: number;
  priority: HotspotPriorityValue;
  productNames: string[];
  brandIds: string[];
  seriesIds: string[];
}

interface Props {
  initialImages: HotspotImageRow[];
  initialOptions: CascadeOptions;
}

interface Msg {
  kind: "ok" | "err";
  text: string;
}

type SelectField = "productNames" | "brandIds";

// =================================================================
// Component
// =================================================================

export default function HotspotEditor({ initialImages, initialOptions }: Props) {
  const [images, setImages] = useState<HotspotImageRow[]>(initialImages);
  const [selectedImageId, setSelectedImageId] = useState<string | null>(
    initialImages[0]?.imageId ?? null,
  );
  const [rows, setRows] = useState<EditorRow[]>([]);
  const [loadingRows, setLoadingRows] = useState(false);
  const [drawMode, setDrawMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [savingRow, setSavingRow] = useState<string | null>(null);
  const [msg, setMsg] = useState<Msg | null>(null);

  // 级联选项缓存（按热点；签名不一致时重新拉取）
  const [optionCache, setOptionCache] = useState<
    Record<string, { sig: string; data: CascadeOptions }>
  >({});
  const [loadingOptionsFor, setLoadingOptionsFor] = useState<string | null>(null);

  // 上传：Images 行右侧唯一按钮，选文件 → 遮挡水印 → 直接上传
  const [uploading, setUploading] = useState(false);

  // 水印遮挡
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [pendingUrl, setPendingUrl] = useState<string | null>(null);
  const [wmRect, setWmRect] = useState<Rect | null>(null);
  const wmDragStart = useRef<{ x: number; y: number } | null>(null);
  const wmWrapRef = useRef<HTMLDivElement>(null);
  const [wmBusy, setWmBusy] = useState(false);

  // 预览圈选
  const imgWrapRef = useRef<HTMLDivElement>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragRect, setDragRect] = useState<Rect | null>(null);

  // =================================================================
  // 派生数据
  // =================================================================

  const currentImage = useMemo(
    () => images.find((i) => i.imageId === selectedImageId) ?? null,
    [images, selectedImageId],
  );

  const emptyOptions = useMemo<CascadeOptions>(
    () => ({ products: [], brands: [] }),
    [],
  );

  /** 品牌名称字典（初始全量 + 已加载的级联选项） */
  const nameMaps = useMemo(() => {
    const brands = new Map<string, string>();
    const absorb = (d: CascadeOptions) => {
      d.brands.forEach((b) => brands.set(b.brandId, b.brandName));
    };
    absorb(initialOptions);
    Object.values(optionCache).forEach((c) => absorb(c.data));
    return { brands };
  }, [initialOptions, optionCache]);

  // =================================================================
  // 数据加载
  // =================================================================

  // 切换图片时重置派生状态（React 推荐的「渲染期调整 state」写法，避免 effect 级联渲染）
  const [rowsForImage, setRowsForImage] = useState<string | null>(selectedImageId);
  if (rowsForImage !== selectedImageId) {
    setRowsForImage(selectedImageId);
    setRows([]);
    setDrawMode(false);
    setOptionCache({});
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

  const ensureOptions = useCallback(
    async (row: EditorRow) => {
      const sig = signatureOf(row);
      if (optionCache[row.hotspotId]?.sig === sig) return;
      setLoadingOptionsFor(row.hotspotId);
      try {
        const data = await getCascadeOptions({
          productNames: row.productNames,
          brandIds: row.brandIds,
        });
        setOptionCache((prev) => ({ ...prev, [row.hotspotId]: { sig, data } }));
      } catch {
        setMsg({ kind: "err", text: "Failed to load options" });
      } finally {
        setLoadingOptionsFor((cur) => (cur === row.hotspotId ? null : cur));
      }
    },
    [optionCache],
  );

  // Product 优先时，Brand Text 展示「与所选产品关联的品牌」（由后端从产品表推导）。
  // 此处仅负责初次加载已有 PRODUCT_FIRST 行时的级联选项拉取；
  // 产品/Priority 变更后的刷新由 changeSelection / changePriority 触发。
  useEffect(() => {
    for (const r of rows) {
      if (r.priority === "PRODUCT_FIRST" && r.productNames.length > 0) {
        // 异步服务端查询，写入 optionCache（非同步级联 state）
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void ensureOptions(r);
      }
    }
    // 仅在 rows 引用整体变化时执行一次（按行 sig 去重由 ensureOptions 内部处理）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  // =================================================================
  // 行持久化
  // =================================================================

  const persistRow = async (next: EditorRow, prev: EditorRow) => {
    setRows((cur) => cur.map((r) => (r.hotspotId === next.hotspotId ? next : r)));
    setSavingRow(next.hotspotId);
    try {
      const res = await updateHotspot({
        hotspotId: next.hotspotId,
        x: next.x,
        y: next.y,
        w: next.w,
        h: next.h,
        priority: next.priority,
        productNames: next.productNames,
        brandIds: next.brandIds,
        seriesIds: next.seriesIds,
      });
      if (!res.ok) {
        setRows((cur) => cur.map((r) => (r.hotspotId === prev.hotspotId ? prev : r)));
        setMsg({ kind: "err", text: res.message ?? "Failed to save hotspot" });
      }
    } catch (e) {
      setRows((cur) => cur.map((r) => (r.hotspotId === prev.hotspotId ? prev : r)));
      setMsg({ kind: "err", text: (e as Error).message });
    } finally {
      setSavingRow(null);
    }
  };

  const changeSelection = (row: EditorRow, field: SelectField, next: string[]) => {
    const updated = { ...row, [field]: next };
    void persistRow(updated, row);
    // Product 优先且产品变更：刷新关联品牌（Brand Text 展示用）
    if (updated.priority === "PRODUCT_FIRST" && field === "productNames") {
      void ensureOptions(updated);
    }
  };

  /**
   * 切换 Priority：两级菜单只能由一个维度驱动，
   * 切到 BRAND_FIRST 清空产品；切到 PRODUCT_FIRST 清空品牌
   */
  const changePriority = (row: EditorRow, priority: HotspotPriorityValue) => {
    const next: EditorRow =
      priority === "BRAND_FIRST"
        ? { ...row, priority, productNames: [] }
        : { ...row, priority, brandIds: [] };
    void persistRow(next, row);
    // 切到 Product 优先且已有产品：拉取关联品牌展示在 Brand Text
    if (next.priority === "PRODUCT_FIRST" && next.productNames.length > 0) {
      void ensureOptions(next);
    }
  };

  const onDeleteRow = async (row: EditorRow) => {
    if (!confirm(`Delete hotspot ${row.hid}?`)) return;
    const res = await deleteHotspot(row.hotspotId);
    if (!res.ok) {
      setMsg({ kind: "err", text: res.message ?? "Failed to delete hotspot" });
      return;
    }
    setRows((cur) => cur.filter((r) => r.hotspotId !== row.hotspotId));
    setOptionCache((prev) => {
      const copy = { ...prev };
      delete copy[row.hotspotId];
      return copy;
    });
  };

  // =================================================================
  // 新增：Add row（人工拖拽）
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
    if (!dragStartGuard(dragStart) || !imgWrapRef.current) return;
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
        productNames: [],
        brandIds: [],
        seriesIds: [],
        priority: "BRAND_FIRST",
      });
      const created = res.data;
      if (!res.ok || !created) {
        setMsg({ kind: "err", text: res.message ?? "Failed to create hotspot" });
        return;
      }
      setRows((cur) => [...cur, toEditorRow(created)]);
      setDrawMode(false);
      setMsg({ kind: "ok", text: `Hotspot ${created.hid} created` });
    } catch (e) {
      setMsg({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  // =================================================================
  // 图片上传 / 上下线 / 删除
  // =================================================================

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

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-[380px_1fr]">
        {/* ---------- LEFT ---------- */}
        <div className="flex min-h-0 min-w-0 flex-col gap-3">
          {/* Image list + Upload（唯一上传入口） */}
          <div className="max-h-[190px] shrink-0 overflow-y-auto rounded border border-slate-200 bg-white">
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
                        <div className="text-[10px] text-slate-400">
                          {img.width}×{img.height}
                        </div>
                      </div>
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
            )}
          </div>

          {/* Preview */}
          <div className="shrink-0 overflow-hidden rounded border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-100 px-2 py-1.5">
              <span className="text-[11px] font-bold text-slate-600">
                {drawMode ? "Drag on the image to place a hotspot" : "Preview"}
              </span>
              {drawMode ? (
                <button
                  type="button"
                  onClick={() => {
                    setDrawMode(false);
                    setDragStart(null);
                    setDragRect(null);
                  }}
                  className="text-[10px] text-slate-500 hover:text-rose-500"
                >
                  Cancel
                </button>
              ) : dragRect ? (
                <span className="text-emerald-600">
                  {dragRect.w.toFixed(1)}×{dragRect.h.toFixed(1)}
                </span>
              ) : null}
            </div>
            {!currentImage ? (
              <div className="py-8 text-center text-[11px] text-slate-400">
                Select or upload an image
              </div>
            ) : (
              <div
                ref={imgWrapRef}
                className={`relative select-none bg-slate-100 ${
                  drawMode ? "cursor-crosshair" : "cursor-default"
                }`}
                style={{
                  aspectRatio: `${currentImage.width || 16}/${currentImage.height || 9}`,
                }}
                onMouseDown={onPreviewMouseDown}
                onMouseMove={onPreviewMouseMove}
                onMouseUp={() => void onPreviewMouseUp()}
                onMouseLeave={() => void onPreviewMouseUp()}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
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
                {rows.map((r) => (
                  <div
                    key={r.hotspotId}
                    className="pointer-events-none absolute border-2 border-emerald-500 bg-emerald-500/10"
                    style={{
                      left: `${r.x}%`,
                      top: `${r.y}%`,
                      width: `${r.w}%`,
                      height: `${r.h}%`,
                    }}
                  >
                    <span className="absolute -left-1 -top-3 rounded bg-slate-800 px-1 text-[9px] text-white">
                      {r.hid}
                    </span>
                  </div>
                ))}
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
            )}
          </div>
        </div>

        {/* ---------- RIGHT: hotspot table ---------- */}
        <div className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded border border-slate-200 bg-white">
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-2 py-1.5">
            <div className="text-[11px] font-bold text-slate-600">
              Hotspots{" "}
              {selectedImageId ? (
                <span className="font-normal text-slate-400">({rows.length})</span>
              ) : null}
            </div>
            {selectedImageId ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setDrawMode((v) => !v);
                    setMsg(null);
                  }}
                  className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-white ${
                    drawMode ? "bg-amber-600" : "bg-emerald-600"
                  }`}
                >
                  <Plus className="h-3 w-3" />
                  {drawMode ? "Drag on image..." : "Add row"}
                </button>
              </div>
            ) : null}
          </div>

          {!selectedImageId ? (
            <div className="py-8 text-center text-[11px] text-slate-400">Select an image first</div>
          ) : loadingRows ? (
            <div className="py-8 text-center text-[11px] text-slate-400">Loading hotspots...</div>
          ) : rows.length === 0 ? (
            <div className="py-8 text-center text-[11px] text-slate-400">
              Click Add row, then drag a rectangle on the preview to create a hotspot
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-auto">
              <table className="w-full table-fixed text-[11px]">
                <colgroup>
                  <col className="w-[76px]" />
                  <col className="w-[112px]" />
                  <col />
                  <col className="w-[112px]" />
                  <col />
                  <col className="w-[132px]" />
                  <col className="w-[64px]" />
                </colgroup>
                <thead className="sticky top-0 z-10 bg-slate-100 font-semibold text-slate-600">
                  <tr>
                    <th className="px-1.5 py-1.5 text-left">Hotspot ID</th>
                    <th className="px-1.5 py-1.5 text-left">Product Option</th>
                    <th className="px-1.5 py-1.5 text-left">Product Text</th>
                    <th className="px-1.5 py-1.5 text-left">Brand Option</th>
                    <th className="px-1.5 py-1.5 text-left">Brand Text</th>
                    <th className="px-1.5 py-1.5 text-left">Priority</th>
                    <th className="px-1.5 py-1.5 text-center">Delete</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const cached = optionCache[r.hotspotId]?.data ?? emptyOptions;
                    const loadingOpts = loadingOptionsFor === r.hotspotId;
                    const saving = savingRow === r.hotspotId;
                    return (
                      <tr
                        key={r.hotspotId}
                        className={`border-t border-slate-100 align-top ${saving ? "opacity-60" : ""}`}
                      >
                        <td className="px-1.5 py-1 font-semibold text-slate-700">{r.hid}</td>
                        <td className="px-1.5 py-1">
                          <MultiSelect
                            options={cached.products.map((p) => ({ id: p, label: p }))}
                            selected={r.productNames}
                            loading={loadingOpts}
                            disabled={r.priority === "BRAND_FIRST"}
                            onOpen={() => void ensureOptions(r)}
                            onChange={(next) => changeSelection(r, "productNames", next)}
                          />
                        </td>
                        <td className="px-1.5 py-1">
                          <TextBox values={r.productNames} empty="—" />
                        </td>
                        <td className="px-1.5 py-1">
                          <MultiSelect
                            options={cached.brands.map((b) => ({ id: b.brandId, label: b.brandName }))}
                            selected={r.brandIds}
                            loading={loadingOpts}
                            disabled={r.priority === "PRODUCT_FIRST"}
                            onOpen={() => void ensureOptions(r)}
                            onChange={(next) => changeSelection(r, "brandIds", next)}
                          />
                        </td>
                        <td className="px-1.5 py-1">
                          <TextBox
                            values={
                              r.priority === "PRODUCT_FIRST"
                                ? cached.brands.map((b) => b.brandName)
                                : r.brandIds.map((id) => nameMaps.brands.get(id) ?? id)
                            }
                            empty="—"
                          />
                        </td>
                        <td className="px-1.5 py-1">
                          <select
                            value={r.priority}
                            onChange={(e) =>
                              changePriority(r, e.target.value as HotspotPriorityValue)
                            }
                            className="w-full rounded border border-slate-200 px-1 py-0.5 text-[10px]"
                          >
                            <option value="BRAND_FIRST">Brand</option>
                            <option value="PRODUCT_FIRST">Product</option>
                          </select>
                        </td>
                        <td className="px-1.5 py-1 text-center">
                          <button
                            type="button"
                            onClick={() => void onDeleteRow(r)}
                            className="text-slate-400 hover:text-rose-500"
                            aria-label={`Delete hotspot ${r.hid}`}
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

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
// 子组件
// =================================================================

interface Option {
  id: string;
  label: string;
}

function MultiSelect({
  options,
  selected,
  loading,
  disabled = false,
  onOpen,
  onChange,
}: {
  options: Option[];
  selected: string[];
  loading: boolean;
  disabled?: boolean;
  onOpen: () => void;
  onChange: (next: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || panelRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const toggle = () => {
    if (disabled) return;
    if (!open) {
      const box = btnRef.current?.getBoundingClientRect();
      if (box) {
        const width = 232;
        const height = 286;
        setPos({
          left: Math.max(8, Math.min(box.left, window.innerWidth - width - 8)),
          top: Math.max(8, Math.min(box.bottom + 2, window.innerHeight - height - 8)),
        });
      }
      setQuery("");
      onOpen();
    }
    setOpen((v) => !v);
  };

  const filtered = query.trim()
    ? options.filter((o) => o.label.toLowerCase().includes(query.trim().toLowerCase()))
    : options;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={toggle}
        disabled={disabled}
        title={disabled ? "Not used by the current Priority" : undefined}
        className="flex w-full items-center justify-between gap-1 rounded border border-slate-200 px-1.5 py-0.5 text-[10px] text-slate-600 hover:border-emerald-400 disabled:cursor-not-allowed disabled:border-slate-100 disabled:bg-slate-50 disabled:text-slate-300 disabled:hover:border-slate-100"
      >
        <span className="truncate">
          {selected.length ? `${selected.length} selected` : "Select"}
        </span>
        <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
      </button>

      {open && pos ? (
        <div
          ref={panelRef}
          className="fixed z-[2500] w-[232px] rounded border border-slate-200 bg-white shadow-xl"
          style={{ left: pos.left, top: pos.top }}
        >
          <div className="flex items-center gap-1 border-b border-slate-100 px-1.5 py-1">
            <Search className="h-3 w-3 shrink-0 text-slate-400" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search..."
              className="w-full text-[10px] outline-none"
            />
          </div>
          <div className="max-h-52 overflow-y-auto py-0.5">
            {loading ? (
              <div className="px-2 py-2 text-[10px] text-slate-400">Loading...</div>
            ) : filtered.length === 0 ? (
              <div className="px-2 py-2 text-[10px] text-slate-400">No options</div>
            ) : (
              filtered.map((o) => {
                const checked = selected.includes(o.id);
                return (
                  <label
                    key={o.id}
                    className="flex cursor-pointer items-center gap-1.5 px-2 py-0.5 text-[10px] text-slate-700 hover:bg-slate-50"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        onChange(
                          checked ? selected.filter((s) => s !== o.id) : [...selected, o.id],
                        )
                      }
                      className="h-3 w-3 shrink-0"
                    />
                    <span className="truncate">{o.label}</span>
                  </label>
                );
              })
            )}
          </div>
          <div className="flex items-center justify-between border-t border-slate-100 px-2 py-1">
            <button
              type="button"
              onClick={() => onChange([])}
              className="text-[10px] text-slate-400 hover:text-rose-500"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-[10px] font-semibold text-emerald-700 hover:text-emerald-900"
            >
              Done
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}

function TextBox({ values, empty }: { values: string[]; empty: string }) {
  return (
    <div
      className="min-h-[22px] whitespace-normal break-words rounded border border-slate-100 bg-slate-50 px-1.5 py-0.5 text-[10px] leading-4 text-slate-700"
      title={values.join(", ")}
    >
      {values.length ? values.join(", ") : empty}
    </div>
  );
}

// =================================================================
// Helpers
// =================================================================

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function dragStartGuard(s: { x: number; y: number } | null): s is { x: number; y: number } {
  return s !== null;
}

function signatureOf(row: EditorRow): string {
  return [
    [...row.productNames].sort().join("|"),
    [...row.brandIds].sort().join("|"),
    [...row.seriesIds].sort().join("|"),
  ].join(";;");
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
    // Priority 只允许一个维度生效，保证与前台菜单一致
    productNames: h.priority === "BRAND_FIRST" ? [] : h.productNames,
    brandIds: h.priority === "PRODUCT_FIRST" ? [] : h.brandIds,
    seriesIds: h.seriesIds,
  };
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const el = new window.Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Image load failed"));
    el.src = src;
  });
}

