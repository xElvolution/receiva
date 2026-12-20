(function () {
  var nav = document.getElementById("nav");
  window.addEventListener("scroll", function () { nav.classList.toggle("scrolled", window.scrollY > 8); }, { passive: true });

  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (en) { if (en.isIntersecting) { en.target.classList.add("in"); io.unobserve(en.target); } });
  }, { threshold: 0.12 });
  document.querySelectorAll(".reveal").forEach(function (el) { io.observe(el); });

  function setStat(k, v) { var el = document.querySelector('[data-stat="' + k + '"]'); if (el && v !== undefined && v !== null) el.textContent = v; }
  fetch("/api/health").then(function (r) { return r.json(); }).then(function (d) { setStat("rounds", d.scored_rounds); setStat("miners", d.miners); }).catch(function () {});
  fetch("/api/leaderboard").then(function (r) { return r.json(); }).then(function (d) {
    var best = Math.min.apply(null, d.rows.filter(function (x) { return x.weight > 0; }).map(function (x) { return x.brier; }));
    setStat("brier", best.toFixed(4));
  }).catch(function () {});
  fetch("/api/telemetry").then(function (r) { return r.json(); }).then(function (d) {
    var b = d.telemetry && d.telemetry.block; if (b) setStat("block", Number(b).toLocaleString("en-US"));
  }).catch(function () {});

  // Cinematic field: a slow lattice of points that bends around the pointer, like risk signals settling into consensus.
  var c = document.getElementById("field"), ctx = c.getContext("2d");
  var W = 0, H = 0, dpr = Math.min(window.devicePixelRatio || 1, 2), pts = [], mx = -9999, my = -9999, t = 0;
  function resize() {
    W = c.clientWidth; H = c.clientHeight; c.width = W * dpr; c.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    pts = [];
    var gap = W < 700 ? 34 : 44;
    for (var x = gap / 2; x < W + gap; x += gap) for (var y = gap / 2; y < H + gap; y += gap) pts.push({ x: x, y: y });
  }
  window.addEventListener("resize", resize);
  window.addEventListener("pointermove", function (e) { var r = c.getBoundingClientRect(); mx = e.clientX - r.left; my = e.clientY - r.top; }, { passive: true });
  function color() { return getComputedStyle(document.documentElement).getPropertyValue("--text").trim(); }
  function draw() {
    t += 0.006;
    ctx.clearRect(0, 0, W, H);
    var col = color();
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i];
      var wave = Math.sin(p.x * 0.006 + t) * Math.cos(p.y * 0.005 - t * 0.7);
      var dx = p.x - mx, dy = p.y - my, dist = Math.sqrt(dx * dx + dy * dy);
      var infl = Math.max(0, 1 - dist / 220);
      var ox = (dx / (dist || 1)) * infl * 14, oy = (dy / (dist || 1)) * infl * 14 + wave * 5;
      var a = 0.16 + 0.26 * (wave + 1) / 2 + infl * 0.55;
      var rightSide = p.x > W * 0.45 ? 1 : 0.35;
      ctx.globalAlpha = a * rightSide;
      ctx.fillStyle = col;
      var s = 1.5 + infl * 1.6;
      ctx.fillRect(p.x + ox - s / 2, p.y + oy - s / 2, s, s);
    }
    ctx.globalAlpha = 1;
    requestAnimationFrame(draw);
  }
  resize();
  if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) draw(); else { t = 1; draw = function () {}; ctx.clearRect(0, 0, W, H); }
})();
