import { crowbarVertices, CROWBAR_STRIDE } from './crowbar';
import { atlasPixels, ATLAS_HEIGHT, ATLAS_WIDTH } from './materials';
import { quadIndices } from './mesh';
import { CROWBAR_FRAGMENT, CROWBAR_VERTEX, PANORAMA_FRAGMENT, SKY_FRAGMENT, SKY_VERTEX, TARGET_FRAGMENT, TARGET_VERTEX, TERRAIN_FRAGMENT, TERRAIN_VERTEX } from './shaders';
import { targetVertices } from './target';

function compile(gl: WebGLRenderingContext, type: number, source: string, label: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error(`Havana Craft could not allocate the ${label} shader.`);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Havana Craft could not compile the ${label} shader: ${info || 'unknown WebGL error'}`);
  }
  return shader;
}

function uniform(gl: WebGLRenderingContext, program: WebGLProgram, name: string): WebGLUniformLocation {
  const location = gl.getUniformLocation(program, name);
  if (location === null) throw new Error(`Havana Craft WebGL could not find the ${name} uniform.`);
  return location;
}

export function createGpu(gl: WebGLRenderingContext) {
  const programs: WebGLProgram[] = [];
  const buffers: WebGLBuffer[] = [];
  let atlas: WebGLTexture | null = null;

  function dispose(): void {
    gl.useProgram(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    for (const program of programs) gl.deleteProgram(program);
    for (const buffer of buffers) gl.deleteBuffer(buffer);
    if (atlas) gl.deleteTexture(atlas);
  }

  function link(label: string, vertexSource: string, fragmentSource: string, attributes: readonly string[]): WebGLProgram {
    const program = gl.createProgram();
    if (!program) throw new Error(`Havana Craft could not allocate the ${label} WebGL program.`);
    programs.push(program);
    const vertex = compile(gl, gl.VERTEX_SHADER, vertexSource, `${label} vertex`);
    let fragment: WebGLShader | undefined;
    try {
      fragment = compile(gl, gl.FRAGMENT_SHADER, fragmentSource, `${label} fragment`);
      gl.attachShader(program, vertex);
      gl.attachShader(program, fragment);
      for (const [index, name] of attributes.entries()) gl.bindAttribLocation(program, index, name);
      gl.linkProgram(program);
      gl.detachShader(program, vertex);
      gl.detachShader(program, fragment);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error(`Havana Craft could not link the ${label} WebGL program: ${gl.getProgramInfoLog(program) || 'unknown WebGL error'}`);
      }
      return program;
    } finally {
      gl.deleteShader(vertex);
      if (fragment) gl.deleteShader(fragment);
    }
  }

  function buffer(label: string): WebGLBuffer {
    const buffer = gl.createBuffer();
    if (!buffer) throw new Error(`Havana Craft could not allocate the ${label} WebGL buffer.`);
    buffers.push(buffer);
    return buffer;
  }

  function staticBuffer(target: number, data: BufferSource, label: string): WebGLBuffer {
    const handle = buffer(label);
    gl.bindBuffer(target, handle);
    gl.bufferData(target, data, gl.STATIC_DRAW);
    return handle;
  }

  try {
    const terrainProgram = link('terrain', TERRAIN_VERTEX, TERRAIN_FRAGMENT, ['aPosition', 'aUV', 'aLight']);
    const skyProgram = link('sky', SKY_VERTEX, SKY_FRAGMENT, ['aPosition']);
    const targetProgram = link('target', TARGET_VERTEX, TARGET_FRAGMENT, ['aPosition']);
    const panoramaProgram = link('panorama', SKY_VERTEX, PANORAMA_FRAGMENT, ['aPosition']);
    const crowbarProgram = link('crowbar', CROWBAR_VERTEX, CROWBAR_FRAGMENT, ['aPosition', 'aNormal', 'aColor']);
    const terrain = {
      program: terrainProgram,
      matrix: uniform(gl, terrainProgram, 'uViewProjection'),
      eye: uniform(gl, terrainProgram, 'uEye'),
      atlas: uniform(gl, terrainProgram, 'uAtlas'),
      indices: staticBuffer(gl.ELEMENT_ARRAY_BUFFER, quadIndices(), 'terrain index'),
    };
    const sky = {
      program: skyProgram,
      forward: uniform(gl, skyProgram, 'uForward'),
      right: uniform(gl, skyProgram, 'uRight'),
      up: uniform(gl, skyProgram, 'uUp'),
      buffer: staticBuffer(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), 'sky triangle'),
    };
    const target = {
      program: targetProgram,
      matrix: uniform(gl, targetProgram, 'uViewProjection'),
      block: uniform(gl, targetProgram, 'uBlock'),
      color: uniform(gl, targetProgram, 'uColor'),
      buffer: staticBuffer(gl.ARRAY_BUFFER, targetVertices(), 'target'),
    };
    const panorama = {
      program: panoramaProgram,
      scene: uniform(gl, panoramaProgram, 'uScene'),
      lens: uniform(gl, panoramaProgram, 'uLens'),
      inset: uniform(gl, panoramaProgram, 'uInset'),
    };
    const toolMesh = crowbarVertices();
    const crowbar = {
      program: crowbarProgram,
      rotation: uniform(gl, crowbarProgram, 'uToolRotation'),
      pose: uniform(gl, crowbarProgram, 'uToolPose'),
      scale: uniform(gl, crowbarProgram, 'uToolScale'),
      buffer: staticBuffer(gl.ARRAY_BUFFER, toolMesh, 'crowbar mesh'),
      count: toolMesh.length / CROWBAR_STRIDE,
    };
    atlas = gl.createTexture();
    if (!atlas) throw new Error('Havana Craft could not allocate its WebGL texture atlas.');
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, atlas);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, ATLAS_WIDTH, ATLAS_HEIGHT, 0, gl.RGBA, gl.UNSIGNED_BYTE, atlasPixels());
    const error = gl.getError();
    if (error !== gl.NO_ERROR) throw new Error(`Havana Craft could not initialize WebGL resources (error 0x${error.toString(16)}).`);
    return { terrain, sky, target, panorama, crowbar, atlas, debris: buffer('block debris'), dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
