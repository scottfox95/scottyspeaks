import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Scaling, Circle, Square, EyeOff, VideoOff } from "lucide-react";
import {
  pickCameraMimeType,
  cameraConstraints,
  cameraErrorCode,
  MIC_CONSTRAINTS,
} from "../../utils/cameraRecording.mjs";
import type {
  CameraBubbleCommand,
  CameraBubbleShape,
  CameraBubbleSize,
} from "../../types/screenRecording";

// The floating camera bubble (its own transparent, always-on-top window; see
// src/helpers/cameraBubble.js). Shows the camera mirrored, cropped to a circle
// or rounded square, and records the full, unmirrored frame to a separate file
// when main asks. The whole bubble drags the window; controls appear on hover.

type Config = { active: boolean; deviceId: string; size: CameraBubbleSize; shape: CameraBubbleShape };
type Recording = {
  id: number;
  recorder: MediaRecorder;
  chain: Promise<unknown>;
  mic: MediaStream | null;
  cancelled?: boolean;
};

const SIZE_ORDER: CameraBubbleSize[] = ["small", "medium", "large"];
const noDrag = { WebkitAppRegion: "no-drag" } as React.CSSProperties;

export default function CameraBubble() {
  const { t } = useTranslation();
  const api = window.electronAPI.cameraBubble!;
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const openingRef = useRef<Promise<MediaStream | null> | null>(null);
  const recordingRef = useRef<Recording | null>(null);
  // Recording ids main cancelled while they were still starting.
  const cancelledRef = useRef<Set<number>>(new Set());
  // Bumped whenever the camera is closed, so a request that resolves later is discarded.
  const generationRef = useRef(0);
  const configRef = useRef<Config>({ active: false, deviceId: "", size: "medium", shape: "circle" });
  const [config, setConfig] = useState<Config>(configRef.current);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(false);

  const closeCamera = useCallback(() => {
    generationRef.current += 1;
    openingRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setLive(false);
  }, []);

  const reportDevices = useCallback(async () => {
    try {
      const devices = (await navigator.mediaDevices.enumerateDevices())
        .filter((device) => device.kind === "videoinput")
        .map((device) => ({ deviceId: device.deviceId, label: device.label }));
      await api.event({ type: "devices", devices });
    } catch {}
  }, [api]);

  const openCamera = useCallback(
    async (deviceId: string): Promise<MediaStream | null> => {
      if (streamRef.current) return streamRef.current;
      if (openingRef.current) return openingRef.current;
      const generation = generationRef.current;
      const stale = () => generation !== generationRef.current;
      const opening = (async () => {
        try {
          let stream: MediaStream;
          try {
            stream = await navigator.mediaDevices.getUserMedia(cameraConstraints(deviceId));
          } catch (e) {
            // A remembered camera that's gone (unplugged iPhone): use the default.
            if (stale() || !deviceId || cameraErrorCode(e) !== "missing") throw e;
            stream = await navigator.mediaDevices.getUserMedia(cameraConstraints(""));
          }
          // Turned off or switched while the request was pending: let it go.
          if (stale()) {
            stream.getTracks().forEach((track) => track.stop());
            return null;
          }
          streamRef.current = stream;
          if (videoRef.current) videoRef.current.srcObject = stream;
          const track = stream.getVideoTracks()[0];
          const settings = track?.getSettings() || {};
          track?.addEventListener("ended", () => {
            if (streamRef.current !== stream) return;
            closeCamera();
            setError(t("screenRecordings.camera.bubble.lost"));
            void api.event({ type: "error", code: "missing", message: "The camera was disconnected" });
          });
          setError(null);
          setLive(true);
          await api.event({
            type: "live",
            label: track?.label || "",
            width: settings.width ?? null,
            height: settings.height ?? null,
            deviceId: settings.deviceId || "",
          });
          void reportDevices();
          return stream;
        } catch (e) {
          if (stale()) return null;
          const code = cameraErrorCode(e);
          setError(
            code === "permission"
              ? t("screenRecordings.camera.bubble.permission")
              : code === "missing"
                ? t("screenRecordings.camera.bubble.missing")
                : t("screenRecordings.camera.bubble.failed")
          );
          await api.event({
            type: "error",
            code,
            message: e instanceof Error ? e.message : String(e),
          });
          return null;
        } finally {
          if (openingRef.current === opening) openingRef.current = null;
        }
      })();
      openingRef.current = opening;
      return opening;
    },
    [api, closeCamera, reportDevices, t]
  );

  const startRecording = useCallback(
    async (command: Extract<CameraBubbleCommand, { type: "record" }>) => {
      const fail = (message: string) =>
        void api.event({ type: "recordError", id: command.id, message });
      if (recordingRef.current) return fail("The camera is already recording");
      // Main may cancel (start timed out, recording stopped) during any await below.
      const cancelled = () => cancelledRef.current.has(command.id);
      const stream = await openCamera(configRef.current.deviceId);
      if (cancelled()) {
        if (!configRef.current.active) closeCamera();
        return;
      }
      if (!stream) return fail("The camera isn't on");
      let mic: MediaStream | null = null;
      if (command.audio) {
        try {
          mic = await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS);
        } catch {
          mic = null; // The camera file is still useful without its audio.
        }
      }
      if (cancelled()) {
        mic?.getTracks().forEach((track) => track.stop());
        return;
      }
      const tracks = [...stream.getVideoTracks(), ...(mic?.getAudioTracks() || [])];
      const mimeType = pickCameraMimeType((type: string) => MediaRecorder.isTypeSupported(type), !!mic);
      let recorder: MediaRecorder;
      try {
        recorder = new MediaRecorder(new MediaStream(tracks), {
          ...(mimeType ? { mimeType } : {}),
          videoBitsPerSecond: command.videoBitsPerSecond,
          audioBitsPerSecond: command.audioBitsPerSecond,
        });
      } catch (e) {
        mic?.getTracks().forEach((track) => track.stop());
        return fail(e instanceof Error ? e.message : String(e));
      }
      const recording: Recording = { id: command.id, recorder, chain: Promise.resolve(), mic };
      recordingRef.current = recording;
      const settings = stream.getVideoTracks()[0]?.getSettings() || {};
      // Main opens the file on this reply, before the first chunk is sent.
      await api.event({
        type: "recording",
        id: command.id,
        mimeType: recorder.mimeType || mimeType,
        label: stream.getVideoTracks()[0]?.label || "",
        width: settings.width ?? null,
        height: settings.height ?? null,
      });
      // Chunks are sent strictly in order.
      recorder.ondataavailable = (event) => {
        if (!event.data.size) return;
        recording.chain = recording.chain.then(async () =>
          api.chunk(command.id, new Uint8Array(await event.data.arrayBuffer()))
        );
      };
      recorder.onerror = (event) => {
        const message = (event as unknown as { error?: Error }).error?.message;
        fail(message || "The camera stopped recording");
      };
      recorder.onstop = () => {
        recording.mic?.getTracks().forEach((track) => track.stop());
        void recording.chain
          .catch(() => {})
          .then(() => api.event({ type: "stopped", id: command.id }))
          .finally(() => {
            if (recordingRef.current === recording) recordingRef.current = null;
            if (!configRef.current.active) closeCamera();
          });
      };
      // Main may have refused the file (and sent "stop") while we waited.
      if (recording.cancelled || cancelled()) {
        recordingRef.current = null;
        mic?.getTracks().forEach((track) => track.stop());
        return;
      }
      recorder.start(1000);
    },
    [api, closeCamera, openCamera]
  );

  const stopRecording = useCallback(
    (id: number) => {
      const recording = recordingRef.current;
      if (recording && recording.id === id && recording.recorder.state !== "inactive")
        recording.recorder.stop();
      else {
        // Not recording yet: remember the cancel so a start still in progress gives up.
        if (recording && recording.id === id) recording.cancelled = true;
        cancelledRef.current.add(id);
        void api.event({ type: "stopped", id });
      }
    },
    [api]
  );

  useEffect(() => {
    const unsubscribe = api.onCommand((command) => {
      if (command.type === "config") {
        const previous = configRef.current;
        const next: Config = {
          active: command.active,
          deviceId: command.deviceId,
          size: command.size,
          shape: command.shape,
        };
        configRef.current = next;
        setConfig(next);
        const recording = !!recordingRef.current;
        if (!next.active && !recording) closeCamera();
        else if (next.deviceId !== previous.deviceId && !recording) {
          closeCamera();
          void openCamera(next.deviceId);
        } else if (next.active) void openCamera(next.deviceId);
      } else if (command.type === "record") void startRecording(command);
      else if (command.type === "stop") stopRecording(command.id);
    });
    // This component loads after the page does; ask main for the current config now.
    void api.event({ type: "ready" });
    return unsubscribe;
  }, [api, closeCamera, openCamera, startRecording, stopRecording]);

  useEffect(() => {
    const onChange = () => void reportDevices();
    navigator.mediaDevices?.addEventListener?.("devicechange", onChange);
    return () => navigator.mediaDevices?.removeEventListener?.("devicechange", onChange);
  }, [reportDevices]);

  // Transparent page: only the bubble paints.
  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
  }, []);

  const radius = config.shape === "circle" ? "9999px" : "22%";
  const nextSize = SIZE_ORDER[(SIZE_ORDER.indexOf(config.size) + 1) % SIZE_ORDER.length];

  return (
    <div
      className="group fixed inset-[12px] select-none"
      style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
    >
      <div
        className="relative h-full w-full overflow-hidden bg-neutral-900 shadow-[0_8px_24px_rgba(0,0,0,0.35),0_0_0_1px_rgba(255,255,255,0.12)]"
        style={{ borderRadius: radius }}
      >
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          className="h-full w-full object-cover"
          style={{ transform: "scaleX(-1)", opacity: live ? 1 : 0 }}
        />
        {!live && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center text-xs text-white/80">
            <VideoOff size={20} />
            {error || t("screenRecordings.camera.bubble.starting")}
          </div>
        )}
        <div
          className="absolute inset-x-0 bottom-[12%] flex justify-center gap-1.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100"
          style={noDrag}
        >
          {[
            {
              label: t("screenRecordings.camera.bubble.size"),
              icon: <Scaling size={14} />,
              onClick: () => void api.event({ type: "setSize", size: nextSize }),
            },
            {
              label: t("screenRecordings.camera.bubble.shape"),
              icon: config.shape === "circle" ? <Square size={14} /> : <Circle size={14} />,
              onClick: () =>
                void api.event({
                  type: "setShape",
                  shape: config.shape === "circle" ? "rounded" : "circle",
                }),
            },
            {
              label: t("screenRecordings.camera.bubble.hide"),
              icon: <EyeOff size={14} />,
              onClick: () => void api.event({ type: "hide" }),
            },
          ].map((button) => (
            <button
              key={button.label}
              type="button"
              aria-label={button.label}
              title={button.label}
              onClick={button.onClick}
              className="flex size-7 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur hover:bg-black/80"
            >
              {button.icon}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
