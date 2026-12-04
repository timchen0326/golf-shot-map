/* Clubs: how each club in the bag actually performs, from every GPS shot.
   Routes: #/clubs (bag overview + gapping chart) and #/clubs/<club> (detail).
   Pure SVG charts, no chart library. */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const YD = 1.0936133;
  const UNTAGGED = "Untagged";
  const NOT_FULL = new Set(["CHIP", "RECOVERY", "PUTT"]);
  // Lie outcome categories, fixed order, validated light palette (labels/legend carry
  // identity too, since four hues sit under 3:1 contrast on white).
  const LIES = [
    { key: "Fairway", color: "#257de0" },
    { key: "Rough", color: "#f47230" },
    { key: "Green", color: "#00b894" },
    { key: "Bunker", color: "#f2a600" },
    { key: "Other", color: "#ee7fac" },
  ];
  const lieKey = (p) => {
    const l = p && p.lie;
    return l === "Fairway" || l === "Rough" || l === "Green" || l === "Bunker" ? l : "Other";
  };
  const ORDER = [/driver/i, /\bwood/i, /hybrid/i, /\biron/i, /pitch/i, /gap|approach/i, /sand/i, /lob/i, /wedge/i, /putt/i];
  const clubRank = (name) => {
    const i = ORDER.findIndex((re) => re.test(name));
    const n = parseInt(name, 10);
    return (i < 0 ? 50 : i) * 100 + (isNaN(n) ? 0 : n);
  };

  // ---------- stats ----------
  const sorted = (a) => [...a].sort((x, y) => x - y);
  const q = (s, p) => {
    if (!s.length) return null;
    const i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
    return s[lo] + (s[hi] - s[lo]) * (i - lo);
  };
  const mean = (a) => (a.length ? a.reduce((t, x) => t + x, 0) / a.length : null);
  const pct = (n, d) => (d ? Math.round((100 * n) / d) : 0);
  function summary(values) {
    const s = sorted(values);
    return { n: s.length, p10: q(s, 0.1), p25: q(s, 0.25), med: q(s, 0.5), p75: q(s, 0.75), p90: q(s, 0.9), max: s[s.length - 1], mean: mean(s) };
  }

  // ---------- geometry ----------
  const metres = (a, b) => {
    const dy = (b.lat - a.lat) * 110540, dx = (b.lon - a.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180);
    return [dx, dy];
  };
  // Where a shot finished relative to the pin, seen from where it was hit:
  // x = yards right(+)/left(-) of the line to the pin, y = yards long(+)/short(-).
  function vsPin(s, pin) {
    const [px, py] = metres(s.start, pin), [bx, by] = metres(s.start, s.end);
    const D = Math.hypot(px, py);
    if (D < 5) return null;
    const ux = px / D, uy = py / D;
    const along = bx * ux + by * uy, cross = bx * uy - by * ux;
    return { x: cross * YD, y: (along - D) * YD, target: D * YD };
  }

  // ---------- data ----------
  let shotsPromise = null;
  function loadShots() {
    if (shotsPromise) return shotsPromise;
    shotsPromise = (async () => {
      const index = await fetch("data/rounds.json", { cache: "no-cache" }).then((r) => r.json());
      const rounds = await Promise.all(index.map((r) =>
        fetch(`data/rounds/${encodeURIComponent(r.id)}.json`).then((x) => x.json()).catch(() => null)));
      const shots = [];
      rounds.filter(Boolean).forEach((r) => (r.holes || []).forEach((h) => h.shots.forEach((s, i) => {
        const club = s.club || (s.type === "PUTT" ? "Putter" : UNTAGGED);
        shots.push({
          club, yards: s.yards, type: s.type || "UNKNOWN", start: s.start, end: s.end, n: s.n,
          first: i === 0, hole: h.number, par: h.par, pin: h.pin, fairway: h.fairway,
          round: r.id, date: r.date, course: r.course,
        });
      })));
      return shots;
    })();
    return shotsPromise;
  }
  const isFull = (s) => !NOT_FULL.has(s.type) && !/putt/i.test(s.club) && s.yards != null &&
    !(s.start && s.start.lie === "Bunker");
  // Full swings for distance stats: no chips, recoveries, putts or bunker shots,
  // and nothing under 40% of the club's typical distance (partials, half swings).
  function fullSwings(list) {
    const base = list.filter(isFull);
    if (base.length < 3) return base;
    const med = q(sorted(base.map((s) => s.yards)), 0.5);
    return base.filter((s) => s.yards >= med * 0.4);
  }

  // ---------- tooltip ----------
  let tip;
  function showTip(html, ev) {
    if (!tip) { tip = document.createElement("div"); tip.className = "viz-tip"; document.body.appendChild(tip); }
    tip.innerHTML = html;
    tip.style.display = "block";
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let x = ev.clientX + 14, y = ev.clientY - h - 12;
    if (x + w > window.innerWidth - 8) x = ev.clientX - w - 14;
    if (y < 64) y = ev.clientY + 16;
    tip.style.left = x + "px"; tip.style.top = y + "px";
  }
  const hideTip = () => tip && (tip.style.display = "none");
  function bindTips(root) {
    root.querySelectorAll("[data-tip]").forEach((el) => {
      el.addEventListener("mousemove", (e) => showTip(el.getAttribute("data-tip"), e));
      el.addEventListener("mouseleave", hideTip);
    });
  }

  // ---------- chart helpers ----------
  const niceStep = (span, target) => {
    const raw = span / target, mag = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || raw;
  };
  const ticks = (lo, hi, target = 6) => {
    const st = niceStep(hi - lo || 1, target), out = [];
    for (let v = Math.ceil(lo / st) * st; v <= hi + 1e-9; v += st) out.push(+v.toFixed(6));
    return out;
  };
  const r1 = (v) => (v == null ? "–" : Math.round(v));

  // Bag gapping: one row per club, p10-p90 whisker, p25-p75 box, median dot.
  function gappingChart(rows, width) {
    const rowH = 34, top = 26, left = 128, right = 56, H = top + rows.length * rowH + 8;
    const maxX = Math.max(...rows.map((r) => r.s.max)) * 1.05;
    const X = (v) => left + (v / maxX) * (width - left - right);
    const t = ticks(0, maxX, Math.max(3, Math.floor((width - left - right) / 90)));
    let g = `<svg class="viz" viewBox="0 0 ${width} ${H}" width="100%" height="${H}" role="img" aria-label="Distance range per club">`;
    t.forEach((v) => {
      g += `<line class="grid" x1="${X(v)}" x2="${X(v)}" y1="${top - 6}" y2="${H - 8}"/>`;
      g += `<text class="axis" x="${X(v)}" y="${top - 12}" text-anchor="middle">${v}</text>`;
    });
    rows.forEach((r, i) => {
      const y = top + i * rowH + rowH / 2, s = r.s;
      const tipHtml = `<b>${esc(r.club)}</b><br>median ${r1(s.med)} yds · ${s.n} full swings<br>middle half ${r1(s.p25)}–${r1(s.p75)} · typical ${r1(s.p10)}–${r1(s.p90)}<br>longest ${r1(s.max)}`;
      g += `<a href="#/clubs/${encodeURIComponent(r.club)}" class="row-link" data-tip="${esc(tipHtml)}">`;
      g += `<rect class="hit" x="0" y="${y - rowH / 2}" width="${width}" height="${rowH}"/>`;
      g += `<text class="row-label" x="${left - 12}" y="${y + 4}" text-anchor="end">${esc(r.club)}</text>`;
      g += `<line class="whisk" x1="${X(s.p10)}" x2="${X(s.p90)}" y1="${y}" y2="${y}"/>`;
      g += `<rect class="box" x="${X(s.p25)}" y="${y - 7}" width="${Math.max(3, X(s.p75) - X(s.p25))}" height="14" rx="4"/>`;
      g += `<line class="maxtick" x1="${X(s.max)}" x2="${X(s.max)}" y1="${y - 6}" y2="${y + 6}"/>`;
      g += `<circle class="med" cx="${X(s.med)}" cy="${y}" r="5"/>`;
      g += `<text class="row-val" x="${width - right + 10}" y="${y + 4}">${r1(s.med)}</text>`;
      g += `</a>`;
    });
    return g + `</svg>`;
  }

  function histogram(values, width, binSize = 10) {
    const H = 170, top = 12, bottom = 26, left = 34, right = 8;
    const lo = Math.floor(Math.min(...values) / binSize) * binSize;
    const hi = Math.ceil((Math.max(...values) + 0.001) / binSize) * binSize;
    const bins = [];
    for (let b = lo; b < hi; b += binSize) bins.push({ b, n: values.filter((v) => v >= b && v < b + binSize).length });
    const maxN = Math.max(...bins.map((b) => b.n));
    const bw = (width - left - right) / bins.length;
    const Y = (n) => top + (H - top - bottom) * (1 - n / maxN);
    let g = `<svg class="viz" viewBox="0 0 ${width} ${H}" width="100%" height="${H}" role="img" aria-label="Distance distribution">`;
    ticks(0, maxN, 3).forEach((v) => {
      g += `<line class="grid" x1="${left}" x2="${width - right}" y1="${Y(v)}" y2="${Y(v)}"/><text class="axis" x="${left - 6}" y="${Y(v) + 3}" text-anchor="end">${v}</text>`;
    });
    bins.forEach((b, i) => {
      const x = left + i * bw;
      const tipHtml = `<b>${b.b}–${b.b + binSize} yds</b><br>${b.n} shot${b.n === 1 ? "" : "s"}`;
      g += `<g data-tip="${esc(tipHtml)}"><rect class="hit" x="${x}" y="${top}" width="${bw}" height="${H - top - bottom}"/>`;
      if (b.n) g += `<path class="bar" d="${roundedTop(x + 1, Y(b.n), Math.max(1, bw - 2), H - bottom - Y(b.n), 4)}"/>`;
      g += `</g>`;
    });
    const step = Math.max(1, Math.ceil(bins.length / Math.floor((width - left) / 46)));
    bins.forEach((b, i) => { if (i % step === 0) g += `<text class="axis" x="${left + i * bw}" y="${H - 8}" text-anchor="middle">${b.b}</text>`; });
    return g + `</svg>`;
  }
  // Bar with rounded data end, flat on the baseline.
  function roundedTop(x, y, w, h, r) {
    r = Math.min(r, w / 2, h);
    return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
  }

  // Dispersion around the pin for shots aimed at the green.
  function dispersion(pts, width) {
    const size = Math.min(width, 380), H = size, c = size / 2;
    const ext = Math.max(25, ...pts.map((p) => Math.max(Math.abs(p.x), Math.abs(p.y)))) * 1.1;
    const S = (c - 18) / ext;
    let g = `<svg class="viz" viewBox="0 0 ${size} ${H}" width="${size}" height="${H}" role="img" aria-label="Where shots finished relative to the pin">`;
    ticks(0, ext, 4).filter((v) => v > 0).forEach((v) => {
      g += `<circle class="ring" cx="${c}" cy="${c}" r="${v * S}"/><text class="axis" x="${c + v * S * 0.707 + 3}" y="${c - v * S * 0.707 - 3}">${v}</text>`;
    });
    g += `<line class="grid" x1="${c}" x2="${c}" y1="8" y2="${H - 8}"/><line class="grid" x1="8" x2="${size - 8}" y1="${c}" y2="${c}"/>`;
    g += `<text class="axis" x="${c}" y="14" text-anchor="middle">Long</text><text class="axis" x="${c}" y="${H - 4}" text-anchor="middle">Short</text>`;
    g += `<text class="axis" x="10" y="${c - 6}">Left</text><text class="axis" x="${size - 10}" y="${c - 6}" text-anchor="end">Right</text>`;
    pts.forEach((p) => {
      const tipHtml = `<b>${esc(p.s.date)} · ${esc(p.s.course)} · hole ${p.s.hole}</b><br>${r1(p.target)} yds out → ${Math.abs(Math.round(p.y))} ${p.y < 0 ? "short" : "long"}, ${Math.abs(Math.round(p.x))} ${p.x < 0 ? "left" : "right"}<br>finished: ${esc(lieKey(p.s.end))}`;
      g += `<a href="#/r/${encodeURIComponent(p.s.round)}/${p.s.hole}" data-tip="${esc(tipHtml)}"><circle class="hit" cx="${c + p.x * S}" cy="${c - p.y * S}" r="12"/>`;
      g += `<circle class="dot${lieKey(p.s.end) === "Green" ? " on" : ""}" cx="${c + p.x * S}" cy="${c - p.y * S}" r="5"/></a>`;
    });
    g += `<text class="pin-mark" x="${c}" y="${c + 5}" text-anchor="middle">⛳</text>`;
    return g + `</svg>`;
  }

  function trend(points, width) {
    const H = 160, top = 14, bottom = 26, left = 38, right = 14;
    const vals = points.map((p) => p.v);
    const lo = Math.min(...vals) * 0.92, hi = Math.max(...vals) * 1.06;
    const X = (i) => left + (points.length === 1 ? 0.5 : i / (points.length - 1)) * (width - left - right);
    const Y = (v) => top + (H - top - bottom) * (1 - (v - lo) / (hi - lo || 1));
    let g = `<svg class="viz" viewBox="0 0 ${width} ${H}" width="100%" height="${H}" role="img" aria-label="Median distance by round">`;
    ticks(lo, hi, 3).forEach((v) => { g += `<line class="grid" x1="${left}" x2="${width - right}" y1="${Y(v)}" y2="${Y(v)}"/><text class="axis" x="${left - 6}" y="${Y(v) + 3}" text-anchor="end">${v}</text>`; });
    g += `<polyline class="line" points="${points.map((p, i) => `${X(i)},${Y(p.v)}`).join(" ")}"/>`;
    points.forEach((p, i) => {
      const tipHtml = `<b>${esc(p.date)}</b> · ${esc(p.course)}<br>median ${r1(p.v)} yds · ${p.n} shot${p.n === 1 ? "" : "s"}`;
      g += `<g data-tip="${esc(tipHtml)}"><rect class="hit" x="${X(i) - 18}" y="${top}" width="36" height="${H - top - bottom}"/><circle class="pt" cx="${X(i)}" cy="${Y(p.v)}" r="4.5"/></g>`;
    });
    const step = Math.max(1, Math.ceil(points.length / Math.floor((width - left) / 70)));
    points.forEach((p, i) => { if (i % step === 0 || i === points.length - 1) g += `<text class="axis" x="${X(i)}" y="${H - 8}" text-anchor="middle">${esc((p.date || "").slice(5).replace("-", "/"))}</text>`; });
    return g + `</svg>`;
  }

  // Stacked bar of where shots finished; legend always, labels on big segments.
  function lieBar(shots) {
    const counts = LIES.map((l) => ({ ...l, n: shots.filter((s) => lieKey(s.end) === l.key).length }));
    const total = counts.reduce((t, c) => t + c.n, 0);
    if (!total) return "";
    const segs = counts.filter((c) => c.n).map((c) =>
      `<div class="seg" style="flex:${c.n};background:${c.color}" data-tip="${esc(`<b>${c.key}</b><br>${c.n} of ${total} · ${pct(c.n, total)}%`)}">${pct(c.n, total) >= 12 ? `<span>${pct(c.n, total)}%</span>` : ""}</div>`).join("");
    const legend = counts.filter((c) => c.n).map((c) => `<span><i style="background:${c.color}"></i>${c.key} ${pct(c.n, total)}%</span>`).join("");
    return `<div class="liebar">${segs}</div><div class="viz-legend">${legend}</div>`;
  }

  // ---------- views ----------
  function frame() {
    return Math.max(280, Math.min($("clubs-view").clientWidth - 44, 1136));
  }

  async function renderOverview() {
    const shots = await loadShots();
    const by = groupBy(shots);
    const width = frame();
    const rows = [...by.entries()]
      .filter(([c]) => c !== UNTAGGED && !/putt/i.test(c))
      .map(([club, list]) => ({ club, list, full: fullSwings(list) }))
      .filter((r) => r.full.length >= 3)
      .map((r) => ({ ...r, s: summary(r.full.map((s) => s.yards)) }))
      .sort((a, b) => b.s.med - a.s.med);

    // Gapping insights between neighbouring clubs.
    const notes = [];
    for (let i = 0; i < rows.length - 1; i++) {
      const a = rows[i], b = rows[i + 1], gap = a.s.med - b.s.med;
      if (gap < 7) notes.push(`<b>${esc(a.club)}</b> and <b>${esc(b.club)}</b> go about the same distance (${r1(a.s.med)} vs ${r1(b.s.med)} yds median).`);
      else if (gap > 30) notes.push(`${r1(gap)}-yard gap between <b>${esc(a.club)}</b> (${r1(a.s.med)}) and <b>${esc(b.club)}</b> (${r1(b.s.med)}).`);
    }
    const sparse = [...by.entries()].filter(([c, l]) => c !== UNTAGGED && !/putt/i.test(c) && fullSwings(l).length < 3).map(([c]) => c);
    const untagged = (by.get(UNTAGGED) || []).length;

    const cards = [...by.entries()]
      .sort((a, b) => clubRank(a[0]) - clubRank(b[0]) || (a[0] === UNTAGGED) - (b[0] === UNTAGGED))
      .map(([club, list]) => {
        const full = fullSwings(list), s = full.length ? summary(full.map((x) => x.yards)) : null;
        return `<a class="club-card${club === UNTAGGED ? " muted" : ""}" href="#/clubs/${encodeURIComponent(club)}">
          <div class="cc-name">${esc(club)}</div>
          <div class="cc-big">${s ? r1(s.med) : "–"}<small>${s ? " yds" : ""}</small></div>
          <div class="cc-sub">${list.length} shots${s ? ` · ${full.length} full · max ${r1(s.max)}` : ""}</div>
        </a>`;
      }).join("");

    $("clubs-view").innerHTML = `
      <section class="viz-card">
        <div class="viz-head"><h2>Bag gapping</h2><span>full swings (no chips, bunker shots or partials) · median dot, box = middle half, whisker = typical range (10th–90th pct), tick = longest</span></div>
        ${rows.length ? gappingChart(rows, width) : `<p class="note">Not enough full swings yet.</p>`}
        ${notes.length || sparse.length || untagged ? `<ul class="insights">
          ${notes.map((n) => `<li>${n}</li>`).join("")}
          ${sparse.length ? `<li>Not enough full swings to chart yet: ${sparse.map(esc).join(", ")}.</li>` : ""}
          ${untagged ? `<li>${untagged} shots have no club tagged. Tag them in the Garmin Golf app and they'll count after your next round syncs.</li>` : ""}
        </ul>` : ""}
      </section>
      <div class="list-head"><h1>Clubs</h1></div>
      <div class="club-grid">${cards}</div>`;
    bindTips($("clubs-view"));
  }

  async function renderClub(club) {
    const shots = await loadShots();
    const list = shots.filter((s) => s.club === club);
    const width = frame();
    if (!list.length) {
      $("clubs-view").innerHTML = `<p class="note">No shots with “${esc(club)}”. <a href="#/clubs">Back to clubs</a></p>`;
      return;
    }
    const full = fullSwings(list);
    const s = full.length ? summary(full.map((x) => x.yards)) : null;
    const half = width >= 760 ? Math.floor((width - 18) / 2) - 36 : width - 36;

    // Shots aimed at the green: approaches, and tee shots on par 3s.
    const atGreen = list.filter((x) => x.start && x.end && x.pin && !/putt/i.test(club) &&
      (x.type === "APPROACH" || (x.first && x.par === 3)));
    const pts = atGreen.map((x) => ({ ...vsPin(x, x.pin), s: x })).filter((p) => p.x != null && Math.abs(p.y) < 150);
    const gir = atGreen.filter((x) => lieKey(x.end) === "Green");
    const prox = gir.map((x) => Math.hypot(...metres(x.end, x.pin)) * YD);
    const lr = (sel) => pct(pts.filter(sel).length, pts.length);

    // Tee shots on par 4/5 with a fairway result on the scorecard.
    const tee = list.filter((x) => x.first && x.par >= 4 && x.fairway);
    const fw = { LEFT: 0, HIT: 0, RIGHT: 0 };
    tee.forEach((x) => (fw[x.fairway] = (fw[x.fairway] || 0) + 1));

    // Median per round, oldest first.
    const perRound = [...groupByKey(full, (x) => x.round).values()]
      .map((l) => ({ date: l[0].date, course: l[0].course, n: l.length, v: q(sorted(l.map((x) => x.yards)), 0.5) }))
      .sort((a, b) => (a.date || "").localeCompare(b.date || ""));

    const tile = (label, value, sub) => `<div class="stat"><small>${label}</small><b>${value}</b><span>${sub}</span></div>`;
    const typeCounts = [...groupByKey(list, (x) => x.type)].map(([k, v]) => `${v.length} ${k.toLowerCase()}`).join(" · ");

    $("clubs-view").innerHTML = `
      <div class="club-head">
        <a href="#/clubs" class="back">‹ All clubs</a>
        <h1>${esc(club)}</h1>
        <span>${list.length} shots · ${typeCounts}</span>
      </div>
      <section class="stats">
        ${tile("Median", s ? `${r1(s.med)}<em>yds</em>` : "–", s ? `${full.length} full swings` : "no full swings")}
        ${tile("Typical range", s ? `${r1(s.p10)}–${r1(s.p90)}` : "–", s ? `middle half ${r1(s.p25)}–${r1(s.p75)}` : "")}
        ${tile("Longest", s ? `${r1(s.max)}<em>yds</em>` : "–", s ? `avg ${r1(s.mean)}` : "")}
        ${tee.length >= 3
          ? tile("Fairways", `${pct(fw.HIT, tee.length)}%`, `${fw.HIT} of ${tee.length} tee shots`)
          : atGreen.length >= 3
            ? tile("Greens hit", `${pct(gir.length, atGreen.length)}%`, `${gir.length} of ${atGreen.length} at the green`)
            : tile("Consistency", s && s.n >= 4 ? `±${r1((s.p75 - s.p25) / 2)}` : "–", "yds around the median")}
      </section>

      <div class="viz-grid">
        ${s && full.length >= 3 ? `<section class="viz-card">
          <div class="viz-head"><h2>Distance</h2><span>${full.length} full swings, total yards incl. roll</span></div>
          ${histogram(full.map((x) => x.yards), half)}
        </section>` : ""}

        ${pts.length >= 3 ? `<section class="viz-card">
          <div class="viz-head"><h2>Misses vs the pin</h2><span>${pts.length} shots at the green · solid = finished on the green</span></div>
          <div class="disp-wrap">${dispersion(pts, half)}
            <div class="disp-stats">
              <div><b>${pct(gir.length, atGreen.length)}%</b><span>on the green</span></div>
              <div><b>${prox.length ? r1(mean(prox)) : "–"}</b><span>yds avg to pin when on</span></div>
              <div><b>${lr((p) => p.x < -5)}% / ${lr((p) => p.x > 5)}%</b><span>left / right (>5 yds)</span></div>
              <div><b>${lr((p) => p.y < -5)}% / ${lr((p) => p.y > 5)}%</b><span>short / long (>5 yds)</span></div>
            </div>
          </div>
        </section>` : ""}

        ${tee.length >= 3 ? `<section class="viz-card">
          <div class="viz-head"><h2>Off the tee</h2><span>${tee.length} tee shots on par 4s and 5s (Garmin fairway result)</span></div>
          <div class="fw">
            ${["LEFT", "HIT", "RIGHT"].map((k) => `<div class="fw-col" data-tip="${esc(`<b>${k === "HIT" ? "Fairway" : "Missed " + k.toLowerCase()}</b><br>${fw[k]} of ${tee.length}`)}">
              <div class="fw-bar"><div style="height:${pct(fw[k], tee.length)}%"></div></div>
              <b>${pct(fw[k], tee.length)}%</b><span>${k === "HIT" ? "Fairway" : "Miss " + k.toLowerCase()}</span></div>`).join("")}
          </div>
        </section>` : ""}

        <section class="viz-card">
          <div class="viz-head"><h2>Where it finished</h2><span>all ${list.length} shots</span></div>
          ${lieBar(list)}
        </section>

        ${perRound.length >= 2 ? `<section class="viz-card">
          <div class="viz-head"><h2>Distance by round</h2><span>median full swing per round</span></div>
          ${trend(perRound, half)}
        </section>` : ""}
      </div>

      <section class="viz-card">
        <div class="viz-head"><h2>Every shot</h2><span>click a row to see it on the map</span></div>
        <div class="table-wrap"><table class="shot-table">
          <thead><tr><th>Date</th><th>Course</th><th>Hole</th><th>Type</th><th class="num">Yds</th><th>From → to</th></tr></thead>
          <tbody>${[...list].sort((a, b) => (b.date || "").localeCompare(a.date || "") || a.hole - b.hole || a.n - b.n).map((x) => `
            <tr onclick="location.hash='#/r/${encodeURIComponent(x.round)}/${x.hole}'">
              <td>${esc(x.date)}</td><td>${esc(x.course)}</td><td>${x.hole}${x.par ? ` <small>par ${x.par}</small>` : ""}</td>
              <td>${esc(x.type.toLowerCase())}</td><td class="num">${x.yards ?? "–"}</td>
              <td>${esc([x.start && x.start.lie, x.end && x.end.lie].filter(Boolean).join(" → "))}</td></tr>`).join("")}
          </tbody></table></div>
      </section>`;
    bindTips($("clubs-view"));
  }

  const groupByKey = (arr, fn) => arr.reduce((m, x) => { const k = fn(x); (m.get(k) || m.set(k, []).get(k)).push(x); return m; }, new Map());
  const groupBy = (shots) => groupByKey(shots, (s) => s.club);

  let current = null;
  async function render(club) {
    current = club;
    $("clubs-view").innerHTML = `<p class="note">Loading every shot…</p>`;
    try {
      if (club) await renderClub(club); else await renderOverview();
    } catch (e) {
      console.error(e);
      $("clubs-view").innerHTML = `<p class="note">Couldn't load shot data.</p>`;
    }
  }
  let rt;
  window.addEventListener("resize", () => {
    if ($("clubs-view").hidden) return;
    clearTimeout(rt);
    rt = setTimeout(() => render(current), 200);
  });

  window.Clubs = { render, _vsPin: vsPin, _summary: summary };
})();
