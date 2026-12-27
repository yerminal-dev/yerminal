import { useEffect, useRef } from "react";
import { mixColors } from "./spaceColors";
import { css, readScenePalette } from "./spaceScenePalette";

const STAR_COUNT = 16;

/** The space never paints finer than two device pixels per CSS pixel. */
export function scenePixelRatio(): number {
  return Math.min(2, Math.max(1, (typeof window !== "undefined" && window.devicePixelRatio) || 1));
}

function noise(index: number, salt: number, seed: number): number {
  let hash = (Math.imul(index, 374761393) + Math.imul(salt, 668265263) + Math.imul(seed, 1442695041)) | 0;
  hash = Math.imul(hash ^ (hash >>> 13), 1274126177);
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 2246822519);
  hash ^= hash >>> 13;
  return (hash >>> 0) / 4294967296;
}

/** Still background: a soft wash and a few faint stars. It is painted once per size and theme, never per frame. */
export function SpaceBackdrop() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const shell = canvas.closest(".app-shell");
    const draw = () => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx || width <= 0 || height <= 0) return;
      const dpr = scenePixelRatio();
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      const palette = readScenePalette(shell);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = css(palette.base);
      ctx.fillRect(0, 0, width, height);
      const wash = palette.flat ? mixColors(palette.bg, palette.surface, 0.48) : mixColors(palette.surface, palette.raised, 0.5);
      const glow = ctx.createRadialGradient(width * 0.48, height * 0.44, 0, width * 0.48, height * 0.44, Math.max(width, height) * (palette.flat ? 0.66 : 0.68));
      glow.addColorStop(0, css(wash, palette.flat ? 0.28 : 0.34));
      if (!palette.flat) glow.addColorStop(0.65, css(wash, 0.12));
      glow.addColorStop(1, css(wash, 0));
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);
      const star = mixColors(palette.text, palette.muted, 0.35);
      for (let i = 0; i < STAR_COUNT; i += 1) {
        const size = noise(i, 13, 733);
        ctx.fillStyle = css(star, 0.065 + size * 0.065);
        ctx.beginPath();
        ctx.arc((0.04 + noise(i, 5, 313) * 0.92) * width, (0.05 + noise(i, 9, 521) * 0.9) * height, 0.5 + size * 0.4, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    draw();
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(draw);
    resize?.observe(canvas);
    const theme = shell && typeof MutationObserver !== "undefined" ? new MutationObserver(draw) : null;
    if (shell) theme?.observe(shell, { attributes: true, attributeFilter: ["style", "data-theme"] });
    return () => {
      resize?.disconnect();
      theme?.disconnect();
    };
  }, []);
  return <canvas ref={canvasRef} className="space-backdrop" aria-hidden="true" />;
}
