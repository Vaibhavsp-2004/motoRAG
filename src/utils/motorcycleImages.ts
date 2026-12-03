// src/utils/motorcycleImages.ts

function resolveApiBaseForImages(): string {
  const envBase = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/$/, '');
  if (!envBase) return '';
  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    const browserIsLocal = host === 'localhost' || host === '127.0.0.1';
    const envIsLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(envBase);
    if (envIsLocal && !browserIsLocal) {
      return '';
    }
  }
  return envBase;
}

export function getYouTubeThumbnailFromUrl(url?: string): string | null {
  if (!url) return null;
  const embedM = url.match(/\/embed\/([a-zA-Z0-9_-]{6,})/);
  if (embedM) return `https://i.ytimg.com/vi/${embedM[1]}/hqdefault.jpg`;
  const shortM = url.match(/youtu\.be\/([a-zA-Z0-9_-]{6,})/);
  if (shortM) return `https://i.ytimg.com/vi/${shortM[1]}/hqdefault.jpg`;
  const watchM = url.match(/[?&]v=([a-zA-Z0-9_-]{6,})/);
  if (watchM) return `https://i.ytimg.com/vi/${watchM[1]}/hqdefault.jpg`;
  return null;
}

// Neutral dark studio placeholder SVG so a mismatched motorcycle is NEVER displayed
const NEUTRAL_STUDIO_SVG =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" fill="none">
      <rect width="640" height="360" fill="#0A0B0E"/>
      <radialGradient id="g" cx="50%" cy="55%" r="55%">
        <stop offset="0%" stop-color="#D4AF37" stop-opacity="0.14"/>
        <stop offset="100%" stop-color="#0A0B0E" stop-opacity="0"/>
      </radialGradient>
      <rect width="640" height="360" fill="url(#g)"/>
      <circle cx="195" cy="245" r="56" stroke="#D4AF37" stroke-opacity="0.45" stroke-width="5"/>
      <circle cx="445" cy="245" r="56" stroke="#D4AF37" stroke-opacity="0.45" stroke-width="5"/>
      <path d="M195 245 L285 160 L380 155 L445 245 M285 160 L250 130 M365 155 L395 120 L425 122" stroke="#F3D97D" stroke-opacity="0.6" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
      <text x="320" y="324" text-anchor="middle" fill="#9CA3AF" font-family="sans-serif" font-size="13" letter-spacing="1.5">IMAGE UNAVAILABLE</text>
    </svg>`
  );

export function getMotorcycleProxyImage(
  brand?: string,
  model?: string,
  youtubeUrl?: string
): string | null {
  if (!brand || !model) return null;
  const apiBase = resolveApiBaseForImages();
  const params = new URLSearchParams({
    brand: brand.trim(),
    model: model.trim(),
    proxy: '1',
  });
  if (youtubeUrl) params.set('youtube_url', youtubeUrl);
  return `${apiBase}/api/motorcycles/image?${params.toString()}`;
}

export function getMotorcycleImage(
  brand?: string,
  model?: string,
  _bodyType?: string,
  imageUrl?: string,
  youtubeUrl?: string
): string {
  if (imageUrl && imageUrl.trim()) {
    return imageUrl.trim();
  }

  const proxyUrl = getMotorcycleProxyImage(brand, model, youtubeUrl);
  if (proxyUrl) {
    return proxyUrl;
  }

  return getYouTubeThumbnailFromUrl(youtubeUrl) || NEUTRAL_STUDIO_SVG;
}

export function getMotorcycleFallbackImage(youtubeUrl?: string): string {
  return getYouTubeThumbnailFromUrl(youtubeUrl) || NEUTRAL_STUDIO_SVG;
}

export function handleMotorcycleImageError(
  img: HTMLImageElement,
  brand?: string,
  model?: string,
  youtubeUrl?: string
): void {
  const currentSrc = img.getAttribute('src') || '';
  const proxyUrl = getMotorcycleProxyImage(brand, model, youtubeUrl);
  if (proxyUrl && !img.dataset.proxyAttempted && !currentSrc.includes('proxy=1')) {
    img.dataset.proxyAttempted = '1';
    img.src = proxyUrl;
    return;
  }

  const ytThumb = getYouTubeThumbnailFromUrl(youtubeUrl);
  if (ytThumb && !img.dataset.ytAttempted && currentSrc !== ytThumb) {
    img.dataset.ytAttempted = '1';
    img.src = ytThumb;
    return;
  }

  if (img.dataset.fallbackApplied) return;
  img.dataset.fallbackApplied = '1';
  img.src = NEUTRAL_STUDIO_SVG;
}
