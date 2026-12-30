import React, { useMemo } from 'react';

interface QrCodeMatrixProps {
  value: string;
  size?: number;
}

/**
 * Deterministic flat SVG QR matrix pattern derived from the device payload string.
 * Visual Stage 1 representation (real QR encoding/scanning wires in Stage 3).
 */
export const QrCodeMatrix: React.FC<QrCodeMatrixProps> = ({ value, size = 188 }) => {
  const modules = 21;

  const grid = useMemo(() => {
    let seed = 2166136261;
    for (let i = 0; i < value.length; i++) {
      seed ^= value.charCodeAt(i);
      seed = Math.imul(seed, 16777619);
    }

    const matrix: boolean[][] = Array.from({ length: modules }, () =>
      Array.from({ length: modules }, () => false)
    );

    const drawFinder = (r0: number, c0: number) => {
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < 7; c++) {
          const isOuter = r === 0 || r === 6 || c === 0 || c === 6;
          const isCenter = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          matrix[r0 + r][c0 + c] = isOuter || isCenter;
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, modules - 7);
    drawFinder(modules - 7, 0);

    // Timing patterns
    for (let i = 8; i < modules - 8; i++) {
      matrix[6][i] = i % 2 === 0;
      matrix[i][6] = i % 2 === 0;
    }

    // Deterministic data modules
    const nextBit = () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) % 100 > 46;
    };

    for (let r = 0; r < modules; r++) {
      for (let c = 0; c < modules; c++) {
        const inTopLeft = r < 8 && c < 8;
        const inTopRight = r < 8 && c >= modules - 8;
        const inBottomLeft = r >= modules - 8 && c < 8;
        const inTiming = r === 6 || c === 6;
        if (inTopLeft || inTopRight || inBottomLeft || inTiming) continue;
        matrix[r][c] = nextBit();
      }
    }

    return matrix;
  }, [value]);

  const cell = 1;
  const pad = 2;
  const viewBoxSize = modules + pad * 2;

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${viewBoxSize} ${viewBoxSize}`}
      role="img"
      aria-label={`QR code for ${value}`}
      className="block rounded-[16px] bg-white"
    >
      <rect width={viewBoxSize} height={viewBoxSize} fill="#FFFFFF" />
      {grid.map((row, r) =>
        row.map((filled, c) =>
          filled ? (
            <rect
              key={`${r}-${c}`}
              x={c + pad}
              y={r + pad}
              width={cell - 0.08}
              height={cell - 0.08}
              rx={0.22}
              fill="#161616"
            />
          ) : null
        )
      )}
    </svg>
  );
};
