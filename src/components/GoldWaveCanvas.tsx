import React, { useEffect, useRef } from 'react';

interface GoldWaveCanvasProps {
  className?: string;
  density?: 'hero' | 'ambient';
}

/**
 * Interactive Metallic Gold (#D4AF37) dot-wave field that undulates organically
 * and ripples subtly around the user's pointer at 60fps without capturing clicks.
 */
export const GoldWaveCanvas: React.FC<GoldWaveCanvasProps> = ({
  className = '',
  density = 'hero',
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const spacing = density === 'hero' ? 28 : 38;
    const mouse = { x: -9999, y: -9999, active: false, vx: 0, vy: 0 };
    let rafId = 0;
    let width = 0;
    let height = 0;

    const resize = () => {
      const parent = canvas.parentElement;
      const rect = parent ? parent.getBoundingClientRect() : canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = Math.max(300, rect.width);
      height = Math.max(240, rect.height);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const handlePointerMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const nx = e.clientX - rect.left;
      const ny = e.clientY - rect.top;
      if (nx >= -80 && nx <= rect.width + 80 && ny >= -80 && ny <= rect.height + 80) {
        mouse.vx = nx - mouse.x;
        mouse.vy = ny - mouse.y;
        mouse.x = nx;
        mouse.y = ny;
        mouse.active = true;
      } else {
        mouse.active = false;
      }
    };

    const handlePointerLeave = () => {
      mouse.active = false;
    };

    resize();
    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerleave', handlePointerLeave);

    const startTime = performance.now();

    const drawFrame = (now: number) => {
      const t = prefersReducedMotion ? 0 : (now - startTime) * 0.0014;
      ctx.clearRect(0, 0, width, height);

      const cols = Math.ceil(width / spacing) + 2;
      const rows = Math.ceil(height / spacing) + 2;
      const influenceRadius = 175;

      for (let r = 0; r < rows; r++) {
        const baseY = r * spacing;
        for (let c = 0; c < cols; c++) {
          const baseX = c * spacing;

          // Layered fluid wave harmonics
          const wave1 = Math.sin(c * 0.24 + t) * Math.cos(r * 0.19 - t * 0.75);
          const wave2 = Math.sin((c + r) * 0.14 - t * 1.15);
          const waveHeight = wave1 * 0.65 + wave2 * 0.35;

          let px = baseX + Math.cos(r * 0.2 + t * 0.6) * 2.5;
          let py = baseY + waveHeight * 7.5;
          let radius = 1.15 + (waveHeight + 1) * 0.55;
          let alpha = 0.14 + (waveHeight + 1) * 0.14;
          let isChampagne = false;

          if (mouse.active) {
            const dx = px - mouse.x;
            const dy = py - mouse.y;
            const dist = Math.hypot(dx, dy);
            if (dist < influenceRadius) {
              const norm = 1 - dist / influenceRadius;
              const smooth = norm * norm * (3 - 2 * norm);
              const ripple = Math.sin(dist * 0.065 - t * 4.5) * 6 * smooth;
              const angle = Math.atan2(dy, dx);
              px += Math.cos(angle) * (smooth * 14 + ripple);
              py += Math.sin(angle) * (smooth * 14 + ripple) - smooth * 4;
              radius += smooth * 2.1;
              alpha = Math.min(0.95, alpha + smooth * 0.68);
              isChampagne = smooth > 0.42;
            }
          }

          ctx.beginPath();
          ctx.arc(px, py, radius, 0, Math.PI * 2);
          // Rich #D4AF37 metallic gold blending into warm #F3E5AB champagne peak near cursor
          ctx.fillStyle = isChampagne
            ? `rgba(243, 229, 171, ${alpha.toFixed(3)})`
            : `rgba(212, 175, 55, ${alpha.toFixed(3)})`;
          ctx.fill();
        }
      }

      if (!prefersReducedMotion) {
        rafId = requestAnimationFrame(drawFrame);
      }
    };

    rafId = requestAnimationFrame(drawFrame);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerleave', handlePointerLeave);
    };
  }, [density]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={`pointer-events-none select-none ${className}`}
    />
  );
};
