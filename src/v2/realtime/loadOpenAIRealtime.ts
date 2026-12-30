import { createLiveAdapter } from "./live-adapter";

// Ship the small microphone bridge with the worksheet. The separate
// transcription client is only needed when direct live voice is unavailable.
export async function loadOpenAIRealtimeAdapter(live = false) {
  if (live) return { createOpenAIRealtimeAdapter: createLiveAdapter };
  return import("./openai-realtime-adapter");
}
