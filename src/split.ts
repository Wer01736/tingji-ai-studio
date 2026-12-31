import {
  Input,
  BlobSource,
  MP4,
  MP3,
  WAVE,
  QTFF,
  EncodedPacketSink,
  EncodedAudioPacketSource,
  Output,
  BufferTarget,
  Mp4OutputFormat,
  Mp3OutputFormat,
  WavOutputFormat,
} from 'mediabunny'
import type { WindowSpec } from './model'

// Remux whole compressed frames. Keep the original and only one working clip in memory.
export async function* split(
  file: File,
  windows: WindowSpec[],
  sourceEnd = windows.at(-1)?.end,
) {
  // A retry can request just one window in the middle of the recording.
  // Only the caller knows whether the entire original file is wanted.
  const input = new Input({
    source: new BlobSource(file),
    formats: [MP4, MP3, WAVE, QTFF],
  })
  try {
    const track = await input.getPrimaryAudioTrack()
    const codec = await track?.getCodec()
    const decoderConfig = await track?.getDecoderConfig()
    if (!track || !codec || !decoderConfig)
      throw Error('此音軌無法分段，請改存 AAC 格式的 M4A。')
    const sink = new EncodedPacketSink(track)
    const first = await track.getFirstTimestamp()
    for (const w of windows) {
      const packet =
        (await sink.getPacket(first + Math.max(0, w.start - 3))) ||
        (await sink.getFirstPacket())
      if (
        !packet ||
        Math.abs(packet.timestamp - first - Math.max(0, w.start - 3)) > 1
      )
        throw Error('無法定位錄音分段。')
      const offset = packet.timestamp - first
      const format = /\.mp3$/i.test(file.name)
        ? new Mp3OutputFormat()
        : /\.wav$/i.test(file.name)
          ? new WavOutputFormat()
          : new Mp4OutputFormat()
      const target = new BufferTarget()
      const out = new Output({ format, target })
      const source = new EncodedAudioPacketSource(codec)
      out.addAudioTrack(source)
      await out.start()
      let count = 0,
        last = offset
      for await (const p of sink.packets(packet)) {
        const t = p.timestamp - first
        if (t >= w.end && w.end !== sourceEnd) break
        await source.add(
          p.clone({ timestamp: p.timestamp - packet.timestamp }),
          count++ ? undefined : { decoderConfig },
        )
        last = t + p.duration
      }
      await out.finalize()
      if (!target.buffer?.byteLength || !count || Math.abs(last - w.end) > 2)
        throw Error('分段長度不符，請確認錄音是否完整。')
      yield { blob: new Blob([target.buffer], { type: file.type }), offset }
    }
  } finally {
    input.dispose()
  }
}
