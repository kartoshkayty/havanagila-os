import { ATLAS_HEIGHT, ATLAS_WIDTH } from './materials';
import { FOG_END, FOG_START, PANORAMA_REFERENCE_TAN, PANORAMA_SECTORS } from './view';

const FRAGMENT_PRECISION = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
`;

// The same air color underlies the sky and distant blocks, hiding the edge of the world.
const ATMOSPHERE = `
const vec3 SUNWARD = vec3(-0.566, 0.550, -0.614);
vec3 airColor(vec3 ray) {
  vec3 mist = vec3(0.755, 0.848, 0.798);
  vec3 lowSky = vec3(0.418, 0.675, 0.841);
  vec3 zenith = vec3(0.220, 0.467, 0.730);
  vec3 sky = mix(mist, lowSky, smoothstep(-0.07, 0.38, ray.y));
  sky = mix(sky, zenith, smoothstep(0.22, 0.97, ray.y));
  float warm = pow(max(0.0, dot(ray, SUNWARD)), 11.0);
  return sky + warm * vec3(0.107, 0.070, 0.006);
}
`;

export const SKY_VERTEX = `
attribute vec2 aPosition;
varying mediump vec2 vCoord;
void main() {
  vCoord = aPosition;
  gl_Position = vec4(aPosition, 1.0, 1.0);
}
`;

export const SKY_FRAGMENT = `${FRAGMENT_PRECISION}
${ATMOSPHERE}
uniform vec3 uForward;
uniform vec3 uRight;
uniform vec3 uUp;
varying mediump vec2 vCoord;
float hash(vec2 cell) {
  vec3 p = fract(vec3(cell.xyx) * 0.1031);
  p += dot(p, p.yzx + 17.71);
  return fract((p.x + p.y) * p.z);
}
float box(vec2 p, vec2 center, vec2 halfSize) {
  vec2 inside = step(abs(p - center), halfSize);
  return inside.x * inside.y;
}
void main() {
  vec3 ray = normalize(uForward + vCoord.x * uRight + vCoord.y * uUp);
  vec3 sky = airColor(ray);
  float sun = smoothstep(0.9986, 0.99915, dot(ray, SUNWARD));
  sky = mix(sky, vec3(1.0, 0.95, 0.75), sun * 0.9);
  if (ray.y > 0.105) {
    // An unmoving distant layer of stepped, pixel-shaped cloud banks.
    vec2 p = floor(ray.xz * (14.0 / ray.y)) * 0.25;
    vec2 cell = floor(p / vec2(8.0, 5.0));
    vec2 q = p - cell * vec2(8.0, 5.0);
    float seed = hash(cell);
    float center = 2.0 + floor(seed * 5.0) * 0.25;
    float base = box(q, vec2(3.75, center), vec2(1.75 + seed * 0.85, 0.36));
    float ledge = box(q, vec2(4.95, center + 0.45), vec2(1.35, 0.33));
    float crown = box(q, vec2(3.15, center - 0.52), vec2(1.04 + seed * 0.55, 0.42));
    float cloud = max(base, max(ledge, crown)) * step(0.27, seed);
    vec3 cloudColor = mix(vec3(0.90, 0.95, 0.96), vec3(0.96, 0.97, 0.92), crown + (1.0 - crown) * ledge * 0.35);
    sky = mix(sky, cloudColor, cloud * smoothstep(0.105, 0.28, ray.y) * 0.80);
  }
  gl_FragColor = vec4(sky, 1.0);
}
`;

export const PANORAMA_FRAGMENT = `${FRAGMENT_PRECISION}
uniform sampler2D uScene;
uniform vec4 uLens; // Extra angle, sector width, inverse tanX, vertical slope / tanY.
uniform vec2 uInset;
varying mediump vec2 vCoord;
void main() {
  float base = atan(vCoord.x * ${PANORAMA_REFERENCE_TAN.toFixed(10)});
  float azimuth = base + vCoord.x * uLens.x;
  float sector = clamp(floor(azimuth / uLens.y + 1.5), 0.0, 2.0);
  float localAngle = azimuth - (sector - 1.0) * uLens.y;
  vec2 uv = 0.5 + 0.5 * vec2(tan(localAngle) * uLens.z,
    vCoord.y * uLens.w / cos(localAngle));
  uv = clamp(uv, uInset, 1.0 - uInset);
  gl_FragColor = texture2D(uScene, vec2((sector + uv.x) / ${PANORAMA_SECTORS.length}.0, uv.y));
}
`;

export const TERRAIN_VERTEX = `
attribute vec3 aPosition;
attribute vec2 aUV;
attribute float aLight;
uniform mat4 uViewProjection;
uniform vec3 uEye;
varying mediump vec2 vUV;
varying lowp float vLight;
varying mediump vec3 vOffset;
void main() {
  vUV = aUV * vec2(${(1 / ATLAS_WIDTH).toFixed(10)}, ${(1 / ATLAS_HEIGHT).toFixed(10)});
  vLight = aLight;
  vOffset = aPosition - uEye;
  gl_Position = uViewProjection * vec4(aPosition, 1.0);
}
`;

export const TERRAIN_FRAGMENT = `${FRAGMENT_PRECISION}
${ATMOSPHERE}
uniform sampler2D uAtlas;
varying mediump vec2 vUV;
varying lowp float vLight;
varying mediump vec3 vOffset;
void main() {
  vec3 color = texture2D(uAtlas, vUV).rgb * vLight;
  float distanceToEye = length(vOffset);
  if (distanceToEye > ${FOG_START}.0) {
    float fog = smoothstep(${FOG_START}.0, ${FOG_END}.0, distanceToEye);
    color = mix(color, airColor(vOffset / distanceToEye), fog);
  }
  gl_FragColor = vec4(color, 1.0);
}
`;

export const TARGET_VERTEX = `
attribute vec3 aPosition;
uniform vec3 uBlock;
uniform mat4 uViewProjection;
void main() {
  gl_Position = uViewProjection * vec4(aPosition + uBlock, 1.0);
}
`;

export const TARGET_FRAGMENT = `
precision mediump float;
uniform vec4 uColor;
void main() {
  gl_FragColor = uColor;
}
`;

export const CROWBAR_VERTEX = `
attribute vec3 aPosition;
attribute vec3 aNormal;
attribute vec3 aColor;
uniform mat3 uToolRotation;
uniform vec4 uToolPose; // Camera-space translation and scale.
uniform vec2 uToolScale; // Inverse tangents of the viewmodel lens.
varying mediump vec3 vToolPosition;
varying mediump vec3 vNormal;
varying mediump vec3 vColor;
void main() {
  vec3 p = uToolRotation * (aPosition * uToolPose.w) + uToolPose.xyz;
  vToolPosition = p;
  vNormal = uToolRotation * aNormal;
  vColor = aColor;
  const float near = 0.05;
  const float far = 6.0;
  gl_Position = vec4(p.xy * uToolScale,
    ((far + near) * -p.z - 2.0 * far * near) / (far - near), -p.z);
}
`;

export const CROWBAR_FRAGMENT = `
precision mediump float;
varying mediump vec3 vToolPosition;
varying mediump vec3 vNormal;
varying mediump vec3 vColor;
void main() {
  vec3 n = normalize(vNormal);
  vec3 light = normalize(vec3(-0.48, 0.74, 0.67));
  float diffuse = max(0.0, dot(n, light));
  vec3 halfLight = normalize(light + normalize(-vToolPosition));
  float specular = 0.34 * pow(max(0.0, dot(n, halfLight)), 24.0);
  gl_FragColor = vec4(vColor * (0.36 + 0.71 * diffuse) + vec3(specular), 1.0);
}
`;
