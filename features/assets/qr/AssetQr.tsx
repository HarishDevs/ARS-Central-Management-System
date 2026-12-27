import { encodeQr, qrPath } from "@/lib/qr/encode";

// v1.128.0 (spec §9): an asset label's QR code as one SVG path (our own
// encoder, lib/qr/encode.ts; no dependency). Server-safe (no hooks). Dark
// modules on white in both themes and in print, so any camera reads it.
export function AssetQr({ text, label, className = "" }: { text: string; label: string; className?: string }) {
  const grid = encodeQr(text);
  if (!grid) return <span className="text-caption text-ink-muted">QR too long</span>;
  const drawn = qrPath(grid);
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${drawn.size} ${drawn.size}`} className={className} shapeRendering="crispEdges">
      <rect width={drawn.size} height={drawn.size} fill="#ffffff" />
      <path d={drawn.path} fill="#000000" />
    </svg>
  );
}
