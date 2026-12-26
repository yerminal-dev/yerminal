import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SpaceCamera, SpaceSize } from "./spaceTypes";

type Props = {
  camera: SpaceCamera;
  viewport: SpaceSize;
  animationOn: boolean;
  subscribeFrame: (listener: (now: number, dt: number) => void) => () => void;
};

type Palette = { background: string; accent: string; text: string; surface: string };

function readPalette(root: Element | null): Palette {
  const style = root ? getComputedStyle(root) : null;
  const value = (name: string, fallback: string) => style?.getPropertyValue(name).trim() || fallback;
  return {
    background: value("--theme-background", "#120d07"),
    accent: value("--theme-accent", "#ffc665"),
    text: value("--theme-text", "#ece1d4"),
    surface: value("--theme-surface", "#201b13"),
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

export function SpaceBackdrop({ camera, viewport, animationOn, subscribeFrame }: Props) {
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
    const drift = animationOn ? time : 0;
    const zoom = Math.max(0.08, camera.z);
    const scale = 1 + (zoom - 1) * 0.22;
    const cloud = context.createRadialGradient(width * 0.22, height * 0.18, 0, width * 0.22, height * 0.18, Math.max(width, height) * 0.55);
    cloud.addColorStop(0, `${palette.accent}22`);
    cloud.addColorStop(0.45, `${palette.surface}33`);
    cloud.addColorStop(1, "transparent");
    context.fillStyle = cloud;
    context.fillRect(0, 0, width, height);
    const cloudTwo = context.createRadialGradient(width * 0.78, height * 0.76, 0, width * 0.78, height * 0.76, Math.max(width, height) * 0.48);
    cloudTwo.addColorStop(0, `${palette.text}10`);
    cloudTwo.addColorStop(1, "transparent");
    context.fillStyle = cloudTwo;
    context.fillRect(0, 0, width, height);
    for (const star of STARS) {
      const parallaxX = camera.x * 0.03 * (0.4 + star.size * 0.4);
      const parallaxY = camera.y * 0.03 * (0.4 + star.size * 0.4);
      let x = (star.u * width * scale - ((parallaxX + drift * 1.4) % width) + width * 2) % width;
      let y = (star.v * height * scale - ((parallaxY + drift * 0.35) % height) + height * 2) % height;
      if (x < 0) x += width;
      if (y < 0) y += height;
      const twinkle = 0.45 + 0.35 * Math.sin(star.phase + drift * 0.8);
      const alpha = Math.min(1, Math.max(0.12, twinkle));
      context.fillStyle = star.tint === 0 ? palette.accent : star.tint === 1 ? palette.text : "#b9c1d4";
      context.globalAlpha = alpha * (0.35 + star.size * 0.35);
      context.beginPath();
      context.arc(x, y, star.size, 0, Math.PI * 2);
      context.fill();
    }
    context.globalAlpha = 1;
  }, [animationOn, camera.x, camera.y, camera.z, palette, viewport.height, viewport.width]);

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

  useEffect(() => {
    if (!animationOn) return;
    return subscribeFrame((now) => {
      timeRef.current = now / 1000;
      draw(timeRef.current);
    });
  }, [animationOn, subscribeFrame, draw]);

  return <canvas ref={canvasRef} className="space-backdrop" aria-hidden="true" />;
}
