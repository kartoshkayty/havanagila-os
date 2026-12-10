import type { Player, Pose } from '../../../../protocol/craft_pb';
import type { Camera } from '../player';
import { isNickname } from '../preferences';

export interface OnlinePlayer extends Camera {
  id: number;
  nickname: string;
}

const frameInterval = 110;
const turn = 2 * Math.PI;

export function validPose(pose: Pose | undefined): pose is Pose {
  return !!pose && [pose.x, pose.y, pose.z, pose.yaw, pose.pitch].every(Number.isFinite);
}

export function readPlayers(players: readonly Player[]): OnlinePlayer[] {
  const roster = new Map<number, OnlinePlayer>();
  for (const player of players) {
    if (!player.id || !isNickname(player.nickname) || !validPose(player.pose)) continue;
    const { x, y, z, yaw, pitch } = player.pose;
    roster.set(player.id, { id: player.id, nickname: player.nickname, x, y, z, yaw, pitch });
  }
  return [...roster.values()];
}

function mix(a: number, b: number, t: number): number { return a + (b - a) * t; }

interface Track {
  from: OnlinePlayer;
  to: OnlinePlayer;
  start: number;
}

function interpolate({ from, to, start }: Track, now: number): OnlinePlayer {
  const t = Math.max(0, Math.min(1, (now - start) / frameInterval));
  if (t >= 1) return to;
  const yawDelta = Math.atan2(Math.sin(to.yaw - from.yaw), Math.cos(to.yaw - from.yaw));
  return { id: to.id, nickname: to.nickname, x: mix(from.x, to.x, t), y: mix(from.y, to.y, t), z: mix(from.z, to.z, t),
    yaw: (from.yaw + yawDelta * t) % turn, pitch: mix(from.pitch, to.pitch, t) };
}

export function createRemotePlayers() {
  const tracks = new Map<number, Track>();

  function update(players: readonly OnlinePlayer[], selfId: number, now: number): boolean {
    const present = new Set<number>();
    let changed = false;
    for (const next of players) {
      if (next.id === selfId) continue;
      present.add(next.id);
      const prev = tracks.get(next.id);
      if (prev && prev.to.x === next.x && prev.to.y === next.y && prev.to.z === next.z &&
          prev.to.yaw === next.yaw && prev.to.pitch === next.pitch && prev.to.nickname === next.nickname) continue;
      const displaced = !prev || Math.hypot(next.x - prev.to.x, next.y - prev.to.y, next.z - prev.to.z) > 4;
      tracks.set(next.id, { from: displaced ? next : interpolate(prev, now), to: next, start: now });
      changed = true;
    }
    for (const id of tracks.keys()) if (!present.has(id)) { tracks.delete(id); changed = true; }
    return changed;
  }

  return {
    update,
    sample(now: number): OnlinePlayer[] { return [...tracks.values()].map(track => interpolate(track, now)); },
    clear(): void { tracks.clear(); },
  };
}
