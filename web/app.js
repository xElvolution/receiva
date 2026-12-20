(function () {
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var VIEWS = { overview: "Dashboard", quote: "Price an invoice", leaderboard: "Models", weights: "Model Weights", network: "Network" };
  var SERIES = ["#F5F5F7", "#A1A1AA", "#71717A", "#D4D4D8", "#52525B", "#3F3F46"];
  var SERIES_L = ["#0A0A0B", "#52525B", "#8A8A93", "#3F3F46", "#A1A1AA", "#C4C4CC"];
  var DASH = ["", "6 4", "2 3", "10 4 2 4", "1 4", "8 3"];
  var cache = {};

  function fmt(n, d) { return Number(n).toLocaleString("en-US", { minimumFractionDigits: d || 0, maximumFractionDigits: d === undefined ? 2 : d }); }
  function pct(n, d) { return (Number(n) * 100).toFixed(d === undefined ? 2 : d) + "%"; }
  function short(s) { return s ? s.slice(0, 6) + "..." + s.slice(-4) : ""; }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function getJSON(url) { return fetch(url).then(function (r) { if (!r.ok) throw new Error(url + " " + r.status); return r.json(); }); }
  function seriesColors() { return document.documentElement.getAttribute("data-theme") === "light" ? SERIES_L : SERIES; }

  // ---------------- routing
  function currentView() {
    var p = location.pathname.replace(/^\/app\/?/, "").split("/")[0];
    return VIEWS[p] ? p : "overview";
  }
  function show(view, push) {
    $$(".view").forEach(function (v) { v.hidden = v.getAttribute("data-view") !== view; });
    $$(".side-nav a").forEach(function (a) { a.classList.toggle("active", a.getAttribute("data-view") === view); });
    $("#crumbView").textContent = VIEWS[view];
    document.title = "Receiva | " + VIEWS[view];
    if (push) history.pushState({}, "", view === "overview" ? "/app" : "/app/" + view);
    $("#side").classList.remove("open"); $("#scrim").hidden = true;
    load(view);
    window.scrollTo(0, 0);
  }
  document.addEventListener("click", function (e) {
    var a = e.target.closest('a[href^="/app"]');
    if (!a || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    var p = a.getAttribute("href").replace(/^\/app\/?/, "").split("/")[0];
    show(VIEWS[p] ? p : "overview", true);
  });
  window.addEventListener("popstate", function () { show(currentView(), false); });
  $("#menuBtn").addEventListener("click", function () { $("#side").classList.add("open"); $("#scrim").hidden = false; });
  $("#scrim").addEventListener("click", function () { $("#side").classList.remove("open"); $("#scrim").hidden = true; });

  // ---------------- overview
  var PRODUCT_NAMES = { invoice: "Invoice", sme_credit: "Business credit line", collateralized_debt: "Secured loan" };
  function titleCase(x) { return String(x).replace(/_/g, " ").replace(/^\w/, function (c) { return c.toUpperCase(); }); }
  function riskWord(pd) { return pd < 0.05 ? "Low risk" : pd < 0.15 ? "Moderate risk" : pd < 0.3 ? "Higher risk" : "High risk"; }

  function loadOverview() {
    Promise.all([getJSON("/api/leaderboard"), getJSON("/api/weights"), getJSON("/api/rounds"), getJSON("/api/telemetry"), getJSON("/api/matrix")]).then(function (res) {
      var lb = res[0], w = res[1], rd = res[2], tel = res[3], mx = res[4];
      cache.lb = lb; cache.w = w;
      var top = lb.rows[0];
      var t = tel.telemetry || {};
      var dep = tel.deployment || {};
      var byUid = lb.rows.slice().sort(function (a, b) { return a.uid - b.uid; });
      var earning = lb.rows.filter(function (r) { return r.weight > 0; }).length;
      var flagged = lb.rows.filter(function (r) { return r.weight <= 0; }).length;
      $("#kpis").innerHTML = [
        kpi("Models pricing invoices", lb.rows.length, earning + " earning a share, " + flagged + " excluded"),
        kpi("Most trusted model", top.label, "counts for " + pct(top.weight, 1) + " of the answer"),
        kpi("Checks against real outcomes", lb.scored_rounds + " rounds", "each round checked after payment results are known"),
        kpi("Network", "Bittensor testnet", dep.netuid !== null && dep.netuid !== undefined ? "Receiva subnet " + dep.netuid : "Receiva subnet awaiting testnet funding")
      ].join("");
      drawWeights($("#weightsChart"), $("#weightsLegend"), w);
      $("#plainModels").innerHTML = byUid.map(function (r) {
        var status = r.weight > 0 ? '<span class="tag good">Trusted</span>' : (r.copied_from ? '<span class="tag bad">Copied another model</span>' : '<span class="tag bad">Same answer every time</span>');
        return '<div class="pm"><div class="pm-name"><b>' + esc(r.label) + '</b><span>Counts for ' + pct(r.weight, 1) + ' of the combined answer</span></div><div class="pm-bar"><i style="width:' + (r.weight * 100).toFixed(1) + '%"></i></div>' + status + "</div>";
      }).join("");

      // technical proof panel
      $("#proofKpis").innerHTML = [
        kpi("Receiva NetUID", dep.netuid !== null && dep.netuid !== undefined ? dep.netuid : "Pending", (dep.status || "").replace(/_/g, " ")),
        kpi("Testnet block", t.block ? fmt(t.block) : "n/a", t.stale ? "cached" : "live"),
        kpi("Best Brier score", Math.min.apply(null, lb.rows.filter(function (r) { return r.weight > 0; }).map(function (r) { return r.brier; })).toFixed(4), "lower is better"),
        kpi("Subnet registration cost", t.subnet_registration_cost_tao !== undefined && t.subnet_registration_cost_tao !== null ? fmt(t.subnet_registration_cost_tao, 3) + " tTAO" : "n/a", "current burn")
      ].join("");
      var last = w.rounds[w.rounds.length - 1] || { ema_weights: {} };
      $("#proofWeights").innerHTML = byUid.map(function (r) {
        var v = last.ema_weights[r.miner_id] || 0;
        return '<div class="wrow"><div class="n">uid ' + r.uid + " " + esc(r.label) + '</div><div class="t"><i style="width:' + (v * 100).toFixed(1) + '%"></i></div><div class="v">' + pct(v, 1) + "</div></div>";
      }).join("");
      renderMatrix($("#proofMatrix"), mx.ids, mx.fingerprint, mx.labels, false);
      $("#proofMetrics").innerHTML = "<thead><tr><th>Model</th><th class='num'>Brier</th><th class='num'>Log loss</th><th class='num'>Pinball days</th><th class='num'>ECE</th><th class='num'>Originality</th><th class='num'>Copy score</th><th class='num'>Weight</th></tr></thead><tbody>" +
        byUid.map(function (r) { return "<tr><td>uid " + r.uid + " " + esc(r.label) + "</td><td class='num'>" + r.brier.toFixed(4) + "</td><td class='num'>" + r.log_loss.toFixed(4) + "</td><td class='num'>" + r.pinball_days.toFixed(4) + "</td><td class='num'>" + r.ece.toFixed(4) + "</td><td class='num'>" + r.originality.toFixed(3) + "</td><td class='num'>" + r.copy_score.toFixed(3) + "</td><td class='num'>" + pct(r.weight, 1) + "</td></tr>"; }).join("") + "</tbody>";
      $("#roundTable").innerHTML = "<thead><tr><th>Round</th><th class='num'>Tasks</th><th class='num'>Default rate</th>" +
        byUid.map(function (r) { return "<th class='num'>uid " + r.uid + " weight</th>"; }).join("") + "</tr></thead><tbody>" +
        rd.rounds.map(function (r) {
          return "<tr><td class='mono'>" + esc(r.round_id) + "</td><td class='num'>" + r.tasks + "</td><td class='num'>" + pct(r.default_rate, 1) + "</td>" +
            byUid.map(function (m) { return "<td class='num'>" + pct(r.weights[m.miner_id] || 0, 1) + "</td>"; }).join("") + "</tr>";
        }).join("") + "</tbody>";
      updateNetPill(t, dep);
    });
  }

  function quickPrice() {
    var btn = $("#quickBtn");
    btn.disabled = true; btn.textContent = "Asking the network...";
    var t0 = performance.now();
    return getJSON("/api/samples?limit=24").then(function (d) {
      var pool = d.samples.filter(function (s) { return s.product === "invoice"; });
      if (!pool.length) pool = d.samples;
      var pick = pool[Math.floor(Math.random() * pool.length)];
      return fetch("/api/quote", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(pick) }).then(function (r) { return r.json(); });
    }).then(function (q) {
      var p = q.packet, c = q.consensus;
      var ms = Math.round(performance.now() - t0);
      $("#quickPacket").innerHTML = '<span class="mono">' + esc(p.packet_id) + '</span> ' + esc(PRODUCT_NAMES[p.product] || p.product) + " | " + esc(p.currency) + " " + fmt(p.face_value, 0) + " | " + esc(titleCase(p.sector)) + " | due in " + p.tenor_days + " days";
      var rows = q.spread.map(function (s) {
        var zero = s.weight <= 0;
        return '<div class="qr"><span class="qr-n">' + esc(s.label) + (zero ? ' <em>excluded</em>' : "") + '</span><span class="qr-t"><i class="' + (zero ? "zero" : "") + '" style="width:' + Math.min(s.default_probability / 0.6 * 100, 100).toFixed(1) + '%"></i></span><span class="qr-v mono">' + pct(s.default_probability, 1) + "</span></div>";
      }).join("");
      $("#quickResult").innerHTML = '<div class="quick-answer">' +
        '<div class="qa-top"><span class="risk ' + (c.default_probability < 0.15 ? "ok" : "warn") + '">' + riskWord(c.default_probability) + '</span><span class="muted">answered in ' + ms + ' ms</span></div>' +
        '<div class="qa-main"><span class="k">Chance this is not paid</span><span class="v mono">' + pct(c.default_probability, 1) + '</span><span class="s">likely range ' + pct(c.ci_low, 1) + " to " + pct(c.ci_high, 1) + '</span></div>' +
        '<div class="qa-grid"><div><span class="k">Fair discount</span><span class="v mono">' + fmt(c.fair_discount_bps, 0) + ' bps</span></div><div><span class="k">Expected days to payment</span><span class="v mono">' + fmt(c.expected_days_to_pay, 0) + '</span></div><div><span class="k">Suggested advance</span><span class="v mono">' + esc(p.currency) + " " + fmt(q.implied.advance_amount, 0) + '</span></div></div>' +
        '<div class="qa-models"><span class="k">What each model estimated</span>' + rows + "</div></div>";
      btn.textContent = "Price another invoice";
    }).catch(function () {
      $("#quickResult").innerHTML = '<div class="quick-placeholder"><span>Could not reach the network. Try again.</span></div>';
      btn.textContent = "Price a sample invoice";
    }).finally(function () { btn.disabled = false; });
  }
  function kpi(k, v, s) { var t = /[A-Za-z]{3,}/.test(String(v)) ? ' text' : ''; return '<div class="kpi"><span class="k">' + esc(k) + '</span><span class="v' + t + '">' + esc(v) + '</span><span class="s">' + esc(s) + "</span></div>"; }
  function updateNetPill(t, dep) {
    var el = $("#netPill");
    el.innerHTML = '<span class="dot"></span>Testnet' + (t.block ? " | block " + fmt(t.block) : "") + (dep.netuid !== null && dep.netuid !== undefined ? " | NetUID " + dep.netuid : "");
  }

  function drawWeights(host, legend, w) {
    var miners = w.miners.slice().sort(function (a, b) { return a.uid - b.uid; });
    var rounds = w.rounds;
    var W = 720, H = host.classList.contains("tall") ? 320 : 260, padL = 44, padR = 12, padT = 12, padB = 30;
    var colors = seriesColors();
    var n = rounds.length;
    var x = function (i) { return padL + (n <= 1 ? 0 : (i * (W - padL - padR)) / (n - 1)); };
    var y = function (v) { return padT + (1 - v / 0.6) * (H - padT - padB); };
    var svg = '<svg viewBox="0 0 ' + W + " " + H + '" preserveAspectRatio="none" role="img" aria-label="Miner weights per scored round">';
    [0, 0.15, 0.3, 0.45, 0.6].forEach(function (g) {
      svg += '<line x1="' + padL + '" x2="' + (W - padR) + '" y1="' + y(g) + '" y2="' + y(g) + '" stroke="var(--line)" stroke-width="1"/>';
      svg += '<text x="' + (padL - 8) + '" y="' + (y(g) + 4) + '" text-anchor="end" font-size="11" fill="var(--text-3)" font-family="Geist Mono, monospace">' + Math.round(g * 100) + "%</text>";
    });
    rounds.forEach(function (r, i) {
      svg += '<text x="' + x(i) + '" y="' + (H - 8) + '" text-anchor="middle" font-size="11" fill="var(--text-3)" font-family="Geist Mono, monospace">R' + (i + 1) + "</text>";
    });
    miners.forEach(function (m, k) {
      var pts = rounds.map(function (r, i) { return x(i).toFixed(1) + "," + y(r.ema_weights[m.miner_id] || 0).toFixed(1); }).join(" ");
      svg += '<polyline points="' + pts + '" fill="none" stroke="' + colors[k % colors.length] + '" stroke-width="2.2" stroke-dasharray="' + DASH[k % DASH.length] + '" stroke-linejoin="round" stroke-linecap="round"/>';
      rounds.forEach(function (r, i) {
        svg += '<circle cx="' + x(i) + '" cy="' + y(r.ema_weights[m.miner_id] || 0) + '" r="3" fill="' + colors[k % colors.length] + '"/>';
      });
    });
    svg += "</svg>";
    host.innerHTML = svg;
    legend.innerHTML = miners.map(function (m, k) { return '<span><i style="background:' + colors[k % colors.length] + '"></i>uid ' + m.uid + " " + esc(m.label) + "</span>"; }).join("");
  }

  // ---------------- quote engine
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
  function fillForm(p) {
    currentPacket = p;
    FIELDS.forEach(function (f) { var el = $("#f_" + f[0]); if (el) el.value = p[f[0]]; });
  }
  function readForm() {
    var p = { packet_id: (currentPacket && currentPacket.packet_id) || "custom_packet" };
    FIELDS.forEach(function (f) { var el = $("#f_" + f[0]); p[f[0]] = f[2] === "select" ? el.value : Number(el.value); });
    var keys = ["aging_current", "aging_1_30", "aging_31_60", "aging_61_90", "aging_90_plus"];
    var s = keys.reduce(function (a, k) { return a + p[k]; }, 0);
    if (s > 0) keys.forEach(function (k) { p[k] = p[k] / s; });
    return p;
  }
  function loadSample() {
    return getJSON("/api/samples?limit=12").then(function (d) {
      var p = d.samples[Math.floor(Math.random() * d.samples.length)];
      fillForm(p);
      return p;
    });
  }
  function submitQuote() {
    var btn = $("#quoteBtn"); btn.disabled = true; btn.textContent = "Pricing across miners...";
    return fetch("/api/quote", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(readForm()) })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        if (!res.ok) { $("#consensusPanel").innerHTML = '<div class="empty">This packet is not valid. Check the fields and try again.</div>'; return; }
        renderQuote(res.d);
      })
      .finally(function () { btn.disabled = false; btn.textContent = "Request consensus quote"; });
  }
  function renderQuote(q) {
    var c = q.consensus;
    $("#consensusPanel").innerHTML = '<div class="panel-head"><h2>Subnet consensus</h2><span class="muted">weighted by round ' + esc(q.weights_round || "") + '</span></div>' +
      '<div class="c-grid">' +
      '<div class="c-metric"><span class="k">Default probability</span><span class="v">' + pct(c.default_probability) + '</span><span class="s">80% interval ' + pct(c.ci_low, 1) + " to " + pct(c.ci_high, 1) + '</span></div>' +
      '<div class="c-metric"><span class="k">Fair discount</span><span class="v">' + fmt(c.fair_discount_bps, 0) + ' bps</span><span class="s">funding plus loaded expected loss</span></div>' +
      '<div class="c-metric"><span class="k">Expected days to pay</span><span class="v">' + fmt(c.expected_days_to_pay, 1) + '</span><span class="s">tenor ' + q.packet.tenor_days + ' days</span></div>' +
      '</div><div class="c-foot">' +
      '<div><span class="k">Advance amount</span><span class="v">' + esc(q.implied.currency) + " " + fmt(q.implied.advance_amount, 0) + '</span></div>' +
      '<div><span class="k">Expected loss</span><span class="v">' + esc(q.implied.currency) + " " + fmt(q.implied.expected_loss, 0) + '</span></div>' +
      '<div><span class="k">Miner disagreement</span><span class="v">' + pct(c.disagreement) + "</span></div></div>";
    var maxP = Math.max(0.5, Math.max.apply(null, q.spread.map(function (s) { return s.ci_high; })) * 1.05);
    $("#spread").innerHTML = q.spread.map(function (s) {
      var zero = s.weight <= 0;
      return '<div class="srow"><div class="name"><b>uid ' + s.uid + " " + esc(s.label) + '</b><span>weight ' + pct(s.weight, 1) + (zero ? " | excluded by scoring" : "") + '</span></div>' +
        '<div class="track"><div class="ci" style="left:' + (s.ci_low / maxP * 100) + "%;width:" + ((s.ci_high - s.ci_low) / maxP * 100) + '%"></div>' +
        '<div class="bar' + (zero ? " zero" : "") + '" style="width:' + (s.default_probability / maxP * 100) + '%"></div>' +
        '<div class="cons" title="consensus" style="left:' + (c.default_probability / maxP * 100) + '%"></div></div>' +
        '<div class="val">' + pct(s.default_probability) + "<small>" + fmt(s.fair_discount_bps, 0) + " bps | " + fmt(s.expected_days_to_pay, 0) + " days</small></div></div>";
    }).join("") + '<p class="note">Bars show each miner\'s default probability, the lighter band its confidence interval, and the amber marker the weighted consensus.</p>';
  }
  function loadQuoteView() {
    if (!$("#fields").children.length) buildForm();
    if (!currentPacket) loadSample().then(submitQuote);
  }
  $("#loadSample").addEventListener("click", function () { loadSample().then(submitQuote); });
  $("#quoteForm").addEventListener("submit", function (e) { e.preventDefault(); submitQuote(); });

  // ---------------- leaderboard
  function renderMatrix(host, ids, M, labels, diverging) {
    var cols = "110px repeat(" + ids.length + ", minmax(44px, 1fr))";
    var html = '<div style="display:grid;grid-template-columns:' + cols + ';gap:4px">';
    html += '<div class="h"></div>' + ids.map(function (id, i) { return '<div class="h">uid ' + i + "</div>"; }).join("");
    ids.forEach(function (id, i) {
      html += '<div class="r">uid ' + i + "</div>";
      ids.forEach(function (jd, j) {
        var v = M[i][j];
        var bg;
        if (i === j) bg = "var(--surface-2)";
        else if (diverging) {
          var a = Math.min(Math.abs(v), 1) * 0.75;
          bg = v >= 0 ? "color-mix(in srgb, var(--bad) " + (a * 100).toFixed(0) + "%, var(--surface))" : "color-mix(in srgb, var(--text-3) " + (a * 60).toFixed(0) + "%, var(--surface))";
        } else {
          bg = "color-mix(in srgb, var(--text) " + (Math.max(v, 0) * 85).toFixed(0) + "%, var(--surface))";
        }
        var strong = i !== j && ((!diverging && v > 0.6) || (diverging && v > 0.6));
        var color = strong ? (diverging ? "#FFFFFF" : "var(--bg)") : "var(--text)";
        html += '<div class="cell" style="background:' + bg + ";color:" + color + '" title="' + esc(labels[id] || id) + " vs " + esc(labels[jd] || jd) + '">' + (i === j ? "" : Number(v).toFixed(2)) + "</div>";
      });
    });
    host.innerHTML = html + "</div>";
  }
  function loadLeaderboard() {
    Promise.all([getJSON("/api/leaderboard"), getJSON("/api/matrix")]).then(function (res) {
      var lb = res[0], mx = res[1];
      $("#leaderTable").innerHTML = "<thead><tr><th>Rank</th><th>Miner</th><th class='num'>Brier</th><th class='num'>Log loss</th><th class='num'>Pinball days</th><th class='num'>ECE</th><th class='num'>Originality</th><th class='num'>Copy score</th><th class='num'>Weight</th><th>Status</th></tr></thead><tbody>" +
        lb.rows.map(function (r) {
          var status = r.weight > 0 ? '<span class="tag good">earning</span>' : (r.copied_from ? '<span class="tag bad">copy of ' + esc(r.copied_from) + '</span>' : '<span class="tag bad">trivial quotes</span>');
          return "<tr><td class='num'>" + r.rank + "</td><td>uid " + r.uid + " " + esc(r.label) + "</td><td class='num'>" + r.brier.toFixed(4) + "</td><td class='num'>" + r.log_loss.toFixed(4) + "</td><td class='num'>" + r.pinball_days.toFixed(4) + "</td><td class='num'>" + r.ece.toFixed(4) + "</td><td class='num'>" + r.originality.toFixed(3) + "</td><td class='num'>" + r.copy_score.toFixed(3) + "</td><td class='num'>" + pct(r.weight, 1) + "</td><td>" + status + "</td></tr>";
        }).join("") + "</tbody>";
      renderMatrix($("#matrix"), mx.ids, mx.fingerprint, mx.labels, false);
      renderMatrix($("#residual"), mx.ids, mx.residual_similarity, mx.labels, true);
    });
  }

  // ---------------- weights
  function loadWeights() {
    Promise.all([getJSON("/api/weights"), getJSON("/api/matrix"), getJSON("/api/leaderboard"), getJSON("/api/telemetry")]).then(function (res) {
      var w = res[0], mx = res[1], lb = res[2], tel = res[3];
      var rows = lb.rows.slice().sort(function (a, b) { return a.uid - b.uid; });
      var last = w.rounds[w.rounds.length - 1] || { ema_weights: {} };
      $("#weightsRound").textContent = "round " + (last.round_id || "");
      $("#weightBars").innerHTML = rows.map(function (r) {
        var v = last.ema_weights[r.miner_id] || 0;
        return '<div class="wrow"><div class="n">uid ' + r.uid + " " + esc(r.label) + "<small>" + esc(r.strategy) + '</small></div><div class="t"><i style="width:' + (v * 100).toFixed(1) + '%"></i></div><div class="v">' + pct(v, 1) + "</div></div>";
      }).join("");
      var times = mx.commit_times || {};
      var maxT = Math.max.apply(null, Object.keys(times).map(function (k) { return times[k]; }).concat([0.001]));
      $("#timing").innerHTML = rows.map(function (r) {
        var t = times[r.miner_id];
        return '<div class="wrow"><div class="n">uid ' + r.uid + " " + esc(r.label) + '</div><div class="t"><i style="width:' + (t === undefined ? 0 : (t / maxT) * 100).toFixed(1) + '%"></i></div><div class="v">' + (t === undefined ? "n/a" : t.toFixed(3) + "s") + "</div></div>";
      }).join("");
      drawWeights($("#weightsChart2"), $("#weightsLegend2"), w);
      var dep = tel.deployment || {};
      var vec = rows.map(function (r) { return "uid " + r.uid + ": " + (last.ema_weights[r.miner_id] || 0).toFixed(4); }).join("  ");
      $("#chainWeights").innerHTML = "<p>Pending weight vector for <span class='mono'>bt.SetWeights</span>: <span class='mono'>" + esc(vec) + "</span></p>" +
        (dep.netuid !== null && dep.netuid !== undefined
          ? "<p>Target: Bittensor testnet NetUID " + dep.netuid + ".</p>"
          : "<p>Target: Bittensor testnet. The Receiva subnet is not registered yet because the owner coldkey is awaiting testnet funding. Once registered, the validator submits this vector with <span class='mono'>neurons/validator.py --network test --netuid &lt;NetUID&gt;</span>.</p>");
    });
  }

  // ---------------- network
  function loadNetwork() {
    getJSON("/api/telemetry").then(function (d) {
      var t = d.telemetry || {}, dep = d.deployment || {};
      $("#netKpis").innerHTML = [
        kpi("Network", "Testnet", "Bittensor | " + (t.endpoint || "").replace("wss://", "")),
        kpi("Block", t.block ? fmt(t.block) : "n/a", t.stale ? "cached" : "live"),
        kpi("Subnet registration cost", t.subnet_registration_cost_tao !== undefined && t.subnet_registration_cost_tao !== null ? fmt(t.subnet_registration_cost_tao, 3) + " tTAO" : "n/a", "current burn"),
        kpi("Receiva NetUID", dep.netuid !== null && dep.netuid !== undefined ? dep.netuid : "Pending", dep.status ? dep.status.replace(/_/g, " ") : "")
      ].join("");
      var rows = [
        ["Status", (dep.status || "unknown").replace(/_/g, " ")],
        ["Owner coldkey", dep.owner_coldkey || t.owner_coldkey || ""],
        ["Owner balance", (dep.owner_balance_tao !== undefined ? fmt(dep.owner_balance_tao, 4) : "n/a") + " tTAO"],
        ["Minimum test TAO needed", dep.minimum_test_tao_needed !== undefined ? fmt(dep.minimum_test_tao_needed, 2) : "n/a"],
        ["Faucet", dep.funding ? dep.funding.faucet : ""],
        ["Extrinsics recorded", (dep.extrinsics || []).length]
      ];
      $("#deployBox").innerHTML = rows.map(function (r) { return '<div class="row"><span>' + esc(r[0]) + "</span><span>" + esc(r[1]) + "</span></div>"; }).join("");
      var hk = dep.hotkeys || {};
      $("#keysTable").innerHTML = "<thead><tr><th>Role</th><th>Hotkey</th><th>UID</th></tr></thead><tbody>" + Object.keys(hk).map(function (k) {
        var uid = dep.uids && dep.uids[k] !== undefined ? dep.uids[k] : "not registered";
        return "<tr><td>" + esc(k) + "</td><td class='mono' title='" + esc(hk[k]) + "'>" + esc(short(hk[k])) + "</td><td>" + esc(uid) + "</td></tr>";
      }).join("") + "</tbody>";
      var mg = t.subnet;
      if (mg && mg.neurons) {
        $("#mgNote").textContent = mg.num_uids + " neurons";
        $("#mgTable").innerHTML = "<thead><tr><th>UID</th><th>Hotkey</th><th>Validator permit</th><th class='num'>Incentive</th><th class='num'>Dividends</th><th class='num'>Stake</th></tr></thead><tbody>" +
          mg.neurons.map(function (n) { return "<tr><td>" + n.uid + "</td><td class='mono'>" + esc(short(n.hotkey)) + "</td><td>" + (n.validator_permit ? "yes" : "no") + "</td><td class='num'>" + n.incentive + "</td><td class='num'>" + n.dividends + "</td><td class='num'>" + n.stake + "</td></tr>"; }).join("") + "</tbody>";
      } else {
        $("#mgNote").textContent = "available once the subnet is registered";
        $("#mgTable").innerHTML = "<tbody><tr><td>No metagraph yet. Live chain telemetry above is read directly from " + esc(t.endpoint || "the testnet endpoint") + ".</td></tr></tbody>";
      }
      updateNetPill(t, dep);
    });
  }
  $("#refreshNet").addEventListener("click", loadNetwork);

  function load(view) {
    ({ overview: loadOverview, quote: loadQuoteView, leaderboard: loadLeaderboard, weights: loadWeights, network: loadNetwork })[view]();
  }
  window.addEventListener("receiva:theme", function () {
    var v = currentView();
    if (cache.w && (v === "overview" || v === "weights")) {
      if (v === "overview") drawWeights($("#weightsChart"), $("#weightsLegend"), cache.w);
      else drawWeights($("#weightsChart2"), $("#weightsLegend2"), cache.w);
    }
  });

  // ---------------- onboarding walkthrough (4 pages)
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
    $$(".ob-step").forEach(function (s) { s.hidden = Number(s.getAttribute("data-step")) !== i; });
    $$("#obDots span").forEach(function (s, k) { s.classList.toggle("on", k === i); s.classList.toggle("done", k < i); });
    $("#obCount").textContent = (i + 1) + " / " + (OB_LAST + 1);
    $("#obBack").style.visibility = i === 0 ? "hidden" : "visible";
    $("#obNext").textContent = i === OB_LAST ? "Open dashboard" : "Next";
  }
  function obOpen() {
    var w = ws();
    if (w) { role = w.role; $("#obName").value = w.name; }
    if (role === "Miner operator") role = "Model operator";
    $$("#roles button").forEach(function (b) { b.classList.toggle("sel", b.getAttribute("data-role") === role); });
    obShow(0);
    $("#onboard").hidden = false;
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

  applyWs();
  applyWs();
  var done = false; try { done = localStorage.getItem(OB_KEY) === "1"; } catch (e) {}
  if (!done) obOpen();
  show(currentView(), false);
  $("#quickBtn").addEventListener("click", quickPrice);
  getJSON("/api/telemetry").then(function (d) { updateNetPill(d.telemetry || {}, d.deployment || {}); }).catch(function () {});
})();
