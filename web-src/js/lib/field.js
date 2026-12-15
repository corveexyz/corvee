// Finale set piece: thousands of agent particles stream up from the field toward a constellation of job nodes, and
// the nodes light lime one by one as they are "worked". One Float32Array, one draw pass, 30 fps cap, paused off-screen,
// started only when the section comes near the viewport, a static frame under reduced motion.
export function createField(canvas, { reduced = false } = {}) {
  const ctx = canvas.getContext("2d");
  let W = 0, H = 0, dpr = 1, raf = 0, last = 0, visible = false, started = false, frame = 0;
  let nodes = [];
  let origins = [];
  const N = reduced ? 0 : 2600;
  const P = new Float32Array(N * 5); // x, y, target index, t, speed

  function layout() {
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    W = canvas.clientWidth; H = canvas.clientHeight;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    let s = 99;
    const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    nodes = Array.from({ length: W < 700 ? 14 : 26 }, (_, i) => {
      const ang = (i / 26) * Math.PI * 2 + r() * 0.4;
      const rad = 0.28 + r() * 0.2;
      return { x: W / 2 + Math.cos(ang) * rad * W * 0.5, y: H * 0.42 + Math.sin(ang) * rad * H * 0.42, lit: 0, worked: false };
    });
    // agents wait at fixed points along the field, so the particles read as streams, not dust
    origins = Array.from({ length: W < 700 ? 18 : 40 }, (_, k) => [((k + 0.5) / (W < 700 ? 18 : 40)) * W + (r() - 0.5) * 30, H * (0.9 + r() * 0.08)]);
    nodes.forEach((n, k) => { n.worked = k % 3 === 0; });
    for (let i = 0; i < N; i++) reset(i, true, r);
  }

  function reset(i, initial, r = Math.random) {
    const o = i * 5;
    const g = origins[Math.floor(r() * origins.length)];
    P[o] = g[0] + (r() - 0.5) * 10;
    P[o + 1] = g[1] + (r() - 0.5) * 8;
    P[o + 2] = Math.floor(r() * nodes.length);
    P[o + 3] = initial ? r() : 0;
    P[o + 4] = 0.0012 + r() * 0.0026;
  }

  function draw() {
    frame++;
    ctx.clearRect(0, 0, W, H);
    // a node is worked every ~1.2 s; once all are lime, the sky resets
    if (frame % 36 === 0) {
      const open = nodes.filter((n) => !n.worked);
      if (open.length) { const n = open[Math.floor(Math.random() * open.length)]; n.worked = true; n.lit = 1; }
      else nodes.forEach((n) => { n.worked = false; });
    }
    ctx.globalCompositeOperation = "lighter";
    ctx.fillStyle = "rgba(240,176,88,0.8)";
    for (let i = 0; i < N; i++) {
      const o = i * 5;
      P[o + 3] += P[o + 4];
      if (P[o + 3] >= 1) { reset(i, false); continue; }
      const n = nodes[P[o + 2]];
      const t = P[o + 3];
      const e = t * t * (3 - 2 * t);
      const x = P[o] + (n.x - P[o]) * e;
      const y = P[o + 1] + (n.y - P[o + 1]) * e;
      const sz = 2.2 - t * 1.1;
      ctx.fillRect(x, y, sz, sz);
    }
    ctx.strokeStyle = "rgba(242,239,233,0.08)";
    ctx.beginPath();
    nodes.forEach((n, i) => { const m = nodes[(i + 1) % nodes.length]; ctx.moveTo(n.x, n.y); ctx.lineTo(m.x, m.y); });
    ctx.stroke();
    for (const n of nodes) {
      n.lit *= 0.96;
      const lime = n.worked;
      const a = lime ? 0.5 + n.lit * 0.5 : 0.35;
      const rad = lime ? 13 + n.lit * 20 : 9;
      const g = ctx.createRadialGradient(n.x, n.y, 0, n.x, n.y, rad);
      g.addColorStop(0, lime ? `rgba(200,255,46,${a.toFixed(3)})` : `rgba(232,166,74,${a})`);
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(n.x, n.y, rad, 0, 6.283); ctx.fill();
      ctx.fillStyle = lime ? "#e9ffb0" : "#f2efe9";
      ctx.fillRect(n.x - 1, n.y - 1, 2, 2);
    }
    ctx.globalCompositeOperation = "source-over";
  }

  function loop(now) {
    raf = requestAnimationFrame(loop);
    if (!visible || now - last < 33) return;
    last = now;
    draw();
  }

  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    if (visible && !started) {
      started = true;
      layout();
      if (reduced) { nodes.forEach((n, i) => { n.worked = i % 3 === 0; }); draw(); } else raf = requestAnimationFrame(loop);
    }
  }, { rootMargin: "200px 0px" }).observe(canvas);
  new ResizeObserver(() => { if (started) { layout(); if (reduced) draw(); } }).observe(canvas);
  return { stop: () => cancelAnimationFrame(raf) };
}
