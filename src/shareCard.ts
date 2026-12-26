import { ALIEN_PIXELS } from "./art";

export function drawShareCard(
  canvas: HTMLCanvasElement,
  input: { outcome: "win" | "lose"; score: number; tickets: number; best: number },
) {
  const size = 720;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = "#07060c";
  ctx.fillRect(0, 0, size, size);

  const win = input.outcome === "win";
  const frame = win ? "#ff148c" : "#8d8796";
  ctx.fillStyle = frame;
  ctx.fillRect(0, 0, size, 18);
  ctx.fillRect(0, size - 18, size, 18);
  ctx.fillRect(0, 0, 18, size);
  ctx.fillRect(size - 18, 0, 18, size);
  ctx.fillStyle = "#146e46";
  ctx.fillRect(18, 18, size - 36, 8);

  ctx.fillStyle = "#f4f0f8";
  for (const [sx, sy] of [
    [48, 56],
    [668, 84],
    [72, 640],
    [650, 590],
    [220, 48],
    [500, 660],
    [400, 40],
  ]) {
    ctx.fillRect(sx, sy, 4, 4);
  }

  ctx.textAlign = "center";
  ctx.fillStyle = "#1f9d64";
  ctx.font = "16px 'Press Start 2P', monospace";
  ctx.fillText("THE UNKNOWNS", size / 2, 70);

  const scale = 13;
  const ax = Math.round((size - 10 * scale) / 2);
  const ay = 96;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(ax, ay, 10 * scale, 10 * scale);
  for (const pixel of ALIEN_PIXELS) {
    ctx.fillStyle = pixel.c;
    ctx.fillRect(ax + pixel.x * scale, ay + pixel.y * scale, scale, scale);
  }

  if (win) {
    ctx.fillStyle = "#ff148c";
    ctx.font = "28px 'Press Start 2P', monospace";
    ctx.fillText("I DECODED", size / 2, 292);
    ctx.fillText("THE SIGNAL", size / 2, 334);
    ctx.fillStyle = "#ffd2e6";
    ctx.font = "15px 'Press Start 2P', monospace";
    ctx.fillText("MINT PASS", size / 2, 378);
  } else {
    ctx.fillStyle = "#ffd2e6";
    ctx.font = "26px 'Press Start 2P', monospace";
    ctx.fillText("SIGNAL LOST", size / 2, 300);
    ctx.font = "16px 'Press Start 2P', monospace";
    ctx.fillText("TRY AGAIN TOMORROW", size / 2, 348);
  }

  ctx.fillStyle = "#f4f0f8";
  ctx.font = "20px 'Press Start 2P', monospace";
  ctx.fillText(`SCORE ${input.score}`, size / 2, 470);
  ctx.fillStyle = "#1f9d64";
  ctx.font = "16px 'Press Start 2P', monospace";
  ctx.fillText(win ? `${input.tickets} TICKETS` : `BEST ${input.best}`, size / 2, 520);

  ctx.fillStyle = "#ff148c";
  ctx.font = "14px 'Press Start 2P', monospace";
  ctx.fillText("theunknowns.space", size / 2, 640);
}
