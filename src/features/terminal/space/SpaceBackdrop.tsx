import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { colorWithAlpha, mixColors, parseCssColor, type RgbColor } from "./spaceColors";
import type { SpaceCamera, SpaceSize } from "./spaceTypes";

type Props = {
  cameraRef: MutableRefObject<SpaceCamera>;
  viewport: SpaceSize;
  animationOn: boolean;
  subscribeFrame: (listener: (now: number, dt: number) => void) => () => void;
};

type Palette = {
  background: string;
  accent: RgbColor;
  text: RgbColor;
  muted: RgbColor;
  surface: RgbColor;
};

const FALLBACK_BACKGROUND = "#120d07";
const FALLBACK_ACCENT = "#ffc665";
const FALLBACK_TEXT = "#ece1d4";
const FALLBACK_MUTED = "#a29ba0";
const FALLBACK_SURFACE = "#201b13";

function readPalette(root: Element | null): Palette {
  const style = root ? getComputedStyle(root) : null;
  const value = (name: string, fallback: string) => style?.getPropertyValue(name).trim() || fallback;
  const background = value("--theme-background", FALLBACK_BACKGROUND);
  return {
    background,
    accent: parseCssColor(value("--theme-accent", FALLBACK_ACCENT)) ?? parseCssColor(FALLBACK_ACCENT)!,
    text: parseCssColor(value("--theme-text", FALLBACK_TEXT)) ?? parseCssColor(FALLBACK_TEXT)!,
    muted: parseCssColor(value("--text-muted", FALLBACK_MUTED)) ?? parseCssColor(FALLBACK_MUTED)!,
    surface: parseCssColor(value("--theme-surface", FALLBACK_SURFACE)) ?? parseCssColor(FALLBACK_SURFACE)!,
  };
}

const STARS = Array.from({ length: 72 }, (_, index) => {
  const angle = index * 2.399963229728653;
  const radius = Math.sqrt((index + 0.5) / 72);
  return {
    u: (Math.cos(angle) * radius + 1) / 2,
    v: (Math.sin(angle) * radius + 1) / 2,
    size: 0.6 + ((index * 37) % 10) / 10,
    phase: (index * 0.73) % 6.283,
    tint: index % 7,
  };
});

export function SpaceBackdrop({ cameraRef, viewport, animationOn, subscribeFrame }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const shellRef = useRef<Element | null>(null);
  const [themeVersion, setThemeVersion] = useState(0);
  const timeRef = useRef(0);
  const palette = useMemo(() => readPalette(shellRef.current), [themeVersion]);

  const draw = useCallback((time: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const width = Math.max(1, viewport.width);
    const height = Math.max(1, viewport.height);
    const dpr = Math.min(2, Math.max(1, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1));
    const targetWidth = Math.max(1, Math.round(width * dpr));
    const targetHeight = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== targetWidth) canvas.width = targetWidth;
    if (canvas.height !== targetHeight) canvas.height = targetHeight;
    let context: CanvasRenderingContext2D | null = null;
    try {
      context = canvas.getContext("2d");
    } catch {
      return;
    }
    if (!context) return;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.fillStyle = palette.background;
    context.fillRect(0, 0, width, height);
    const camera = cameraRef.current;
    const drift = animationOn ? time : 0;
    const zoom = Math.max(0.08, camera.z);
    const scale = 1 + (zoom - 1) * 0.22;
    const cloud = context.createRadialGradient(width * 0.22, height * 0.18, 0, width * 0.22, height * 0.18, Math.max(width, height) * 0.55);
    cloud.addColorStop(0, colorWithAlpha(palette.accent, 0.13));
    cloud.addColorStop(0.45, colorWithAlpha(palette.surface, 0.2));
    cloud.addColorStop(1, colorWithAlpha(palette.surface, 0));
    context.fillStyle = cloud;
    context.fillRect(0, 0, width, height);
    const cloudTwo = context.createRadialGradient(width * 0.78, height * 0.76, 0, width * 0.78, height * 0.76, Math.max(width, height) * 0.48);
    cloudTwo.addColorStop(0, colorWithAlpha(palette.text, 0.06));
    cloudTwo.addColorStop(1, colorWithAlpha(palette.text, 0));
    context.fillStyle = cloudTwo;
    context.fillRect(0, 0, width, height);
    const cool = mixColors(palette.text, palette.accent, 0.35);
    for (const star of STARS) {
      const parallaxX = camera.x * 0.03 * (0.4 + star.size * 0.4);
      const parallaxY = camera.y * 0.03 * (0.4 + star.size * 0.4);
      let x = (star.u * width * scale - ((parallaxX + drift * 1.4) % width) + width * 2) % width;
      let y = (star.v * height * scale - ((parallaxY + drift * 0.35) % height) + height * 2) % height;
      if (x < 0) x += width;
      if (y < 0) y += height;
      const twinkle = 0.45 + 0.35 * Math.sin(star.phase + drift * 0.8);
      const alpha = Math.min(1, Math.max(0.12, twinkle));
      const color = star.tint === 0 ? palette.accent : star.tint === 1 ? palette.text : star.tint === 2 ? palette.muted : cool;
      context.fillStyle = colorWithAlpha(color, alpha * (0.35 + star.size * 0.35));
      context.beginPath();
      context.arc(x, y, star.size, 0, Math.PI * 2);
      context.fill();
    }
  }, [animationOn, cameraRef, palette, viewport.height, viewport.width]);

  useEffect(() => {
    const shell = canvasRef.current?.closest(".app-shell") ?? document.querySelector(".app-shell");
    shellRef.current = shell;
    if (shell) setThemeVersion((value) => value + 1);
    if (!shell || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => setThemeVersion((value) => value + 1));
    observer.observe(shell, { attributes: true, attributeFilter: ["style", "data-theme"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    draw(timeRef.current);
  }, [draw, themeVersion]);

  useEffect(() => subscribeFrame((now) => {
    timeRef.current = now / 1000;
    draw(timeRef.current);
  }), [subscribeFrame, draw]);

  return <canvas ref={canvasRef} className="space-backdrop" aria-hidden="true" />;
}
