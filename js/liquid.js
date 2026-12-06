/* Liquid background: a small hand-written WebGL2 fluid simulation (stable fluids:
   advection, vorticity, pressure projection) that swirls around the cursor or finger,
   drifts slowly on its own, and takes its colours from the active theme.
   Falls back to a soft static gradient without WebGL2, under reduced motion, or when turned off. */
(() => {
  const root = document.documentElement;
  const KEY = "ak-liquid2", OLD = "ak-liquid";
  // three levels: off, subtle (default) and lively; the old on/off setting maps to off or subtle
  const LEVELS = { subtle: { gain: .38, splat: .55, rad: .7, force: .6, fade: 1.6, drift: .5 }, lively: { gain: .85, splat: .85, rad: .9, force: .85, fade: .95, drift: .8 } };
  try { if (localStorage.getItem(KEY) === null && localStorage.getItem(OLD) !== null) localStorage.setItem(KEY, JSON.stringify(JSON.parse(localStorage.getItem(OLD)) === false ? "off" : "subtle")); } catch {}
  const level = () => { try { const v = JSON.parse(localStorage.getItem(KEY) ?? '"subtle"'); return v in LEVELS || v === "off" ? v : "subtle"; } catch { return "subtle"; } };
  let L = LEVELS[level()] || LEVELS.subtle;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const coarse = matchMedia("(pointer: coarse)").matches;
  const lowPower = (navigator.hardwareConcurrency || 8) <= 4 && (navigator.deviceMemory || 8) <= 4;

  const enabled = () => level() !== "off";

  // static fallback: a soft two-hue gradient behind the main column
  const still = document.createElement("div");
  still.className = "lq-still";
  still.setAttribute("aria-hidden", "true");
  const canvas = document.createElement("canvas");
  canvas.className = "lq";
  canvas.setAttribute("aria-hidden", "true");
  document.body.prepend(still, canvas);

  /* ---------- theme colours ---------- */
  const probe = document.createElement("canvas").getContext("2d");
  const rgbOf = (css) => { probe.fillStyle = "#000"; probe.fillStyle = css; const h = probe.fillStyle;
    if (h.startsWith("#")) return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
    const m = h.match(/[\d.]+/g) || [0, 0, 0]; return m.slice(0, 3).map((v) => +v / 255); };
  const toHsl = ([r, g, b]) => { const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2; let h = 0, s = 0;
    if (mx !== mn) { const d = mx - mn; s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn);
      h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h /= 6; }
    return [h, s, l]; };
  const fromHsl = ([h, s, l]) => { const f = (n) => { const k = (n + h * 12) % 12, a = s * Math.min(l, 1 - l); return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); }; return [f(0), f(8), f(4)]; };
  let palette = [[.3, .4, 1], [.6, .3, 1]], dark = false, strength = 1;
  // resolve the accent through an element: the variable may hold light-dark() or color-mix()
  const swatch = document.createElement("span");
  swatch.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;color:var(--acc)";
  document.body.appendChild(swatch);
  function readTheme() {
    const acc = rgbOf(getComputedStyle(swatch).color || "#2f5bff");
    const bg = rgbOf(getComputedStyle(document.body).backgroundColor);
    dark = (bg[0] * .299 + bg[1] * .587 + bg[2] * .114) < .5;
    const [h, s, l] = toHsl(acc);
    const second = fromHsl([(h + .11) % 1, Math.min(1, s * .95 + .05), Math.min(.7, Math.max(.45, l))]);
    const third = fromHsl([(h + .92) % 1, Math.min(1, s), Math.min(.72, Math.max(.5, l + .05))]);
    palette = [acc, second, third];
    strength = dark ? 0.42 : 0.34;
    const css = (c, a) => `rgba(${c.map((v) => Math.round(v * 255)).join(",")},${a})`;
    still.style.background = `radial-gradient(60% 50% at 18% 12%,${css(acc, dark ? .22 : .14)},transparent 70%),radial-gradient(55% 45% at 85% 80%,${css(second, dark ? .2 : .12)},transparent 70%),radial-gradient(40% 35% at 70% 20%,${css(third, dark ? .12 : .08)},transparent 70%)`;
  }

  /* ---------- WebGL2 fluid ---------- */
  const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power" });
  const canFloat = gl && gl.getExtension("EXT_color_buffer_float");
  if (gl) gl.getExtension("OES_texture_float_linear");
  const usable = !!(gl && canFloat);

  const VS = `#version 300 es
  in vec2 p; out vec2 uv; out vec2 L; out vec2 R; out vec2 T; out vec2 B; uniform vec2 tx;
  void main(){ uv=p*.5+.5; L=uv-vec2(tx.x,0.); R=uv+vec2(tx.x,0.); T=uv+vec2(0.,tx.y); B=uv-vec2(0.,tx.y); gl_Position=vec4(p,0.,1.); }`;
  const FS = {
    splat: `uniform sampler2D tgt; uniform float ar; uniform vec3 col; uniform vec2 pt; uniform float rad;
      void main(){ vec2 d=uv-pt; d.x*=ar; vec3 s=exp(-dot(d,d)/rad)*col; o=vec4(texture(tgt,uv).xyz+s,1.); }`,
    advect: `uniform sampler2D vel; uniform sampler2D src; uniform vec2 stx; uniform float dt; uniform float diss;
      void main(){ vec2 c=uv-dt*texture(vel,uv).xy*stx; o=texture(src,c)/(1.+diss*dt); o.a=1.; }`,
    div: `uniform sampler2D vel;
      void main(){ float l=texture(vel,L).x, r=texture(vel,R).x, t=texture(vel,T).y, b=texture(vel,B).y; vec2 c=texture(vel,uv).xy;
        if(L.x<0.) l=-c.x; if(R.x>1.) r=-c.x; if(T.y>1.) t=-c.y; if(B.y<0.) b=-c.y; o=vec4(.5*(r-l+t-b),0.,0.,1.); }`,
    curl: `uniform sampler2D vel;
      void main(){ float l=texture(vel,L).y, r=texture(vel,R).y, t=texture(vel,T).x, b=texture(vel,B).x; o=vec4(.5*(r-l-t+b),0.,0.,1.); }`,
    vort: `uniform sampler2D vel; uniform sampler2D crl; uniform float amt; uniform float dt;
      void main(){ float l=texture(crl,L).x, r=texture(crl,R).x, t=texture(crl,T).x, b=texture(crl,B).x, c=texture(crl,uv).x;
        vec2 f=.5*vec2(abs(t)-abs(b),abs(r)-abs(l)); f/=length(f)+1e-4; f*=amt*c; f.y*=-1.;
        vec2 v=texture(vel,uv).xy+f*dt; o=vec4(clamp(v,-1000.,1000.),0.,1.); }`,
    pres: `uniform sampler2D prs; uniform sampler2D dv;
      void main(){ float l=texture(prs,L).x, r=texture(prs,R).x, t=texture(prs,T).x, b=texture(prs,B).x; o=vec4((l+r+b+t-texture(dv,uv).x)*.25,0.,0.,1.); }`,
    grad: `uniform sampler2D prs; uniform sampler2D vel;
      void main(){ float l=texture(prs,L).x, r=texture(prs,R).x, t=texture(prs,T).x, b=texture(prs,B).x; vec2 v=texture(vel,uv).xy-vec2(r-l,t-b); o=vec4(v,0.,1.); }`,
    clear: `uniform sampler2D src; uniform float k; void main(){ o=k*texture(src,uv); }`,
    show: `uniform sampler2D dye; uniform float str;
      void main(){ vec3 c=texture(dye,uv).rgb; float a=clamp(max(c.r,max(c.g,c.b)),0.,1.);
        a=smoothstep(0.,1.2,a)*str; vec3 n=c/max(max(c.r,max(c.g,c.b)),1e-3); float g=dot(n,vec3(.299,.587,.114)); n=clamp(mix(vec3(g),n,1.35),0.,1.); o=vec4(n*a,a); }`,
  };

  let prog = {}, quad, sim = { w: 0, h: 0 }, dyeRes = { w: 0, h: 0 }, vel, dye, prs, dvg, crl;

  function compile(type, src) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
  function program(fs) { const p = gl.createProgram(); gl.attachShader(p, compile(gl.VERTEX_SHADER, VS));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, `#version 300 es
    precision highp float; precision highp sampler2D; in vec2 uv; in vec2 L; in vec2 R; in vec2 T; in vec2 B; out vec4 o;
    ${fs}`)); gl.bindAttribLocation(p, 0, "p"); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i).name; u[a] = gl.getUniformLocation(p, a); }
    return { p, u }; }
  function fbo(w, h, ifmt, fmt) { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, gl.HALF_FLOAT, null);
    const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    return { t, f, w, h, tx: [1 / w, 1 / h], bind(i) { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); return i; } }; }
  function pair(w, h, ifmt, fmt) { let a = fbo(w, h, ifmt, fmt), b = fbo(w, h, ifmt, fmt);
    return { get r() { return a; }, get w() { return b; }, swap() { [a, b] = [b, a]; }, tx: a.tx, width: w, height: h }; }
  function blit(target) { if (target) { gl.viewport(0, 0, target.w, target.h); gl.bindFramebuffer(gl.FRAMEBUFFER, target.f); }
    else { gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight); gl.bindFramebuffer(gl.FRAMEBUFFER, null); }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); }
  function use(name, tx) { const g = prog[name]; gl.useProgram(g.p); if (g.u.tx) gl.uniform2f(g.u.tx, tx[0], tx[1]); return g.u; }

  function sizeFor(base) { const ar = innerWidth / innerHeight; return ar > 1 ? { w: Math.round(base * ar), h: base } : { w: base, h: Math.round(base / ar) }; }
  function resize() {
    const scale = coarse || lowPower ? .5 : .66;
    const dpr = Math.min(devicePixelRatio || 1, 2) * scale;
    const W = Math.max(2, Math.round(innerWidth * dpr)), H = Math.max(2, Math.round(innerHeight * dpr));
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    const s = sizeFor(coarse || lowPower ? 64 : 112), d = sizeFor(coarse || lowPower ? 256 : 448);
    if (s.w !== sim.w || s.h !== sim.h) { sim = s; vel = pair(s.w, s.h, gl.RG16F, gl.RG); prs = pair(s.w, s.h, gl.R16F, gl.RED); dvg = fbo(s.w, s.h, gl.R16F, gl.RED); crl = fbo(s.w, s.h, gl.R16F, gl.RED); }
    if (d.w !== dyeRes.w || d.h !== dyeRes.h) { dyeRes = d; dye = pair(d.w, d.h, gl.RGBA16F, gl.RGBA); }
  }

  function splat(x, y, dx, dy, color, rad) {
    const ar = canvas.width / canvas.height;
    let u = use("splat", vel.tx); gl.uniform1i(u.tgt, vel.r.bind(0)); gl.uniform1f(u.ar, ar); gl.uniform2f(u.pt, x, y);
    gl.uniform3f(u.col, dx, dy, 0); gl.uniform1f(u.rad, rad / 100); blit(vel.w); vel.swap();
    u = use("splat", dye.tx); gl.uniform1i(u.tgt, dye.r.bind(0)); gl.uniform1f(u.ar, ar); gl.uniform2f(u.pt, x, y);
    gl.uniform3f(u.col, color[0], color[1], color[2]); gl.uniform1f(u.rad, rad / 100); blit(dye.w); dye.swap();
  }

  function step(dt) {
    let u = use("curl", vel.tx); gl.uniform1i(u.vel, vel.r.bind(0)); blit(crl);
    u = use("vort", vel.tx); gl.uniform1i(u.vel, vel.r.bind(0)); gl.uniform1i(u.crl, crl.bind(1)); gl.uniform1f(u.amt, 22); gl.uniform1f(u.dt, dt); blit(vel.w); vel.swap();
    u = use("div", vel.tx); gl.uniform1i(u.vel, vel.r.bind(0)); blit(dvg);
    u = use("clear", prs.tx); gl.uniform1i(u.src, prs.r.bind(0)); gl.uniform1f(u.k, .8); blit(prs.w); prs.swap();
    u = use("pres", prs.tx); gl.uniform1i(u.dv, dvg.bind(1));
    for (let i = 0; i < 18; i++) { gl.uniform1i(u.prs, prs.r.bind(0)); blit(prs.w); prs.swap(); }
    u = use("grad", vel.tx); gl.uniform1i(u.prs, prs.r.bind(0)); gl.uniform1i(u.vel, vel.r.bind(1)); blit(vel.w); vel.swap();
    u = use("advect", vel.tx); gl.uniform2f(u.stx, vel.tx[0], vel.tx[1]); gl.uniform1i(u.vel, vel.r.bind(0)); gl.uniform1i(u.src, vel.r.bind(0)); gl.uniform1f(u.dt, dt); gl.uniform1f(u.diss, .25); blit(vel.w); vel.swap();
    u = use("advect", dye.tx); gl.uniform2f(u.stx, vel.tx[0], vel.tx[1]); gl.uniform1i(u.vel, vel.r.bind(0)); gl.uniform1i(u.src, dye.r.bind(1)); gl.uniform1f(u.dt, dt); gl.uniform1f(u.diss, L.fade); blit(dye.w); dye.swap();
  }

  function draw() {
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    const u = use("show", dye.tx); gl.uniform1i(u.dye, dye.r.bind(0)); gl.uniform1f(u.str, strength * L.gain * calm); blit(null);
    gl.disable(gl.BLEND);
  }

  /* ---------- input and ambient drift ---------- */
  const pts = new Map();
  let lastMove = 0, raf = 0, running = false, last = 0, ci = 0, idleT = 0;
  // auto-calm: ease down while reading, scrolling or typing, back up after 1.5s of quiet
  let calm = 1, busyUntil = 0;
  const hush = () => { busyUntil = performance.now() + 1500; };
  addEventListener("scroll", hush, { passive: true, capture: true });
  addEventListener("wheel", hush, { passive: true });
  addEventListener("keydown", hush, { passive: true });
  addEventListener("input", hush, { passive: true });
  const pick = (k) => { const c = palette[(ci++ + (k || 0)) % palette.length]; const m = (.32 + Math.random() * .16) * L.splat; return c.map((v) => v * m); };
  function onMove(e) {
    if (!running) return;
    const x = e.clientX / innerWidth, y = 1 - e.clientY / innerHeight, p = pts.get(e.pointerId);
    const over = !!(e.target && e.target.closest && e.target.closest("#thread .msg, .pane, .box, .pop, .th-pop, .mp-pop"));
    if (over) busyUntil = performance.now() + 1500;
    if (p) { const dx = x - p.x, dy = y - p.y; if (Math.abs(dx) + Math.abs(dy) > 0) { p.dx += dx; p.dy += dy; } p.x = x; p.y = y; }
    else pts.set(e.pointerId, { x, y, dx: 0, dy: 0, c: pick() });
    pts.get(e.pointerId).over = over;
    lastMove = performance.now();
  }
  const onLeave = (e) => pts.delete(e.pointerId);
  addEventListener("pointermove", onMove, { passive: true });
  addEventListener("pointerdown", (e) => { onMove(e); const p = pts.get(e.pointerId); if (p && running && usable) splat(p.x, p.y, 0, 0, pick(1).map((v) => v * 1.6), .35); }, { passive: true });
  addEventListener("pointerup", onLeave, { passive: true });
  addEventListener("pointercancel", onLeave, { passive: true });
  document.addEventListener("pointerleave", () => pts.clear());
  addEventListener("touchmove", (e) => { for (const t of e.changedTouches) onMove({ clientX: t.clientX, clientY: t.clientY, pointerId: "t" + t.identifier }); }, { passive: true });
  addEventListener("touchend", (e) => { for (const t of e.changedTouches) pts.delete("t" + t.identifier); }, { passive: true });

  function frame(now) {
    raf = 0; if (!running) return;
    const dt = Math.min(.033, (now - last) / 1000 || .016); last = now;
    const target = now < busyUntil ? .45 : 1; calm += (target - calm) * Math.min(1, dt * (target < calm ? 4 : 1.2));
    for (const p of pts.values()) {
      if (p.dx || p.dy) { const f = 5200 * L.force, w = p.over ? .4 : 1; splat(p.x, p.y, p.dx * f, p.dy * f, p.c.map((v) => v * w), (coarse ? .6 : .42) * L.rad); p.dx = p.dy = 0;
        if (Math.random() < .02) p.c = pick(); }
    }
    // ambient: two slow currents that orbit the screen so the surface is never still
    const t = now / 1000;
    if (now - idleT > (now - lastMove > 2500 ? 120 : 300)) {
      idleT = now;
      for (let i = 0; i < 2; i++) {
        const a = t * (.11 + i * .05) * L.drift + i * 2.4, x = .5 + Math.cos(a) * (.32 - i * .06), y = .5 + Math.sin(a * 1.3) * (.3 - i * .05);
        splat(x, y, -Math.sin(a) * 90 * L.drift, Math.cos(a * 1.3) * 90 * L.drift, palette[i].map((v) => v * .03 * L.splat), .9);
      }
    }
    step(dt); draw();
    raf = requestAnimationFrame(frame);
  }

  function setMode() {
    readTheme();
    const want = enabled() && usable && !reduce.matches && !document.hidden;
    const on = enabled();
    root.classList.toggle("lq-on", on);
    root.classList.toggle("lq-gl", want);
    if (want && !running) { running = true; last = performance.now(); if (!raf) raf = requestAnimationFrame(frame); }
    if (!want && running) { running = false; if (raf) cancelAnimationFrame(raf); raf = 0; pts.clear(); }
  }

  if (usable) {
    try {
      for (const k in FS) prog[k] = program(FS[k]);
      quad = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, quad); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); gl.enableVertexAttribArray(0);
      resize();
      let rt; addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(resize, 120); });
    } catch (err) { console.warn("Liquid background unavailable:", err.message); prog = null; }
  }
  const ok = usable && prog;
  if (!ok) root.classList.add("lq-nogl");

  // keep the colours in step with the theme picker and the system light/dark setting
  new MutationObserver(() => requestAnimationFrame(setMode)).observe(root, { attributes: true, attributeFilter: ["data-th", "data-theme", "class"] });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", setMode);
  reduce.addEventListener("change", setMode);
  document.addEventListener("visibilitychange", setMode);

  // quieter behind a conversation, fuller on the welcome screen
  const thread = document.getElementById("thread");
  const mark = () => root.classList.toggle("lq-chat", !!(thread && thread.querySelector(".msg")));
  if (thread) new MutationObserver(mark).observe(thread, { childList: true });
  mark();

  window.liquid = {
    get on() { return enabled(); },
    get level() { return level(); },
    set(v) { v = v === true ? "subtle" : v === false ? "off" : v; try { localStorage.setItem(KEY, JSON.stringify(v)); } catch {} L = LEVELS[level()] || LEVELS.subtle; setMode(); },
    get running() { return running; },
  };
  if (!ok) { window.liquid.set = (v) => { v = v === true ? "subtle" : v === false ? "off" : v; try { localStorage.setItem(KEY, JSON.stringify(v)); } catch {} root.classList.toggle("lq-on", v !== "off"); }; root.classList.toggle("lq-on", enabled()); readTheme(); }
  else setMode();
})();
