// The drawing's whole-screen passes and its programs (lib/graph-gl.ts): the
// veil and the groups' coverage, the kept picture, the layout's places copied
// from cosmos.gl's texture, a target cleared for the edges, whether two cameras
// are one, and a program's compile and its uniforms, each looked up once.

import type { GraphCamera } from './graph-scene.js'

// A whole-screen triangle: a veil, or a group's coverage laid down in its colour.
export const SCREEN_VS = `#version 300 es
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}`

export const SCREEN_FS = `#version 300 es
precision highp float;
precision highp int;
uniform vec4 uColor;
uniform int uLayers;
uniform vec4 uLayerColor[4];
uniform highp sampler2D uCover;
out vec4 o;
void main() {
  if (uLayers == 0) {
    o = vec4(uColor.rgb * uColor.a, uColor.a);
    return;
  }
  // Each group in its colour over the ones before it, as laying them down
  // one after another would.
  vec4 cover = texelFetch(uCover, ivec2(gl_FragCoord.xy), 0);
  vec4 s = vec4(0.0);
  for (int i = 0; i < 4; i++) {
    if (i >= uLayers) break;
    float a = uLayerColor[i].a * cover[i];
    s = vec4(uLayerColor[i].rgb * a, a) + s * (1.0 - a);
  }
  o = s;
}`

// The kept picture laid on the screen: drawn at camera uFrom, shown at uTo,
// so while the camera moves it follows as an image.
export const PICTURE_FS = `#version 300 es
precision highp float;
uniform highp sampler2D uPicture;
uniform vec3 uFrom;
uniform vec3 uTo;
uniform vec2 uSize;
uniform float uDpr;
uniform float uAlpha;
out vec4 o;
void main() {
  vec2 css = vec2(gl_FragCoord.x, uSize.y - gl_FragCoord.y) / uDpr;
  vec2 then = ((css - uTo.yz) / uTo.x * uFrom.x + uFrom.yz) * uDpr;
  vec2 uv = vec2(then.x, uSize.y - then.y) / uSize;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) discard;
  o = texture(uPicture, uv) * uAlpha;
}`

// The places from the layout on the GPU (EA14d, lib/graph-layout.ts): each
// texel of the places, a node by its index, read from cosmos.gl's square
// texture at the node's index in the run, mapped from the run's space to the
// world. A node outside the run keeps its place.
export const LAYOUT_COPY_FS = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D uFrom;
uniform highp sampler2D uKeep;
uniform highp isampler2D uRunIndex;
uniform int uSide;
uniform int uCount;
uniform vec3 uMap;
out vec4 o;
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  // 2048: TEX_WIDTH, the places' width.
  if (at.y * 2048 + at.x >= uCount) discard;
  int j = texelFetch(uRunIndex, at, 0).r;
  // A node the run holds out keeps the place the drawing shows.
  if (j < 0) {
    o = texelFetch(uKeep, at, 0);
    return;
  }
  vec4 p = texelFetch(uFrom, ivec2(j % uSide, j / uSide), 0);
  o = vec4(p.x * uMap.x + uMap.y, p.y * uMap.x + uMap.z, 0.0, 1.0);
}`

/** The bound target cleared to transparent, blending set to premultiplied alpha, `places` bound to unit 0. */
export function clearForEdges(gl: WebGL2RenderingContext, places: WebGLTexture): void {
  gl.clearColor(0, 0, 0, 0)
  gl.clear(gl.COLOR_BUFFER_BIT)
  gl.enable(gl.BLEND)
  gl.blendEquation(gl.FUNC_ADD)
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, places)
}

export const sameCamera = (a: GraphCamera, b: GraphCamera): boolean => a.k === b.k && a.x === b.x && a.y === b.y

export interface Program {
  program: WebGLProgram
  uniforms: Map<string, WebGLUniformLocation | null>
}

export function compile(gl: WebGL2RenderingContext, vs: string, fs: string): Program {
  const program = gl.createProgram()
  for (const [type, src] of [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, fs],
  ] as const) {
    const shader = gl.createShader(type)
    // A lost context makes none; every call after it would do nothing.
    if (shader === null) continue
    gl.shaderSource(shader, src)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
      throw new Error(`graph shader: ${gl.getShaderInfoLog(shader) ?? ''}`)
    }
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(`graph program: ${gl.getProgramInfoLog(program) ?? ''}`)
  }
  return { program, uniforms: new Map() }
}

export function uniform(gl: WebGL2RenderingContext, p: Program, name: string): WebGLUniformLocation | null {
  let at = p.uniforms.get(name)
  if (at === undefined) {
    at = gl.getUniformLocation(p.program, name)
    p.uniforms.set(name, at)
  }
  return at
}
