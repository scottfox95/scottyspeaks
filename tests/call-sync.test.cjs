const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { makeMac, makeHub, join, samples } = require("./fixtures/callSync.cjs");

const only = (mac) => mac.store.get(mac.store.index.ids[0]);
const files = (directory) =>
  fs
    .readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);
const speech = (text) => ({
  transcript: text,
  segments: [{ start: 0, end: 2, text, speaker: "microphone" }],
  words: [],
  speakers: { microphone: "" },
  status: "ready",
});
function request(port, method, route, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const sent = http.request(
      { host: "127.0.0.1", port, method, path: route, headers, agent: false },
      async (response) => {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        const buffer = Buffer.concat(chunks);
        resolve({
          status: response.statusCode,
          headers: response.headers,
          buffer,
          json: () => JSON.parse(buffer.toString()),
        });
      }
    );
    sent.on("error", reject);
    sent.end(body);
  });
}

test("a call travels both ways, to every Mac, with audio, transcript, notes and title", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  const other = makeMac(t, "Mini");
  await join(laptop, hub);
  await join(other, hub);
  const sent = laptop.addCall({ title: "Paint order", notes: "Two ladders", ...speech("Tuesday") });
  await laptop.sync();
  const onHub = hub.store.get(sent.id);
  assert.equal(onHub.title, "Paint order");
  assert.equal(onHub.notes, "Two ladders");
  assert.equal(onHub.transcript, "Tuesday");
  assert.equal(onHub.status, "ready");
  assert.equal(onHub.recordedOn, "MacBook");
  assert.equal(onHub.createdAt, sent.createdAt);
  await other.sync();
  const third = other.store.get(sent.id);
  assert.equal(third.title, "Paint order");
  assert.equal(third.recordedOn, "MacBook");
  // The copy is compact and holds the same sound; the original is untouched.
  assert.deepEqual(third.audio.map((entry) => path.extname(entry.file)), [".flac", ".flac"]);
  for (const [index, entry] of third.audio.entries()) {
    const copy = path.join(other.store.directory(sent.id), entry.file);
    const original = path.join(laptop.store.directory(sent.id), sent.audio[index].file);
    assert.ok(samples(copy).equals(samples(original)));
    assert.ok(fs.statSync(copy).size < fs.statSync(original).size);
  }
  const back = hub.addCall({ title: "From the Studio" });
  await laptop.sync();
  assert.equal(laptop.store.get(back.id).title, "From the Studio");
  assert.equal(laptop.store.get(back.id).status, "recorded");
  // Settled: another round changes nothing anywhere.
  const revisions = () => [hub, laptop, other].map((mac) => mac.store.list().map((c) => c.revision));
  await other.sync();
  const before = revisions();
  for (const mac of [laptop, other, laptop, other]) await mac.sync();
  assert.deepEqual(revisions(), before);
  assert.deepEqual(files(hub.service.files.path("incoming")), []);
});

test("local-only details never leave", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  const call = laptop.addCall({
    exportPath: "/Users/someone/Private/file.md",
    exportFolderId: "x",
    lastError: "local trouble",
    transcriptionCache: { version: 3, results: { a: 1 } },
  });
  await laptop.sync();
  const text = fs.readFileSync(path.join(hub.store.directory(call.id), "session.json"), "utf8");
  assert.doesNotMatch(text, /Private|exportFolderId|local trouble|transcriptionCache/);
});

test("Keep on this Mac is respected by the member, the hub and the phone", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  const kept = laptop.addCall({ sharing: "keep" });
  const hubKept = hub.addCall({ sharing: "keep", title: "Hub only" });
  await laptop.sync();
  assert.equal(hub.store.index.ids.includes(kept.id), false);
  assert.equal(laptop.store.index.ids.includes(hubKept.id), false);
  const { code } = hub.service.createCode("phone");
  const paired = await request(hub.service.port, "POST", "/phone/pair", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  const cookie = paired.headers["set-cookie"][0].split(";")[0];
  const list = await request(hub.service.port, "GET", "/phone/calls", { headers: { cookie } });
  assert.deepEqual(list.json().calls, []);
  const direct = await request(hub.service.port, "GET", `/phone/calls/${hubKept.id}`, {
    headers: { cookie },
  });
  assert.equal(direct.status, 404);
});

test("a work Mac sends nothing until each call is answered, then only 'mine'", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "Work laptop");
  await join(laptop, hub, { workMac: true, workName: "Aravo", includeEarlier: true });
  const theirs = laptop.addCall({ title: "Work call" });
  const mine = laptop.addCall({ title: "Personal call" });
  const unanswered = laptop.addCall({ title: "Not answered" });
  await laptop.sync();
  assert.deepEqual(hub.store.index.ids, []);
  assert.deepEqual(files(hub.service.files.path("incoming")), []);
  assert.equal(laptop.service.status().calls[unanswered.id], "ask");
  // Asked once each, not on every pass.
  await laptop.sync();
  assert.deepEqual([...laptop.questions].sort(), [theirs.id, mine.id, unanswered.id].sort());
  laptop.service.setSharing(theirs.id, "work");
  laptop.service.setSharing(mine.id, "mine");
  await laptop.sync();
  assert.deepEqual(hub.store.index.ids, [mine.id]);
  assert.equal(laptop.service.status().calls[theirs.id], "work");
  // Full member: calls from elsewhere arrive, and edits to them go back.
  const shared = hub.addCall({ title: "Studio call" });
  await laptop.sync();
  laptop.store.update(shared.id, { notes: "Added at work" });
  await laptop.sync();
  assert.equal(hub.store.get(shared.id).notes, "Added at work");
  // Relabelling the Mac must not release the unanswered call.
  laptop.service.setWorkMac({ workMac: false });
  await laptop.sync();
  assert.equal(hub.store.index.ids.includes(unanswered.id), false);
});

test("marking a call midway stops the copy and the hub drops what it had", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  const call = laptop.addCall({}, [40]);
  const member = laptop.service.member;
  const json = member.json.bind(member);
  let chunks = 0;
  member.json = async (method, route, options) => {
    if (method === "PUT" && route.startsWith("uploads/") && ++chunks === 2)
      laptop.service.setSharing(call.id, "keep");
    return json(method, route, options);
  };
  await laptop.sync();
  assert.equal(chunks, 2);
  assert.deepEqual(hub.store.index.ids, []);
  assert.deepEqual(files(hub.service.files.path("incoming")), []);
});

test("closing either app mid-copy resumes instead of starting over", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  const call = laptop.addCall({ title: "Long call" }, [60]);
  let member = laptop.service.member;
  let json = member.json.bind(member);
  let sent = 0;
  member.json = async (method, route, options) => {
    const reply = await json(method, route, options);
    if (method === "PUT" && route.startsWith("uploads/") && ++sent === 2) void member.close();
    return reply;
  };
  await laptop.sync();
  assert.deepEqual(hub.store.index.ids, []);
  const partial = files(hub.service.files.path("incoming"));
  assert.equal(partial.length, 1);
  const already = fs.statSync(hub.service.files.incoming(partial[0])).size;
  assert.ok(already >= 2 * 64 * 1024);
  // The hub is closed too, and both come back.
  await hub.restart();
  const offsets = [];
  laptop.store.update(call.id, {});
  await laptop.service.stop();
  laptop.boot();
  const makeMember = laptop.service.makeMember;
  laptop.service.makeMember = () => {
    member = makeMember();
    json = member.json.bind(member);
    member.json = (method, route, options) => {
      const match = /offset=(\d+)/.exec(route);
      if (match) offsets.push(Number(match[1]));
      return json(method, route, options);
    };
    return member;
  };
  await laptop.service.start();
  assert.equal(offsets[0], already);
  assert.equal(hub.store.get(call.id).title, "Long call");
  assert.ok(
    samples(path.join(hub.store.directory(call.id), hub.store.get(call.id).audio[0].file)).equals(
      samples(path.join(laptop.store.directory(call.id), call.audio[0].file))
    )
  );
  // Same on the way down: a half-fetched file continues with a Range request.
  const other = makeMac(t, "Mini");
  await join(other, hub);
  const fetched = hub.addCall({ title: "Down" }, [60]);
  const down = other.service.member;
  const open = down.open.bind(down);
  let cut = false;
  const ranges = [];
  down.open = async (method, route, options) => {
    const response = await open(method, route, options);
    if (!route.includes("/audio/")) return response;
    ranges.push(options.headers.Range || null);
    if (!cut) {
      cut = true;
      return Object.assign(
        (async function* () {
          for await (const chunk of response) {
            yield chunk;
            response.destroy();
            throw new Error("cut");
          }
        })(),
        { statusCode: response.statusCode }
      );
    }
    return response;
  };
  await other.sync();
  assert.equal(other.store.index.ids.includes(fetched.id), false);
  await other.sync();
  assert.equal(ranges[0], null);
  assert.match(ranges[1], /^bytes=[1-9]\d*-$/);
  assert.equal(other.store.get(fetched.id).title, "Down");
});

test("two edits to the same notes keep both; edits to different parts just merge", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  const other = makeMac(t, "Mini");
  await join(laptop, hub);
  await join(other, hub);
  const call = laptop.addCall({ title: "Plan", notes: "start" }, []);
  await laptop.sync();
  await other.sync();
  laptop.store.update(call.id, { title: "Plan B" });
  other.store.update(call.id, { notes: "from the Mini" });
  await laptop.sync();
  await other.sync();
  await laptop.sync();
  for (const mac of [hub, laptop, other]) {
    assert.equal(mac.store.get(call.id).title, "Plan B");
    assert.equal(mac.store.get(call.id).notes, "from the Mini");
    assert.deepEqual(mac.store.get(call.id).otherVersions, []);
  }
  laptop.store.update(call.id, { notes: "laptop words" });
  other.store.update(call.id, { notes: "mini words" });
  await laptop.sync();
  await other.sync();
  await laptop.sync();
  for (const mac of [hub, laptop, other]) {
    const item = mac.store.get(call.id);
    assert.equal(item.notes, "laptop words");
    assert.deepEqual(
      item.otherVersions.map(({ kind, text, from }) => ({ kind, text, from })),
      [{ kind: "notes", text: "mini words", from: "Mini" }]
    );
  }
  // Swapping keeps the other text; dismissing clears it everywhere.
  const swapped = laptop.service.resolveVersion(
    call.id,
    laptop.store.get(call.id).otherVersions[0].id,
    true
  );
  assert.equal(swapped.notes, "mini words");
  assert.equal(swapped.otherVersions[0].text, "laptop words");
  laptop.service.resolveVersion(call.id, swapped.otherVersions[0].id, false);
  await laptop.sync();
  await other.sync();
  assert.equal(other.store.get(call.id).notes, "mini words");
  assert.deepEqual(other.store.get(call.id).otherVersions, []);
});

test("an edit typed while the same notes arrive changed keeps both", (t) => {
  const mac = makeMac(t, "MacBook");
  const call = mac.addCall({ notes: "start" }, []);
  mac.store.update(call.id, { notes: "arrived", syncedAt: "2026-12-27T00:00:00.000Z" });
  const latest = mac.store.get(call.id);
  const saved = mac.store.saveKeepingBoth(call.id, { notes: "typed" }, latest.revision);
  assert.equal(saved.notes, "typed");
  assert.equal(saved.otherVersions[0].text, "arrived");
});

test("a deleted call stays deleted there and stays put elsewhere", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  const first = laptop.addCall({ title: "Deleted on the laptop" });
  const second = laptop.addCall({ title: "Deleted on the hub" });
  await laptop.sync();
  laptop.store.delete(first.id);
  hub.store.delete(second.id);
  laptop.store.update(second.id, { notes: "edited later" });
  await laptop.restart();
  await laptop.sync();
  assert.deepEqual(laptop.store.index.ids, [second.id]);
  assert.deepEqual(hub.store.index.ids, [first.id]);
  assert.equal(laptop.service.status().calls[second.id], "gone");
});

test("trimming or adding audio on one Mac never shortens or replaces it on another", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  const call = laptop.addCall({}, [2, 3]);
  await laptop.sync();
  const before = hub.store.get(call.id).audio.map((entry) => entry.file);
  const directory = laptop.store.directory(call.id);
  for (const entry of call.audio.slice(2)) fs.rmSync(path.join(directory, entry.file));
  laptop.store.update(call.id, { audio: call.audio.slice(0, 2), title: "Trimmed" });
  await laptop.sync();
  hub.store.update(call.id, { notes: "note" });
  await laptop.sync();
  assert.deepEqual(hub.store.get(call.id).audio.map((entry) => entry.file), before);
  assert.equal(hub.store.get(call.id).title, "Trimmed");
  assert.equal(laptop.store.get(call.id).audio.length, 2);
  // A later take arrives beside the others.
  const more = hub.addCall({}, [1]);
  const extra = hub.store.get(more.id).audio.map((entry) => entry.file);
  fs.cpSync(
    path.join(hub.store.directory(more.id), path.dirname(extra[0])),
    path.join(directory, path.dirname(extra[0])),
    { recursive: true }
  );
  laptop.store.update(call.id, {
    audio: [
      ...laptop.store.get(call.id).audio,
      { file: extra[0], source: "microphone", offset: 5 },
    ],
  });
  await laptop.sync();
  assert.equal(hub.store.get(call.id).audio.length, before.length + 1);
});

test("a call in use is left alone, and sync waits while this Mac records", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  const call = laptop.addCall({ title: "One" });
  laptop.recording = true;
  await laptop.sync();
  assert.deepEqual(hub.store.index.ids, []);
  assert.equal(laptop.service.member.health, "paused");
  laptop.recording = false;
  await laptop.sync();
  laptop.store.update(call.id, { title: "Two" });
  hub.busy.add(call.id);
  await laptop.sync();
  assert.equal(hub.store.get(call.id).title, "One");
  hub.busy.clear();
  await laptop.sync();
  assert.equal(hub.store.get(call.id).title, "Two");
});

test("a finished call waits before it is sent, so there is time to mark it", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook", { timing: { settleMs: 120000 } });
  await join(laptop, hub);
  const call = laptop.addCall();
  await laptop.sync();
  assert.deepEqual(hub.store.index.ids, []);
  assert.equal(laptop.service.status().calls[call.id], "waiting");
});

test("earlier calls stay unless they are included or sent one at a time", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  const earlier = laptop.addCall({ createdAt: "2026-01-05T10:00:00.000Z" });
  await join(laptop, hub);
  assert.deepEqual(hub.store.index.ids, []);
  assert.equal(laptop.service.status().calls[earlier.id], "older");
  laptop.service.setSharing(earlier.id, "mine");
  await laptop.sync();
  assert.deepEqual(hub.store.index.ids, [earlier.id]);
});

test("a full disk stops fetching without losing the call or blocking others", async (t) => {
  const hub = await makeHub(t);
  let free = 0;
  const laptop = makeMac(t, "MacBook", { timing: { freeBytes: () => free } });
  await join(laptop, hub);
  hub.addCall({ title: "Has audio" });
  const small = hub.addCall({ title: "Text only", notes: "x" }, []);
  await laptop.sync();
  assert.deepEqual(laptop.store.index.ids, [small.id]);
  assert.equal(laptop.service.status().member.diskFull, true);
  free = 1e12;
  await laptop.sync();
  assert.equal(laptop.store.index.ids.length, 2);
  assert.equal(laptop.service.status().member.problems, 0);
});

test("damaged audio is sent as it is instead of a shortened copy", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  const call = laptop.addCall();
  const broken = path.join(laptop.store.directory(call.id), call.audio[0].file);
  fs.writeFileSync(broken, Buffer.alloc(200000, 7));
  await laptop.sync();
  const entry = hub.store.get(call.id).audio[0];
  assert.equal(path.extname(entry.file), ".caf");
  assert.ok(
    fs.readFileSync(path.join(hub.store.directory(call.id), entry.file)).equals(fs.readFileSync(broken))
  );
});

test("only paired devices get in, codes work once, and removal is immediate", async (t) => {
  const hub = await makeHub(t);
  const port = hub.service.port;
  const call = hub.addCall();
  for (const [method, route] of [
    ["GET", "/sync/v1/changes"],
    ["GET", `/sync/v1/calls/${call.id}`],
    ["PUT", `/sync/v1/calls/${call.id}`],
    ["PUT", `/sync/v1/uploads/${"a".repeat(64)}?size=1&offset=0`],
    ["GET", "/phone/calls"],
    ["GET", `/phone/calls/${call.id}/audio`],
  ])
    assert.equal((await request(port, method, route)).status, 401, route);
  const pair = (kind, code) =>
    request(port, "POST", kind === "mac" ? "/sync/v1/pair" : "/phone/pair", {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, name: "Test" }),
    });
  assert.equal((await pair("mac", "")).status, 403);
  // A phone's code can't make a Mac.
  const phone = hub.service.createCode("phone");
  assert.equal((await pair("mac", phone.code)).status, 403);
  const accepted = await pair("phone", phone.code.toLowerCase());
  assert.equal(accepted.status, 200);
  assert.match(accepted.headers["set-cookie"][0], /HttpOnly; SameSite=Strict/);
  assert.equal((await pair("phone", phone.code)).status, 403);
  const cookie = accepted.headers["set-cookie"][0].split(";")[0];
  // A phone can only read.
  const value = cookie.split("=")[1];
  const headers = { cookie, Authorization: `Bearer ${value}` };
  assert.equal((await request(port, "GET", "/sync/v1/changes", { headers })).status, 401);
  assert.equal((await request(port, "DELETE", "/phone/calls", { headers })).status, 404);
  assert.equal((await request(port, "GET", "/phone/calls", { headers })).status, 200);
  // The stored record can't be used as the token.
  assert.equal(JSON.stringify(hub.service.files.devices).includes(value), false);
  hub.service.removeDevice(hub.service.files.devices[0].id);
  assert.equal((await request(port, "GET", "/phone/calls", { headers })).status, 401);
  // Five wrong tries end a code.
  const guessed = hub.service.createCode("mac");
  for (let i = 0; i < 5; i++) assert.equal((await pair("mac", "WRONG")).status, 403);
  assert.equal((await pair("mac", guessed.code)).status, 403);
  // So does time.
  const late = hub.service.createCode("mac");
  hub.service.hub.pairing.expiresAt = Date.now() - 1;
  assert.equal((await pair("mac", late.code)).status, 403);
});

test("the hub refuses other networks and malformed calls", async (t) => {
  const outside = await makeHub(t, "Studio", { service: { allowAddress: () => false } });
  await assert.rejects(request(outside.service.port, "GET", "/"));
  const hub = await makeHub(t);
  const laptop = makeMac(t, "MacBook");
  await join(laptop, hub);
  const token = laptop.vault.read();
  const put = (id, body) =>
    request(hub.service.port, "PUT", `/sync/v1/calls/${id}`, {
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  const id = "11111111-1111-4111-8111-111111111111";
  const document = { id, createdAt: "2026-12-27T00:00:00.000Z", title: "x" };
  const entry = { ext: ".flac", source: "system", offset: 0, size: 5, sha256: "a".repeat(64) };
  for (const key of ["../../escape", "take-x/../../y", "/etc/x", "session.json/x", "playback-1"])
    assert.equal((await put(id, { document, audio: [{ ...entry, key }] })).status, 400, key);
  assert.equal((await put("nope", { document, audio: [] })).status, 404);
  assert.equal((await put(id, { document: { ...document, id: "x" }, audio: [] })).status, 400);
  assert.equal((await put(id, { document, audio: [{ ...entry, key: "a" }] })).status, 422);
  assert.deepEqual(hub.store.index.ids, []);
  assert.equal((await put(id, { document, audio: [] })).status, 200);
  // An out-of-date write never lands on top of a newer one.
  assert.equal((await put(id, { document: { ...document, title: "old" }, audio: [] })).status, 409);
  assert.equal(only(hub).title, "x");
});

test("a phone lists, searches, reads and plays with seeking", async (t) => {
  const hub = await makeHub(t);
  const call = hub.addCall({ title: "Garden plan", notes: "Order seeds", ...speech("Plant in March") });
  hub.addCall({ title: "Other" }, []);
  const { code } = hub.service.createCode("phone");
  const { port } = hub.service;
  const page = await request(port, "GET", "/");
  assert.equal(page.status, 200);
  assert.match(page.headers["content-security-policy"], /default-src 'none'/);
  assert.doesNotMatch(page.buffer.toString(), /Garden/);
  const paired = await request(port, "POST", "/phone/pair", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  const headers = { cookie: paired.headers["set-cookie"][0].split(";")[0] };
  const found = (await request(port, "GET", "/phone/calls?q=march", { headers })).json();
  assert.deepEqual(found.calls.map((entry) => entry.title), ["Garden plan"]);
  // The preview shows the match, which is in the transcript and not the notes.
  assert.equal(found.calls[0].preview, "Plant in March");
  const detail = (await request(port, "GET", `/phone/calls/${call.id}`, { headers })).json();
  assert.equal(detail.notes, "Order seeds");
  assert.deepEqual(detail.transcript, [{ start: 0, speaker: "Microphone", text: "Plant in March" }]);
  const route = `/phone/calls/${call.id}/audio`;
  const whole = await request(port, "GET", route, { headers });
  assert.equal(whole.headers["content-type"], "audio/mpeg");
  const part = await request(port, "GET", route, { headers: { ...headers, Range: "bytes=10-19" } });
  assert.equal(part.status, 206);
  assert.ok(part.buffer.equals(whole.buffer.subarray(10, 20)));
  const past = await request(port, "GET", route, {
    headers: { ...headers, Range: `bytes=${whole.buffer.length}-` },
  });
  assert.equal(past.status, 416);
});

test("unreadable settings switch sync off instead of guessing", async (t) => {
  const hub = await makeHub(t);
  const laptop = makeMac(t, "Work laptop");
  await join(laptop, hub, { workMac: true });
  await laptop.service.stop();
  fs.writeFileSync(laptop.service.files.path("config.json"), "{broken");
  laptop.boot();
  assert.equal(laptop.service.config.mode, "off");
  assert.equal(laptop.service.config.workMac, null);
});
