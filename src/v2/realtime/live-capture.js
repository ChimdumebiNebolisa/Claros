/* global AudioWorkletProcessor, registerProcessor */
// The context runs at 24 kHz. Transfer one 40 ms microphone frame at a time.
class LiveCapture extends AudioWorkletProcessor {
  samples = new Int16Array(960);
  offset = 0;

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (const value of channel) {
      this.samples[this.offset++] = Math.max(
        -32768,
        Math.min(32767, value * 32768),
      );
      if (this.offset === this.samples.length) {
        this.port.postMessage(this.samples.buffer, [this.samples.buffer]);
        this.samples = new Int16Array(960);
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("claros-live", LiveCapture);
