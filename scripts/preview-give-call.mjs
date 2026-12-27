// Serves the real Call notes screen for two made-up Macs, a Studio and a work
// laptop, on this Mac's Tailscale address. The button really runs: the call goes
// through call sync and is saved in a made-up "Echad Drop", which the bar at the
// bottom of the page shows. Never reads real calls or writes to the real folder.
//
//   node scripts/preview-give-call.mjs <empty data folder> [port]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { createServer } from "vite";

const require = createRequire(import.meta.url);
const { MeetingStore } = require("../src/helpers/meetingStore");
const { AudioEvidence } = require("../src/helpers/audioEvidence");
const { CallSyncService } = require("../src/helpers/callSync/callSyncService");
const { i18nMain } = require("../src/helpers/i18nMain");

const scripts = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(scripts, "../src");
const HUB_PORT = 47842;
const HOUR = 3600e3;
const line = (start, speaker, text) => ({ start, end: start + 6, speaker, text });
const words = (segments) => ({
  segments,
  transcript: segments.map((segment) => segment.text).join("\n\n"),
  recordedDuration: segments.at(-1).end,
  status: "ready",
});
const STUDIO = [
  {
    ago: 2 * HOUR,
    title: "Paint order for the community hall",
    notes: "- [ ] Confirm the green with the committee\n- [ ] Book the van for Tuesday\n\nLadders come from the school.",
    speakers: { microphone: "Robin", "part-0:0": "Aleksandra" },
    ...words([
      line(0, "microphone", "Thanks for calling back. I wanted to go over the paint order for the community hall."),
      line(8, "part-0:0", "Of course. The first delivery is on Tuesday. I'll send you the revised quote by Thursday."),
      line(17, "microphone", "Good. Can you check the colour codes before anyone opens a tin?"),
      line(24, "part-0:0", "I will check them myself. We also need two more ladders and a van."),
      line(32, "microphone", "The school can lend us the ladders. I'll book the van today and send you the time."),
    ]),
  },
  { ago: 26 * HOUR, title: "Garden club planning", notes: "Beans in April. I order the seeds this week." },
  { ago: 50 * HOUR, title: "A private call", notes: "Marked Keep on this Mac.", sharing: "keep" },
];
const LAPTOP = [
  {
    ago: HOUR,
    title: "Bicycle repair quote",
    notes: "New chain and both tyres.",
    ...words([
      line(0, "part-0:0", "It needs a new chain and both tyres. I can have it done by Friday."),
      line(8, "microphone", "Please go ahead. I'll pick it up on Friday after five."),
    ]),
  },
  { ago: 5 * HOUR, title: "Northwind weekly", notes: "A work call.", sharing: "work" },
  { ago: 28 * HOUR, title: "Dentist, new time", notes: "Moved to the 14th.", sharing: "mine" },
];

const [folder, port = "5198"] = process.argv.slice(2);
if (!folder) throw new Error("Usage: node scripts/preview-give-call.mjs <empty data folder> [port]");
const root = path.resolve(folder);
if (/Application Support|Mobile Documents/i.test(root)) throw new Error("Use a disposable folder");
const marker = path.join(root, "made-up-calls-only");
if (fs.existsSync(root) && fs.readdirSync(root).length && !fs.existsSync(marker))
  throw new Error("That folder isn't empty and wasn't made by this script");
const drop = path.join(root, "Echad Drop");
fs.mkdirSync(drop, { recursive: true });
fs.writeFileSync(marker, "");

function makeMac(name, calls) {
  const store = new MeetingStore(path.join(root, name, "call-notes"));
  if (!store.index.ids.length)
    for (const { ago, ...fields } of calls)
      store.update(store.create().id, {
        ...fields,
        createdAt: new Date(Date.now() - ago).toISOString(),
      });
  const vault = (value = "") => ({
    read: () => value,
    write: (next) => (value = next),
    clear: () => (value = ""),
  });
  const service = new CallSyncService({
    root: path.join(root, name, "call-sync"),
    store,
    audioEvidence: new AudioEvidence(),
    vault: vault(),
    keyVault: vault(),
    isBusy: () => false,
    isRecording: () => false,
    strings: () => ({ lang: "en", text: {} }),
  });
  service.files.setConfig({ port: HUB_PORT, deviceName: name });
  return { store, service };
}
const macs = {
  studio: makeMac("Studio", STUDIO),
  laptop: makeMac("Northwind laptop", LAPTOP),
};
const { service: studio } = macs.studio;
const { service: laptop } = macs.laptop;
await studio.becomeHub();
if (!studio.hub) throw new Error(`Not serving: ${studio.hubState}`);
for (const { id } of [...studio.files.devices]) studio.removeDevice(id);
studio.setEchadFolder(drop);
const { code } = studio.createCode("mac");
await laptop.join({
  address: studio.listeningOn,
  code,
  workMac: true,
  workName: "Northwind",
});
await Promise.all([studio.start(), laptop.start()]);

// The same calls the app's control panel makes, for the page in a browser.
const api = ({ store, service }) => ({
  "meetings/list": (args) => store.list(args),
  "meetings/get": ({ id }) => store.get(id),
  "meetings/save": ({ id, patch, revision }) => store.save(id, patch, revision),
  "callSync/status": () => service.status(),
  "callSync/whereCalls": () => service.whereCalls(),
  "callSync/setSharing": ({ id, sharing }) => service.setSharing(id, sharing),
  "callSync/setDestinations": ({ id, to }) => service.setDestinations(id, to),
  "callSync/setLink": (args) => (service.setLink(args), service.status()),
  "callSync/chooseEchadFolder": () => (service.setEchadFolder(drop), service.status()),
  "callSync/clearEchadFolder": () => (service.setEchadFolder(null), service.status()),
  "callSync/giveToEchad": ({ id, again }) => (service.giveToEchad(id, again), service.status()),
  "callSync/undoGive": ({ id }) => (service.undoGive(id), service.status()),
  "callSync/echadFile": ({ id }) => service.echadFile(id),
});
const received = () =>
  fs
    .readdirSync(drop)
    .filter((name) => !name.startsWith("."))
    .map((name) => ({
      name,
      at: fs.statSync(path.join(drop, name)).mtimeMs,
      text: fs.readFileSync(path.join(drop, name), "utf8"),
    }))
    .sort((a, b) => b.at - a.at);

const temp = path.join(src, "temp/give-preview");
execFileSync(process.execPath, [path.join(scripts, "preview-workspace.mjs")]);
fs.mkdirSync(temp, { recursive: true });
fs.copyFileSync(path.join(scripts, "fixtures/give-call-preview.jsx"), path.join(temp, "main.jsx"));
fs.writeFileSync(
  path.join(temp, "index.html"),
  '<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Give a call to Echad (made-up calls)</title></head><body><div id="root"></div><div id="received"></div><script type="module" src="./main.jsx"></script></body></html>'
);
const server = await createServer({
  root: src,
  server: { host: studio.listeningOn, port: Number(port), strictPort: true, hmr: false },
  plugins: [
    {
      name: "made-up-macs",
      // No return value: Vite would run a returned function later.
      configureServer: ({ middlewares }) =>
        void middlewares.use("/made-up", async (request, response) => {
          let reply;
          try {
            const [, mac, ...name] = new URL(request.url, "http://x").pathname.split("/");
            const chunks = [];
            for await (const chunk of request) chunks.push(chunk);
            const args = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
            const method =
              mac === "received"
                ? received
                : Object.hasOwn(macs, mac) && api(macs[mac])[name.join("/")];
            if (request.method !== "POST" || !method) throw new Error("Not part of this preview");
            reply = { success: true, data: (await method(args)) ?? null };
          } catch (error) {
            const message = String(error.message || error);
            reply = {
              success: false,
              error: message.startsWith("callSync.errors.") ? i18nMain.t(message) : message,
            };
          }
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify(reply));
        }),
    },
  ],
});
await server.listen();
console.log(`http://${studio.listeningOn}:${port}/temp/give-preview/index.html#meetings`);
