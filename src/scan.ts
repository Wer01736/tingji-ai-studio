// Read short, evenly spaced samples rather than holding the entire long PCM in memory.
import {
  Input,
  MP4,
  MP3,
  WAVE,
  QTFF,
  BlobSource,
  AudioBufferSink,
} from 'mediabunny'
export async function scan(source: Blob, seconds: number, stop: () => boolean) {
  const input = new Input({
    source: new BlobSource(source),
    formats: [MP4, MP3, WAVE, QTFF],
  })
  try {
    const track = await input.getPrimaryAudioTrack()
    if (!track || !(await track.canDecode()) || stop()) return []
    const sink = new AudioBufferSink(track)
    const ticks = Array.from(
      { length: 144 },
      (_, i) => (seconds * (i + 0.5)) / 144,
    )
    const peaks: number[] = []
    for await (const frame of sink.buffersAtTimestamps(ticks)) {
      if (stop()) return []
      let v = 0
      if (frame) {
        const ch = frame.buffer.getChannelData(0)
        for (let n = 0; n < ch.length; n++) v = Math.max(v, Math.abs(ch[n]))
      }
      peaks.push(v)
    }
    const max = Math.max(0.0001, ...peaks)
    return peaks.map((v) => Math.sqrt(v / max))
  } finally {
    input.dispose()
  }
}
