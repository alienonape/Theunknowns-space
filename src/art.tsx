export const GREEN = "#146e46";
export const PINK = "#ff148c";
export const PALE = "#ffd2e6";
export const INK = "#111114";

export type Pixel = { x: number; y: number; c: string };

/** Token #1, the only real Unknown artwork used in this preview. */
export const ALIEN_PIXELS: Pixel[] = [
  { x: 1, y: 1, c: PINK },
  { x: 3, y: 1, c: GREEN },
  { x: 4, y: 1, c: GREEN },
  { x: 5, y: 1, c: GREEN },
  { x: 6, y: 1, c: GREEN },
  { x: 8, y: 1, c: PINK },
  { x: 2, y: 2, c: GREEN },
  { x: 3, y: 2, c: PALE },
  { x: 4, y: 2, c: PINK },
  { x: 5, y: 2, c: GREEN },
  { x: 6, y: 2, c: PINK },
  { x: 7, y: 2, c: PALE },
  { x: 8, y: 2, c: GREEN },
  { x: 2, y: 3, c: GREEN },
  { x: 3, y: 3, c: PINK },
  { x: 4, y: 3, c: PINK },
  { x: 5, y: 3, c: GREEN },
  { x: 6, y: 3, c: PINK },
  { x: 7, y: 3, c: PINK },
  { x: 8, y: 3, c: GREEN },
  { x: 2, y: 4, c: GREEN },
  { x: 3, y: 4, c: GREEN },
  { x: 4, y: 4, c: INK },
  { x: 5, y: 4, c: INK },
  { x: 6, y: 4, c: GREEN },
  { x: 7, y: 4, c: GREEN },
  { x: 1, y: 5, c: PINK },
  { x: 3, y: 5, c: GREEN },
  { x: 4, y: 5, c: GREEN },
  { x: 5, y: 5, c: GREEN },
  { x: 6, y: 5, c: GREEN },
  { x: 8, y: 5, c: PINK },
  { x: 3, y: 6, c: GREEN },
  { x: 4, y: 6, c: GREEN },
  { x: 5, y: 6, c: GREEN },
  { x: 6, y: 6, c: GREEN },
  { x: 3, y: 7, c: GREEN },
  { x: 6, y: 7, c: GREEN },
  { x: 2, y: 8, c: GREEN },
  { x: 3, y: 8, c: GREEN },
  { x: 6, y: 8, c: GREEN },
  { x: 7, y: 8, c: GREEN },
];

export function AlienToken({ size = 220, title = "Unknown token 1" }: { size?: number; title?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 10 10"
      shapeRendering="crispEdges"
      role="img"
      aria-label={title}
    >
      <rect width="10" height="10" fill="#ffffff" />
      {ALIEN_PIXELS.map((pixel) => (
        <rect key={`${pixel.x}-${pixel.y}-${pixel.c}`} x={pixel.x} y={pixel.y} width="1" height="1" fill={pixel.c} />
      ))}
    </svg>
  );
}

const QUESTION = [
  "0011110000",
  "0110011000",
  "0000011000",
  "0000110000",
  "0001100000",
  "0001100000",
  "0000000000",
  "0001100000",
  "0001100000",
  "0000000000",
];

export function PlaceholderToken({ id }: { id: number }) {
  return (
    <figure className="ph">
      <svg viewBox="0 0 10 10" shapeRendering="crispEdges" role="img" aria-label={`Unknown ${id}, unrevealed`}>
        <rect width="10" height="10" fill="#16161c" />
        {QUESTION.map((row, y) =>
          row.split("").map((cell, x) =>
            cell === "1" ? <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" fill="#6f6a78" /> : null,
          ),
        )}
      </svg>
      <figcaption>#{id}</figcaption>
    </figure>
  );
}

/** Onchain Mint Pass mark. Matches UnknownsGTDPass._svg, including the id pixel. */
export function PassMark({ tokenId = 1, size = 220 }: { tokenId?: number; size?: number }) {
  const markX = 3 + (tokenId % 8);
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      shapeRendering="crispEdges"
      role="img"
      aria-label={`Mint Pass ${tokenId}`}
    >
      <rect width="16" height="16" fill="#07060c" />
      <rect width="16" height="1" fill={PINK} />
      <rect y="15" width="16" height="1" fill={PINK} />
      <rect width="1" height="16" fill={PINK} />
      <rect x="15" width="1" height="16" fill={PINK} />
      <rect x="2" y="2" width="12" height="1" fill={GREEN} />
      <rect x="2" y="13" width="12" height="1" fill={GREEN} />
      <rect x="3" y="4" width="3" height="2" fill={PINK} />
      <rect x="3" y="4" width="1" height="1" fill={PALE} />
      <rect x="10" y="4" width="3" height="2" fill={PINK} />
      <rect x="10" y="4" width="1" height="1" fill={PALE} />
      <rect x="6" y="8" width="4" height="1" fill={INK} />
      <rect x="3" y="10" width="2" height="2" fill={GREEN} />
      <rect x="7" y="10" width="2" height="2" fill={PINK} />
      <rect x="11" y="10" width="2" height="2" fill={GREEN} />
      <rect x={markX} y="12" width="1" height="1" fill={PALE} />
    </svg>
  );
}
