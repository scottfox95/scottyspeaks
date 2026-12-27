// Copied to ignored src/temp/give-preview by preview-give-call.mjs. The app's own
// Call notes screen, talking to two made-up Macs in that script instead of the
// in-memory samples, plus a bar that shows what reached the made-up Echad folder.
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../workspace-preview/main.jsx";

const mac = new URLSearchParams(location.search).get("mac") === "laptop" ? "laptop" : "studio";
const post = async (route, args = {}) => {
  const response = await fetch(`/made-up/${route}`, {
    method: "POST",
    body: JSON.stringify(args),
  });
  return response.json();
};
const bridge = (group, names) =>
  Object.fromEntries(names.map((name) => [name, (args) => post(`${mac}/${group}/${name}`, args)]));
const { meetings, callSync } = window.electronAPI;
const blocked = async () => ({ success: false, error: "Not part of this preview." });
Object.assign(meetings, bridge("meetings", ["list", "get", "save"]), {
  create: blocked,
  delete: blocked,
  importTranscript: blocked,
  getConfig: async () => ({
    success: true,
    data: { provider: "local", localEngine: "nvidia", hasKey: false, captureAvailable: false },
  }),
});
for (const name of Object.keys(callSync)) callSync[name] = blocked;
Object.assign(
  callSync,
  bridge("callSync", [
    "status",
    "whereCalls",
    "setSharing",
    "setDestinations",
    "setLink",
    "chooseEchadFolder",
    "clearEchadFolder",
    "giveToEchad",
    "undoGive",
    "echadFile",
  ]),
  {
    onChanged: (listener) => {
      const timer = setInterval(listener, 700);
      return () => clearInterval(timer);
    },
  }
);

const link = (name) => `?mac=${name}#meetings`;
function Received() {
  const [files, setFiles] = useState([]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const load = () =>
      post("received").then(
        ({ data }) => setFiles(data || []),
        () => {}
      );
    void load();
    const timer = setInterval(load, 700);
    return () => clearInterval(timer);
  }, []);
  const tab = (name, label) => (
    <a
      href={link(name)}
      aria-current={mac === name ? "page" : undefined}
      // Tailwind doesn't read this ignored folder, so only classes the app uses work.
      style={{ height: 44, borderBottom: `2px solid ${mac === name ? "currentColor" : "transparent"}` }}
      className={`inline-flex items-center px-3 text-sm ${mac === name ? "font-semibold" : "text-muted-foreground"}`}
    >
      {label}
    </a>
  );
  return (
    <div className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card pb-[env(safe-area-inset-bottom)] text-foreground">
      {open && (
        <div
          style={{ maxHeight: "60dvh", overscrollBehavior: "contain" }}
          className="overflow-y-auto border-b border-border p-4"
        >
          <p className="mb-3 max-w-prose text-sm text-muted-foreground">
            Files in the made-up Echad Drop on the Studio, newest first. This is all Echad would
            get.
          </p>
          {!files.length && <p className="text-sm">Nothing yet. Give a call to Echad first.</p>}
          {files.map((file) => (
            <article key={file.name} className="mb-4">
              <h2 className="mb-2 break-words text-sm font-semibold">{file.name}</h2>
              <pre className="whitespace-pre-wrap break-words rounded-lg bg-muted/40 p-3 font-mono text-xs leading-relaxed">
                {file.text}
              </pre>
            </article>
          ))}
        </div>
      )}
      <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-2 px-3">
        <nav aria-label="Made-up Mac" className="flex">
          {tab("studio", "Studio")}
          {tab("laptop", "Work laptop")}
        </nav>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="h-11 px-2 text-sm font-medium tabular-nums"
        >
          {open ? "Hide files" : `Echad got ${files.length}`}
        </button>
      </div>
    </div>
  );
}
const style = document.createElement("style");
style.textContent =
  "#root>div{height:calc(100dvh - 57px - env(safe-area-inset-bottom))!important}";
document.head.append(style);
createRoot(document.getElementById("received")).render(<Received />);
