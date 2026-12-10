import type { VoxelWorld } from '../../world';
import { FOG_END, FOG_START, type updateView } from '../view';
import { AVATAR_HEIGHT, AvatarPart, HIP_HEIGHT, NECK_HEIGHT, SHOULDER_HEIGHT, SHOULDER_X, VERTEX_FLOATS, avatarMeshes } from './mesh';
import { createSkinCache } from './skins';
import { createAvatarWalk, writeWalkRotations } from './walk';

export interface AvatarPose {
  id: number;
  nickname: string;
  x: number;
  y: number; // Feet, not eye height.
  z: number;
  yaw: number; // Radians; zero faces −Z.
  pitch: number; // Radians; positive looks up.
}

const RADIUS = 1.15; // Also encloses the animated limbs.
const DRAW_DISTANCE_SQUARED = (FOG_END + RADIUS) ** 2;
const MAX_PITCH = Math.PI / 2;
const VERTEX = `
attribute vec3 aPosition;
attribute vec2 aUV;
attribute vec3 aStyle;
uniform mat4 uViewProjection;
uniform vec3 uFeet;
uniform vec3 uEye;
uniform vec4 uRotation;
uniform vec4 uLimb[3];
uniform float uShoulderX;
varying mediump vec2 vUV;
varying mediump vec3 vOffset;
varying lowp vec2 vStyle;

vec2 rotate(vec2 point, vec2 cs) {
  return vec2(point.x * cs.x - point.y * cs.y, point.x * cs.y + point.y * cs.x);
}

void main() {
  vec3 point = aPosition;
  float part = aStyle.y;
  if (part == ${AvatarPart.Head}.0) {
    point.y -= ${NECK_HEIGHT.toFixed(6)};
    point.yz = rotate(point.yz, uRotation.zw);
    point.y += ${NECK_HEIGHT.toFixed(6)};
  } else if (part >= ${AvatarPart.PositiveLeg}.0) {
    vec2 cs = uLimb[0].xy;
    if (part == ${AvatarPart.NegativeLeg}.0) cs.y = -cs.y;
    point.y -= ${HIP_HEIGHT.toFixed(6)};
    point.yz = rotate(point.yz, cs);
    point.y += ${HIP_HEIGHT.toFixed(6)};
  } else if (part >= ${AvatarPart.PositiveArm}.0) {
    bool positive = part == ${AvatarPart.PositiveArm}.0;
    vec4 angles = positive ? uLimb[1] : uLimb[2];
    vec2 pivot = vec2(positive ? uShoulderX : -uShoulderX, ${SHOULDER_HEIGHT.toFixed(6)});
    point.xy -= pivot;
    point.yz = rotate(point.yz, angles.xy);
    point.xy = rotate(point.xy, angles.zw) + pivot;
  }
  point.xz = rotate(point.xz, uRotation.xy);
  point += uFeet;
  vUV = aUV;
  vStyle = aStyle.xz;
  vOffset = point - uEye;
  gl_Position = uViewProjection * vec4(point, 1.0);
}
`;

const FRAGMENT = `
precision mediump float;
uniform sampler2D uSkin;
varying mediump vec2 vUV;
varying mediump vec3 vOffset;
varying lowp vec2 vStyle;

// Match the world fog at the edge of its view distance.
vec3 airColor(vec3 ray) {
  vec3 mist = vec3(0.755, 0.848, 0.798);
  vec3 lowSky = vec3(0.418, 0.675, 0.841);
  vec3 zenith = vec3(0.220, 0.467, 0.730);
  vec3 sky = mix(mist, lowSky, smoothstep(-0.07, 0.38, ray.y));
  sky = mix(sky, zenith, smoothstep(0.22, 0.97, ray.y));
  float warm = pow(max(0.0, dot(ray, vec3(-0.566, 0.550, -0.614))), 11.0);
  return sky + warm * vec3(0.107, 0.070, 0.006);
}
void main() {
  vec4 texel = texture2D(uSkin, vUV);
  // Minecraft base layers are opaque. The clothing and hat use cutout alpha.
  if (vStyle.y > 0.5 && texel.a < 0.5) discard;
  vec3 color = texel.rgb * vStyle.x;
  float distanceToEye = length(vOffset);
  if (distanceToEye > ${FOG_START}.0) {
    float fog = smoothstep(${FOG_START}.0, ${FOG_END}.0, distanceToEye);
    color = mix(color, airColor(vOffset / distanceToEye), fog);
  }
  gl_FragColor = vec4(color, 1.0);
}
`;

function shader(gl: WebGLRenderingContext, kind: number, source: string): WebGLShader {
  const compiled = gl.createShader(kind);
  if (!compiled) throw new Error('Havana Craft could not allocate an avatar shader.');
  gl.shaderSource(compiled, source);
  gl.compileShader(compiled);
  if (!gl.getShaderParameter(compiled, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(compiled);
    gl.deleteShader(compiled);
    throw new Error(`Havana Craft could not compile an avatar shader: ${info || 'unknown WebGL error'}`);
  }
  return compiled;
}

function createProgram(gl: WebGLRenderingContext): WebGLProgram {
  const program = gl.createProgram();
  if (!program) throw new Error('Havana Craft could not allocate the avatar program.');
  let vertex: WebGLShader | undefined;
  let fragment: WebGLShader | undefined;
  try {
    vertex = shader(gl, gl.VERTEX_SHADER, VERTEX);
    fragment = shader(gl, gl.FRAGMENT_SHADER, FRAGMENT);
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.bindAttribLocation(program, 0, 'aPosition');
    gl.bindAttribLocation(program, 1, 'aUV');
    gl.bindAttribLocation(program, 2, 'aStyle');
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`Havana Craft could not link the avatar program: ${gl.getProgramInfoLog(program) || 'unknown WebGL error'}`);
    }
    gl.detachShader(program, vertex);
    gl.detachShader(program, fragment);
    return program;
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  } finally {
    if (vertex) gl.deleteShader(vertex);
    if (fragment) gl.deleteShader(fragment);
  }
}

export function createAvatarRenderer(gl: WebGLRenderingContext) {
  const program = createProgram(gl);
  const buffer = gl.createBuffer();
  if (!buffer) {
    gl.deleteProgram(program);
    throw new Error('Havana Craft could not allocate the avatar mesh.');
  }
  const { data, ranges } = avatarMeshes();
  let skins: ReturnType<typeof createSkinCache>;
  try {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    skins = createSkinCache(gl);
  } catch (error) {
    gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
    throw error;
  }
  const projection = gl.getUniformLocation(program, 'uViewProjection');
  const feet = gl.getUniformLocation(program, 'uFeet');
  const rotation = gl.getUniformLocation(program, 'uRotation');
  const limb = gl.getUniformLocation(program, 'uLimb[0]');
  const shoulder = gl.getUniformLocation(program, 'uShoulderX');
  const eyeLocation = gl.getUniformLocation(program, 'uEye');
  const skinLocation = gl.getUniformLocation(program, 'uSkin');
  const walk = createAvatarWalk();
  const angles = new Float32Array(12);
  const motionPreference = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  let boundShoulderX = 0;
  let neutral = false;

  function draw(world: VoxelWorld, players: readonly AvatarPose[] | undefined, matrix: Float32Array,
    view: ReturnType<typeof updateView>, now: number): void {
    skins.prune(now);
    if (!players?.length) {
      walk.clear();
      return;
    }
    walk.beginFrame(world, now);
    const reducedMotion = motionPreference?.matches ?? false;
    const { eye, forward, skyRight, skyUp } = view;
    const tanX = Math.hypot(...skyRight);
    const tanY = Math.hypot(...skyUp);
    const sphereX = RADIUS * tanX * Math.hypot(1, tanX);
    const sphereY = RADIUS * tanY * Math.hypot(1, tanY);
    let ready = false;
    let bound: WebGLTexture | null = null;

    for (const player of players) {
      const { nickname, x, y, z, yaw, pitch } = player;
      const dx = x - eye[0], dy = y + AVATAR_HEIGHT / 2 - eye[1], dz = z - eye[2];
      if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz) ||
          !Number.isFinite(yaw) || !Number.isFinite(pitch) || dx * dx + dy * dy + dz * dz > DRAW_DISTANCE_SQUARED) continue;
      const gait = walk.observe(player);
      const depth = dx * forward[0] + dy * forward[1] + dz * forward[2];
      // Conservative sphere-vs-view side planes. Skip the draw and skin request
      // entirely for off-screen avatars, without allocating per-player geometry.
      if (depth < -RADIUS ||
          Math.abs(dx * skyRight[0] + dy * skyRight[1] + dz * skyRight[2]) > depth * tanX * tanX + sphereX ||
          Math.abs(dx * skyUp[0] + dy * skyUp[1] + dz * skyUp[2]) > depth * tanY * tanY + sphereY) continue;
      if (!ready) {
        ready = true;
        gl.useProgram(program);
        gl.uniformMatrix4fv(projection, false, matrix);
        gl.uniform3f(eyeLocation, ...eye);
        gl.uniform1i(skinLocation, 0);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        const stride = VERTEX_FLOATS * Float32Array.BYTES_PER_ELEMENT;
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 3 * Float32Array.BYTES_PER_ELEMENT);
        gl.vertexAttribPointer(2, 3, gl.FLOAT, false, stride, 5 * Float32Array.BYTES_PER_ELEMENT);
      }
      const skin = skins.get(nickname, now);
      if (skin.texture !== bound) {
        gl.bindTexture(gl.TEXTURE_2D, skin.texture);
        bound = skin.texture;
      }
      const head = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, pitch));
      gl.uniform3f(feet, x, y, z);
      gl.uniform4f(rotation, Math.cos(yaw), Math.sin(yaw), Math.cos(head), Math.sin(head));
      const shoulderX = SHOULDER_X[skin.layout];
      if (shoulderX !== boundShoulderX) {
        gl.uniform1f(shoulder, shoulderX);
        boundShoulderX = shoulderX;
      }
      if (gait.strength !== 0 || !neutral) {
        writeWalkRotations(gait, reducedMotion, angles);
        gl.uniform4fv(limb, angles);
        neutral = gait.strength === 0;
      }
      const { first, count } = ranges[skin.layout];
      gl.drawArrays(gl.TRIANGLES, first, count);
    }
    walk.endFrame();
  }

  return {
    draw,
    dispose(): void {
      walk.clear();
      skins.dispose();
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    },
  };
}
