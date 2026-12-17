import { useMemo } from 'react';
import { encode } from 'uqr';

interface QrCodeProps {
  value: string;
  size?: number;
  label?: string;
}

export function QrCode({ value, size = 180, label }: QrCodeProps) {
  const { modules, count } = useMemo(() => {
    const result = encode(value, { ecc: 'M', border: 2 });
    return { modules: result.data, count: result.size };
  }, [value]);

  const rects: string[] = [];
  for (let y = 0; y < count; y++) {
    for (let x = 0; x < count; x++) {
      if (modules[y][x]) {
        rects.push(`M${x},${y}h1v1h-1z`);
      }
    }
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${count} ${count}`}
      role="img"
      aria-label={label ?? `QR code for ${value}`}
      shapeRendering="crispEdges"
    >
      <rect width={count} height={count} fill="#ffffff" />
      <path d={rects.join('')} fill="#000000" />
    </svg>
  );
}
