/* global AudioWorkletProcessor, sampleRate, registerProcessor */
// Same-origin AudioWorkletProcessor: resamples microphone input to 16 kHz mono Float32 PCM
// in 40 ms chunks (640 samples) for TinyASR WebAssembly.
class TinyAsrPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.cursor = 0;
    this.prevRaw = 0;
    this.prevFiltered = 0;
    this.buffer = [];
  }

  process(inputs) {
    const channel = inputs?.[0]?.[0];
    if (!channel || channel.length === 0) return true;

    const r = this.ratio;
    const len = channel.length;
    const filtered = new Float32Array(len);

    for (let j = 0; j < len; j += 1) {
      const a = j > 0 ? channel[j - 1] : this.prevRaw;
      const b = channel[j];
      const d = j + 1 < len ? channel[j + 1] : b;
      filtered[j] = r >= 2 ? (a + b + d) / 3 : b;
    }

    let t = this.cursor;
    while (t < len - 1) {
      const k = Math.floor(t);
      const frac = t - k;
      const a = k < 0 ? this.prevFiltered : filtered[k];
      this.buffer.push(a + (filtered[k + 1] - a) * frac);
      t += r;
    }

    this.cursor = t - len;
    this.prevRaw = channel[len - 1];
    this.prevFiltered = filtered[len - 1];

    if (this.buffer.length >= 640) {
      const chunk = Float32Array.from(this.buffer);
      this.buffer = [];
      this.port.postMessage(chunk, [chunk.buffer]);
    }
    return true;
  }
}

registerProcessor('tinyasr-pcm-processor', TinyAsrPcmProcessor);
