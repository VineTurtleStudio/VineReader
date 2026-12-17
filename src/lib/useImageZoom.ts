import { useState, type CSSProperties, type SyntheticEvent } from "react";

/** 缩放系数上下限与步长。 */
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 3;
const ZOOM_STEP = 0.25;

function clampZoom(value: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(value * 100) / 100));
}

/**
 * 图像缩放状态：适应窗口（1）↔ 放大档位。
 * 放大后按原图尺寸 × 系数渲染，容器滚动查看细节；缩小不小于下限。
 */
export function useImageZoom() {
  const [zoom, setZoom] = useState(1);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);

  const onLoad = (e: SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    setSize({ w: img.naturalWidth, h: img.naturalHeight });
  };

  const zoomIn = () => setZoom((z) => clampZoom(z + ZOOM_STEP));
  const zoomOut = () => setZoom((z) => clampZoom(z - ZOOM_STEP));
  const reset = () => setZoom(1);

  // 适应窗口（zoom === 1）时不写内联尺寸，由 CSS 同时约束宽高完整显示整页；
  // 手动缩放后按原图尺寸 × 系数渲染，容器滚动查看细节。
  const imgStyle: CSSProperties =
    size && zoom !== 1
      ? {
          width: Math.round(size.w * zoom),
          maxWidth: "none",
          maxHeight: "none",
          height: "auto",
        }
      : {};

  return { zoom, onLoad, zoomIn, zoomOut, reset, imgStyle };
}
