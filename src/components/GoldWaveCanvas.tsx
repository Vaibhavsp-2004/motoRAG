import React, { useEffect, useRef } from 'react';

interface GoldWaveCanvasProps {
  className?: string;
  density?: 'hero' | 'ambient';
}

/**
 * Interactive 24k Metallic Gold micro-dot wave field that undulates organically
 * and shimmers with brushed champagne highlights around the user's pointer at 60fps.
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
    // Much finer grid spacing => significantly more dots across viewport
    const spacing = density === 'hero' ? 12 : 20;
    const mouse = { x: -9999, y: -9999, active: false };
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
      if (nx >= -90 && nx <= rect.width + 90 && ny >= -90 && ny <= rect.height + 90) {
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
      const t = prefersReducedMotion ? 0 : (now - startTime) * 0.00145;
      ctx.clearRect(0, 0, width, height);

      const cols = Math.ceil(width / spacing) + 2;
      const rows = Math.ceil(height / spacing) + 2;
      const influenceRadius = density === 'hero' ? 175 : 140;

      for (let r = 0; r < rows; r++) {
        const baseY = r * spacing;
        const rowCos = Math.cos(r * 0.13 - t * 0.75);
        const rowShiftX = Math.cos(r * 0.12 + t * 0.55) * 1.8;

        for (let c = 0; c < cols; c++) {
          const baseX = c * spacing;

          // Layered fluid wave harmonics scaled for dense micro-dot mesh
          const wave1 = Math.sin(c * 0.14 + t) * rowCos;
          const wave2 = Math.sin((c + r) * 0.085 - t * 1.15);
          const waveHeight = wave1 * 0.62 + wave2 * 0.38;

          let px = baseX + rowShiftX;
          let py = baseY + waveHeight * 6.0;
          // Smaller, sharper micro-dots (0.42px - 0.98px at rest)
          let radius = (density === 'hero' ? 0.42 : 0.46) + (waveHeight + 1) * 0.28;
          let alpha = 0.14 + (waveHeight + 1) * 0.15;
          let specular = waveHeight > 0.45 ? 1 : 0; // 0 = bronze/gold, 1 = bright gold, 2 = champagne crest

          if (mouse.active) {
            const dx = px - mouse.x;
            const dy = py - mouse.y;
            if (Math.abs(dx) < influenceRadius && Math.abs(dy) < influenceRadius) {
              const dist = Math.hypot(dx, dy);
              if (dist < influenceRadius) {
                const norm = 1 - dist / influenceRadius;
                const smooth = norm * norm * (3 - 2 * norm);
                const ripple = Math.sin(dist * 0.08 - t * 4.8) * 5.2 * smooth;
                const angle = Math.atan2(dy, dx);
                px += Math.cos(angle) * (smooth * 12 + ripple);
                py += Math.sin(angle) * (smooth * 12 + ripple) - smooth * 3.2;
                radius += smooth * 1.15;
                alpha = Math.min(0.95, alpha + smooth * 0.72);
                if (smooth > 0.36) specular = 2;
                else if (smooth > 0.12) specular = 1;
              }
            }
          }

          ctx.beginPath();
          ctx.arc(px, py, radius, 0, Math.PI * 2);
          // Metallic 24k sheen: deep antique bronze trough -> 24k gold body -> champagne specular crest
          if (specular === 2) {
            ctx.fillStyle = `rgba(255, 241, 184, ${alpha.toFixed(3)})`;
          } else if (specular === 1) {
            ctx.fillStyle = `rgba(238, 203, 102, ${alpha.toFixed(3)})`;
          } else if (waveHeight < -0.25) {
            ctx.fillStyle = `rgba(154, 114, 28, ${(alpha * 0.92).toFixed(3)})`;
          } else {
            ctx.fillStyle = `rgba(212, 175, 55, ${alpha.toFixed(3)})`;
          }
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
