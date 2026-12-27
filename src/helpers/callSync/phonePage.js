// The phone page: one self-contained document. No outside requests, no fonts to
// fetch, and every piece of call text goes in through textContent.
const CSS = `
:root{
  color-scheme:light;
  --bg:#faf8f5;--surface:#fff;--sunk:#f0ede8;--line:#e8e4de;--ink:#1a1a1a;--ink-2:#47423d;--muted:#6b6560;--faint:#a39d96;
  --red-ink:#9b2c1f;--red-soft:#fbefec;
  --ring:0 0 0 1px rgb(72 58 40/.09),0 1px 2px rgb(72 58 40/.04),0 2px 6px rgb(72 58 40/.03);
  --out:cubic-bezier(.23,1,.32,1);
  --serif:ui-serif,"New York",Georgia,serif;
}
*{box-sizing:border-box;margin:0;-webkit-tap-highlight-color:transparent}
html{background:var(--bg);overscroll-behavior:none;-webkit-text-size-adjust:100%}
body{font:15px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue",Arial,sans-serif;color:var(--ink);min-height:100dvh}
main{max-width:680px;min-height:100dvh;margin:0 auto;display:flex;flex-direction:column;padding:calc(20px + env(safe-area-inset-top)) 16px calc(32px + env(safe-area-inset-bottom))}
h1,h2.title{font-family:var(--serif);font-weight:500;letter-spacing:-.015em;line-height:1.15;overflow-wrap:anywhere}
h1{font-size:28px}
h2.title{font-size:26px}
button,input{font:inherit;color:inherit}
button{border:0;padding:0;background:none;cursor:pointer;touch-action:manipulation;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
[hidden]{display:none!important}
.primary{display:flex;align-items:center;justify-content:center;width:100%;min-height:52px;border-radius:999px;background:var(--ink);color:#fff;font-size:16px;font-weight:600;transition:transform 140ms var(--out)}
.primary:active{transform:scale(.97)}
.primary:disabled{opacity:.5;cursor:not-allowed}
.field{width:100%;min-height:48px;border-radius:8px;border:0;background:var(--surface);box-shadow:var(--ring);padding:0 14px;font-size:16px}
.field::placeholder{color:var(--muted)}
.search{margin:16px 0 4px}
.group{margin:22px 4px 8px;font-size:13px;font-weight:600;color:var(--muted)}
.group::first-letter{text-transform:uppercase}
.list{list-style:none;padding:0;background:var(--surface);border-radius:12px;box-shadow:var(--ring);overflow:hidden}
.list li+li{border-top:1px solid var(--line)}
.row{display:block;width:100%;text-align:left;padding:14px 16px;min-height:44px;transition:background-color 140ms ease}
.row:active{background:var(--sunk)}
.row b{display:block;font-size:16px;font-weight:600;line-height:1.35;overflow-wrap:anywhere}
.row .meta{margin-top:2px}
.row p{margin-top:6px;color:var(--ink-2);font-size:14px;line-height:1.45;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.meta{font-size:13px;color:var(--muted);font-variant-numeric:tabular-nums}
.back{display:inline-flex;align-self:flex-start;align-items:center;gap:4px;min-height:44px;margin:-10px 0 6px -6px;padding:0 12px 0 4px;font-weight:600;color:var(--ink-2)}
.tabs{display:grid;grid-template-columns:1fr 1fr;gap:3px;margin:18px 0 14px;padding:3px;border-radius:11px;background:var(--sunk)}
.tabs button{min-height:44px;border-radius:8px;font-weight:600;color:var(--muted);transition:background-color 140ms ease,color 140ms ease}
.tabs [aria-selected=true]{background:var(--surface);color:var(--ink);box-shadow:var(--ring)}
.turn{display:grid;grid-template-columns:52px minmax(0,1fr);column-gap:8px;padding:10px 8px;margin:0 -8px;border-radius:8px;transition:background-color 140ms ease}
.turn.now{background:var(--sunk)}
.turn button{position:relative;align-self:start;text-align:left;font-size:13px;line-height:22px;color:var(--muted);font-variant-numeric:tabular-nums;text-decoration:underline;text-decoration-color:var(--faint);text-underline-offset:3px}
.turn button::before{content:"";position:absolute;inset:-11px -8px}
.turn .time{font-size:13px;line-height:22px;color:var(--muted);font-variant-numeric:tabular-nums}
.turn.plain{grid-template-columns:minmax(0,1fr)}
.turn strong{display:block;font-size:13px;line-height:22px;font-weight:600;color:var(--ink-2);overflow-wrap:anywhere}
.turn p,.notes{white-space:pre-wrap;overflow-wrap:anywhere;font-size:16px;line-height:1.5;max-width:65ch}
.quiet{color:var(--muted);padding:12px 0}
.call{flex:1;display:flex;flex-direction:column}
.player{position:sticky;bottom:0;margin:auto -16px calc(-32px - env(safe-area-inset-bottom));padding:10px 16px calc(10px + env(safe-area-inset-bottom));background:rgb(250 248 245/.92);-webkit-backdrop-filter:blur(12px) saturate(1.4);backdrop-filter:blur(12px) saturate(1.4);box-shadow:0 -1px 0 var(--line)}
.scrub{display:flex;align-items:center;gap:10px}
.scrub span{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums;min-width:40px}
.scrub span:last-child{text-align:right}
input[type=range]{flex:1;min-width:0;height:44px;margin:0;appearance:none;-webkit-appearance:none;background:none;touch-action:none}
input[type=range]::-webkit-slider-runnable-track{height:4px;border-radius:4px;background:linear-gradient(var(--ink),var(--ink)) 0/var(--at,0%) 100% no-repeat,#d8d4ce}
input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:18px;height:18px;margin-top:-7px;border-radius:50%;background:var(--ink)}
input[type=range]::-moz-range-track{height:4px;border-radius:4px;background:#d8d4ce}
input[type=range]::-moz-range-progress{height:4px;border-radius:4px;background:var(--ink)}
input[type=range]::-moz-range-thumb{width:18px;height:18px;border:0;border-radius:50%;background:var(--ink)}
.keys{display:grid;grid-template-columns:1fr 60px 72px 60px 1fr;align-items:center;justify-items:center}
.keys button{min-width:52px;min-height:52px;border-radius:999px;font-weight:600;font-size:15px;font-variant-numeric:tabular-nums;transition:transform 140ms var(--out)}
.keys button:active{transform:scale(.97)}
.keys .play{grid-column:3;display:grid;place-items:center;background:var(--ink);color:#fff;width:56px;height:56px}
.keys .speed{justify-self:end;color:var(--ink-2)}
.audio-note{font-size:13px;color:var(--muted);text-align:center;padding:2px 0 4px}
.audio-note.bad{color:var(--red-ink)}
.state{padding:56px 8px;text-align:center}
.state h2{font-family:var(--serif);font-weight:500;font-size:21px;line-height:1.25}
.state p{margin:8px auto 22px;color:var(--muted);max-width:34ch}
.state .primary{max-width:260px;margin:0 auto}
.pair{padding-top:32px}
.pair p{margin:10px 0 22px;color:var(--ink-2)}
.pair .field{text-align:center;font-size:22px;min-height:60px;letter-spacing:.16em;font-variant-numeric:tabular-nums;text-transform:uppercase;margin-bottom:12px}
.pair .field::placeholder{color:#cfc9c1}
.pair label{display:block;font-size:13px;font-weight:600;color:var(--muted);margin-bottom:6px}
.wrong{margin:0 0 12px!important;padding:10px 12px;border-radius:8px;background:var(--red-soft);color:var(--red-ink)!important;font-size:14px}
.bone{height:12px;border-radius:6px;background:var(--sunk);animation:breathe 1.4s ease-in-out infinite alternate}
.bones{padding:18px 16px;display:grid;gap:10px}
@keyframes breathe{to{opacity:.55}}
@media (hover:hover) and (pointer:fine){.row:hover{background:var(--bg)}}
@media (prefers-reduced-motion:reduce){*{transition-property:opacity,background-color,color!important}.bone{animation:none}.primary:active,.keys button:active{transform:none}}
`;

// Runs in the phone's browser. T holds the translated strings.
function client(T, LANG) {
  const root = document.getElementById("app");
  const audio = new Audio();
  audio.preload = "none";
  let page = 0;
  let query = "";
  let listScroll = 0;
  let opened = false; // the open call was reached from the list

  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === "class") node.className = value;
      else if (key === "on") for (const [name, fn] of Object.entries(value)) node.addEventListener(name, fn);
      else if (key in node && typeof value !== "string") node[key] = value;
      else node.setAttribute(key, value);
    }
    node.append(...children.filter((child) => child !== null && child !== undefined));
    return node;
  };
  const icon = (path, size = 24) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", width: size, height: size, fill: "none", stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }))
      svg.setAttribute(k, v);
    const shape = document.createElementNS("http://www.w3.org/2000/svg", "path");
    shape.setAttribute("d", path);
    svg.append(shape);
    return svg;
  };
  const PLAY = "M8 5.5v13l10.5-6.5z";
  const PAUSE = "M9 6v12M15 6v12";
  const BACK = "M15 5l-7 7 7 7";
  const clock = (value) => {
    const s = Math.max(0, Math.floor(value || 0));
    const pad = (n) => String(n).padStart(2, "0");
    const h = Math.floor(s / 3600);
    return h ? `${h}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
  };
  const length = (value) => {
    if (!value) return "";
    const minutes = Math.round(value / 60);
    const unit = (n, name) => new Intl.NumberFormat(LANG, { style: "unit", unit: name, unitDisplay: "short" }).format(n);
    if (value < 60) return unit(Math.max(1, Math.round(value)), "second");
    return minutes < 60 ? unit(minutes, "minute") : [unit(Math.floor(minutes / 60), "hour"), minutes % 60 ? unit(minutes % 60, "minute") : ""].filter(Boolean).join(" ");
  };
  // Notes are Markdown; a preview shows the words only.
  const plain = (text) =>
    text
      .split("\n")
      .map((line) => line.replace(/^\s*(?:[-*]\s+(?:\[[ xX]\]\s*)?|#+\s+|>\s*)/, "").replace(/[*`]/g, "").trim())
      .filter(Boolean)
      .join(" · ");
  // The whole notes keep their lines, with list and checkbox marks made readable.
  const readable = (text) =>
    text
      .replace(/^(\s*)[-*]\s+\[ \]\s*/gm, "$1☐ ")
      .replace(/^(\s*)[-*]\s+\[[xX]\]\s*/gm, "$1☑ ")
      .replace(/^(\s*)[-*]\s+/gm, "$1• ")
      .replace(/^#+\s+/gm, "")
      .replace(/\*\*(.+?)\*\*/g, "$1");
  const when = (iso, full) =>
    new Date(iso).toLocaleString(LANG, {
      ...(full ? { weekday: "short", month: "short", day: "numeric" } : { month: "short", day: "numeric" }),
      ...(new Date(iso).getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }),
      hour: "numeric",
      minute: "2-digit",
    });
  const heading = (iso) => {
    const day = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const ago = Math.round((day(new Date()) - day(new Date(iso))) / 86400000);
    const relative = new Intl.RelativeTimeFormat(LANG, { numeric: "auto" });
    if (ago === 0 || ago === 1) return relative.format(-ago, "day");
    if (ago > 1 && ago < 7) return T.pastWeek;
    return new Date(iso).toLocaleDateString(LANG, { month: "long", year: "numeric" });
  };
  const meta = (call, full) => [when(call.createdAt, full), length(call.duration), call.from].filter(Boolean).join(" · ");

  async function get(path) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 20000);
    try {
      const response = await fetch(path, { credentials: "same-origin", signal: abort.signal });
      if (response.status === 401) throw Object.assign(new Error(), { unpaired: true });
      if (response.status === 404) throw Object.assign(new Error(), { missing: true });
      if (!response.ok) throw new Error();
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }
  const show = (...nodes) => root.replaceChildren(...nodes);
  // Bones appear only when a load takes longer than 300 ms.
  function waiting(target, mine) {
    return setTimeout(() => {
      if (mine === page)
        target.replaceChildren(
          el("div", { class: "list bones", role: "status", "aria-label": T.loading }, ...["62%", "84%", "48%", "76%"].map((width) => { const bone = el("div", { class: "bone" }); bone.style.width = width; return bone; }))
        );
    }, 300);
  }
  const state = (title, body, action, run) =>
    el("div", { class: "state" }, el("h2", {}, title), el("p", {}, body), action ? el("button", { class: "primary", type: "button", on: { click: run } }, action) : null);
  function failed(error, retry) {
    if (error.unpaired) return pairing();
    if (error.missing) return state(T.goneTitle, T.goneBody, T.allCalls, leave);
    return state(T.offlineTitle, T.offlineBody, T.tryAgain, retry);
  }

  // Back to the list without leaving this call behind in the history.
  function leave() {
    if (opened) {
      opened = false;
      return history.back();
    }
    history.replaceState(null, "", location.pathname);
    route();
  }

  function pairing(wrong, code = "") {
    page++;
    const field = el("input", { class: "field", id: "code", autocomplete: "one-time-code", autocapitalize: "characters", autocorrect: "off", spellcheck: "false", enterkeyhint: "go", maxlength: "9", placeholder: "XXXX-XXXX" });
    field.value = code;
    const send = el("button", { class: "primary", type: "submit" }, T.connect);
    const note = el("p", { class: "wrong", role: "alert", hidden: !wrong }, wrong || "");
    const form = el("form", { on: { submit: async (event) => {
      event.preventDefault();
      if (!field.value.trim()) return field.focus();
      send.disabled = true;
      const result = await pair(field.value);
      if (result === true) return route();
      send.disabled = false;
      note.textContent = result;
      note.hidden = false;
      field.select();
    } } }, el("label", { for: "code" }, T.code), field, note, send);
    show(el("section", { class: "pair" }, el("h1", {}, T.pairTitle), el("p", {}, T.pairBody), form));
  }
  async function pair(code) {
    const name = /iPad/.test(navigator.userAgent) ? "iPad" : /iPhone/.test(navigator.userAgent) ? "iPhone" : /Android/.test(navigator.userAgent) ? "Android" : "";
    try {
      const response = await fetch("/phone/pair", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code, name }) });
      return response.ok ? true : response.status === 403 ? T.codeWrong : T.offlineBody;
    } catch {
      return T.offlineBody;
    }
  }

  function list() {
    const mine = ++page;
    const results = el("div", { "aria-live": "polite" });
    let timer;
    const search = el("input", { class: "field search", type: "search", placeholder: T.search, "aria-label": T.search, autocorrect: "off", enterkeyhint: "search", on: { input: () => {
      query = search.value;
      clearTimeout(timer);
      timer = setTimeout(load, 200);
    } } });
    search.value = query;
    show(el("h1", {}, T.title), search, results);
    let turn = 0;
    async function load() {
      const current = ++turn;
      const bones = waiting(results, mine);
      try {
        const { calls, linked } = await get(`/phone/calls?q=${encodeURIComponent(query.trim())}`);
        clearTimeout(bones);
        if (mine !== page || current !== turn) return;
        if (!calls.length) {
          results.replaceChildren(query.trim() ? el("p", { class: "quiet" }, T.noMatch) : linked ? state(T.emptyTitle, T.emptyBody) : state(T.unlinkedTitle, T.unlinkedBody));
          return;
        }
        const nodes = [];
        let last = null;
        let items = null;
        for (const call of calls) {
          const group = heading(call.createdAt);
          if (group !== last) {
            items = el("ul", { class: "list" });
            nodes.push(el("h2", { class: "group" }, group), items);
            last = group;
          }
          items.append(el("li", {}, el("button", { class: "row", type: "button", on: { click: () => { listScroll = scrollY; opened = true; location.hash = call.id; } } },
            el("b", {}, call.title || T.untitled), el("div", { class: "meta" }, meta(call)), call.preview ? el("p", {}, plain(call.preview)) : null)));
        }
        results.replaceChildren(...nodes);
        if (listScroll) scrollTo(0, listScroll);
        listScroll = 0;
      } catch (error) {
        clearTimeout(bones);
        if (mine !== page || current !== turn) return;
        const view = failed(error, load);
        if (view) results.replaceChildren(view);
      }
    }
    load();
  }

  async function detail(id) {
    const mine = ++page;
    const back = el("button", { class: "back", type: "button", on: { click: leave } }, icon(BACK, 20), T.allCalls);
    const body = el("div", { class: "call" });
    show(back, body);
    scrollTo(0, 0);
    const bones = waiting(body, mine);
    let call;
    try {
      call = await get(`/phone/calls/${id}`);
    } catch (error) {
      clearTimeout(bones);
      if (mine !== page) return;
      const view = failed(error, () => detail(id));
      if (view) body.replaceChildren(view);
      return;
    }
    clearTimeout(bones);
    if (mine !== page) return;
    const turns = call.transcript.map((entry) => {
      const timed = entry.start !== null;
      const time = !timed ? null : call.hasAudio
        ? el("button", { type: "button", "aria-label": T.playFrom.replace("{{time}}", clock(entry.start)), on: { click: () => seek(entry.start) } }, clock(entry.start))
        : el("span", { class: "time" }, clock(entry.start));
      return el("div", { class: timed ? "turn" : "turn plain" }, time, el("div", {}, entry.speaker ? el("strong", {}, entry.speaker) : null, el("p", {}, entry.text)));
    });
    const transcript = el("section", { role: "tabpanel", id: "p-transcript", "aria-labelledby": "t-transcript" }, ...(turns.length ? turns : [el("p", { class: "quiet" }, T.noTranscript)]));
    const notes = el("section", { role: "tabpanel", id: "p-notes", "aria-labelledby": "t-notes" }, call.notes.trim() ? el("div", { class: "notes" }, readable(call.notes)) : el("p", { class: "quiet" }, T.noNotes));
    const tab = (name, label, on) => el("button", { type: "button", role: "tab", id: `t-${name}`, "aria-controls": `p-${name}`, on: { click: on, keydown: (event) => {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") { const other = event.currentTarget === first ? second : first; other.click(); other.focus(); }
    } } }, label);
    const pick = (showNotes) => {
      notes.hidden = !showNotes;
      transcript.hidden = showNotes;
      first.setAttribute("aria-selected", String(!showNotes));
      second.setAttribute("aria-selected", String(showNotes));
      first.tabIndex = showNotes ? -1 : 0;
      second.tabIndex = showNotes ? 0 : -1;
    };
    const first = tab("transcript", T.transcript, () => pick(false));
    const second = tab("notes", T.notes, () => pick(true));
    pick(!turns.length && !!call.notes.trim());
    // The page follows the voice until the person scrolls; playing again or
    // tapping a time picks it up.
    let follow = true;
    let last = -1;
    for (const name of ["touchmove", "wheel"])
      transcript.addEventListener(name, () => (follow = false), { passive: true });
    const player = call.hasAudio ? makePlayer(call, mine, (seconds) => {
      let active = -1;
      call.transcript.forEach((entry, index) => { if (entry.start !== null && entry.start <= seconds + 0.05) active = index; });
      if (active === last) return;
      last = active;
      turns.forEach((node, index) => node.classList.toggle("now", index === active));
      if (active >= 0 && follow && !audio.paused && !transcript.hidden)
        turns[active].scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion:reduce)").matches ? "auto" : "smooth" });
    }, () => (follow = true)) : null;
    const seek = (seconds) => player.seek(seconds);
    body.replaceChildren(el("h2", { class: "title" }, call.title || T.untitled), el("p", { class: "meta" }, meta(call, true)),
      ...(player ? [] : [el("p", { class: "meta" }, T.noAudio)]),
      el("div", { class: "tabs", role: "tablist" }, first, second), transcript, notes, ...(player ? [player.node] : []));
  }

  function makePlayer(call, mine, onTime, onStart) {
    const at = el("span", {}, "0:00");
    const total = el("span", {}, clock(call.duration));
    const bar = el("input", { type: "range", min: "0", max: String(Math.max(1, Math.floor(call.duration))), value: "0", step: "1", "aria-label": T.position });
    const note = el("p", { class: "audio-note", role: "status", hidden: true });
    const play = el("button", { class: "play", type: "button", "aria-label": T.play }, icon(PLAY));
    const speeds = [1, 1.25, 1.5, 2];
    let speed = 0;
    let dragging = false;
    const rate = el("button", { class: "speed", type: "button" });
    const label = () => {
      rate.textContent = `${speeds[speed].toLocaleString(LANG)}×`;
      rate.setAttribute("aria-label", T.speed.replace("{{speed}}", speeds[speed].toLocaleString(LANG)));
    };
    label();
    const live = () => mine === page;
    const paint = (seconds) => {
      const end = Number(bar.max);
      bar.value = String(Math.min(end, seconds));
      bar.style.setProperty("--at", `${Math.min(100, (seconds / end) * 100)}%`);
      bar.setAttribute("aria-valuetext", clock(seconds));
      at.textContent = clock(seconds);
      onTime(seconds);
    };
    const say = (text, bad) => {
      note.textContent = text || "";
      note.hidden = !text;
      note.classList.toggle("bad", !!bad);
    };
    const load = () => {
      if (audio.dataset.id === call.id && !audio.error) return;
      audio.src = `/phone/calls/${call.id}/audio`;
      audio.dataset.id = call.id;
    };
    const start = () => {
      onStart();
      load();
      audio.playbackRate = speeds[speed];
      if (audio.readyState < 3) say(T.preparing);
      audio.play().catch((error) => { if (live() && error.name !== "AbortError") say(T.audioFailed, true); });
    };
    const button = () => {
      play.replaceChildren(icon(audio.paused ? PLAY : PAUSE));
      play.setAttribute("aria-label", audio.paused ? T.play : T.pause);
    };
    const jump = (seconds) => {
      load();
      const to = Math.max(0, Math.min(Number(bar.max), seconds));
      if (audio.readyState >= 1) audio.currentTime = to;
      else audio.addEventListener("loadedmetadata", () => (audio.currentTime = to), { once: true });
      paint(to);
    };
    const events = {
      play: button,
      pause: button,
      playing: () => say(""),
      waiting: () => say(T.preparing),
      error: () => { if (audio.getAttribute("src")) { button(); say(T.audioFailed, true); } },
      timeupdate: () => { if (!dragging) paint(audio.currentTime); },
      durationchange: () => {
        if (!Number.isFinite(audio.duration)) return;
        bar.max = String(Math.max(1, Math.floor(audio.duration)));
        total.textContent = clock(audio.duration);
      },
    };
    audio.pause();
    audio.removeAttribute("src");
    delete audio.dataset.id;
    for (const [name, fn] of Object.entries(events)) audio[`on${name}`] = () => live() && fn();
    play.addEventListener("click", () => (audio.paused ? start() : audio.pause()));
    rate.addEventListener("click", () => { speed = (speed + 1) % speeds.length; audio.playbackRate = speeds[speed]; label(); });
    bar.addEventListener("input", () => { dragging = true; paint(Number(bar.value)); });
    bar.addEventListener("change", () => { dragging = false; jump(Number(bar.value)); });
    const skip = (by, name) => el("button", { type: "button", "aria-label": name, on: { click: () => jump(Number(bar.value) + by) } }, by < 0 ? "−15" : "+15");
    const spacer = el("span");
    return {
      seek: (seconds) => { jump(seconds); start(); },
      node: el("section", { class: "player", "aria-label": T.player }, note, el("div", { class: "scrub" }, at, bar, total),
        el("div", { class: "keys" }, spacer, skip(-15, T.back15), play, skip(15, T.forward15), rate)),
    };
  }

  async function route() {
    const hash = location.hash.slice(1);
    if (hash.startsWith("code=")) {
      history.replaceState(null, "", location.pathname);
      const code = hash.slice(5);
      const result = await pair(code);
      if (result === true) return list();
      // An old link opened again on a phone that is already connected.
      const connected = await get("/phone/calls").then(() => true, () => false);
      return connected ? list() : pairing(result, code);
    }
    if (/^[a-f0-9-]{36}$/.test(hash)) return detail(hash);
    audio.pause();
    opened = false;
    list();
  }
  addEventListener("hashchange", route);
  route();
}

const escapeHtml = (value) =>
  String(value).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function renderPhonePage({ nonce, text, lang = "en" }) {
  // "<" is escaped so a translation can never close the script element.
  const data = JSON.stringify([text, lang]).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="${escapeHtml(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content">
<meta name="theme-color" content="#faf8f5">
<meta name="robots" content="noindex">
<meta name="format-detection" content="telephone=no">
<title>${escapeHtml(text.title)}</title>
<style nonce="${nonce}">${CSS}</style>
</head>
<body>
<main id="app"></main>
<script nonce="${nonce}">(${client.toString()})(...${data});</script>
</body>
</html>`;
}

module.exports = { renderPhonePage };
