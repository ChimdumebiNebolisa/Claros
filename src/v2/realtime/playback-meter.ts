export function createPlaybackMeter(context: AudioContext) {
  try {
    const input = context.createAnalyser();
    input.fftSize = 1024;
    input.connect(context.destination);
    const samples = new Float32Array(input.fftSize);
    return {
      input,
      level() {
        if (context.state !== "running") return 0;
        input.getFloatTimeDomainData(samples);
        let energy = 0;
        for (const sample of samples) energy += sample * sample;
        return Math.sqrt(energy / samples.length);
      },
    };
  } catch {
    // Playback can continue on devices where analysis is unavailable.
    return { input: context.destination, level: () => 0 };
  }
}
