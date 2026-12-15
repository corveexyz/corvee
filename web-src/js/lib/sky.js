// Hero subject, drawn on a 2D canvas over the night still: a lone agent seen from behind on the horizon, its head
// dissolving into gold particles that fan out under the headline and rise into two constellations of job nodes.
// flash() lights one node lime and sends a spark back down to the agent: home calls it when a real job is worked on
// the fork. 30 fps cap, paused off-screen, one static frame under reduced motion.
const GOLD = [232, 166, 74];
const LIME = [200, 255, 46];

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/**
 * Robot seen from behind in a 100 x 200 box (feet at y=200, antenna tip at y=0), symmetric around x=50.
 * Half outline from the antenna down the right side to the right foot; the left side is the mirror.
 */
const HALF = [
  [50, 0], [51.2, 1.2], [51.2, 12], // antenna
  [56, 13], [61, 16], [63.5, 22], [64, 30], [62.5, 37], [58, 41], [55, 42], // helmet, tilted up
  [55.5, 46], [62, 47], [72, 49], [78, 53], [80, 60], // neck, shoulder plate
  [80.5, 72], [82, 88], [81, 96], [83, 108], [82.5, 118], [79, 121], [76.5, 117], [76, 106], [74, 96], [74.5, 84], [73, 70], // arm
  [71, 82], [68, 96], [66.5, 104], [68, 112], [66, 118], // torso to hip
  [66.5, 140], [67.5, 150], [66, 160], [66, 186], [69, 194], [70, 200], [53, 200], [53.5, 190], [54.5, 160], [53, 150], [53.5, 128], [50, 124], // leg
];
const OUTLINE = [...HALF, ...HALF.slice(1, -1).reverse().map(([x, y]) => [100 - x, y])];

function robotPath(ctx, x, y, s) {
  ctx.beginPath();
  OUTLINE.forEach(([px, py], i) => {
    const X = x + (px - 50) * s, Y = y + (py - 200) * s;
    if (i) ctx.lineTo(X, Y); else ctx.moveTo(X, Y);
  });
  ctx.closePath();
}

export function createSky(canvas, { reduced = false } = {}) {
  const ctx = canvas.getContext("2d");
  const r = rng(4663);
  let W = 0, H = 0, dpr = 1, raf = 0, last = 0, visible = true;
  const t0 = performance.now();
  let nodes = [], parts = [], sparks = [], stars = [], lines = [];
  const N_PARTS = reduced ? 160 : innerWidth < 700 ? 240 : 560;

  const agent = () => {
    const s = Math.min(H * 0.00132, W * 0.0021);
    const y = H * 0.975;
    return { x: W / 2, y, s, headX: W / 2, headY: y - 172 * s, fanY: y - 225 * s };
  };

  function layout() {
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    W = canvas.clientWidth; H = canvas.clientHeight;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const rr = rng(7);
    const narrow = W < 700;
    nodes = [];
    for (let i = 0; i < (narrow ? 10 : 18); i++) {
      const side = i % 2 ? 1 : -1;
      const x = W / 2 + side * (narrow ? 0.16 + rr() * 0.3 : 0.27 + rr() * 0.19) * W;
      const y = H * (narrow ? 0.06 + rr() * 0.12 : 0.12 + rr() * 0.46);
      nodes.push({ x, y, glow: 0, lime: 0, size: 1.4 + rr() * 1.4 });
    }
    // constellation lines: each node to its nearest neighbour on the same side
    lines = nodes.map((a, i) => {
      let best = -1, d = Infinity;
      nodes.forEach((b, j) => { if (j !== i && (b.x > W / 2) === (a.x > W / 2)) { const dd = Math.hypot(a.x - b.x, a.y - b.y); if (dd < d) { d = dd; best = j; } } });
      return [i, best];
    });
    stars = Array.from({ length: Math.round((W * H) / 3200) }, () => ({ x: rr() * W, y: rr() * H * 0.8, a: 0.12 + rr() * 0.5, tw: rr() * 6.28 }));
    parts = Array.from({ length: N_PARTS }, () => spawn(true));
  }

  function spawn(initial = false) {
    const target = nodes[Math.floor(r() * nodes.length)];
    return { node: target, ox: (r() - 0.5) * 14, oy: r() * 16, t: initial ? r() : 0, speed: 0.0018 + r() * 0.003, wob: r() * 6.28, size: 0.5 + r() * 1.3, lime: r() < 0.06 };
  }

  /** Cubic path: rise out of the head, fan out sideways under the text, then climb to the node. */
  function at(p, ag, time) {
    const e = p.t;
    const narrow = W < 700;
    const x0 = ag.headX + p.ox * ag.s, y0 = ag.headY - p.oy * ag.s;
    const x1 = x0, y1 = ag.fanY;
    const x2 = narrow ? (x0 + p.node.x) / 2 : p.node.x, y2 = narrow ? H * 0.5 : ag.fanY - (ag.fanY - p.node.y) * 0.15;
    const x3 = p.node.x, y3 = p.node.y;
    const u = 1 - e;
    const x = u * u * u * x0 + 3 * u * u * e * x1 + 3 * u * e * e * x2 + e * e * e * x3 + Math.sin(time * 1.7 + p.wob) * 5 * u;
    const y = u * u * u * y0 + 3 * u * u * e * y1 + 3 * u * e * e * y2 + e * e * e * y3;
    return [x, y];
  }

  function drawFrame(now) {
    const time = (now - t0) / 1000;
    ctx.clearRect(0, 0, W, H);
    for (const s of stars) {
      ctx.globalAlpha = s.a * (0.6 + 0.4 * Math.sin(time * 1.3 + s.tw));
      ctx.fillStyle = "#f2efe9";
      ctx.fillRect(s.x, s.y, 1, 1);
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = "rgba(242,239,233,0.11)";
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    for (const [i, j] of lines) if (j >= 0) { ctx.moveTo(nodes[i].x, nodes[i].y); ctx.lineTo(nodes[j].x, nodes[j].y); }
    ctx.stroke();

    const ag = agent();
    ctx.globalCompositeOperation = "lighter";
    for (const p of parts) {
      if (!reduced) p.t += p.speed;
      if (p.t >= 1) { p.node.glow = Math.min(1, p.node.glow + 0.06); Object.assign(p, spawn()); continue; }
      const [x, y] = at(p, ag, time);
      const c = p.lime ? LIME : GOLD;
      const alpha = Math.min(1, p.t * 10) * (1 - p.t * 0.5) * 0.8;
      ctx.fillStyle = `rgba(${c[0]},${c[1]},${c[2]},${alpha.toFixed(3)})`;
      ctx.beginPath(); ctx.arc(x, y, p.size * (1 - p.t * 0.35), 0, 6.283); ctx.fill();
    }
    for (const n of nodes) {
      n.glow *= 0.985; n.lime *= 0.97;
      const c = n.lime > 0.08 ? LIME : GOLD;
      const g = Math.min(1, 0.3 + n.glow * 0.45 + n.lime * 0.7);
      const rad = n.size * (4 + n.lime * 5);
      const grad = ctx.createRadialGradient(n.x, n.y, 0, n.x, n.y, rad * 2.4);
      grad.addColorStop(0, `rgba(${c[0]},${c[1]},${c[2]},${g.toFixed(3)})`);
      grad.addColorStop(1, `rgba(${c[0]},${c[1]},${c[2]},0)`);
      ctx.fillStyle = grad;
      ctx.beginPath(); ctx.arc(n.x, n.y, rad * 2.4, 0, 6.283); ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.beginPath(); ctx.arc(n.x, n.y, n.size * 0.6, 0, 6.283); ctx.fill();
    }
    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i];
      s.t += 0.02;
      if (s.t >= 1) { sparks.splice(i, 1); continue; }
      const e = s.t * s.t;
      const x = s.x + (ag.headX - s.x) * e, y = s.y + (ag.headY - s.y) * e;
      ctx.fillStyle = `rgba(200,255,46,${(1 - s.t * 0.5).toFixed(3)})`;
      ctx.beginPath(); ctx.arc(x, y, 2.6, 0, 6.283); ctx.fill();
    }
    ctx.globalCompositeOperation = "source-over";

    // the agent: near-black body, thin warm rim, the helmet fading upward into the stream
    ctx.save();
    robotPath(ctx, ag.x, ag.y, ag.s);
    const body = ctx.createLinearGradient(0, ag.y - 200 * ag.s, 0, ag.y - 150 * ag.s);
    body.addColorStop(0, "rgba(5,7,12,0.15)");
    body.addColorStop(1, "rgba(5,7,12,1)");
    ctx.fillStyle = body;
    ctx.shadowColor = "rgba(232,166,74,0.45)";
    ctx.shadowBlur = 5 * ag.s;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.lineWidth = 0.8;
    ctx.strokeStyle = "rgba(232,166,74,0.42)";
    ctx.stroke();
    ctx.restore();
    // seams on the back plate and the signal light
    ctx.strokeStyle = "rgba(242,239,233,0.08)";
    ctx.beginPath();
    ctx.moveTo(ag.x, ag.y - 152 * ag.s); ctx.lineTo(ag.x, ag.y - 98 * ag.s);
    ctx.moveTo(ag.x - 14 * ag.s, ag.y - 104 * ag.s); ctx.lineTo(ag.x + 14 * ag.s, ag.y - 104 * ag.s);
    ctx.stroke();
    ctx.fillStyle = "rgba(200,255,46,0.95)";
    ctx.beginPath(); ctx.arc(ag.x, ag.y - 140 * ag.s, 1.6 * ag.s + 0.6, 0, 6.283); ctx.fill();
  }

  function loop(now) {
    raf = requestAnimationFrame(loop);
    if (!visible || now - last < 33) return; // 30 fps cap
    last = now;
    drawFrame(now);
  }

  layout();
  if (reduced) drawFrame(performance.now());
  else {
    // first frame now, the animation only after the page has loaded and gone idle (keeps main-thread blocking low)
    drawFrame(performance.now());
    const go = () => { raf = requestAnimationFrame(loop); };
    const idle = () => (window.requestIdleCallback ? requestIdleCallback(go, { timeout: 2500 }) : setTimeout(go, 1200));
    if (document.readyState === "complete") idle(); else addEventListener("load", idle, { once: true });
  }
  new ResizeObserver(() => { layout(); if (reduced) drawFrame(performance.now()); }).observe(canvas);
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe(canvas);

  return {
    flash() {
      const n = nodes[Math.floor(Math.random() * nodes.length)];
      if (!n) return;
      n.lime = 1;
      sparks.push({ x: n.x, y: n.y, t: 0 });
      if (reduced) drawFrame(performance.now());
    },
    stop() { cancelAnimationFrame(raf); },
  };
}
