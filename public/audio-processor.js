/**
 * AudioWorkletProcessor that captures browser microphone input (typically 48kHz Float32),
 * resamples it in real time to 16kHz signed 16-bit PCM (little-endian),
 * and emits 20ms frames (320 samples = 640 bytes) to the main thread for WebSocket streaming.
 */
class Pcm16CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 16000;
    this.frameSamples = 320; // 20ms at 16kHz
    this.pending = [];
    this.levelCounter = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0] || input[0].length === 0) {
      return true;
    }

    const channel = input[0];
    const ratio = sampleRate / this.targetRate;

    // Linear downsampling from AudioContext sampleRate -> 16kHz
    let readPos = 0;
    let sumSq = 0;

    while (readPos < channel.length) {
      const idx0 = Math.floor(readPos);
      const idx1 = Math.min(idx0 + 1, channel.length - 1);
      const frac = readPos - idx0;
      const sample = channel[idx0] + (channel[idx1] - channel[idx0]) * frac;
      sumSq += sample * sample;

      const clamped = Math.max(-1, Math.min(1, sample));
      const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
      this.pending.push(int16);
      readPos += ratio;
    }

    this.levelCounter++;
    if (this.levelCounter % 3 === 0) {
      const rms = Math.sqrt(sumSq / Math.max(1, channel.length / ratio));
      this.port.postMessage({ type: 'level', rms });
    }

    while (this.pending.length >= this.frameSamples) {
      const chunk = new Int16Array(this.frameSamples);
      for (let i = 0; i < this.frameSamples; i++) {
        chunk[i] = this.pending[i];
      }
      this.pending.splice(0, this.frameSamples);
      this.port.postMessage({ type: 'pcm', buffer: chunk.buffer }, [chunk.buffer]);
    }

    return true;
  }
}

registerProcessor('pcm16-capture-processor', Pcm16CaptureProcessor);
