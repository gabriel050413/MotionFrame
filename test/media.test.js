// Testes offline: conversão FFmpeg e codificação do proto da figurinha com som.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { proto } from '@whiskeysockets/baileys'
import { config } from '../src/config.js'
import { makeSoundSticker, probe, UserError } from '../src/media.js'
import { _internal, installSoundStickerPatch } from '../src/soundSticker.js'

const dir = mkdtempSync(path.join(tmpdir(), 'som-test-'))

function makeVideo(name, { w, h, seconds, audio = true }) {
  const out = path.join(dir, name)
  const args = ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc2=size=${w}x${h}:rate=30:duration=${seconds}`]
  if (audio) args.push('-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`)
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p')
  if (audio) args.push('-c:a', 'aac', '-shortest')
  args.push(out)
  execFileSync('ffmpeg', args)
  return readFileSync(out)
}

async function inspect(buf, ext) {
  const f = path.join(dir, `out-${Date.now()}.${ext}`)
  ;(await import('node:fs')).writeFileSync(f, buf)
  return f
}

// 1) vídeo horizontal curto: mantém duração inteira, 512x512, < 500KB
{
  const r = await makeSoundSticker(makeVideo('a.mp4', { w: 1280, h: 720, seconds: 4 }))
  assert.ok(r.webp.length <= config.maxStickerBytes, 'webp abaixo do limite')
  assert.equal(r.webp.toString('ascii', 0, 4), 'RIFF')
  assert.ok(r.webp.includes(Buffer.from('ANIM')), 'webp animado')
  assert.ok(r.webp.includes(Buffer.from('EXIF')), 'tem EXIF do pacote')
  assert.ok(Math.abs(r.seconds - 4) < 0.05, 'mantém a duração do vídeo')
  // confere o tamanho do canvas no cabeçalho VP8X
  const cw = r.webp.readUIntLE(24, 3) + 1, ch = r.webp.readUIntLE(27, 3) + 1
  assert.equal(`${cw}x${ch}`, '512x512', 'canvas 512x512')
  const a = await probe(await inspect(r.ogg, 'ogg'))
  assert.ok(a.hasAudio && Math.abs(a.duration - 4) < 0.1, 'ogg com a mesma duração')
  console.log(`ok horizontal: ${(r.webp.length / 1024).toFixed(0)}KB fps=${r.fps} q=${r.q}`)
}

// 2) vídeo vertical longo: corta no limite de duração
{
  const r = await makeSoundSticker(makeVideo('b.mp4', { w: 720, h: 1280, seconds: 15 }))
  assert.ok(r.webp.length <= config.maxStickerBytes)
  assert.ok(r.seconds <= config.maxSeconds + 0.01)
  console.log(`ok vertical longo: ${r.seconds.toFixed(2)}s ${(r.webp.length / 1024).toFixed(0)}KB fps=${r.fps} q=${r.q}`)
}

// 3) vídeo sem som -> erro amigável
await assert.rejects(makeSoundSticker(makeVideo('c.mp4', { w: 640, h: 480, seconds: 2, audio: false })), UserError)
console.log('ok sem som rejeitado')

// 4) proto: StickerMessage + áudio no campo 26
installSoundStickerPatch()
const sha = Buffer.alloc(32, 7)
const audio = proto.Message.AudioMessage.create({ url: 'https://x/a', mediaKey: Buffer.alloc(32, 1), seconds: 4,
  mimetype: 'audio/ogg; codecs=opus' })
const audioBytes = Buffer.from(proto.Message.AudioMessage.encode(audio).finish())
_internal.register(sha, audioBytes)
const sticker = proto.Message.StickerMessage.create({ url: 'https://x/s', fileSha256: sha, isAnimated: true,
  mimetype: 'image/webp' })

const { Reader } = (await import('protobufjs/minimal.js')).default
function fields(buf) {
  const r = Reader.create(buf); const out = {}
  while (r.pos < r.len) { const t = r.uint32(); const f = t >>> 3, w = t & 7
    if (w === 2) out[f] = r.bytes(); else if (w === 0) out[f] = r.uint64(); else r.skipType(w) }
  return out
}

for (const wrap of ['futureproof', 'plain']) {
  config.wrap = wrap
  const enc = Buffer.from(proto.Message.encode(proto.Message.create({ stickerMessage: sticker })).finish())
  let top = fields(enc)
  let st
  if (wrap === 'plain') st = top[26]
  else { assert.ok(!top[26] && top[134]); st = fields(fields(top[134])[1])[26] }
  const sf = fields(st)
  assert.deepEqual(Buffer.from(sf[26]), audioBytes, 'audio no campo 26')
  assert.deepEqual(Buffer.from(sf[2]), sha)
  assert.equal(Number(sf[24]), 0)
  // dentro de DeviceSentMessage (envio para os próprios aparelhos) também
  const dsm = Buffer.from(proto.Message.encode(proto.Message.create({ deviceSentMessage: { destinationJid: 'a@s.whatsapp.net',
    message: { stickerMessage: sticker } } })).finish())
  assert.ok(dsm.includes(audioBytes), 'audio também no deviceSentMessage')
  console.log(`ok proto ${wrap}`)
}
// figurinhas normais não são alteradas
const normal = proto.Message.StickerMessage.create({ fileSha256: Buffer.alloc(32, 9) })
assert.ok(!fields(Buffer.from(proto.Message.encode({ stickerMessage: normal }).finish()))[134])
console.log('ok figurinha normal intacta')
