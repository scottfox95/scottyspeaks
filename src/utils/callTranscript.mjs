// Whether a call has something to export, asked by everything that writes a
// call's transcript out of the app (Save Markdown, Echad, the agent handoff) and
// by the screens that offer it. A file whose transcript is blank only because
// nobody has transcribed the call yet looks like a call with nothing in it.

// The words an export would contain, by the same choice the exports make.
function hasWords(call) {
  const segments = call.segments || [];
  if (!call.transcriptEdited && segments.length) return segments.some((s) => s.text?.trim());
  return !!call.transcript?.trim();
}

/** Why a call has no transcript, or null when it has one. */
export function missingTranscript(call) {
  if (hasWords(call)) return null;
  if (call.status === "recording") return "recording";
  if (call.status === "queued" || call.status === "transcribing") return "pending";
  if (call.status === "interrupted") return "failed";
  // Typed, or received without its recording.
  if (!call.audio?.length) return "nothing";
  if (call.status !== "ready" || call.needsTranscription) return "untranscribed";
  return call.transcriptEdited ? "nothing" : "silent";
}

/**
 * Why a call can't be exported now, or null. Each reason is a
 * meetings.notReady.* string. Notes go out on their own only when no transcript
 * is still to come; a recording that failed without saving any audio has none.
 */
export function exportBlock(call) {
  const missing = missingTranscript(call);
  const settled =
    missing === "nothing" ||
    missing === "silent" ||
    (missing === "failed" && !call.audio?.length);
  return settled && call.notes?.trim() ? null : missing;
}

/** What an export says where the transcript would be, or null when there is one. */
export function noTranscriptLine(call) {
  const missing = missingTranscript(call);
  if (!missing) return null;
  if (missing === "silent") return "(No transcript: no speech was found in this recording.)";
  if (missing === "failed") return "(No transcript: the recording didn't finish.)";
  return "(No transcript.)";
}
