import { DASH_PHYSICS as P, getLevel } from './levels';
import type { DashSnapshot } from './model';
import type { DashSkin } from './preferences';

export interface DashParticle {
  x: number;
  y: number;
  size: number;
}

interface DashVisualState {
  reduced: boolean;
  skin: DashSkin;
  particles: readonly DashParticle[];
}

export function crashParticles(snapshot: DashSnapshot, reduced: boolean): DashParticle[] {
  return Array.from({ length: reduced ? 0 : 9 }, (_, i) => ({
    x: snapshot.player.x + P.size / 2 + Math.cos(i * 2.4) * (18 + i * 3),
    y: snapshot.player.y + P.size / 2 + Math.sin(i * 2.4) * (18 + i * 3),
    size: 3 + i % 3,
  }));
}

function star(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, color: string, lineWidth: number): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineJoin = 'round';
  for (let turn = 0; turn < 2; turn++) {
    ctx.beginPath();
    for (let i = 0; i < 3; i++) {
      const a = -Math.PI / 2 + turn * Math.PI + i * Math.PI * 2 / 3;
      const px = x + Math.cos(a) * radius;
      const py = y + Math.sin(a) * radius;
      if (i) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
    }
    ctx.closePath();
    ctx.stroke();
  }
}

export function createDashRenderer(canvas: HTMLCanvasElement, portrait: HTMLImageElement | null) {
  const ctx = canvas.getContext('2d');
  let portraitReady = !!(portrait && portrait.complete && portrait.naturalWidth);

  function portraitLoaded(): void {
    portraitReady = !!portrait?.naturalWidth;
  }

  function skinArt(c: CanvasRenderingContext2D, x: number, y: number, size: number, angle: number, type: DashSkin): void {
    c.save();
    c.translate(x + size / 2, y + size / 2);
    c.rotate(angle || 0);
    c.fillStyle = '#fff';
    c.fillRect(-size / 2, -size / 2, size, size);
    c.save();
    c.beginPath();
    c.rect(-size / 2 + 1, -size / 2 + 1, size - 2, size - 2);
    c.clip();
    if (type === 'star') star(c, 0, 0, size * 0.34, '#145be1', Math.max(1.5, size * 0.053));
    else {
      if (portrait && portraitReady) {
        try { c.drawImage(portrait, 138, 40, 212, 275, -size / 2, -size / 2, size, size); } catch { /* The portrait is optional. */ }
      } else {
        c.fillStyle = '#ead1bb';
        c.fillRect(-size / 2, -size / 2, size, size);
        c.fillStyle = '#e5e8ef';
        c.fillRect(-size / 2, -size / 2, size, size * 0.23);
        c.fillStyle = '#314569';
        c.fillRect(-size * 0.24, -size * 0.04, size * 0.14, size * 0.05);
        c.fillRect(size * 0.1, -size * 0.04, size * 0.14, size * 0.05);
        c.fillRect(-size * 0.17, size * 0.25, size * 0.34, size * 0.035);
      }
      c.fillStyle = '#145be1';
      c.beginPath();
      c.moveTo(-size * 0.40, -size * 0.29);
      c.quadraticCurveTo(-size * 0.34, -size * 0.53, 0, -size * 0.52);
      c.quadraticCurveTo(size * 0.34, -size * 0.53, size * 0.40, -size * 0.29);
      c.quadraticCurveTo(0, -size * 0.20, -size * 0.40, -size * 0.29);
      c.fill();
      star(c, 0, -size * 0.365, size * 0.104, '#fff', Math.max(0.9, size * 0.028));
    }
    c.restore();
    c.strokeStyle = '#d5e8ff';
    c.lineWidth = 2;
    c.strokeRect(-size / 2, -size / 2, size, size);
    c.restore();
  }

  function preview(small: HTMLCanvasElement, skin: DashSkin): void {
    const c = small.getContext('2d');
    if (!c) return;
    c.clearRect(0, 0, 48, 48);
    skinArt(c, 5, 5, 38, 0, skin);
  }

  function draw(s: DashSnapshot, { skin, reduced, particles }: DashVisualState): void {
    if (!ctx) return;
    const level = getLevel(s.level);
    const amber = s.level === 'maoz';
    const accent = amber ? '#ffc66d' : '#72dfff';
    const secondary = amber ? '#bb7236' : '#3777bd';
    const backdrop = ctx.createLinearGradient(0, 0, 0, P.height);
    backdrop.addColorStop(0, amber ? '#201a30' : '#0b1d43');
    backdrop.addColorStop(1, '#080e20');
    ctx.fillStyle = backdrop;
    ctx.fillRect(0, 0, P.width, P.height);
    const shift = reduced ? 0 : s.distance * 0.16;
    ctx.strokeStyle = amber ? '#342942' : '#172f52';
    ctx.lineWidth = 1;
    for (let x = -(shift % 48); x < P.width; x += 48) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, P.ground);
      ctx.stroke();
    }
    for (let y = 34; y < P.ground; y += 48) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(P.width, y);
      ctx.stroke();
    }
    // A quiet, abstract skyline; no flashing, shake, or animated full-screen effects.
    ctx.fillStyle = amber ? '#392740' : '#142d4f';
    for (let i = -1; i < 13; i++) {
      const x = i * 76 - (shift * 0.55 % 76);
      const height = 36 + ((i + 14) * 37 % 87);
      ctx.fillRect(x, P.ground - height, 55, height);
      ctx.strokeStyle = secondary;
      ctx.globalAlpha = 0.25;
      ctx.strokeRect(x + 8, P.ground - height + 9, 39, height - 9);
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = accent;
    ctx.font = '600 12px Arial';
    ctx.textAlign = 'left';
    ctx.fillText(level.title.toUpperCase(), 25, 28);
    ctx.fillStyle = '#a2b5cd';
    ctx.font = '11px Arial';
    ctx.textAlign = 'right';
    ctx.fillText(`01 КНОПКА / ${level.beats} ДОЛЕЙ`, 695, 28);
    // Beat ticks are spatial landmarks, not strobe lights.
    const beatDistance = P.speed * 60 / level.bpm;
    ctx.strokeStyle = secondary;
    for (let n = Math.floor(s.distance / beatDistance); n < s.distance / beatDistance + 8; n++) {
      const x = P.playerX + P.size + n * beatDistance - s.distance;
      ctx.beginPath();
      ctx.moveTo(x, P.ground + 12);
      ctx.lineTo(x, P.ground + (n % 4 ? 19 : 26));
      ctx.stroke();
    }
    ctx.fillStyle = '#080f20';
    ctx.fillRect(0, P.ground, P.width, P.height - P.ground);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, P.ground);
    ctx.lineTo(P.width, P.ground);
    ctx.stroke();
    for (let n = Math.floor(s.distance / beatDistance); n < s.distance / beatDistance + 8; n++) {
      const x = P.playerX + P.size + n * beatDistance - s.distance;
      ctx.fillStyle = secondary;
      ctx.fillRect(x, P.ground + 14, 2, n % 4 ? 6 : 14);
      if (n % 4 === 0 && n >= 0) {
        ctx.font = '10px Arial';
        ctx.textAlign = 'center';
        ctx.fillText(String(n), x, P.ground + 45);
      }
    }
    for (const o of s.obstacles) {
      const x = o.x - s.distance;
      if (x + o.width < -10 || x > P.width + 10) continue;
      ctx.lineWidth = 2;
      ctx.strokeStyle = accent;
      if (o.type === 'spike') {
        ctx.fillStyle = amber ? '#804836' : '#245f85';
        ctx.beginPath();
        ctx.moveTo(x, P.ground);
        ctx.lineTo(x + o.width / 2, o.y);
        ctx.lineTo(x + o.width, P.ground);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.strokeStyle = '#f3f7ff';
        ctx.beginPath();
        ctx.moveTo(x + 10, P.ground - 8);
        ctx.lineTo(x + o.width / 2, o.y + 9);
        ctx.stroke();
      } else {
        ctx.fillStyle = amber ? '#634737' : '#23486f';
        ctx.fillRect(x, o.y, o.width, o.height);
        ctx.strokeRect(x, o.y, o.width, o.height);
        ctx.strokeStyle = secondary;
        ctx.strokeRect(x + 7, o.y + 7, o.width - 14, o.height - 14);
        ctx.fillStyle = accent;
        ctx.fillRect(x + 5, o.y + 4, o.width - 10, 3);
      }
    }
    const finishX = P.playerX + s.length - s.distance;
    if (finishX < P.width + 10) {
      ctx.strokeStyle = accent;
      ctx.beginPath();
      ctx.moveTo(finishX, 105);
      ctx.lineTo(finishX, P.ground);
      ctx.stroke();
      ctx.fillStyle = accent;
      ctx.font = 'bold 13px Arial';
      ctx.textAlign = 'center';
      ctx.fillText('ФИНИШ', finishX, 90);
      for (let i = 0; i < 6; i++) {
        ctx.fillStyle = i % 2 ? '#fff' : secondary;
        ctx.fillRect(finishX + (i % 2) * 10, 107 + i * 10, 10, 10);
      }
    }
    if (s.state !== 'dead') {
      ctx.fillStyle = '#0005';
      ctx.beginPath();
      ctx.ellipse(s.player.x + P.size / 2, P.ground + 5, 23, 4, 0, 0, Math.PI * 2);
      ctx.fill();
      skinArt(ctx, s.player.x, s.player.y, P.size, s.player.angle, skin);
    } else {
      ctx.fillStyle = accent;
      for (const particle of particles) ctx.fillRect(particle.x, particle.y, particle.size, particle.size);
    }
    if (s.state === 'ready') {
      ctx.textAlign = 'left';
      ctx.fillStyle = '#92accb';
      ctx.font = '12px Arial';
      ctx.fillText('ПЕРВЫЙ ПРЫЖОК — ПОСЛЕ ВСТУПЛЕНИЯ', 24, 382);
    }
  }

  return { portraitLoaded, preview, draw };
}
