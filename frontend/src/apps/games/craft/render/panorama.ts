import { PANORAMA_SECTORS } from './view';

export function createPanoramaTarget(gl: WebGLRenderingContext) {
  const texture = gl.createTexture();
  const depth = gl.createRenderbuffer();
  const framebuffer = gl.createFramebuffer();
  const limit = Math.min(Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)), Number(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE)));
  let width = 0;
  let height = 0;

  function dispose(): void {
    gl.deleteTexture(texture);
    gl.deleteRenderbuffer(depth);
    gl.deleteFramebuffer(framebuffer);
  }

  if (!texture || !depth || !framebuffer) {
    dispose();
    throw new Error('Havana Craft could not allocate the panoramic render target.');
  }

  function bind(screenWidth: number, screenHeight: number) {
    const sectors = PANORAMA_SECTORS.length;
    const tileWidth = Math.min(Math.ceil(screenWidth / sectors), Math.floor(limit / sectors));
    const tileHeight = Math.min(screenHeight, limit);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    if (width !== tileWidth || height !== tileHeight) {
      const atlasWidth = tileWidth * sectors;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, atlasWidth, tileHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, atlasWidth, tileHeight);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error('Havana Craft could not configure the panoramic render target.');
      }
      width = tileWidth;
      height = tileHeight;
    }
    return { texture, tileWidth, tileHeight };
  }

  return { bind, dispose };
}
