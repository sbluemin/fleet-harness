import { CanvasTexture, SRGBColorSpace } from "three";

/** 선미와 노 끝에서 퍼지는 잔결. 낮은 물결 위로 밝은 마루만 끊겨 보인다. */
export function createRippleTexture(): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const g = canvas.getContext("2d");
  if (g) {
    const ring = g.createRadialGradient(64, 64, 34, 64, 64, 63);
    ring.addColorStop(0, "rgba(206,249,241,0)");
    ring.addColorStop(0.25, "rgba(206,249,241,0.28)");
    ring.addColorStop(0.56, "rgba(180,240,238,0.04)");
    ring.addColorStop(0.74, "rgba(255,255,255,0.48)");
    ring.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = ring;
    g.fillRect(0, 0, 128, 128);
    g.lineCap = "round";
    for (let i = 0; i < 24; i++) {
      const a = i * Math.PI / 12;
      g.strokeStyle = `rgba(255,255,255,${0.42 + 0.30 * Math.sin(i * 3.7)})`;
      g.lineWidth = 2 + (i % 3);
      g.beginPath();
      g.arc(64, 64, 56 + Math.sin(i * 1.3), a, a + 0.08 + (i % 4) * 0.05);
      g.stroke();
    }
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}
