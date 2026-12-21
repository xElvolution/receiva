(function () {
  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var G = window.gsap && window.ScrollTrigger ? window.gsap : null;
  if (G) { G.registerPlugin(window.ScrollTrigger); document.documentElement.classList.add("gsap-on"); }
  var nav = document.getElementById("nav");
  var clamp = function (x, a, b) { return Math.max(a, Math.min(b, x)); };
  var seg = function (p, a, b) { return clamp((p - a) / (b - a), 0, 1); };
  var ease = function (t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; };

  // ---------------- editorial line splitting
  function splitLines(el) {
    var lines = Array.prototype.slice.call(el.children);
    if (!lines.length) return;
    lines.forEach(function (line, i) {
      var inner = document.createElement("span");
      while (line.firstChild) inner.appendChild(line.firstChild);
      line.appendChild(inner);
      line.classList.add("ln");
      line.style.setProperty("--i", i);
    });
    el.classList.add("split");
  }
  if (!reduce) {
    document.querySelectorAll("[data-split], .section-head h2, .closing h2").forEach(splitLines);
    document.querySelectorAll(".section-head, .closing").forEach(function (h) {
      // headings reveal their lines when the heading (or its section head) enters
      var target = h.classList.contains("closing") ? h.querySelector("h2") : h;
      if (target) target.classList.add("reveal-lines");
    });
  }

  function markIn() { var t = this.targets(); t.forEach(function (el) { var r = el.classList.contains("reveal") ? el : el.closest(".reveal"); if (r) r.classList.add("in"); G.set(el, { clearProps: "filter,opacity,visibility,transform" }); }); }
  if (G && !reduce) {
    // GSAP reveals: power4 staggered entrances triggered on scroll
    document.querySelectorAll("[data-split]").forEach(function (el) {
      var inner = el.querySelectorAll(".ln > span");
      el.classList.add("in");
      G.fromTo(inner, { yPercent: 112 }, { yPercent: 0, duration: 1.25, ease: "power4.out", stagger: 0.11, delay: 0.08 });
    });
    document.querySelectorAll(".section-head, .closing").forEach(function (h) {
      var lines = h.querySelectorAll(".ln > span");
      h.classList.add("in");
      G.set(h, { autoAlpha: 1, y: 0, filter: "none" });
      var h2 = h.querySelector("h2"); if (h2) h2.classList.add("in");
      if (lines.length) G.fromTo(lines, { yPercent: 112 }, { yPercent: 0, duration: 1.15, ease: "power4.out", stagger: 0.1, scrollTrigger: { trigger: h, start: "top 84%", once: true } });
      var eb = h.querySelectorAll(".eyebrow, p:not(.eyebrow)");
      if (eb.length) G.fromTo(eb, { autoAlpha: 0, y: 18 }, { autoAlpha: 1, y: 0, duration: 0.9, ease: "power3.out", stagger: 0.08, scrollTrigger: { trigger: h, start: "top 86%", once: true } });
    });
    var heroBits = Array.prototype.filter.call(document.querySelectorAll(".hero .reveal"), function (el) { return !el.hasAttribute("data-parallax"); });
    document.querySelectorAll(".hero .reveal[data-parallax]").forEach(function (el) { heroBits = heroBits.concat(Array.prototype.slice.call(el.children)); });
    G.fromTo(heroBits, { autoAlpha: 0, y: 30, filter: "blur(8px)" }, { autoAlpha: 1, y: 0, filter: "blur(0px)", duration: 1.1, ease: "power4.out", stagger: 0.12, delay: 0.35, onComplete: markIn });
    var groups = [".steps", ".markets", ".score-grid", ".dev-grid", ".grid", ".cards"];
    var grouped = [];
    groups.forEach(function (sel) {
      document.querySelectorAll(sel).forEach(function (g) {
        var kids = Array.prototype.filter.call(g.children, function (c) { return c.classList.contains("reveal"); });
        if (!kids.length) return;
        grouped = grouped.concat(kids);
        G.fromTo(kids, { autoAlpha: 0, y: 44, filter: "blur(8px)" }, { autoAlpha: 1, y: 0, filter: "blur(0px)", duration: 1.05, ease: "power4.out", stagger: 0.1, onComplete: markIn, scrollTrigger: { trigger: g, start: "top 85%", once: true } });
      });
    });
    document.querySelectorAll(".reveal").forEach(function (el) {
      if (grouped.indexOf(el) >= 0 || el.closest(".hero") || el.classList.contains("section-head")) return;
      G.fromTo(el, { autoAlpha: 0, y: 36, filter: "blur(6px)" }, { autoAlpha: 1, y: 0, filter: "blur(0px)", duration: 1, ease: "power4.out", onComplete: markIn, scrollTrigger: { trigger: el, start: "top 88%", once: true } });
    });
    var stepsEl = document.querySelector(".steps");
    if (stepsEl) G.fromTo(stepsEl, { "--draw": 0 }, { "--draw": 1, duration: 1.6, ease: "power3.inOut", scrollTrigger: { trigger: stepsEl, start: "top 82%", once: true } });
    // section depth: gentle scrubbed parallax on section heads
    document.querySelectorAll(".section .section-head").forEach(function (h) {
      G.fromTo(h, { y: 40 }, { y: -30, ease: "none", scrollTrigger: { trigger: h.parentNode, start: "top bottom", end: "bottom top", scrub: 0.8 } });
    });
  } else {
  var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting) { en.target.classList.add("in"); io.unobserve(en.target); }
      });
    }, { threshold: 0.12, rootMargin: "0px 0px -6% 0px" });
    document.querySelectorAll(".reveal, [data-split], .section-head, .closing h2").forEach(function (el) { io.observe(el); });
    var steps = document.querySelector(".steps");
    if (steps) {
      new IntersectionObserver(function (en, obs) { if (en[0].isIntersecting) { steps.classList.add("drawn"); obs.disconnect(); } }, { threshold: 0.2 }).observe(steps);
    }
  }

  // ---------------- scroll driven motion (one rAF loop, lerped)
  var progress = document.querySelector("#scrollProgress i");
  var parallax = Array.prototype.slice.call(document.querySelectorAll("[data-parallax]"));
  var grid = document.querySelector(".hero-grid");
  var hero = document.querySelector(".hero");
  var flow = document.getElementById("flow");
  var stage = document.getElementById("flowStage");
  var flowSteps = Array.prototype.slice.call(document.querySelectorAll("#flowSteps li"));
  var flowBar = document.getElementById("flowBar");
  var modelRows = Array.prototype.slice.call(document.querySelectorAll(".fm"));
  var target = 0, current = 0, running = false;

  function flowProgress() {
    if (!flow) return 0;
    var r = flow.getBoundingClientRect();
    var total = r.height - window.innerHeight;
    return total > 0 ? clamp(-r.top / total, 0, 1) : 1;
  }
  var smoothFlow = 0;

  function renderFlow(p) {
    if (!stage) return;
    var pk = ease(seg(p, 0.02, 0.2));
    var seal = ease(seg(p, 0.16, 0.24));
    var wt = ease(seg(p, 0.5, 0.68));
    var flag = ease(seg(p, 0.54, 0.7));
    var out = ease(seg(p, 0.76, 0.92));
    stage.style.setProperty("--pk", pk.toFixed(3));
    stage.style.setProperty("--seal", seal.toFixed(3));
    stage.style.setProperty("--wt", wt.toFixed(3));
    stage.style.setProperty("--flag", flag.toFixed(3));
    stage.style.setProperty("--out", out.toFixed(3));
    modelRows.forEach(function (row, i) {
      var m = ease(seg(p, 0.26 + i * 0.025, 0.4 + i * 0.025));
      row.style.setProperty("--m", m.toFixed(3));
    });
    modelRows.forEach(function (row) {
      if (!row.classList.contains("flagged")) return;
      var el = row.querySelector(".fm-w");
      el.textContent = flag > 0.98 ? "0.0000" : row.getAttribute("data-w");
      el.style.opacity = flag > 0.98 ? "1" : String((wt * 0.55).toFixed(3));
    });
    var idx = p < 0.25 ? 0 : p < 0.5 ? 1 : p < 0.75 ? 2 : 3;
    flowSteps.forEach(function (li, i) {
      li.classList.toggle("on", i === idx);
      li.classList.toggle("done", i < idx);
      var fill = i < idx ? 1 : i === idx ? clamp((p - i * 0.25) / 0.25, 0, 1) : 0;
      li.style.setProperty("--fill", fill.toFixed(3));
    });
    if (flowBar) flowBar.parentNode.style.setProperty("--fp", p.toFixed(4));
    stage.setAttribute("data-stage", String(idx + 1));
  }

  function frame() {
    current += (target - current) * 0.12;
    if (Math.abs(target - current) < 0.2) current = target;
    var y = current;
    nav.classList.toggle("scrolled", y > 8);
    var max = document.documentElement.scrollHeight - window.innerHeight;
    if (progress) progress.parentNode.style.setProperty("--sp", (max > 0 ? y / max : 0).toFixed(4));
    if (hero) {
      var hh = hero.offsetHeight || 1;
      var hp = clamp(y / hh, 0, 1.2);
      parallax.forEach(function (el) {
        var k = parseFloat(el.getAttribute("data-parallax")) || 0.1;
        el.style.transform = "translate3d(0," + (-y * k).toFixed(2) + "px,0)";
        el.style.opacity = String(clamp(1 - hp * 0.9, 0, 1).toFixed(3));
      });
      if (grid) grid.style.setProperty("--py", (y * 0.32).toFixed(2) + "px");
    }
    var fp = flowProgress();
    smoothFlow += (fp - smoothFlow) * 0.18;
    if (Math.abs(fp - smoothFlow) < 0.0005) smoothFlow = fp;
    renderFlow(smoothFlow);
    if (current !== target || smoothFlow !== fp) requestAnimationFrame(frame); else running = false;
  }
  function kick() { target = window.scrollY; if (!running) { running = true; requestAnimationFrame(frame); } }

  if (!reduce && G) {
    var ST = window.ScrollTrigger;
    ST.create({ start: 0, end: "max", onUpdate: function (self) {
      var y = self.scroll();
      nav.classList.toggle("scrolled", y > 8);
      if (progress) progress.parentNode.style.setProperty("--sp", self.progress.toFixed(4));
    } });
    nav.classList.toggle("scrolled", window.scrollY > 8);
    if (hero) {
      parallax.forEach(function (el) {
        var k = parseFloat(el.getAttribute("data-parallax")) || 0.1;
        G.fromTo(el, { y: 0, autoAlpha: 1 }, { y: function () { return -hero.offsetHeight * k * 1.4; }, autoAlpha: 0.08, ease: "none",
          scrollTrigger: { trigger: hero, start: "top top", end: "bottom top", scrub: 0.8, invalidateOnRefresh: true } });
      });
      if (grid) G.fromTo(grid, { "--py": "0px" }, { "--py": function () { return (hero.offsetHeight * 0.32).toFixed(1) + "px"; }, ease: "none",
        scrollTrigger: { trigger: hero, start: "top top", end: "bottom top", scrub: 0.8, invalidateOnRefresh: true } });
      var field = document.getElementById("field");
      if (field) G.fromTo(field, { scale: 1 }, { scale: 1.08, ease: "none", scrollTrigger: { trigger: hero, start: "top top", end: "bottom top", scrub: 0.8 } });
    }
    if (flow && stage) {
      // pinned, scroll-scrubbed 4 stage consensus flow timeline
      var sticky = flow.querySelector(".flow-sticky");
      flow.classList.add("gs-pinned");
      var fp = { p: 0 };
      var tl = G.timeline({
        defaults: { ease: "none" },
        scrollTrigger: { trigger: flow, start: "top top", end: "bottom bottom", pin: sticky, pinSpacing: false, scrub: 0.8, anticipatePin: 1, invalidateOnRefresh: true,
          onUpdate: function () { renderFlow(fp.p); } }
      });
      tl.to(fp, { p: 1, duration: 1, onUpdate: function () { renderFlow(fp.p); } }, 0);
      // stage choreography layered on the same scrubbed timeline
      var packet = stage.querySelector(".fs-packet");
      if (packet) tl.fromTo(packet, { rotateX: 8, transformPerspective: 900 }, { rotateX: 0, duration: 0.2 }, 0.0);
      tl.fromTo(stage, { scale: 0.985 }, { scale: 1, duration: 0.18 }, 0.0);
      var flagged = modelRows.filter(function (r) { return r.classList.contains("flagged"); });
      if (flagged.length) tl.fromTo(flagged, { x: 0 }, { x: 6, duration: 0.06, yoyo: true, repeat: 1 }, 0.56);
      var cons = stage.querySelector(".fs-consensus");
      if (cons) tl.fromTo(cons, { y: 18 }, { y: 0, duration: 0.16, ease: "power3.out" }, 0.76);
      renderFlow(0);
      window.addEventListener("load", function () { ST.refresh(); });
    }
  } else if (!reduce) {
    window.addEventListener("scroll", kick, { passive: true });
    window.addEventListener("resize", kick);
    target = window.scrollY; current = target; smoothFlow = flowProgress();
    kick();
    // keep lerping while the flow is on screen even if scroll events pause
    setInterval(function () { if (Math.abs(window.scrollY - current) > 0.2) kick(); }, 250);
  } else {
    window.addEventListener("scroll", function () { nav.classList.toggle("scrolled", window.scrollY > 8); }, { passive: true });
    flowSteps.forEach(function (li) { li.classList.add("on"); });
    document.querySelectorAll(".fm.flagged .fm-w").forEach(function (el) { el.textContent = "0.0000"; });
  }

  // ---------------- sheen tracking and magnetic buttons
  if (!reduce && window.matchMedia("(pointer: fine)").matches) {
    document.querySelectorAll(".sheen").forEach(function (el) {
      el.addEventListener("pointermove", function (e) {
        var r = el.getBoundingClientRect();
        el.style.setProperty("--mx", (e.clientX - r.left) + "px");
        el.style.setProperty("--my", (e.clientY - r.top) + "px");
        if (el.classList.contains("magnetic")) {
          el.style.setProperty("--tx", ((e.clientX - r.left - r.width / 2) * 0.12).toFixed(1) + "px");
          el.style.setProperty("--ty", ((e.clientY - r.top - r.height / 2) * 0.18).toFixed(1) + "px");
        }
      });
      el.addEventListener("pointerleave", function () { el.style.setProperty("--tx", "0px"); el.style.setProperty("--ty", "0px"); });
    });
  }

  // ---------------- live stats with count up
  function countUp(el, to, decimals, comma) {
    if (reduce) { el.textContent = comma ? Number(to).toLocaleString("en-US") : Number(to).toFixed(decimals); return; }
    var o = { v: 0 };
    if (G) {
      G.to(o, { v: to, duration: 1.6, ease: "power3.out", onUpdate: function () { el.textContent = comma ? Math.round(o.v).toLocaleString("en-US") : o.v.toFixed(decimals); } });
      return;
    }
    var t0 = performance.now(), dur = 1400;
    function tick(now) {
      var k = clamp((now - t0) / dur, 0, 1); k = 1 - Math.pow(1 - k, 3);
      var v = to * k;
      el.textContent = comma ? Math.round(v).toLocaleString("en-US") : v.toFixed(decimals);
      if (k < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }
  function setStat(k, v, decimals, comma) { var el = document.querySelector('[data-stat="' + k + '"]'); if (el && v !== undefined && v !== null && isFinite(v)) countUp(el, Number(v), decimals, comma); }
  fetch("/api/health").then(function (r) { return r.json(); }).then(function (d) { setStat("rounds", d.scored_rounds, 0, false); setStat("miners", d.miners, 0, false); }).catch(function () {});
  fetch("/api/leaderboard").then(function (r) { return r.json(); }).then(function (d) {
    var best = Math.min.apply(null, d.rows.filter(function (x) { return x.weight > 0; }).map(function (x) { return x.brier; }));
    setStat("brier", best, 4, false);
  }).catch(function () {});
  fetch("/api/telemetry").then(function (r) { return r.json(); }).then(function (d) {
    var b = d.telemetry && d.telemetry.block; if (b) setStat("block", Number(b), 0, true);
  }).catch(function () {});

  // Cinematic field: a slow lattice of points that bends around the pointer, with scroll linked depth.
  var c = document.getElementById("field"), ctx = c.getContext("2d");
  var W = 0, H = 0, dpr = Math.min(window.devicePixelRatio || 1, 2), pts = [], mx = -9999, my = -9999, t = 0;
  function resize() {
    W = c.clientWidth; H = c.clientHeight; c.width = W * dpr; c.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    pts = [];
    var gap = W < 700 ? 34 : 44;
    for (var x = gap / 2; x < W + gap; x += gap) for (var y = gap / 2; y < H + gap; y += gap) pts.push({ x: x, y: y, z: 0.4 + ((x * 7 + y * 13) % 10) / 16 });
  }
  window.addEventListener("resize", resize);
  window.addEventListener("pointermove", function (e) { var r = c.getBoundingClientRect(); mx = e.clientX - r.left; my = e.clientY - r.top; }, { passive: true });
  function color() { return getComputedStyle(document.documentElement).getPropertyValue("--text").trim(); }
  var visible = true;
  if (hero && "IntersectionObserver" in window) new IntersectionObserver(function (en) { visible = en[0].isIntersecting; if (visible && !reduce) requestAnimationFrame(draw); }).observe(hero);
  function draw() {
    if (!visible && !reduce) return;
    t += 0.006;
    var sy = window.scrollY;
    ctx.clearRect(0, 0, W, H);
    var col = color();
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i];
      var wave = Math.sin(p.x * 0.006 + t) * Math.cos(p.y * 0.005 - t * 0.7);
      var dx = p.x - mx, dy = p.y - my, dist = Math.sqrt(dx * dx + dy * dy);
      var infl = Math.max(0, 1 - dist / 220);
      var ox = (dx / (dist || 1)) * infl * 14, oy = (dy / (dist || 1)) * infl * 14 + wave * 5 - sy * 0.25 * p.z;
      var a = 0.16 + 0.26 * (wave + 1) / 2 + infl * 0.55;
      var rightSide = p.x > W * 0.45 ? 1 : 0.35;
      ctx.globalAlpha = a * rightSide;
      ctx.fillStyle = col;
      var s = (1.5 + infl * 1.6) * (0.7 + p.z * 0.5);
      ctx.fillRect(p.x + ox - s / 2, p.y + oy - s / 2, s, s);
    }
    ctx.globalAlpha = 1;
    if (!reduce) requestAnimationFrame(draw);
  }
  resize();
  if (!reduce) draw(); else { t = 1; draw(); }

  // ---------------- landing footer: GSAP ScrollTrigger wordmark and CTA reveals
  (function () {
    var footer = document.getElementById("siteFooter");
    if (!footer) return;
    var word = document.getElementById("sfWord");
    var letters = Array.prototype.slice.call(word.querySelectorAll(".sf-ltr > span"));
    var ltrs = Array.prototype.slice.call(word.querySelectorAll(".sf-ltr"));
    var titleLines = Array.prototype.slice.call(footer.querySelectorAll(".sf-line > span"));
    var gridBits = Array.prototype.slice.call(footer.querySelectorAll(".sf-brand, .sf-col, .sf-meta > *, .sf-cta-actions > *"));

    var top = document.getElementById("sfTop");
    if (top) top.addEventListener("click", function (e) { e.preventDefault(); window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" }); });

    var status = document.getElementById("sfStatus");
    if (status && window.fetch) {
      fetch("/api/health").then(function (r) { return r.ok ? r.json() : null; }).then(function (h) {
        if (h && h.status === "ok") status.querySelector("span").textContent = "Bittensor testnet, API online";
      }).catch(function () {});
    }

    if (reduce || !G) {
      word.classList.add("sf-in");
      return;
    }

    // CTA headline: masked line reveal
    G.set(titleLines, { yPercent: 110 });
    G.to(titleLines, { yPercent: 0, duration: 1.2, ease: "expo.out", stagger: 0.12,
      scrollTrigger: { trigger: ".sf-cta", start: "top 82%", once: true },
      onComplete: function () { G.set(titleLines, { clearProps: "transform" }); } });

    // columns and meta: staggered rise
    G.fromTo(gridBits, { autoAlpha: 0, y: 28 }, { autoAlpha: 1, y: 0, duration: 1, ease: "power4.out", stagger: 0.07,
      scrollTrigger: { trigger: ".sf-grid", start: "top 88%", once: true },
      onComplete: function () { G.set(gridBits, { clearProps: "transform,opacity,visibility" }); } });

    // giant wordmark: letter-by-letter staggered rise tied to scroll (scrub)
    G.set(letters, { yPercent: 108 });
    var wordTl = G.timeline({
      scrollTrigger: { trigger: word, start: "top 100%", end: "bottom bottom", scrub: 0.8,
        onLeave: function () { word.classList.add("sf-in"); },
        onEnterBack: function () { word.classList.remove("sf-in"); } },
      onComplete: function () { word.classList.add("sf-in"); G.set(letters, { clearProps: "transform" }); }
    });
    wordTl.to(letters, { yPercent: 0, ease: "power4.out", stagger: { each: 0.09, from: "start" }, duration: 1 });

    // scroll depth: slight horizontal spread as the footer settles
    G.fromTo(ltrs, { x: function (i) { return (i - 3) * -6; } }, { x: 0, ease: "none",
      scrollTrigger: { trigger: word, start: "top bottom", end: "bottom bottom", scrub: 0.8 } });

    // pointer hover: nearby letters stay solid, others recede, hovered letter lifts
    if (window.matchMedia("(pointer: fine)").matches) {
      var setters = letters.map(function (el) { return G.quickTo(el, "yPercent", { duration: 0.5, ease: "power3.out" }); });
      word.addEventListener("pointerenter", function () { word.classList.add("sf-hover"); });
      word.addEventListener("pointermove", function (e) {
        var near = -1, best = Infinity;
        ltrs.forEach(function (l, i) {
          var r = l.getBoundingClientRect();
          var d = Math.abs(e.clientX - (r.left + r.width / 2));
          l.classList.toggle("sf-near", d < r.width * 0.9);
          if (d < best) { best = d; near = i; }
        });
        if (!word.classList.contains("sf-in")) return;
        setters.forEach(function (s, i) { s(i === near ? -7 : 0); });
      });
      word.addEventListener("pointerleave", function () {
        word.classList.remove("sf-hover");
        ltrs.forEach(function (l) { l.classList.remove("sf-near"); });
        if (word.classList.contains("sf-in")) setters.forEach(function (s) { s(0); });
      });
    }
  })();
})();
