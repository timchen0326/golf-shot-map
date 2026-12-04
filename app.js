/* Golf Shot Map: round list -> round -> hole, with every shot on a satellite map.
   Data comes from data/rounds.json and data/rounds/<id>.json (see fetch/). */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // ---------- clubs ----------
  const CLUB_GROUPS = [
    { key: "Driver", re: /driver|^dr$|^1w$/i, color: "#ff5d73" },
    { key: "Woods", re: /wood|^\dw$/i, color: "#ffa24d" },
    { key: "Hybrids", re: /hybrid|rescue|^\dh$/i, color: "#ffe066" },
    { key: "Irons", re: /iron|^\di$/i, color: "#4dc9ff" },
    { key: "Wedges", re: /wedge|^(pw|gw|aw|sw|lw)$|^\d\d°?$/i, color: "#c58cff" },
    { key: "Putter", re: /putt/i, color: "#ffffff" },
  ];
  const UNKNOWN = { key: "Other / untagged", color: "#9aa5a0" };
  function clubGroup(shot) {
    const name = shot.club || "";
    if (!name && shot.type === "PUTT") return CLUB_GROUPS[5];
    return CLUB_GROUPS.find((g) => g.re.test(name.trim())) || UNKNOWN;
  }

  const LIE = { TeeBox: "Tee", Fairway: "Fairway", Rough: "Rough", Bunker: "Bunker",
    Green: "Green", Water: "Water", Hazard: "Hazard", Unknown: "", OutOfBounds: "OB" };
  const lie = (p) => (p && p.lie ? (LIE[p.lie] ?? p.lie.replace(/([a-z])([A-Z])/g, "$1 $2")) : "");

  const fmtDate = (iso) => {
    if (!iso) return { day: "", rest: "", full: "" };
    const d = new Date(iso + "T12:00:00");
    return {
      day: d.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
      rest: `${d.toLocaleDateString(undefined, { weekday: "short" })} · ${d.getFullYear()}`,
      full: d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" }),
    };
  };
  const toPar = (n) => (n == null ? "" : n === 0 ? "E" : n > 0 ? `+${n}` : `${n}`);
  function scoreClass(strokes, par) {
    if (!strokes || !par) return "";
    const d = strokes - par;
    return d <= -2 ? "eagle" : d === -1 ? "birdie" : d === 1 ? "bogey" : d >= 2 ? "double" : "";
  }

  // ---------- data ----------
  const cache = new Map();
  let roundsIndex = null;
  async function getJSON(url) {
    if (cache.has(url)) return cache.get(url);
    const p = fetch(url, { cache: "no-cache" }).then((r) => {
      if (!r.ok) throw new Error(`${r.status} ${url}`);
      return r.json();
    });
    cache.set(url, p);
    p.catch(() => cache.delete(url));
    return p;
  }

  // ---------- list view ----------
  async function showList() {
    $("round-view").hidden = true;
    $("clubs-view").hidden = true;
    $("list-view").hidden = false;
    $("crumb").textContent = "";
    document.title = "Golf Shot Map";
    try {
      roundsIndex = roundsIndex || (await getJSON("data/rounds.json"));
    } catch {
      roundsIndex = [];
    }
    renderStats();
    renderList();
  }

  function renderList() {
    const q = $("search").value.trim().toLowerCase();
    const rows = roundsIndex.filter((r) =>
      !q || (r.course || "").toLowerCase().includes(q) || (r.date || "").includes(q));
    if (!roundsIndex.length) {
      $("rounds").innerHTML = `<div class="empty">No rounds yet.<br>
        Run the <b>Fetch rounds</b> workflow in the repo's Actions tab to pull them from Garmin.</div>`;
      return;
    }
    if (!rows.length) {
      $("rounds").innerHTML = `<div class="empty">No rounds match “${esc(q)}”.</div>`;
      return;
    }
    $("rounds").innerHTML = rows.map((r) => {
      const d = r.date ? new Date(r.date + "T12:00:00") : null;
      const date = d ? `${r.date.replace(/-/g, ".")} · ${d.toLocaleDateString(undefined, { weekday: "short" })}` : "";
      const meta = [
        r.holesCompleted ? `${r.holesCompleted} holes` : "",
        r.putts ? `${r.putts} putts` : "",
        r.shots ? `${r.shots} shots` : "no GPS shots",
      ].filter(Boolean).join(" · ");
      return `<a class="round-card" href="#/r/${encodeURIComponent(r.id)}">
        <div class="hole3d" data-round="${esc(r.id)}">
          <span class="h3d-label"></span><span class="h3d-status">Scanning terrain</span>
        </div>
        <div class="card-body">
          <div class="card-date">${esc(date)}</div>
          <div class="card-course">${esc(r.course)}</div>
          <div class="card-meta">${esc(meta)}</div>
          <div class="card-score"><b>${esc(r.strokes ?? "–")}</b><span>${esc(toPar(r.toPar))}</span></div>
        </div>
      </a>`;
    }).join("");
    if (window.Hole3D) window.Hole3D.scan();
  }

  function renderStats() {
    const rs = roundsIndex || [];
    const full = rs.filter((r) => r.holesCompleted >= 18 && r.strokes);
    // Best = lowest score against par, so a par-58 executive course doesn't win on raw strokes.
    const best = full.filter((r) => r.toPar != null).reduce((a, r) => (!a || r.toPar < a.toPar ? r : a), null);
    const avg = (arr, k) => arr.length ? arr.reduce((t, r) => t + (r[k] || 0), 0) / arr.length : null;
    const courses = new Set(rs.map((r) => r.course)).size;
    const shots = rs.reduce((t, r) => t + (r.shots || 0), 0);
    const cell = (label, value, sub) =>
      `<div class="stat"><small>${label}</small><b>${esc(value)}</b><span>${esc(sub)}</span></div>`;
    $("stats").innerHTML = rs.length ? [
      cell("Rounds", rs.length, `${courses} course${courses === 1 ? "" : "s"}`),
      cell("Best vs par", best ? toPar(best.toPar) : "–", best ? `${best.strokes} · ${best.course.split(/ golf| ~/i)[0]}` : ""),
      cell("Avg score", full.length ? Math.round(avg(full, "strokes")) : "–", full.length ? `avg ${(avg(full, "putts")).toFixed(1)} putts` : ""),
      cell("Shots mapped", shots, "GPS-tracked"),
    ].join("") : "";
    const last = rs[0];
    $("sys").innerHTML = last ? `<i></i> Last round · ${esc(last.date || "")}` : "";
  }
  $("search").addEventListener("input", () => roundsIndex && renderList());

  // ---------- map ----------
  const TILE_URL = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
  const NATIVE_MAX = 19;
  let map, layer;
  function ensureMap() {
    if (map) return;
    map = L.map("map", {
      zoomControl: true, maxZoom: 21,
      // Fractional zoom: the wheel/pinch scales the tiles already on screen and
      // only swaps imagery when it crosses a whole zoom level.
      zoomSnap: 0.25, zoomDelta: 0.5, wheelPxPerZoomLevel: 90,
    });
    L.tileLayer(TILE_URL, {
      maxNativeZoom: NATIVE_MAX, maxZoom: 21,
      keepBuffer: 6,              // keep more off-screen tiles when panning
      updateWhenZooming: false,   // don't fetch every in-between level mid-pinch
      attribution: "Imagery © Esri, Maxar, Earthstar Geographics",
    }).addTo(map);
    layer = L.layerGroup().addTo(map);
    map.on("moveend", () => warmTiles());
  }

  // ---------- tile prefetch ----------
  // Download the imagery around a hole for the zoom levels you're likely to
  // use, so zooming in/out and switching holes shows tiles straight from the
  // browser cache instead of blank squares.
  const fetched = new Set();
  const queue = [];
  let inflight = 0;
  function tileUrl(z, x, y) {
    return TILE_URL.replace("{z}", z).replace("{x}", x).replace("{y}", y);
  }
  function pump() {
    while (inflight < 6 && queue.length) {
      const url = queue.shift();
      inflight++;
      const img = new Image();
      img.onload = img.onerror = () => { inflight--; pump(); };
      img.src = url;
    }
  }
  function prefetch(bounds, zMin, zMax, { front = false } = {}) {
    if (!bounds || !bounds.isValid()) return;
    const urls = [];
    for (let z = Math.max(1, zMin); z <= Math.min(NATIVE_MAX, zMax); z++) {
      const nw = map.project(bounds.getNorthWest(), z).divideBy(256).floor();
      const se = map.project(bounds.getSouthEast(), z).divideBy(256).floor();
      if ((se.x - nw.x + 1) * (se.y - nw.y + 1) > 400) continue; // too big an area
      for (let x = nw.x; x <= se.x; x++)
        for (let y = nw.y; y <= se.y; y++) {
          const u = tileUrl(z, x, y);
          if (!fetched.has(u)) { fetched.add(u); urls.push(u); }
        }
    }
    if (front) queue.unshift(...urls); else queue.push(...urls);
    pump();
  }
  // Current view first (one level out and two in), then the given holes at
  // the zoom they'll open at.
  function warmTiles(holeBounds = []) {
    const z = Math.round(map.getZoom());
    const view = map.getBounds();
    const c = view.getCenter();
    // Zooming out k levels shows 2^k times the area, so widen the box to match.
    const around = (scale) => {
      const dy = (view.getNorth() - view.getSouth()) * scale / 2;
      const dx = (view.getEast() - view.getWest()) * scale / 2;
      return L.latLngBounds([c.lat - dy, c.lng - dx], [c.lat + dy, c.lng + dx]);
    };
    prefetch(around(1.4), z, z, { front: true });
    for (let k = 1; k <= 3; k++) prefetch(around(Math.pow(2, k) * 1.2), z - k, z - k);
    prefetch(around(1), z + 1, z + 1);
    prefetch(around(0.5), z + 2, z + 2);   // zooming in usually targets the middle
    holeBounds.forEach((b) => {
      if (!b || !b.isValid()) return;
      const hz = Math.min(NATIVE_MAX, Math.round(map.getBoundsZoom(b.pad(0.15))));
      prefetch(b.pad(0.4), hz - 1, hz + 2);
    });
  }
  function holeBounds(h) {
    const pts = [];
    h.shots.forEach((s) => { s.start && pts.push(ll(s.start)); s.end && pts.push(ll(s.end)); });
    if (h.pin) pts.push(ll(h.pin));
    return pts.length ? L.latLngBounds(pts) : null;
  }
  const ll = (p) => [p.lat, p.lon];

  function shotIcon(n, color, small) {
    return L.divIcon({
      className: "",
      html: `<div class="shot-marker${small ? " small" : ""}" style="background:${color}">${n}</div>`,
      iconSize: small ? [16, 16] : [22, 22],
      iconAnchor: small ? [8, 8] : [11, 11],
    });
  }
  const pinIcon = L.divIcon({ className: "", html: '<div class="pin">⛳</div>', iconSize: [22, 22], iconAnchor: [5, 21] });
  const ballIcon = L.divIcon({ className: "", html: '<div class="ball"></div>', iconSize: [10, 10], iconAnchor: [5, 5] });

  const shotLines = new Map(); // "hole-n" -> polyline
  function tipText(h, s) {
    const parts = [`#${s.n}`, s.club || (s.type === "PUTT" ? "Putt" : "Club not tagged")];
    if (s.yards != null) parts.push(`${s.yards} yds`);
    const lies = [lie(s.start), lie(s.end)].filter(Boolean).join(" → ");
    return esc(parts.join(" · ")) + (lies ? `<br><span style="opacity:.75">${esc(lies)}</span>` : "");
  }

  function drawHole(h, { small = false, label = false } = {}) {
    const pts = [];
    h.shots.forEach((s) => {
      if (!s.start) return;
      const g = clubGroup(s);
      pts.push(ll(s.start));
      if (s.end) {
        pts.push(ll(s.end));
        const line = L.polyline([ll(s.start), ll(s.end)], {
          color: g.color, weight: small ? 2.5 : 3.5, opacity: 0.95,
          dashArray: s.type === "PUTT" || g.key === "Putter" ? "4 6" : null,
        }).bindTooltip(tipText(h, s), { className: "shot-tip", sticky: true });
        line.addTo(layer);
        shotLines.set(`${h.number}-${s.n}`, line);
      }
      L.marker(ll(s.start), { icon: shotIcon(s.n, g.color, small), zIndexOffset: 100 + s.n })
        .bindTooltip(tipText(h, s), { className: "shot-tip", direction: "top", offset: [0, -10] })
        .addTo(layer);
    });
    const last = [...h.shots].reverse().find((s) => s.end);
    if (last && !(h.pin && last.end.lie === "Green" && last.type === "PUTT")) {
      L.marker(ll(last.end), { icon: ballIcon }).addTo(layer);
    }
    if (h.pin) {
      pts.push(ll(h.pin));
      L.marker(ll(h.pin), { icon: pinIcon, zIndexOffset: 1000 }).bindTooltip(`Hole ${h.number} pin`).addTo(layer);
    }
    if (label && pts.length) {
      L.marker(pts[0], {
        icon: L.divIcon({ className: "", html: `<div class="hole-label">${h.number}</div>`, iconSize: null, iconAnchor: [-10, 20] }),
        zIndexOffset: 2000,
      }).addTo(layer);
    }
    return pts;
  }

  function fit(pts) {
    if (!pts.length) return;
    if (pts.length === 1) map.setView(pts[0], 18);
    else map.fitBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: 19 });
  }

  // ---------- round view ----------
  async function showRound(id, holeArg) {
    $("list-view").hidden = true;
    $("clubs-view").hidden = true;
    $("round-view").hidden = false;
    ensureMap();
    setTimeout(() => map.invalidateSize(), 0);

    let rnd;
    try {
      rnd = await getJSON(`data/rounds/${encodeURIComponent(id)}.json`);
    } catch {
      $("round-title").innerHTML = `<h2>Round not found</h2><div><a href="#/">Back to rounds</a></div>`;
      ["scorecard", "hole-info", "shot-list", "legend"].forEach((k) => ($(k).innerHTML = ""));
      layer && layer.clearLayers();
      return;
    }

    const d = fmtDate(rnd.date);
    $("crumb").textContent = `/ ${rnd.course} · ${d.day}`;
    document.title = `${rnd.course} ${rnd.date} · Golf Shot Map`;
    $("round-title").innerHTML = `<h2>${esc(rnd.course)}</h2>
      <div>${esc(d.full)} · ${esc(rnd.strokes ?? "–")} (${esc(toPar(rnd.toPar))})${rnd.putts ? ` · ${rnd.putts} putts` : ""}</div>`;

    const holes = rnd.holes || [];
    const firstWithShots = holes.find((h) => h.shots.length) || holes[0];
    const sel = holeArg === "all" ? "all" : Number(holeArg) || (firstWithShots && firstWithShots.number) || 1;

    // scorecard
    $("scorecard").innerHTML = holes.map((h) => `
      <button class="hole-btn${h.number === sel ? " active" : ""}${h.shots.length ? "" : " nogps"}"
              data-hole="${h.number}" title="Hole ${h.number}${h.par ? `, par ${h.par}` : ""}${h.shots.length ? "" : " (no GPS shots)"}">
        <small>${h.number}</small><span class="s ${scoreClass(h.strokes, h.par)}">${h.strokes ?? "·"}</span>
      </button>`).join("") +
      `<button class="hole-btn all${sel === "all" ? " active" : ""}" data-hole="all">All holes</button>`;
    $("scorecard").querySelectorAll("button").forEach((b) =>
      b.addEventListener("click", () => (location.hash = `#/r/${encodeURIComponent(id)}/${b.dataset.hole}`)));

    layer.clearLayers();
    shotLines.clear();
    const used = new Set();

    if (sel === "all") {
      const pts = holes.flatMap((h) => drawHole(h, { small: true, label: true }));
      fit(pts);
      $("hole-info").innerHTML = `<span class="chip">Par <b>${esc(rnd.par ?? "–")}</b></span>
        <span class="chip">Score <b>${esc(rnd.strokes ?? "–")}</b></span>
        <span class="chip"><b>${holes.reduce((a, h) => a + h.shots.length, 0)}</b> shots mapped</span>`;
      $("shot-list").innerHTML = holes.filter((h) => h.shots.length).map((h) =>
        `<li class="hole-group">Hole ${h.number}${h.par ? ` · par ${h.par}` : ""}${h.strokes ? ` · ${h.strokes} strokes` : ""}</li>` +
        h.shots.map((s) => shotRow(h, s, used)).join("")).join("") ||
        `<li class="note">No GPS shots in this round.</li>`;
    } else {
      const h = holes.find((x) => x.number === sel);
      if (!h) {
        $("hole-info").innerHTML = "";
        $("shot-list").innerHTML = `<li class="note">Hole ${sel} isn't on this scorecard.</li>`;
      } else {
        const pts = drawHole(h);
        const idx = holes.indexOf(h);
        const longest = Math.max(0, ...h.shots.filter((s) => s.type !== "PUTT").map((s) => s.yards || 0));
        $("hole-info").innerHTML = `
          <span class="chip">Hole <b>${h.number}</b></span>
          ${h.par ? `<span class="chip">Par <b>${h.par}</b></span>` : ""}
          ${h.strokes ? `<span class="chip">Score <b>${h.strokes}</b></span>` : ""}
          ${h.putts != null ? `<span class="chip">Putts <b>${h.putts}</b></span>` : ""}
          ${h.penalties ? `<span class="chip">Penalties <b>${h.penalties}</b></span>` : ""}
          ${longest ? `<span class="chip">Longest <b>${longest}</b> yds</span>` : ""}
          <span class="nav">
            <button id="prev" ${idx <= 0 ? "disabled" : ""} title="Previous hole (←)">‹</button>
            <button id="next" ${idx >= holes.length - 1 ? "disabled" : ""} title="Next hole (→)">›</button>
          </span>`;
        $("prev").onclick = () => step(-1);
        $("next").onclick = () => step(1);
        $("shot-list").innerHTML = h.shots.length
          ? h.shots.map((s) => shotRow(h, s, used)).join("")
          : `<li class="note">No GPS shots for this hole. Shots appear when your watch tracked them
             (or you added them in the Garmin Golf app).</li>`;
        if (pts.length) fit(pts);
        else {
          const any = holes.flatMap((x) => x.shots.filter((s) => s.start).map((s) => ll(s.start)));
          fit(any);
        }
      }
    }

    // shot list <-> map highlight
    $("shot-list").querySelectorAll(".shot").forEach((li) => {
      const line = shotLines.get(li.dataset.key);
      li.addEventListener("mouseenter", () => line && line.setStyle({ weight: 7 }).bringToFront());
      li.addEventListener("mouseleave", () => line && line.setStyle({ weight: sel === "all" ? 2.5 : 3.5 }));
      li.addEventListener("click", () => {
        if (!line) return;
        map.fitBounds(line.getBounds(), { padding: [80, 80], maxZoom: 19 });
        line.openTooltip(line.getCenter());
      });
    });

    // Prefetch imagery: this hole's zoom levels first, then the holes next to
    // it, then the rest of the round, so changing holes is instant too.
    const cur = holes.findIndex((x) => x.number === sel);
    const order = cur < 0 ? holes
      : [holes[cur], holes[cur + 1], holes[cur - 1], ...holes.slice(cur + 2), ...holes.slice(0, Math.max(0, cur - 1))];
    setTimeout(() => warmTiles(order.filter(Boolean).map(holeBounds)), 350);

    // legend: only clubs used here
    $("legend").innerHTML = [...CLUB_GROUPS, UNKNOWN].filter((g) => used.has(g.key))
      .map((g) => `<span><i style="background:${g.color}"></i>${g.key}</span>`).join("");

    function step(dir) {
      const i = holes.findIndex((x) => x.number === sel) + dir;
      if (holes[i]) location.hash = `#/r/${encodeURIComponent(id)}/${holes[i].number}`;
    }
    keyStep = sel === "all" ? null : step;
  }

  function shotRow(h, s, used) {
    const g = clubGroup(s);
    used.add(g.key);
    const lies = [lie(s.start), lie(s.end)].filter(Boolean).join(" → ");
    const club = s.club || (s.type === "PUTT" ? "Putt" : "Club not tagged");
    return `<li class="shot" data-key="${h.number}-${s.n}">
      <span class="num" style="background:${g.color}">${s.n}</span>
      <span><div class="club">${esc(club)}</div>${lies ? `<div class="lie">${esc(lies)}</div>` : ""}</span>
      <span class="yds">${s.yards != null ? `${s.yards} <small>yds</small>` : ""}</span>
    </li>`;
  }

  let keyStep = null;
  document.addEventListener("keydown", (e) => {
    if (!keyStep || e.target.tagName === "INPUT") return;
    if (e.key === "ArrowLeft") keyStep(-1);
    if (e.key === "ArrowRight") keyStep(1);
  });

  // ---------- router ----------
  function route() {
    const m = location.hash.match(/^#\/r\/([^/]+)(?:\/(\w+))?/);
    const c = location.hash.match(/^#\/clubs(?:\/(.+))?/);
    keyStep = null;
    $("clubs-view").hidden = !c;
    document.querySelectorAll(".tabs a").forEach((a) =>
      a.classList.toggle("active", a.dataset.tab === (c ? "clubs" : m ? "" : "rounds")));
    if (c) showClubs(c[1] ? decodeURIComponent(c[1]) : null);
    else if (m) showRound(decodeURIComponent(m[1]), m[2]);
    else showList();
    window.scrollTo(0, 0);
  }

  function showClubs(club) {
    $("list-view").hidden = true;
    $("round-view").hidden = true;
    $("crumb").textContent = club ? `/ Clubs · ${club}` : "/ Clubs";
    document.title = `${club ? club + " · " : ""}Clubs · Golf Shot Map`;
    window.Clubs.render(club);
  }
  window.addEventListener("hashchange", route);
  route();
})();
