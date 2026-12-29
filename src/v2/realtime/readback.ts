// Speech is opt-in. A default voice can be remote even when installed.
export function localVoices() {
  try {
    const voices = window.speechSynthesis?.getVoices() ?? [];
    const rank = (v: SpeechSynthesisVoice) =>
      (/\b(natural|neural|premium|enhanced)\b/iu.test(v.name) ? 2 : 0) +
      Number(Boolean(v.default));
    return voices
      .filter((v) => v.localService && /^en(-|_|$)/iu.test(v.lang))
      .sort((a, b) => rank(b) - rank(a));
  } catch {
    return [];
  }
}

export function readLocally(
  text: string,
  rate: number,
  onState: (state: "speaking" | "done" | "error") => void,
  preferred?: string,
) {
  const voices = localVoices();
  const voice = voices.find((v) => v.voiceURI === preferred) ?? voices[0];
  if (!voice || !window.SpeechSynthesisUtterance) {
    onState("error");
    return;
  }
  const synth = window.speechSynthesis;
  let stopped = false;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = voice;
  utterance.rate = rate;
  utterance.lang = voice.lang;
  const stop = () => {
    stopped = true;
    window.clearTimeout(timeout);
    synth.cancel();
  };
  const timeout = window.setTimeout(() => {
    if (!stopped) {
      stop();
      onState("error");
    }
  }, 8000);
  utterance.onstart = () => {
    window.clearTimeout(timeout);
    if (!stopped) onState("speaking");
  };
  utterance.onend = () => {
    window.clearTimeout(timeout);
    if (!stopped) onState("done");
  };
  utterance.onerror = () => {
    window.clearTimeout(timeout);
    if (!stopped) onState("error");
  };
  try {
    synth.speak(utterance);
  } catch {
    stop();
    onState("error");
  }
  return stop;
}
