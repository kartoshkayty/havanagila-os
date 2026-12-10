import { JUMP_CONSTANTS as C } from './model';
import type { JumpPlayer, JumpSnapshot } from './model';

export function createJumpRenderer(
  canvas: HTMLCanvasElement,
  portrait: HTMLImageElement | null,
): (snapshot: JumpSnapshot) => void {
  const context = canvas.getContext('2d');
  if (!context) return () => {};
  const ctx = context;

  function rounded(x: number, y: number, w: number, h: number, radius: number, fill: string, stroke?: string): void {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.stroke();
    }
  }

  function cloud(x: number, y: number, scale: number): void {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    ctx.beginPath();
    ctx.moveTo(-34, 12);
    ctx.bezierCurveTo(-55, 10, -48, -12, -29, -10);
    ctx.bezierCurveTo(-28, -37, 8, -42, 16, -14);
    ctx.bezierCurveTo(40, -26, 60, 12, 32, 14);
    ctx.closePath();
    ctx.fillStyle = '#ffffffb5';
    ctx.fill();
    ctx.strokeStyle = '#b9d3dd';
    ctx.lineWidth = 1.1;
    ctx.stroke();
    ctx.restore();
  }

  function hero(p: JumpPlayer, cameraY: number, offset = 0): void {
    ctx.save();
    ctx.translate(p.x + p.width / 2 + offset, p.y - cameraY);
    // Entire cap, face, original suit and shoes fit a 52 × 72 world-pixel body.
    ctx.lineWidth = 1.8;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#203d62';
    ctx.fillStyle = '#25486c';
    ctx.beginPath();
    ctx.moveTo(-14, 42);
    ctx.lineTo(-23, 56);
    ctx.lineTo(-18, 60);
    ctx.lineTo(-12, 53);
    ctx.lineTo(-13, 65);
    ctx.lineTo(13, 65);
    ctx.lineTo(12, 53);
    ctx.lineTo(18, 60);
    ctx.lineTo(23, 56);
    ctx.lineTo(14, 42);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fffdf4';
    ctx.beginPath();
    ctx.moveTo(-8, 44);
    ctx.lineTo(0, 62);
    ctx.lineTo(8, 44);
    ctx.fill();
    ctx.fillStyle = '#3980b5';
    ctx.beginPath();
    ctx.moveTo(0, 47);
    ctx.lineTo(-3, 51);
    ctx.lineTo(0, 60);
    ctx.lineTo(3, 51);
    ctx.closePath();
    ctx.fill();
    rounded(-12, 62, 9, 9, 2, '#244361');
    rounded(3, 62, 9, 9, 2, '#244361');
    rounded(-15, 68, 13, 4, 2, '#17324e');
    rounded(2, 68, 13, 4, 2, '#17324e');
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(0, 28, 21, 25, 0, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = '#edc7a0';
    ctx.fillRect(-22, 3, 44, 50);
    if (portrait && portrait.complete && portrait.naturalWidth) {
      ctx.drawImage(portrait, 138, 40, 212, 275, -21, 3, 42, 50);
    } else {
      ctx.fillStyle = '#d6d9d8';
      ctx.fillRect(-22, 3, 44, 12);
      ctx.fillStyle = '#254568';
      ctx.fillRect(-12, 25, 5, 2);
      ctx.fillRect(7, 25, 5, 2);
      ctx.beginPath();
      ctx.moveTo(-6, 39);
      ctx.lineTo(6, 39);
      ctx.stroke();
    }
    ctx.restore();
    ctx.beginPath();
    ctx.ellipse(0, 28, 21, 25, 0, 0, Math.PI * 2);
    ctx.strokeStyle = '#284966';
    ctx.lineWidth = 1.3;
    ctx.stroke();
    // Kippah sits ON the forehead: blue domed cap with a white six-point star.
    ctx.beginPath();
    ctx.moveTo(-21, 15);
    ctx.bezierCurveTo(-22, -5, 22, -5, 21, 15);
    ctx.quadraticCurveTo(0, 19, -21, 15);
    ctx.fillStyle = '#1769c5';
    ctx.fill();
    ctx.strokeStyle = '#174375';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.55;
    ctx.lineJoin = 'miter';
    ctx.beginPath();
    ctx.moveTo(0, 3);
    ctx.lineTo(5.2, 12);
    ctx.lineTo(-5.2, 12);
    ctx.closePath();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, 15);
    ctx.lineTo(-5.2, 6);
    ctx.lineTo(5.2, 6);
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
  }

  return function draw(snapshot: JumpSnapshot): void {
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    ctx.fillStyle = '#fbf8ed';
    ctx.fillRect(0, 0, C.width, C.height);
    const gridY = ((-snapshot.cameraY) % 28 + 28) % 28;
    ctx.lineWidth = 0.65;
    ctx.strokeStyle = '#dce7e7';
    ctx.beginPath();
    for (let x = 0; x <= C.width; x += 28) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, C.height);
    }
    for (let y = gridY; y <= C.height; y += 28) {
      ctx.moveTo(0, y);
      ctx.lineTo(C.width, y);
    }
    ctx.stroke();
    ctx.strokeStyle = '#eac8bf';
    ctx.beginPath();
    ctx.moveTo(30, 0);
    ctx.lineTo(30, C.height);
    ctx.stroke();
    cloud(73, 104 + ((-snapshot.cameraY * 0.14) % 640), 0.85);
    cloud(348, 220 + ((-snapshot.cameraY * 0.1) % 640), 1.05);
    ctx.font = '10px monospace';
    ctx.textAlign = 'right';
    ctx.fillStyle = '#8aa5ad';
    for (let worldY = Math.floor(snapshot.cameraY / 100) * 100; worldY < snapshot.cameraY + C.height; worldY += 100) {
      const metres = Math.round((C.spawnY - worldY) / 10);
      if (metres >= 0) ctx.fillText(`${metres} м`, 410, worldY - snapshot.cameraY - 6);
    }
    for (const platform of snapshot.platforms) {
      const y = platform.y - snapshot.cameraY;
      if (y < -16 || y > C.height + 16) continue;
      ctx.lineWidth = 2;
      const blue = platform.kind === 'blue';
      rounded(platform.x + 2, y + 4, platform.width, platform.height, 5, '#284b5d12');
      rounded(platform.x, y, platform.width, platform.height, 5, blue ? '#a6d9ea' : '#c2dda5', blue ? '#3688a6' : '#6c9a5b');
      ctx.strokeStyle = '#ffffffbd';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(platform.x + 7, y + 4);
      ctx.lineTo(platform.x + platform.width - 7, y + 4);
      ctx.stroke();
    }
    if (snapshot.state === 'ready') {
      ctx.save();
      ctx.fillStyle = '#719589';
      ctx.textAlign = 'center';
      ctx.font = '12px sans-serif';
      ctx.fillText('↑ первая платформа', 210, 402);
      ctx.restore();
    }
    hero(snapshot.player, snapshot.cameraY);
    if (snapshot.player.x < 0) hero(snapshot.player, snapshot.cameraY, C.width);
    if (snapshot.player.x + snapshot.player.width > C.width) hero(snapshot.player, snapshot.cameraY, -C.width);
  };
}
