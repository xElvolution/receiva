(function () {
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var VIEWS = { overview: "Overview", quote: "Price Invoice", leaderboard: "Miners", weights: "Miners", network: "Network" };
  var REDUCE = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var G = !REDUCE && window.gsap ? window.gsap : null;
  if (G) document.documentElement.classList.add("gsap-app");
  var cache = { quotes: [] };
  var SVGNS = "http://www.w3.org/2000/svg";

  function fmt(n, d) { return Number(n).toLocaleString("en-US", { minimumFractionDigits: d || 0, maximumFractionDigits: d === undefined ? 2 : d }); }
  function pct(n, d) { return (Number(n) * 100).toFixed(d === undefined ? 2 : d) + "%"; }
  function short(s) { return s ? s.slice(0, 6) + "..." + s.slice(-4) : ""; }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function getJSON(url) { return fetch(url).then(function (r) { if (!r.ok) throw new Error(url + " " + r.status); return r.json(); }); }
  function postQuote(p) { return fetch("/api/quote", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(p) }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); }); }
  var PRODUCT = { invoice: "Invoice", sme_credit: "Business credit line", collateralized_debt: "Secured loan" };
  function titleCase(x) { return String(x).replace(/_/g, " ").replace(/^\w/, function (c) { return c.toUpperCase(); }); }
  function riskLevel(pd) { return pd < 0.05 ? ["Low risk", "low"] : pd < 0.15 ? ["Moderate risk", "mid"] : pd < 0.3 ? ["Elevated risk", "mid"] : ["High risk", "high"]; }

  // ---------------- rolling numbers
  function rollHTML(value, decimals, prefix, suffix) {
    var txt = (prefix || "") + fmt(value, decimals) + (suffix || "");
    return '<span class="roll" data-to="' + Number(value) + '" data-dec="' + decimals + '" data-pre="' + esc(prefix || "") + '" data-suf="' + esc(suffix || "") + '" aria-label="' + esc(txt) + '">' + esc(txt) + "</span>";
  }
  function buildRoll(el, text) {
    var html = "", digits = [];
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (/[0-9]/.test(ch)) { html += '<span class="rd" aria-hidden="true"><span class="rds">' + "0123456789".split("").map(function (d) { return "<b>" + d + "</b>"; }).join("") + "</span></span>"; digits.push(Number(ch)); }
      else html += '<span class="rc" aria-hidden="true">' + esc(ch) + "</span>";
    }
    el.innerHTML = html;
    return { strips: $$(".rds", el), digits: digits };
  }
  function animateRolls(root) {
    $$(".roll", root || document).forEach(function (el, idx) {
      if (el.getAttribute("data-done")) return;
      el.setAttribute("data-done", "1");
      var to = Number(el.getAttribute("data-to")), dec = Number(el.getAttribute("data-dec"));
      var pre = el.getAttribute("data-pre") || "", suf = el.getAttribute("data-suf") || "";
      var finalText = pre + fmt(to, dec) + suf;
      if (REDUCE) { el.textContent = finalText; return; }
      var built = buildRoll(el, finalText);
      built.strips.forEach(function (st) { st.style.transition = "none"; st.style.transform = "translateY(0)"; });
      void el.offsetWidth;
      if (G) {
        built.strips.forEach(function (st, k) {
          st.style.transition = "none";
          G.to(st, { y: -(built.digits[k] * 1.2) + "em", duration: 1.1, ease: "expo.out", delay: idx * 0.05 + k * 0.04 });
        });
      } else built.strips.forEach(function (st, k) {
        st.style.transition = "";
        st.style.transitionDelay = (idx * 50 + k * 40) + "ms";
        st.style.transform = "translateY(-" + (built.digits[k] * 1.2) + "em)";
      });
      setTimeout(function () { if (el.isConnected) el.textContent = finalText; }, 1800 + idx * 50 + built.strips.length * 40);
    });
  }
  function stagger(root, sel) {
    var rows = $$(sel, root || document);
    if (G) {
      rows.forEach(function (el) { el.style.animation = "none"; var bar = el.querySelector(".ar-t i"); if (bar) bar.style.animation = "none"; });
      G.fromTo(rows, { autoAlpha: 0, x: -10 }, { autoAlpha: 1, x: 0, duration: 0.55, ease: "power3.out", stagger: 0.06, clearProps: "transform,opacity,visibility" });
      var bars = rows.map(function (el) { return el.querySelector(".ar-t i"); }).filter(Boolean);
      G.fromTo(bars, { scaleX: 0 }, { scaleX: 1, duration: 0.95, ease: "power4.out", stagger: 0.06, clearProps: "transform" });
      return;
    }
    rows.forEach(function (el, i) { el.style.setProperty("--d", (i * 60) + "ms"); el.style.animationDelay = (i * 60) + "ms"; });
  }

  // ---------------- routing
  function currentView() {
    var p = location.pathname.replace(/^\/app\/?/, "").split("/")[0];
    if (p === "weights") return "leaderboard";
    return VIEWS[p] ? p : "overview";
  }
  function moveIndicator() {
    var a = $(".topnav a.active"), ind = $("#navInd");
    if (!a || !ind) return;
    if (G && ind.style.width) {
      G.to(ind, { width: a.offsetWidth, x: a.offsetLeft, duration: 0.5, ease: "power4.out", overwrite: true });
    } else {
      ind.style.width = a.offsetWidth + "px";
      ind.style.setProperty("--x", a.offsetLeft + "px");
      if (G) G.set(ind, { x: a.offsetLeft });
    }
  }
  var lastView = null;
  function show(view, push) {
    var changed = lastView !== null && lastView !== view;
    lastView = view;
    $$(".view").forEach(function (v) { v.hidden = v.getAttribute("data-view") !== view; });
    $$(".topnav a").forEach(function (a) { a.classList.toggle("active", a.getAttribute("data-view") === view); });
    moveIndicator();
    document.title = "Receiva | " + VIEWS[view];
    if (push) history.pushState({}, "", view === "overview" ? "/app" : "/app/" + view);
    if (changed && !REDUCE) {
      var active = $('.view[data-view="' + view + '"]');
      if (G) {
        active.classList.remove("view-enter");
        var parts = Array.prototype.slice.call(active.children);
        G.killTweensOf(parts);
        G.fromTo(parts, { autoAlpha: 0, y: 18 }, { autoAlpha: 1, y: 0, duration: 0.6, ease: "power4.out", stagger: 0.05, clearProps: "transform,opacity,visibility" });
      } else {
        active.classList.remove("view-enter"); void active.offsetWidth; active.classList.add("view-enter");
      }
    }
    load(view);
    window.scrollTo(0, 0);
  }
  window.addEventListener("resize", moveIndicator);
  document.addEventListener("click", function (e) {
    var a = e.target.closest('a[href^="/app"]');
    if (!a || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    var p = a.getAttribute("href").replace(/^\/app\/?/, "").split("/")[0];
    show(p === "weights" ? "leaderboard" : (VIEWS[p] ? p : "overview"), true);
  });
  window.addEventListener("popstate", function () { show(currentView(), false); });

  function updateNetPill(t, dep) {
    $("#netPill").innerHTML = '<span class="dot"></span>Testnet' + (t.block ? " | block " + fmt(t.block) : "") + (dep && dep.netuid !== null && dep.netuid !== undefined ? " | NetUID " + dep.netuid : "");
  }
  function kpi(k, v, s, roll) {
    var t = /[A-Za-z]{3,}/.test(String(v)) ? " text" : "";
    return '<div class="kpi"><span class="k">' + esc(k) + '</span><span class="v' + t + '">' + (roll || esc(v)) + '</span><span class="s">' + s + "</span></div>";
  }


  // ---------------- overview data
  function loadOverview() {
    Promise.all([getJSON("/api/leaderboard"), getJSON("/api/weights"), getJSON("/api/rounds"), getJSON("/api/telemetry"), getJSON("/api/matrix")]).then(function (res) {
      cache.lb = res[0]; cache.w = res[1]; cache.rounds = res[2]; cache.tel = res[3]; cache.mx = res[4];
      renderKpis();
      renderMinerTables();
      renderProof();
      updateNetPill(res[3].telemetry || {}, res[3].deployment || {});
      if (!cache.quotes.length) seedQuotes();
      else { renderQuotesTable(); drawStage(); }
    }).catch(function (e) { console.error(e); });
  }

  function renderKpis() {
    var lb = cache.lb; if (!lb) return;
    var q = cache.selected;
    var active = lb.rows.filter(function (r) { return r.weight > 0; }).length;
    var excluded = lb.rows.length - active;
    var dep = (cache.tel && cache.tel.deployment) || {};
    var html;
    if (q) {
      var c = q.consensus, p = q.packet;
      html = [
        kpi("Default risk", "", "latest consensus, likely " + pct(c.ci_low, 1) + " to " + pct(c.ci_high, 1), rollHTML(c.default_probability * 100, 1, "", "%")),
        kpi("Fair discount", "", "consensus rate for " + esc(p.packet_id), rollHTML(c.fair_discount_bps, 0, "", " bps")),
        kpi("Suggested advance", "", esc(PRODUCT[p.product] || p.product) + ", face value " + esc(p.currency) + " " + fmt(p.face_value, 0), rollHTML(q.implied.advance_amount, 0, p.currency + " ", "")),
        kpi("Active miners", active + " of " + lb.rows.length, excluded + " excluded by originality checks")
      ].join("");
    } else {
      var avg = cache.quotes.length ? cache.quotes.reduce(function (a, x) { return a + x.consensus.fair_discount_bps; }, 0) / cache.quotes.length : null;
      html = [
        kpi("Consensus discount", avg === null ? "..." : "", "average across live quotes this session", avg === null ? null : rollHTML(avg, 0, "", " bps")),
        kpi("Active miners", active + " of " + lb.rows.length, excluded + " excluded by originality checks"),
        kpi("Scored rounds", lb.scored_rounds, "each round checked against realized outcomes"),
        kpi("Network", "Bittensor testnet", dep.netuid !== null && dep.netuid !== undefined ? "Receiva subnet " + dep.netuid : "Receiva subnet awaiting testnet funding")
      ].join("");
    }
    $("#kpis").innerHTML = html;
    animateRolls($("#kpis"));
  }

  function seedQuotes() {
    return getJSON("/api/samples?limit=24").then(function (d) {
      var list = d.samples.slice(0, 10);
      return Promise.all(list.map(function (p) { return postQuote(p).then(function (r) { return r.ok ? r.d : null; }); }));
    }).then(function (qs) {
      cache.quotes = qs.filter(Boolean).sort(function (a, b) { return a.packet.packet_id < b.packet.packet_id ? -1 : 1; });
      if (!cache.selected && cache.quotes.length) cache.selected = cache.quotes[0];
      renderQuotesTable();
      renderKpis();
      drawStage();
      if (cache.selected) renderInspector(cache.selected, null);
    });
  }

  function quickPrice() {
    var btns = [$("#quickBtn")].concat($$("[data-quick]"));
    btns.forEach(function (b) { b.disabled = true; });
    $("#quickBtn").textContent = "Pricing across miners...";
    var t0 = performance.now();
    getJSON("/api/samples?limit=24").then(function (d) {
      var pool = d.samples.filter(function (s) { return s.product === "invoice"; });
      if (!pool.length) pool = d.samples;
      var pick = pool[Math.floor(Math.random() * pool.length)];
      return postQuote(pick);
    }).then(function (r) {
      if (!r.ok) throw new Error("quote failed");
      var q = r.d;
      cache.quotes = [q].concat(cache.quotes.filter(function (x) { return x.packet.packet_id !== q.packet.packet_id; })).slice(0, 14);
      cache.selected = q;
      cache.newId = q.packet.packet_id;
      renderInspector(q, Math.round(performance.now() - t0));
      renderKpis();
      renderQuotesTable();
      drawStage();
    }).catch(function () {
      $("#inspBody").innerHTML = '<div class="insp-empty"><p>Could not reach the network. Try again.</p></div>';
    }).then(function () {
      btns.forEach(function (b) { b.disabled = false; });
      $("#quickBtn").textContent = "Run live invoice quote";
    });
  }

  function agreementRows(q) {
    var maxP = Math.max(0.1, Math.max.apply(null, q.spread.map(function (s) { return s.default_probability; })) * 1.15);
    var cons = Math.min(q.consensus.default_probability / maxP * 100, 100).toFixed(1);
    return q.spread.map(function (s) {
      var zero = s.weight <= 0;
      return '<div class="ar' + (zero ? " excluded" : "") + '"><span class="ar-n">' + esc(s.label) + (zero ? ' <em>excluded</em>' : "") + '</span><span class="ar-t"><i class="' + (zero ? "zero" : "") + '" style="width:' + Math.min(s.default_probability / maxP * 100, 100).toFixed(1) + '%"></i><span class="cons" style="left:' + cons + '%" title="consensus"></span></span><span class="ar-v">' + pct(s.default_probability, 1) + "</span></div>";
    }).join("");
  }

  function renderInspector(q, ms) {
    var p = q.packet, c = q.consensus, rk = riskLevel(c.default_probability);
    $("#inspPacket").textContent = p.packet_id + " | " + (PRODUCT[p.product] || p.product) + " | " + p.currency + " " + fmt(p.face_value, 0);
    $("#inspBody").innerHTML = '<div class="insp">' +
      '<div class="insp-top"><span class="badge ' + rk[1] + '">' + rk[0] + '</span><span class="muted">' + (ms !== null && ms !== undefined ? "answered in " + ms + " ms" : esc(titleCase(p.sector)) + " | " + p.tenor_days + " days") + '</span></div>' +
      '<div class="insp-main"><span class="k">Default risk</span><span class="v">' + rollHTML(c.default_probability * 100, 1, "", "%") + '</span><span class="s">likely range ' + pct(c.ci_low, 1) + " to " + pct(c.ci_high, 1) + '</span></div>' +
      '<div class="insp-grid"><div><span class="k">Fair discount</span><span class="v">' + rollHTML(c.fair_discount_bps, 0, "", " bps") + '</span></div><div><span class="k">Expected settlement</span><span class="v">' + rollHTML(c.expected_days_to_pay, 0, "", " days") + '</span></div><div><span class="k">Suggested advance</span><span class="v">' + rollHTML(q.implied.advance_amount, 0, p.currency + " ", "") + '</span></div></div>' +
      '<div class="agree"><span class="agree-h">Miner agreement, default probability</span>' + agreementRows(q) + "</div></div>";
    animateRolls($("#inspBody"));
    stagger($("#inspBody"), ".ar");
  }

  // ---------------- quotes table
  var quoteF = "all", quoteS = "";
  function renderQuotesTable() {
    var rows = cache.quotes.filter(function (q) {
      var pd = q.consensus.default_probability;
      if (quoteF === "low" && pd >= 0.05) return false;
      if (quoteF === "elevated" && pd < 0.05) return false;
      if (quoteS) {
        var hay = (q.packet.packet_id + " " + q.packet.sector + " " + (PRODUCT[q.packet.product] || "")).toLowerCase();
        if (hay.indexOf(quoteS) < 0) return false;
      }
      return true;
    });
    var html = "<thead><tr><th>Invoice</th><th>Type</th><th>Sector</th><th class='num'>Face value</th><th class='num'>Tenor</th><th class='num'>Default risk</th><th class='num'>Fair discount</th><th class='num'>Expected settlement</th><th class='num'>Suggested advance</th><th>Risk</th></tr></thead><tbody>";
    html += rows.length ? rows.map(function (q) {
      var p = q.packet, c = q.consensus, rk = riskLevel(c.default_probability);
      var sel = cache.selected && cache.selected.packet.packet_id === p.packet_id;
      return '<tr data-id="' + esc(p.packet_id) + '" class="' + (p.packet_id === cache.newId ? "row-in " : "") + '" style="cursor:pointer' + (sel ? ";background:var(--surface-2)" : "") + '"><td class="mono strong">' + esc(p.packet_id) + "</td><td>" + esc(PRODUCT[p.product] || p.product) + "</td><td>" + esc(titleCase(p.sector)) + "</td><td class='num'>" + esc(p.currency) + " " + fmt(p.face_value, 0) + "</td><td class='num'>" + p.tenor_days + " d</td><td class='num'>" + pct(c.default_probability, 1) + "</td><td class='num'>" + fmt(c.fair_discount_bps, 0) + " bps</td><td class='num'>" + fmt(c.expected_days_to_pay, 0) + " d</td><td class='num'>" + esc(p.currency) + " " + fmt(q.implied.advance_amount, 0) + '</td><td><span class="badge ' + rk[1] + '">' + rk[0] + "</span></td></tr>";
    }).join("") : '<tr class="empty-row"><td colspan="10">No quotes match this filter.</td></tr>';
    $("#quotesTable").innerHTML = html + "</tbody>";
    cache.newId = null;
  }
  $("#quotesTable").addEventListener("click", function (e) {
    var tr = e.target.closest("tr[data-id]"); if (!tr) return;
    var q = cache.quotes.filter(function (x) { return x.packet.packet_id === tr.getAttribute("data-id"); })[0];
    if (!q) return;
    cache.selected = q;
    renderInspector(q, null); renderKpis(); renderQuotesTable(); drawStage();
  });
  $("#quoteFilter").addEventListener("click", function (e) {
    var b = e.target.closest("button"); if (!b) return;
    quoteF = b.getAttribute("data-f");
    $$("#quoteFilter button").forEach(function (x) { x.classList.toggle("on", x === b); });
    renderQuotesTable();
  });
  $("#quoteSearch").addEventListener("input", function (e) { quoteS = e.target.value.trim().toLowerCase(); renderQuotesTable(); });


  // ---------------- miner tables
  var minerState = { t1: { f: "all", s: "" }, t2: { f: "all", s: "" } };
  function minerStatus(r) {
    if (r.weight > 0) return '<span class="status active">Active</span>';
    return '<span class="status excluded">' + (r.copied_from ? "Excluded, copycat" : "Excluded, constant") + "</span>";
  }
  function renderMinerTable(tableSel, st) {
    var lb = cache.lb; if (!lb || !$(tableSel)) return;
    var rows = lb.rows.filter(function (r) {
      if (st.f === "active" && r.weight <= 0) return false;
      if (st.f === "excluded" && r.weight > 0) return false;
      if (st.s && (r.label + " uid " + r.uid + " " + r.strategy).toLowerCase().indexOf(st.s) < 0) return false;
      return true;
    });
    var html = "<thead><tr><th class='num'>Rank</th><th>Miner</th><th class='num'>Brier</th><th class='num'>Log loss</th><th class='num'>ECE</th><th class='num'>Originality</th><th class='num'>Copy score</th><th class='num'>Weight</th><th>Status</th></tr></thead><tbody>";
    html += rows.length ? rows.map(function (r) {
      return "<tr><td class='num'>" + r.rank + "</td><td class='strong'>" + esc(r.label) + "<small class='mono'>uid " + r.uid + " | " + esc(short(r.hotkey)) + "</small></td><td class='num'>" + r.brier.toFixed(4) + "</td><td class='num'>" + r.log_loss.toFixed(4) + "</td><td class='num'>" + r.ece.toFixed(4) + "</td><td class='num'>" + r.originality.toFixed(3) + "</td><td class='num'>" + r.copy_score.toFixed(3) + '</td><td class="num"><span class="wcell"><span class="t"><i style="width:' + (r.weight * 100).toFixed(1) + '%"></i></span><span>' + pct(r.weight, 1) + "</span></span></td><td>" + minerStatus(r) + "</td></tr>";
    }).join("") : '<tr class="empty-row"><td colspan="9">No miners match this filter.</td></tr>';
    $(tableSel).innerHTML = html + "</tbody>";
  }
  function renderMinerTables() { renderMinerTable("#minerTable", minerState.t1); renderMinerTable("#minerTable2", minerState.t2); }
  function bindMinerTools(filterSel, searchSel, key, tableSel) {
    $(filterSel).addEventListener("click", function (e) {
      var b = e.target.closest("button"); if (!b) return;
      minerState[key].f = b.getAttribute("data-f");
      $$(filterSel + " button").forEach(function (x) { x.classList.toggle("on", x === b); });
      renderMinerTable(tableSel, minerState[key]);
    });
    $(searchSel).addEventListener("input", function (e) { minerState[key].s = e.target.value.trim().toLowerCase(); renderMinerTable(tableSel, minerState[key]); });
  }
  bindMinerTools("#minerFilter", "#minerSearch", "t1", "#minerTable");
  bindMinerTools("#minerFilter2", "#minerSearch2", "t2", "#minerTable2");

  // ---------------- technical proof
  function renderMatrix(host, ids, M, labels) {
    if (!host) return;
    var cols = "70px repeat(" + ids.length + ", minmax(40px, 1fr))";
    var html = '<div style="display:grid;grid-template-columns:' + cols + ';gap:4px">';
    html += '<div class="h"></div>' + ids.map(function (id, i) { return '<div class="h">uid ' + i + "</div>"; }).join("");
    ids.forEach(function (id, i) {
      html += '<div class="r">uid ' + i + "</div>";
      ids.forEach(function (jd, j) {
        var v = M[i][j];
        var bg = i === j ? "var(--surface-2)" : "color-mix(in srgb, var(--text) " + (Math.max(v, 0) * 85).toFixed(0) + "%, var(--surface))";
        var color = i !== j && v > 0.6 ? "var(--bg)" : "var(--text)";
        html += '<div class="cell" style="background:' + bg + ";color:" + color + '" title="' + esc(labels[id] || id) + " vs " + esc(labels[jd] || jd) + '">' + (i === j ? "" : Number(v).toFixed(2)) + "</div>";
      });
    });
    host.innerHTML = html + "</div>";
  }
  function renderProof() {
    var lb = cache.lb, w = cache.w, mx = cache.mx, rd = cache.rounds;
    var t = (cache.tel && cache.tel.telemetry) || {}, dep = (cache.tel && cache.tel.deployment) || {};
    var byUid = lb.rows.slice().sort(function (a, b) { return a.uid - b.uid; });
    $("#proofKpis").innerHTML = [
      kpi("Receiva NetUID", dep.netuid !== null && dep.netuid !== undefined ? dep.netuid : "Pending", esc((dep.status || "").replace(/_/g, " "))),
      kpi("Testnet block", t.block ? fmt(t.block) : "n/a", t.stale ? "cached" : "live"),
      kpi("Best Brier score", Math.min.apply(null, lb.rows.filter(function (r) { return r.weight > 0; }).map(function (r) { return r.brier; })).toFixed(4), "lower is better"),
      kpi("Subnet registration cost", t.subnet_registration_cost_tao !== undefined && t.subnet_registration_cost_tao !== null ? fmt(t.subnet_registration_cost_tao, 3) + " tTAO" : "n/a", "current burn")
    ].join("");
    var last = w.rounds[w.rounds.length - 1] || { ema_weights: {} };
    $("#proofWeights").innerHTML = byUid.map(function (r) {
      var v = last.ema_weights[r.miner_id] || 0;
      return '<div class="wrow"><div class="n">uid ' + r.uid + " " + esc(r.label) + '</div><div class="t"><i style="width:' + (v * 100).toFixed(1) + '%"></i></div><div class="v">' + v.toFixed(4) + "</div></div>";
    }).join("");
    renderMatrix($("#proofMatrix"), mx.ids, mx.fingerprint, mx.labels);
    $("#proofMetrics").innerHTML = "<thead><tr><th>Miner</th><th class='num'>Brier</th><th class='num'>Log loss</th><th class='num'>Pinball days</th><th class='num'>ECE</th><th class='num'>Originality</th><th class='num'>Copy score</th><th class='num'>Weight</th></tr></thead><tbody>" +
      byUid.map(function (r) { return "<tr><td>uid " + r.uid + " " + esc(r.label) + "</td><td class='num'>" + r.brier.toFixed(4) + "</td><td class='num'>" + r.log_loss.toFixed(4) + "</td><td class='num'>" + r.pinball_days.toFixed(4) + "</td><td class='num'>" + r.ece.toFixed(4) + "</td><td class='num'>" + r.originality.toFixed(3) + "</td><td class='num'>" + r.copy_score.toFixed(3) + "</td><td class='num'>" + r.weight.toFixed(4) + "</td></tr>"; }).join("") + "</tbody>";
    $("#roundTable").innerHTML = "<thead><tr><th>Round</th><th class='num'>Tasks</th><th class='num'>Default rate</th>" +
      byUid.map(function (r) { return "<th class='num'>uid " + r.uid + " weight</th>"; }).join("") + "</tr></thead><tbody>" +
      rd.rounds.map(function (r) {
        return "<tr><td class='mono'>" + esc(r.round_id) + "</td><td class='num'>" + r.tasks + "</td><td class='num'>" + pct(r.default_rate, 1) + "</td>" +
          byUid.map(function (m) { return "<td class='num'>" + (r.weights[m.miner_id] || 0).toFixed(4) + "</td>"; }).join("") + "</tr>";
      }).join("") + "</tbody>";
  }

  // ---------------- SVG stage chart
  var chartMode = "discount";
  function svgEl(n, attrs) { var e = document.createElementNS(SVGNS, n); for (var k in attrs) e.setAttribute(k, attrs[k]); return e; }
  function placeTip(tip, wrap, x, y, html) {
    tip.innerHTML = html; tip.hidden = false;
    var W = wrap.clientWidth;
    tip.style.left = Math.max(100, Math.min(W - 100, x)) + "px";
    tip.style.top = Math.max(80, y) + "px";
  }
  function drawStage() {
    var svg = $("#stageChart"), wrap = $("#chartWrap"), tip = $("#chartTip");
    if (!svg || !cache.quotes.length) return;
    tip.hidden = true;
    var W = wrap.clientWidth || 700, H = wrap.clientHeight || 340;
    svg.setAttribute("viewBox", "0 0 " + W + " " + H);
    svg.innerHTML = "";
    if (chartMode === "discount") drawDiscount(svg, wrap, tip, W, H); else drawSpread(svg, wrap, tip, W, H);
  }
  function smoothPath(pts) {
    if (pts.length < 2) return "";
    var d = "M" + pts[0][0].toFixed(1) + "," + pts[0][1].toFixed(1);
    for (var i = 0; i < pts.length - 1; i++) {
      var p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      var c1x = p1[0] + (p2[0] - p0[0]) / 6, c1y = p1[1] + (p2[1] - p0[1]) / 6;
      var c2x = p2[0] - (p3[0] - p1[0]) / 6, c2y = p2[1] - (p3[1] - p1[1]) / 6;
      d += " C" + c1x.toFixed(1) + "," + c1y.toFixed(1) + " " + c2x.toFixed(1) + "," + c2y.toFixed(1) + " " + p2[0].toFixed(1) + "," + p2[1].toFixed(1);
    }
    return d;
  }
  function drawDiscount(svg, wrap, tip, W, H) {
    var d = svgEl("defs", {});
    d.innerHTML = '<linearGradient id="areaFade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity=".22"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient>';
    svg.appendChild(d);
    $("#chartTitle").textContent = "Consensus discount and calibration";
    $("#chartSub").textContent = "Fair discount of each held-out invoice, ordered by invoice id, with the 80% default risk band (right axis)";
    $("#chartLegend").innerHTML = '<span><i></i>Consensus fair discount (bps)</span><span><i class="band"></i>80% default risk band</span><span><i class="dot"></i>Selected invoice</span>';
    var qs = cache.quotes.slice().sort(function (a, b) { return a.packet.packet_id < b.packet.packet_id ? -1 : 1; });
    var padL = 52, padR = 48, padT = 18, padB = 38;
    var maxB = Math.max.apply(null, qs.map(function (q) { return q.consensus.fair_discount_bps; }));
    var top = Math.ceil(maxB * 1.15 / 100) * 100 || 100;
    var n = qs.length;
    var x = function (i) { return padL + (n <= 1 ? 0 : i * (W - padL - padR) / (n - 1)); };
    var y = function (v) { return padT + (1 - v / top) * (H - padT - padB); };
    var maxP = Math.max(0.05, Math.max.apply(null, qs.map(function (q) { return q.consensus.ci_high; })) * 1.15);
    maxP = Math.min(1, Math.ceil(maxP * 20) / 20);
    var y2 = function (p) { return padT + (1 - Math.min(p, maxP) / maxP) * (H - padT - padB); };
    var g = svgEl("g", { "class": "grid" });
    for (var k = 0; k <= 4; k++) {
      var v = top * k / 4, yy = y(v);
      g.appendChild(svgEl("line", { x1: padL, x2: W - padR, y1: yy, y2: yy }));
      var tx = svgEl("text", { x: padL - 10, y: yy + 4, "text-anchor": "end", fill: "var(--text-3)", "font-size": 11, "font-family": "Geist Mono, monospace" }); tx.textContent = fmt(v, 0); g.appendChild(tx);
      var tr = svgEl("text", { x: W - padR + 10, y: yy + 4, "text-anchor": "start", fill: "var(--text-3)", "font-size": 11, "font-family": "Geist Mono, monospace" }); tr.textContent = (maxP * 100 * k / 4).toFixed(maxP < 0.2 ? 1 : 0) + "%"; g.appendChild(tr);
    }
    var unit = svgEl("text", { x: padL - 10, y: padT - 6, "text-anchor": "end", fill: "var(--text-3)", "font-size": 10.5, "font-family": "Geist Mono, monospace" }); unit.textContent = "bps"; g.appendChild(unit);
    var unit2 = svgEl("text", { x: W - padR + 10, y: padT - 6, "text-anchor": "start", fill: "var(--text-3)", "font-size": 10.5, "font-family": "Geist Mono, monospace" }); unit2.textContent = "risk"; g.appendChild(unit2);
    svg.appendChild(g);
    var bandTop = smoothPath(qs.map(function (q, i) { return [x(i), y2(q.consensus.ci_high)]; }));
    var bandBot = smoothPath(qs.map(function (q, i) { return [x(i), y2(q.consensus.ci_low)]; }).reverse()).replace(/^M/, "L");
    svg.appendChild(svgEl("path", { "class": "band fade-in", d: bandTop + " " + bandBot + " Z" }));
    var pts = qs.map(function (q, i) { return [x(i), y(q.consensus.fair_discount_bps)]; });
    var dPath = smoothPath(pts);
    svg.appendChild(svgEl("path", { "class": "area fade-in", d: dPath + " L" + pts[n - 1][0].toFixed(1) + "," + y(0) + " L" + pts[0][0].toFixed(1) + "," + y(0) + " Z" }));
    var path = svgEl("path", { "class": "ln draw", d: dPath });
    svg.appendChild(path);
    if (path.getTotalLength) path.style.setProperty("--len", path.getTotalLength().toFixed(0));
    qs.forEach(function (q, i) {
      var lab = svgEl("text", { x: x(i), y: H - 14, "text-anchor": "middle", fill: "var(--text-3)", "font-size": 11, "font-family": "Geist Mono, monospace" });
      lab.textContent = W < 520 && i % 2 ? "" : q.packet.packet_id.replace("rcv_", "");
      svg.appendChild(lab);
      var sel = cache.selected && cache.selected.packet.packet_id === q.packet.packet_id;
      svg.appendChild(svgEl("circle", { "class": "pt" + (sel ? " sel" : ""), cx: x(i), cy: y(q.consensus.fair_discount_bps), r: sel ? 5.5 : 3.5 }));
    });
    var cross = svgEl("line", { "class": "cross", y1: padT, y2: H - padB, x1: -10, x2: -10, visibility: "hidden" });
    svg.appendChild(cross);
    var hit = svgEl("rect", { "class": "hit", x: padL - 20, y: 0, width: W - padL - padR + 40, height: H });
    svg.appendChild(hit);
    function idx(e) {
      var r = svg.getBoundingClientRect();
      var px = (e.clientX - r.left) * (W / r.width);
      return Math.max(0, Math.min(n - 1, Math.round((px - padL) / ((W - padL - padR) / Math.max(n - 1, 1)))));
    }
    hit.addEventListener("pointermove", function (e) {
      var i = idx(e), q = qs[i], c = q.consensus, r = svg.getBoundingClientRect();
      cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.setAttribute("visibility", "visible");
      placeTip(tip, wrap, x(i) * (r.width / W), y(c.fair_discount_bps) * (r.height / H),
        "<b>" + esc(q.packet.packet_id) + " | " + esc(titleCase(q.packet.sector)) + "</b><div><span>Fair discount</span><span>" + fmt(c.fair_discount_bps, 0) + " bps</span></div><div><span>Default risk</span><span>" + pct(c.default_probability, 1) + "</span></div><div><span>80% band</span><span>" + pct(c.ci_low, 1) + " to " + pct(c.ci_high, 1) + "</span></div><div><span>Face value</span><span>" + esc(q.packet.currency) + " " + fmt(q.packet.face_value, 0) + "</span></div>");
    });
    hit.addEventListener("pointerleave", function () { tip.hidden = true; cross.setAttribute("visibility", "hidden"); });
    hit.addEventListener("click", function (e) {
      cache.selected = qs[idx(e)]; renderInspector(cache.selected, null); renderKpis(); renderQuotesTable(); drawStage();
    });
  }


  function drawSpread(svg, wrap, tip, W, H) {
    var q = cache.selected || cache.quotes[0];
    $("#chartTitle").textContent = "Miner spread vs consensus";
    $("#chartSub").textContent = q.packet.packet_id + " | " + (PRODUCT[q.packet.product] || q.packet.product) + " | " + q.packet.currency + " " + fmt(q.packet.face_value, 0);
    $("#chartLegend").innerHTML = '<span><i class="dot"></i>Miner default probability</span><span><i class="dash"></i>80% confidence interval and consensus</span><span><i class="excl"></i>Excluded miner</span>';
    var rows = q.spread.slice().sort(function (a, b) { return a.uid - b.uid; });
    var padL = W < 520 ? 44 : 210, padR = 30, padT = 34, padB = 34;
    var maxP = Math.max(0.1, Math.max.apply(null, rows.map(function (s) { return Math.max(s.ci_high, s.default_probability); })) * 1.12);
    maxP = Math.min(1, Math.ceil(maxP * 10) / 10);
    var x = function (p) { return padL + (Math.min(p, maxP) / maxP) * (W - padL - padR); };
    var rowH = (H - padT - padB) / rows.length;
    var g = svgEl("g", { "class": "grid" });
    for (var k = 0; k <= 4; k++) {
      var v = maxP * k / 4, xx = x(v);
      g.appendChild(svgEl("line", { x1: xx, x2: xx, y1: padT - 8, y2: H - padB }));
      var tx = svgEl("text", { x: xx, y: H - 12, "text-anchor": "middle", fill: "var(--text-3)", "font-size": 11, "font-family": "Geist Mono, monospace" }); tx.textContent = Math.round(v * 100) + "%"; g.appendChild(tx);
    }
    svg.appendChild(g);
    rows.forEach(function (s, i) {
      var cy = padT + rowH * i + rowH / 2;
      var zero = s.weight <= 0;
      var name = svgEl("text", { x: padL - 14, y: cy + 4, "text-anchor": "end", "font-size": W < 520 ? "11" : "12.5", fill: zero ? "var(--text-3)" : "var(--text-2)", "font-family": "Geist, sans-serif" });
      name.textContent = W < 520 ? "uid " + s.uid : "uid " + s.uid + "   " + s.label;
      svg.appendChild(name);
      svg.appendChild(svgEl("line", { x1: padL, x2: W - padR, y1: cy, y2: cy, stroke: "var(--line)" }));
      svg.appendChild(svgEl("line", { "class": "range fade-in", x1: x(s.ci_low), x2: x(s.ci_high), y1: cy, y2: cy }));
      [s.ci_low, s.ci_high].forEach(function (p) { svg.appendChild(svgEl("line", { "class": "range fade-in", x1: x(p), x2: x(p), y1: cy - 6, y2: cy + 6 })); });
      var dot = svgEl("circle", { cx: x(s.default_probability), cy: cy, r: 6.5, fill: zero ? "var(--bad)" : "var(--text)", stroke: "var(--surface)", "stroke-width": 2, "class": "fade-in" });
      svg.appendChild(dot);
      var hit = svgEl("rect", { "class": "hit", x: padL, y: cy - rowH / 2, width: W - padL - padR, height: rowH });
      svg.appendChild(hit);
      function showTip() {
        var r = svg.getBoundingClientRect();
        placeTip(tip, wrap, x(s.default_probability) * (r.width / W), (cy - 8) * (r.height / H),
          "<b>uid " + s.uid + " " + esc(s.label) + (zero ? " (excluded)" : "") + "</b><div><span>Default probability</span><span>" + pct(s.default_probability, 2) + "</span></div><div><span>80% interval</span><span>" + pct(s.ci_low, 1) + " to " + pct(s.ci_high, 1) + "</span></div><div><span>Fair discount</span><span>" + fmt(s.fair_discount_bps, 0) + " bps</span></div><div><span>Weight</span><span>" + s.weight.toFixed(4) + "</span></div>");
      }
      hit.addEventListener("pointermove", showTip);
      dot.addEventListener("pointermove", showTip);
      hit.addEventListener("pointerleave", function () { tip.hidden = true; });
    });
    var cx = x(q.consensus.default_probability);
    svg.appendChild(svgEl("line", { "class": "cons-line fade-in", x1: cx, x2: cx, y1: padT - 14, y2: H - padB }));
    var cl = svgEl("text", { x: cx + 6, y: padT - 18, "font-size": "11.5", fill: "var(--text)", "font-family": "Geist Mono, monospace" });
    cl.textContent = "consensus " + pct(q.consensus.default_probability, 1);
    if (cx > W - 150) { cl.setAttribute("text-anchor", "end"); cl.setAttribute("x", cx - 6); }
    svg.appendChild(cl);
  }
  $("#chartMode").addEventListener("click", function (e) {
    var b = e.target.closest("button"); if (!b) return;
    chartMode = b.getAttribute("data-mode");
    $$("#chartMode button").forEach(function (x) { var on = x === b; x.classList.toggle("on", on); x.setAttribute("aria-selected", on ? "true" : "false"); });
    drawStage();
  });
  var rz; window.addEventListener("resize", function () { clearTimeout(rz); rz = setTimeout(function () { drawStage(); drawHistory(); }, 120); });
  window.addEventListener("receiva:theme", function () { drawStage(); drawHistory(); renderMinerTables(); });

  // ---------------- price invoice
  var FIELDS = [
    ["product", "Product", "select", ["invoice", "sme_credit", "collateralized_debt"]],
    ["sector", "Sector", "select", ["agriculture", "construction", "energy", "healthcare_supply", "logistics", "manufacturing", "retail", "technology", "wholesale"]],
    ["face_value", "Face value", "number"],
    ["currency", "Currency", "select", ["USD", "EUR", "GBP", "NGN"]],
    ["tenor_days", "Tenor (days)", "number"],
    ["obligor_revenue_kusd", "Obligor revenue (k USD)", "number"],
    ["obligor_leverage", "Leverage (debt / EBITDA)", "number"],
    ["obligor_current_ratio", "Current ratio", "number"],
    ["obligor_dso_days", "Obligor DSO (days)", "number"],
    ["historical_on_time_ratio", "Historical on time ratio", "number"],
    ["prior_defaults", "Prior defaults", "number"],
    ["relationship_months", "Relationship (months)", "number"],
    ["collateral_coverage", "Collateral coverage", "number"],
    ["aging_current", "Aging: current", "number"],
    ["aging_1_30", "Aging: 1 to 30", "number"],
    ["aging_31_60", "Aging: 31 to 60", "number"],
    ["aging_61_90", "Aging: 61 to 90", "number"],
    ["aging_90_plus", "Aging: 90 plus", "number"]
  ];
  var currentPacket = null;
  function buildForm() {
    $("#fields").innerHTML = FIELDS.map(function (f) {
      var input = f[2] === "select"
        ? '<select id="f_' + f[0] + '">' + f[3].map(function (o) { return '<option value="' + o + '">' + o.replace(/_/g, " ") + "</option>"; }).join("") + "</select>"
        : '<input id="f_' + f[0] + '" type="number" step="any" />';
      return '<div class="field"><label for="f_' + f[0] + '">' + f[1] + "</label>" + input + "</div>";
    }).join("");
  }
  function cleanNum(v) { if (typeof v !== "number" || !isFinite(v)) return v; return String(Math.round(v * 10000) / 10000); }
  function fillForm(p) { currentPacket = p; FIELDS.forEach(function (f) { var el = $("#f_" + f[0]); if (el) el.value = f[2] === "select" ? p[f[0]] : cleanNum(p[f[0]]); }); }
  function readForm() {
    var p = { packet_id: (currentPacket && currentPacket.packet_id) || "custom_packet" };
    FIELDS.forEach(function (f) { var el = $("#f_" + f[0]); p[f[0]] = f[2] === "select" ? el.value : Number(el.value); });
    var keys = ["aging_current", "aging_1_30", "aging_31_60", "aging_61_90", "aging_90_plus"];
    var s = keys.reduce(function (a, k) { return a + p[k]; }, 0);
    if (s > 0) keys.forEach(function (k) { p[k] = p[k] / s; });
    return p;
  }
  function loadSample() {
    return getJSON("/api/samples?limit=24").then(function (d) {
      var pool = d.samples.filter(function (s) { return s.product === "invoice"; });
      var src = pool.length ? pool : d.samples;
      var p = src[Math.floor(Math.random() * src.length)];
      fillForm(p);
      return p;
    });
  }
  function submitQuote() {
    var btn = $("#quoteBtn"); btn.disabled = true; btn.textContent = "Pricing across miners...";
    return postQuote(readForm()).then(function (res) {
      if (!res.ok) { $("#consensusPanel").innerHTML = '<div class="insp-empty"><p>This invoice is not valid. Check the fields and try again.</p></div>'; return; }
      renderQuote(res.d);
    }).finally(function () { btn.disabled = false; btn.textContent = "Request consensus quote"; });
  }
  function renderQuote(q) {
    var c = q.consensus, p = q.packet, rk = riskLevel(c.default_probability);
    $("#consensusPanel").innerHTML = '<div class="insp">' +
      '<div class="insp-top"><span class="badge ' + rk[1] + '">' + rk[0] + '</span><span class="muted mono">' + esc(p.packet_id) + "</span></div>" +
      '<div class="insp-main"><span class="k">Default risk</span><span class="v">' + rollHTML(c.default_probability * 100, 2, "", "%") + '</span><span class="s">80% interval ' + pct(c.ci_low, 1) + " to " + pct(c.ci_high, 1) + " | miner disagreement " + pct(c.disagreement, 2) + '</span></div>' +
      '<div class="insp-grid"><div><span class="k">Fair discount</span><span class="v">' + rollHTML(c.fair_discount_bps, 0, "", " bps") + '</span></div><div><span class="k">Expected settlement</span><span class="v">' + rollHTML(c.expected_days_to_pay, 1, "", " days") + '</span></div><div><span class="k">Suggested advance</span><span class="v">' + rollHTML(q.implied.advance_amount, 0, p.currency + " ", "") + '</span></div></div>' +
      '<div class="insp-grid"><div><span class="k">Expected loss</span><span class="v">' + rollHTML(q.implied.expected_loss, 0, p.currency + " ", "") + '</span></div><div><span class="k">Loss given default</span><span class="v">' + rollHTML(q.implied.loss_given_default * 100, 1, "", "%") + '</span></div><div><span class="k">Face value</span><span class="v">' + esc(p.currency) + " " + fmt(p.face_value, 0) + "</span></div></div></div>";
    $("#spread").innerHTML = agreementRows(q) + '<p class="note">Bars show each miner\'s default probability. The vertical marker is the weighted consensus. Excluded miners carry zero weight.</p>';
    $("#quoteProofTable").innerHTML = "<thead><tr><th>Miner</th><th class='num'>Weight</th><th class='num'>Default probability</th><th class='num'>Days</th><th class='num'>Discount</th><th>Model commitment</th></tr></thead><tbody>" +
      q.spread.map(function (s) { return "<tr><td>uid " + s.uid + " " + esc(s.label) + "</td><td class='num'>" + s.weight.toFixed(4) + "</td><td class='num'>" + pct(s.default_probability, 2) + "</td><td class='num'>" + fmt(s.expected_days_to_pay, 1) + "</td><td class='num'>" + fmt(s.fair_discount_bps, 0) + " bps</td><td class='mono'>" + esc(short(s.model_commitment_hash)) + "</td></tr>"; }).join("") +
      "</tbody><caption style='caption-side:bottom;text-align:left;padding:12px 24px;color:var(--text-3);font-size:12.5px'>Weighted by round " + esc(q.weights_round || "") + "</caption>";
    animateRolls($("#consensusPanel"));
    stagger($("#spread"), ".ar");
  }
  function loadQuoteView() {
    if (!$("#fields").children.length) buildForm();
    if (!currentPacket) loadSample().then(submitQuote);
  }
  $("#loadSample").addEventListener("click", function () { loadSample().then(submitQuote); });
  $("#quoteForm").addEventListener("submit", function (e) { e.preventDefault(); submitQuote(); });


  // ---------------- miners view
  function drawHistory() {
    var svg = $("#weightsHistory"), wrap = $("#histWrap"), tip = $("#histTip");
    var w = cache.w; if (!svg || !w) return;
    tip.hidden = true;
    var W = wrap.clientWidth || 900, H = wrap.clientHeight || 320;
    svg.setAttribute("viewBox", "0 0 " + W + " " + H);
    svg.innerHTML = "";
    var miners = w.miners.slice().sort(function (a, b) { return a.uid - b.uid; });
    var rounds = w.rounds, n = rounds.length;
    var padL = 48, padR = 16, padT = 14, padB = 32;
    var x = function (i) { return padL + (n <= 1 ? 0 : i * (W - padL - padR) / (n - 1)); };
    var y = function (v) { return padT + (1 - v / 0.6) * (H - padT - padB); };
    var g = svgEl("g", { "class": "grid" });
    [0, 0.15, 0.3, 0.45, 0.6].forEach(function (v) {
      g.appendChild(svgEl("line", { x1: padL, x2: W - padR, y1: y(v), y2: y(v) }));
      var t = svgEl("text", { x: padL - 8, y: y(v) + 4, "text-anchor": "end", fill: "var(--text-3)", "font-size": 11, "font-family": "Geist Mono, monospace" }); t.textContent = Math.round(v * 100) + "%"; g.appendChild(t);
    });
    rounds.forEach(function (r, i) { var t = svgEl("text", { x: x(i), y: H - 10, "text-anchor": "middle", fill: "var(--text-3)", "font-size": 11, "font-family": "Geist Mono, monospace" }); t.textContent = "R" + (i + 1); g.appendChild(t); });
    svg.appendChild(g);
    var shades = document.documentElement.getAttribute("data-theme") === "light" ? ["#0A0A0B", "#52525B", "#8A8A93", "#3F3F46", "#A1A1AA", "#C4C4CC"] : ["#F5F5F7", "#A1A1AA", "#71717A", "#D4D4D8", "#52525B", "#3F3F46"];
    var dashes = ["", "6 4", "2 3", "10 4 2 4", "1 4", "8 3"];
    miners.forEach(function (m, k) {
      var d = rounds.map(function (r, i) { return (i ? "L" : "M") + x(i).toFixed(1) + "," + y(r.ema_weights[m.miner_id] || 0).toFixed(1); }).join(" ");
      var p = svgEl("path", { d: d, fill: "none", stroke: shades[k % 6], "stroke-width": 2, "class": dashes[k % 6] ? "fade-in" : "draw" });
      if (dashes[k % 6]) p.setAttribute("stroke-dasharray", dashes[k % 6]);
      svg.appendChild(p);
      if (!dashes[k % 6] && p.getTotalLength) p.style.setProperty("--len", p.getTotalLength().toFixed(0));
    });
    var cross = svgEl("line", { "class": "cross", y1: padT, y2: H - padB, visibility: "hidden" });
    svg.appendChild(cross);
    var hit = svgEl("rect", { "class": "hit", x: padL - 10, y: 0, width: W - padL - padR + 20, height: H });
    svg.appendChild(hit);
    hit.addEventListener("pointermove", function (e) {
      var r = svg.getBoundingClientRect();
      var px = (e.clientX - r.left) * (W / r.width);
      var i = Math.max(0, Math.min(n - 1, Math.round((px - padL) / ((W - padL - padR) / Math.max(n - 1, 1)))));
      cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.setAttribute("visibility", "visible");
      placeTip(tip, wrap, x(i) * (r.width / W), padT + 90, "<b>Round " + (i + 1) + "</b>" + miners.map(function (m) { return "<div><span>uid " + m.uid + " " + esc(m.label) + "</span><span>" + pct(rounds[i].ema_weights[m.miner_id] || 0, 1) + "</span></div>"; }).join(""));
    });
    hit.addEventListener("pointerleave", function () { tip.hidden = true; cross.setAttribute("visibility", "hidden"); });
    $("#histLegend").innerHTML = miners.map(function (m, k) { return '<span><i style="border-color:' + shades[k % 6] + ";border-top-style:" + (dashes[k % 6] ? "dashed" : "solid") + '"></i>uid ' + m.uid + " " + esc(m.label) + "</span>"; }).join("");
  }
  function loadMiners() {
    Promise.all([getJSON("/api/weights"), getJSON("/api/matrix"), getJSON("/api/leaderboard")]).then(function (res) {
      var w = res[0], mx = res[1], lb = res[2];
      cache.w = w; cache.lb = lb;
      var rows = lb.rows.slice().sort(function (a, b) { return a.uid - b.uid; });
      var last = w.rounds[w.rounds.length - 1] || { ema_weights: {} };
      $("#weightsRound").textContent = "Validator weights from round " + (last.round_id || "");
      renderMinerTable("#minerTable2", minerState.t2);
      drawHistory();
      renderMatrix($("#matrix"), mx.ids, mx.fingerprint, mx.labels);
      var times = mx.commit_times || {};
      var maxT = Math.max.apply(null, Object.keys(times).map(function (k) { return times[k]; }).concat([0.001]));
      $("#timing").innerHTML = rows.map(function (r) {
        var t = times[r.miner_id];
        return '<div class="wrow"><div class="n">uid ' + r.uid + " " + esc(r.label) + '</div><div class="t"><i style="width:' + (t === undefined ? 0 : (t / maxT) * 100).toFixed(1) + '%"></i></div><div class="v">' + (t === undefined ? "n/a" : t.toFixed(3) + "s") + "</div></div>";
      }).join("");
    });
  }

  // ---------------- network
  function loadNetwork() {
    getJSON("/api/telemetry").then(function (d) {
      var t = d.telemetry || {}, dep = d.deployment || {};
      updateNetPill(t, dep);
      $("#netKpis").innerHTML = [
        kpi("Testnet block", t.block ? fmt(t.block) : "n/a", t.stale ? "cached" : "live"),
        kpi("Subnets on testnet", t.subnet_count !== undefined ? fmt(t.subnet_count) : "n/a", "registered on Bittensor testnet"),
        kpi("Receiva NetUID", dep.netuid !== null && dep.netuid !== undefined ? dep.netuid : "Pending", esc((dep.status || "").replace(/_/g, " "))),
        kpi("Subnet registration cost", t.subnet_registration_cost_tao !== undefined && t.subnet_registration_cost_tao !== null ? fmt(t.subnet_registration_cost_tao, 3) + " tTAO" : "n/a", "current burn")
      ].join("");
      var hk = dep.hotkeys || {};
      $("#deployBox").innerHTML = [
        ["Status", (dep.status || "unknown").replace(/_/g, " ")],
        ["Network", dep.network || "test"],
        ["Owner coldkey", dep.owner_coldkey || ""],
        ["Minimum test TAO needed", dep.minimum_test_tao_needed !== undefined ? dep.minimum_test_tao_needed : ""]
      ].map(function (r) { return '<div><span class="k">' + esc(r[0]) + '</span><span class="v mono">' + esc(r[1]) + "</span></div>"; }).join("");
      $("#keysTable").innerHTML = "<thead><tr><th>Role</th><th>Hotkey</th></tr></thead><tbody>" + Object.keys(hk).map(function (k) { return "<tr><td>" + esc(k) + "</td><td class='mono' title='" + esc(hk[k]) + "'>" + esc(short(hk[k])) + "</td></tr>"; }).join("") + "</tbody>";
      var mg = t.metagraph || (dep.netuid !== null && dep.netuid !== undefined ? t.receiva_metagraph : null);
      if (mg && mg.neurons) {
        $("#mgNote").textContent = "NetUID " + mg.netuid;
        $("#mgTable").innerHTML = "<thead><tr><th class='num'>UID</th><th>Hotkey</th><th>Validator permit</th><th class='num'>Incentive</th><th class='num'>Dividends</th><th class='num'>Stake</th></tr></thead><tbody>" +
          mg.neurons.map(function (n) { return "<tr><td class='num'>" + n.uid + "</td><td class='mono'>" + esc(short(n.hotkey)) + "</td><td>" + (n.validator_permit ? "yes" : "no") + "</td><td class='num'>" + n.incentive + "</td><td class='num'>" + n.dividends + "</td><td class='num'>" + n.stake + "</td></tr>"; }).join("") + "</tbody>";
      } else {
        $("#mgNote").textContent = "Available once the Receiva subnet is registered on testnet";
        $("#mgTable").innerHTML = '<tbody><tr class="empty-row"><td>No metagraph yet. The subnet is awaiting testnet funding.</td></tr></tbody>';
      }
    });
  }
  $("#refreshNet").addEventListener("click", loadNetwork);

  function load(view) {
    ({ overview: loadOverview, quote: loadQuoteView, leaderboard: loadMiners, network: loadNetwork })[view]();
  }

  // ---------------- onboarding walkthrough (4 pages, horizontal slide)
  var OB_KEY = "receiva-onboarded", WS_KEY = "receiva-workspace";
  var OB_LAST = 3;
  var step = 0, role = "Lender";
  function ws() { try { return JSON.parse(localStorage.getItem(WS_KEY) || "null"); } catch (e) { return null; } }
  function applyWs() {
    var w = ws() || { name: "Underwriting desk", role: "Lender" };
    $("#wsName").textContent = w.name; $("#wsRole").textContent = w.role;
    $("#avatar").textContent = w.name.split(/\s+/).map(function (x) { return x[0]; }).join("").slice(0, 2).toUpperCase();
    var g = $("#wsGreeting"); if (g) g.textContent = w.role + " workspace";
  }
  function obShow(i) {
    step = i;
    var track = $("#obTrack");
    if (G) { track.style.transition = "none"; G.to(track, { xPercent: -i * 100, duration: 0.7, ease: "power4.out", overwrite: true }); }
    else track.style.transform = "translateX(-" + (i * 100) + "%)";
    $$(".ob-step").forEach(function (s) {
      var on = Number(s.getAttribute("data-step")) === i;
      s.classList.toggle("active", on);
      s.setAttribute("aria-hidden", on ? "false" : "true");
    });
    var act = $('.ob-step[data-step="' + i + '"]');
    if (act) { track.parentNode.style.transition = REDUCE ? "none" : "height .5s cubic-bezier(.16,1,.3,1)"; track.parentNode.style.height = act.offsetHeight + "px"; }
    $$("#obDots span").forEach(function (s, k) { s.classList.toggle("on", k === i); s.classList.toggle("done", k < i); });
    $("#obCount").textContent = (i + 1) + " / " + (OB_LAST + 1);
    $("#obBack").style.visibility = i === 0 ? "hidden" : "visible";
    $("#obNext").textContent = i === OB_LAST ? "Open workspace" : "Next";
  }
  function obOpen() {
    var w = ws();
    if (w) { role = w.role; $("#obName").value = w.name; }
    if (role === "Miner operator") role = "Model operator";
    $$("#roles button").forEach(function (b) { b.classList.toggle("sel", b.getAttribute("data-role") === role); });
    $("#onboard").hidden = false;
    obShow(0);
  }
  function obClose() {
    var name = ($("#obName").value || "Underwriting desk").trim();
    try { localStorage.setItem(WS_KEY, JSON.stringify({ name: name, role: role })); localStorage.setItem(OB_KEY, "1"); } catch (e) {}
    $("#onboard").hidden = true;
    applyWs();
  }
  $("#roles").addEventListener("click", function (e) {
    var b = e.target.closest("button"); if (!b) return;
    role = b.getAttribute("data-role");
    $$("#roles button").forEach(function (x) { x.classList.toggle("sel", x === b); });
  });
  $("#obNext").addEventListener("click", function () { if (step < OB_LAST) obShow(step + 1); else obClose(); });
  $("#obBack").addEventListener("click", function () { if (step > 0) obShow(step - 1); });
  $("#obSkip").addEventListener("click", obClose);
  $("#replayOnboarding").addEventListener("click", obOpen);
  document.addEventListener("keydown", function (e) {
    if ($("#onboard").hidden) return;
    if (e.key === "ArrowRight" && step < OB_LAST) obShow(step + 1);
    if (e.key === "ArrowLeft" && step > 0) obShow(step - 1);
    if (e.key === "Escape") obClose();
  });
  window.addEventListener("resize", function () { if (!$("#onboard").hidden) obShow(step); });

  applyWs();
  var done = false; try { done = localStorage.getItem(OB_KEY) === "1"; } catch (e) {}
  if (!done) obOpen();
  show(currentView(), false);
  $("#quickBtn").addEventListener("click", quickPrice);
  document.addEventListener("click", function (e) { if (e.target.closest("[data-quick]")) quickPrice(); });
  getJSON("/api/telemetry").then(function (d) { updateNetPill(d.telemetry || {}, d.deployment || {}); }).catch(function () {});
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(moveIndicator);
})();

