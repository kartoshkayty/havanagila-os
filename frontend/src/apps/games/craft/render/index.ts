import { Block, type PlaceableBlock } from '../blocks';
import type { Camera, Vec3 } from '../player';
import type { VoxelHit } from '../raycast';
import type { VoxelWorld } from '../world';
import { createAvatarRenderer, type AvatarPose } from './avatars';
import { crowbarPose, CROWBAR_STRIDE, CROWBAR_VIEW_TAN } from './crowbar';
import { createBlockDebris, DEBRIS_STRIDE } from './debris';
import { createGpu } from './gpu';
import { createChunkCache, FACES } from './mesh';
import { createPanoramaTarget } from './panorama';
import { crackVertexCount, TARGET_CRACK_VERTICES, TARGET_WIRE_VERTICES } from './target';
import { PANORAMA_SECTORS, turnView, updateView, viewBasis, viewLens, type ViewBasis } from './view';

export type { AvatarPose } from './avatars';

export interface VoxelRenderer {
  render(world: VoxelWorld, camera: Camera, fov: number, hit: VoxelHit | null,
    players: readonly AvatarPose[], mining: number | null, time: number, crowbarEquipped: boolean): void;
  invalidate(x: number, z: number): void;
  breakBlock(world: VoxelWorld, at: Vec3, block: PlaceableBlock, time: number): void;
  hasEffects(): boolean;
  dispose(): void;
}

const MAX_DPR = 1.5;
const MAX_WIDTH = 1280;
const MAX_HEIGHT = 800;

function contextFor(canvas: HTMLCanvasElement): WebGLRenderingContext {
  const message = 'Havana Craft needs WebGL to display its world. Check that WebGL and graphics acceleration are enabled in your browser.';
  let gl: WebGLRenderingContext | null;
  try {
    gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: true, powerPreference: 'low-power' });
  } catch (cause) {
    throw new Error(message, { cause });
  }
  if (!gl || gl.isContextLost()) throw new Error(message);
  return gl;
}

export function createVoxelRenderer(canvas: HTMLCanvasElement): VoxelRenderer {
  const gl = contextFor(canvas);
  const { terrain, sky, target, panorama, crowbar, atlas, debris: debrisBuffer, dispose: disposeGpu } = createGpu(gl);
  const meshes = createChunkCache(gl);
  const debris = createBlockDebris();
  const reducedMotion = canvas.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)');
  const matrix = new Float32Array(16);
  const toolRotation = new Float32Array(9);
  let swingStart: number | null = null;
  let worldInCache: VoxelWorld | null = null;
  let avatars: ReturnType<typeof createAvatarRenderer> | null = null;
  let panoramaTarget: ReturnType<typeof createPanoramaTarget> | null = null;
  let disposed = false;

  function switchWorld(world: VoxelWorld): void {
    if (world === worldInCache) return;
    if (worldInCache) meshes.reset();
    debris.clear();
    worldInCache = world;
  }

  function render(world: VoxelWorld, camera: Camera, fov: number, hit: VoxelHit | null,
    players: readonly AvatarPose[], mining: number | null, time: number, crowbarEquipped: boolean): void {
    if (disposed || gl.isContextLost()) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width <= 0 || height <= 0) return; // Do not shrink the drawing buffer when its window is hidden.
    const dpr = canvas.ownerDocument.defaultView?.devicePixelRatio ?? 1;
    const scale = Math.min(dpr, MAX_DPR, MAX_WIDTH / width, MAX_HEIGHT / height);
    const pixelsX = Math.max(1, Math.round(width * scale));
    const pixelsY = Math.max(1, Math.round(height * scale));
    if (canvas.width !== pixelsX) canvas.width = pixelsX;
    if (canvas.height !== pixelsY) canvas.height = pixelsY;
    const screenWidth = gl.drawingBufferWidth, screenHeight = gl.drawingBufferHeight;
    switchWorld(world);
    const basis = viewBasis(camera);
    const aspect = width / height;
    const lens = viewLens(fov, aspect);
    const debrisCount = uploadDebris(world, time);
    if (players.length) avatars ??= createAvatarRenderer(gl);

    function drawView(direction: ViewBasis): void {
      drawScene(world, updateView(matrix, direction, lens.tanX, lens.tanY), hit, players, mining, time, debrisCount);
    }

    if (lens.kind === 'perspective') {
      gl.viewport(0, 0, screenWidth, screenHeight);
      drawView(basis);
    } else {
      drawPanorama(screenWidth, screenHeight, basis, lens, drawView);
    }
    if (crowbarEquipped) drawCrowbar(aspect, mining !== null, time);
    else swingStart = null;
  }

  function drawPanorama(screenWidth: number, screenHeight: number, basis: ViewBasis,
    lens: Extract<ReturnType<typeof viewLens>, { kind: 'panorama' }>, drawView: (direction: ViewBasis) => void): void {
    panoramaTarget ??= createPanoramaTarget(gl);
    let scene: ReturnType<typeof panoramaTarget.bind>;
    try {
      scene = panoramaTarget.bind(screenWidth, screenHeight);
      gl.enable(gl.SCISSOR_TEST);
      for (const [index, sector] of PANORAMA_SECTORS.entries()) {
        const x = index * scene.tileWidth;
        gl.viewport(x, 0, scene.tileWidth, scene.tileHeight);
        gl.scissor(x, 0, scene.tileWidth, scene.tileHeight);
        drawView(turnView(basis, sector * lens.sectorAngle));
      }
    } finally {
      gl.disable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, screenWidth, screenHeight);
    }

    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(panorama.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, scene.texture);
    gl.uniform1i(panorama.scene, 0);
    gl.uniform4f(panorama.lens, lens.extraAngle, lens.sectorAngle, 1 / lens.tanX, lens.verticalSlope / lens.tanY);
    gl.uniform2f(panorama.inset, 0.5 / scene.tileWidth, 0.5 / scene.tileHeight);
    gl.bindBuffer(gl.ARRAY_BUFFER, sky.buffer);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function drawCrowbar(aspect: number, swinging: boolean, time: number): void {
    swingStart = swinging ? swingStart ?? time : null;
    const swing = swingStart === null || reducedMotion?.matches ? null : time - swingStart;
    const pose = crowbarPose(toolRotation, aspect, swing);
    const float = Float32Array.BYTES_PER_ELEMENT;
    const stride = CROWBAR_STRIDE * float;

    // A first-person model is camera-local. Clear only depth, so it occludes
    // itself without clipping into walls or being duplicated by the panorama.
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.depthMask(true);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(crowbar.program);
    gl.uniformMatrix3fv(crowbar.rotation, false, toolRotation);
    gl.uniform4f(crowbar.pose, ...pose);
    gl.uniform2f(crowbar.scale, 1 / (CROWBAR_VIEW_TAN * aspect), 1 / CROWBAR_VIEW_TAN);
    gl.bindBuffer(gl.ARRAY_BUFFER, crowbar.buffer);
    for (let i = 0; i < 3; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 3, gl.FLOAT, false, stride, i * 3 * float);
    }
    gl.drawArrays(gl.TRIANGLES, 0, crowbar.count);
  }

  function drawScene(world: VoxelWorld, view: ReturnType<typeof updateView>, hit: VoxelHit | null,
    players: readonly AvatarPose[], mining: number | null, time: number, debrisCount: number): void {
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.CULL_FACE);
    gl.useProgram(terrain.program);
    gl.uniformMatrix4fv(terrain.matrix, false, matrix);
    gl.uniform3f(terrain.eye, ...view.eye);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, atlas);
    gl.uniform1i(terrain.atlas, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, terrain.indices);
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.enableVertexAttribArray(2);
    meshes.draw(world, view.isChunkVisible);
    if (debrisCount) drawDebris(debrisCount);
    avatars?.draw(world, players, matrix, view, time);

    // At depth 1 the full-screen sky triangle fills only pixels not covered by terrain or players.
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.disableVertexAttribArray(1);
    gl.disableVertexAttribArray(2);
    gl.useProgram(sky.program);
    gl.uniform3f(sky.forward, ...view.forward);
    gl.uniform3f(sky.right, ...view.skyRight);
    gl.uniform3f(sky.up, ...view.skyUp);
    gl.bindBuffer(gl.ARRAY_BUFFER, sky.buffer);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    if (hit) drawTarget(world, hit, mining);
    gl.depthMask(true);
  }

  function uploadDebris(world: VoxelWorld, time: number): number {
    if (!debris.active()) return 0;
    const vertices = debris.vertices(world, time);
    if (!vertices.length) return 0;
    gl.bindBuffer(gl.ARRAY_BUFFER, debrisBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.DYNAMIC_DRAW);
    return vertices.length / DEBRIS_STRIDE;
  }

  function drawDebris(count: number): void {
    const stride = DEBRIS_STRIDE * Float32Array.BYTES_PER_ELEMENT;
    gl.bindBuffer(gl.ARRAY_BUFFER, debrisBuffer);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 12);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 20);
    gl.drawArrays(gl.TRIANGLES, 0, count);
  }

  function drawTarget(world: VoxelWorld, hit: VoxelHit, mining: number | null): void {
    gl.useProgram(target.program);
    gl.uniformMatrix4fv(target.matrix, false, matrix);
    gl.uniform3f(target.block, hit.x, hit.y, hit.z);
    gl.bindBuffer(gl.ARRAY_BUFFER, target.buffer);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    const count = crackVertexCount(mining ?? 0);
    if (count) {
      gl.enable(gl.CULL_FACE);
      gl.uniform4f(target.color, 0.05, 0.032, 0.023, 0.82);
      for (const [face, { normal: [x, y, z] }] of FACES.entries()) {
        if (world.get(hit.x + x, hit.y + y, hit.z + z) === Block.Air) {
          gl.drawArrays(gl.TRIANGLES, TARGET_WIRE_VERTICES + face * TARGET_CRACK_VERTICES, count);
        }
      }
      gl.disable(gl.CULL_FACE);
    }
    gl.uniform4f(target.color, 0.055, 0.083, 0.07, 0.95);
    gl.drawArrays(gl.LINES, 0, TARGET_WIRE_VERTICES);
    gl.disable(gl.BLEND);
  }

  return {
    render,
    breakBlock(world, at, block, time) {
      if (disposed) return;
      switchWorld(world);
      debris.emit(at, block, time, reducedMotion?.matches);
    },
    hasEffects: debris.active,
    invalidate(x, z) {
      if (!disposed) meshes.invalidate(x, z);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      worldInCache = null;
      debris.clear();
      avatars?.dispose();
      avatars = null;
      meshes.reset();
      panoramaTarget?.dispose();
      panoramaTarget = null;
      disposeGpu();
    },
  };
}
