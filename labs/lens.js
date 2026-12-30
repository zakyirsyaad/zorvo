// Draws the bitmap from world.js as a display. Near by, every cell is a lit square with its own edge;
// from further away the squares close up into a picture.

const VERTEX = `
attribute vec2 corner;
void main() { gl_Position = vec4(corner, 0.0, 1.0); }
`;

const FRAGMENT = `
precision highp float;
uniform sampler2D uWorld;
uniform sampler2D uHaze;
uniform vec2 uResolution;
uniform vec2 uSize;
uniform vec2 uCenter;
uniform vec2 uAnchor;
uniform float uCell;
uniform vec4 uWindow;
uniform float uFrame;

float litAt(vec2 cell) {
  if (cell.x < 0.0 || cell.y < 0.0 || cell.x >= uSize.x || cell.y >= uSize.y) return 0.0;
  return texture2D(uWorld, (cell + 0.5) / uSize).r;
}

void main() {
  vec2 point = vec2(gl_FragCoord.x, uResolution.y - gl_FragCoord.y);
  vec2 place = uCenter + (point - uAnchor * uResolution) / uCell;
  vec2 cell = floor(place);
  vec2 inside = place - cell;

  float near = smoothstep(5.0, 15.0, uCell);
  vec3 light = vec3(0.0);

  if (near > 0.0) {
    float edge = 1.0 / uCell;
    for (int row = -1; row <= 1; row++) {
      for (int column = -1; column <= 1; column++) {
        vec2 offset = vec2(float(column), float(row));
        float lit = litAt(cell + offset);
        vec2 away = abs(inside - offset - 0.5) - vec2(0.43) + 0.1;
        float distance = length(max(away, 0.0)) + min(max(away.x, away.y), 0.0) - 0.1;
        float core = 1.0 - smoothstep(-edge, edge, distance);
        light += vec3(0.96, 0.97, 1.0) * (core * (0.9 + 0.1 * smoothstep(0.0, -0.3, distance)) + exp(-max(distance, 0.0) * 11.0) * 0.1) * lit;
        light += vec3(core) * 0.014;
      }
    }
    light *= near;
  }

  if (near < 1.0) {
    vec2 gap = smoothstep(vec2(0.0), vec2(0.09), inside) * smoothstep(vec2(0.0), vec2(0.09), 1.0 - inside);
    light += vec3(0.98) * litAt(cell) * mix(1.0, gap.x * gap.y, smoothstep(2.5, 6.0, uCell)) * (1.0 - near);
  }

  vec2 onScreen = place / uSize;
  if (onScreen.x > 0.0 && onScreen.y > 0.0 && onScreen.x < 1.0 && onScreen.y < 1.0) {
    light += vec3(0.62, 0.70, 0.90) * texture2D(uHaze, onScreen).r * 0.08;
  }

  // From across the room the display has an edge: the panel is a little lighter than the wall.
  vec2 past = abs(place - uSize * 0.5) - uSize * 0.5 - 1.0;
  float outside = (length(max(past, 0.0)) + min(max(past.x, past.y), 0.0)) * uCell;
  light += (0.022 * (1.0 - smoothstep(-1.0, 1.0, outside)) + 0.2 * (1.0 - smoothstep(0.5, 1.8, abs(outside)))) * uFrame;

  vec2 at = point / uResolution;
  light *= smoothstep(uWindow.x - 0.05, uWindow.x + 0.05, at.x) * (1.0 - smoothstep(uWindow.z - 0.05, uWindow.z + 0.05, at.x));
  light *= smoothstep(uWindow.y - 0.07, uWindow.y + 0.07, at.y) * (1.0 - smoothstep(uWindow.w - 0.07, uWindow.w + 0.07, at.y));

  float grain = fract(sin(dot(point, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  gl_FragColor = vec4(vec3(0.039) + min(light, 1.0) + grain / 255.0, 1.0);
}
`;

const UNIFORMS = ["uWorld", "uHaze", "uResolution", "uSize", "uCenter", "uAnchor", "uCell", "uWindow", "uFrame"];

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "shader");
  return shader;
}

function createTexture(gl, unit, filter) {
  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
}

/**
 * @param {HTMLCanvasElement} canvas
 * @returns {{ render: Function } | undefined} undefined when the browser has no WebGL; the page reads on without the picture
 */
export function createLens(canvas) {
  const gl = canvas.getContext("webgl", { alpha: false, antialias: false, powerPreference: "low-power" });
  if (!gl) return undefined;

  let at = {};
  const setUp = () => {
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    gl.useProgram(program);

    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const corner = gl.getAttribLocation(program, "corner");
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);

    at = Object.fromEntries(UNIFORMS.map((name) => [name, gl.getUniformLocation(program, name)]));
    createTexture(gl, 0, gl.NEAREST);
    createTexture(gl, 1, gl.LINEAR);
    gl.uniform1i(at.uWorld, 0);
    gl.uniform1i(at.uHaze, 1);
  };
  setUp();

  // A phone can take the graphics memory back while the page is in the background.
  canvas.addEventListener("webglcontextlost", (event) => event.preventDefault());
  canvas.addEventListener("webglcontextrestored", setUp);

  // The light a bright part throws around itself: the same picture, shrunk until it is a blur.
  const haze = document.createElement("canvas");
  const hazeContext = haze.getContext("2d");

  const upload = (unit, source) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source);
  };

  /**
   * @param {{ canvas: HTMLCanvasElement, width: number, height: number }} world
   * @param {{ x: number, y: number, cell: number, anchorX: number, anchorY: number, window: number[], frame: number }} camera
   *   `cell` is one cell's size in device pixels; `window` is the lit part of the page (left, top, right, bottom, 0 to 1); `frame` is how visible the edge of the display is
   */
  const render = (world, camera) => {
    if (gl.isContextLost()) return;
    haze.width = Math.ceil(world.width / 9);
    haze.height = Math.ceil(world.height / 9);
    hazeContext.imageSmoothingQuality = "high";
    hazeContext.drawImage(world.canvas, 0, 0, haze.width, haze.height);
    upload(0, world.canvas);
    upload(1, haze);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(at.uResolution, canvas.width, canvas.height);
    gl.uniform2f(at.uSize, world.width, world.height);
    gl.uniform2f(at.uCenter, camera.x, camera.y);
    gl.uniform2f(at.uAnchor, camera.anchorX, camera.anchorY);
    gl.uniform1f(at.uCell, camera.cell);
    gl.uniform4f(at.uWindow, ...camera.window);
    gl.uniform1f(at.uFrame, camera.frame);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  return { render };
}
