import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { config } from './config.js'

const run = (cmd, args) =>
  new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    p.stdout.on('data', (d) => (out += d))
    p.stderr.on('data', (d) => (err += d))
    p.on('error', reject)
    p.on('close', (code) =>
      code === 0 ? resolve(out) : reject(new Error(`${cmd} saiu com código ${code}: ${err.slice(-800)}`)),
    )
  })

/** Informações básicas da mídia: duração, se tem vídeo e se tem áudio. */
export async function probe(file) {
  const out = await run('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=duration:stream=codec_type,duration',
    '-of', 'json',
    file,
  ])
  const info = JSON.parse(out)
  const streams = info.streams ?? []
  const durations = [Number(info.format?.duration), ...streams.map((s) => Number(s.duration))].filter(
    (d) => Number.isFinite(d) && d > 0,
  )
  return {
    duration: durations.length ? Math.max(...durations) : 0,
    hasVideo: streams.some((s) => s.codec_type === 'video'),
    hasAudio: streams.some((s) => s.codec_type === 'audio'),
  }
}

// Combinações (fps, qualidade) testadas da melhor para a mais leve até caber no limite de tamanho.
const PRESETS = [
  [20, 75], [15, 70], [15, 60], [15, 50], [12, 50], [12, 40],
  [10, 40], [10, 30], [10, 20], [8, 20], [8, 10], [6, 10], [5, 5],
  // para vídeos longos (até 40 s): menos quadros por segundo em vez de cortar o vídeo
  [4, 5], [3, 5], [2, 5], [2, 0],
]

function fitFilter() {
  const s = config.size
  return config.fit === 'stretch'
    ? `scale=${s}:${s}`
    : // preenche todo o quadrado (sem borda) e corta o excesso no centro
      `scale=${s}:${s}:force_original_aspect_ratio=increase,crop=${s}:${s}`
}

const MAX_FPS = Math.max(...PRESETS.map(([fps]) => fps))

/**
 * Decodifica o vídeo original UMA vez: já cortado no tempo, 512x512 sem borda e no fps máximo,
 * num arquivo intermediário leve. Assim cada tentativa de WebP não precisa decodificar de novo o
 * vídeo do celular (1080p/4K, HEVC), que é a parte mais pesada.
 */
async function normalize(input, output, seconds) {
  await run('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', input,
    '-t', seconds.toFixed(3),
    '-an',
    '-vf', `fps=${MAX_FPS},${fitFilter()},setsar=1,format=yuv420p`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '10',
    output,
  ])
}

async function encodeWebp(input, output, seconds, fps, quality) {
  await run('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', input,
    '-t', seconds.toFixed(3),
    '-an',
    '-vf', `fps=${fps},format=yuv420p`,
    '-c:v', 'libwebp_anim',
    '-lossless', '0',
    '-quality', String(quality),
    '-compression_level', '4',
    '-loop', '0',
    output,
  ])
  return (await stat(output)).size
}

async function encodeOpus(input, output, seconds) {
  await run('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', input,
    '-t', seconds.toFixed(3),
    '-map', '0:a:0',
    '-vn',
    '-c:a', 'libopus',
    '-b:a', config.audioBitrate,
    '-ac', '1',
    '-ar', '48000',
    '-application', 'audio',
    '-f', 'ogg',
    output,
  ])
}

/** Insere o EXIF de figurinha do WhatsApp (nome do pacote / autor) num WebP com cabeçalho VP8X. */
export function addStickerExif(webp, { packName, packAuthor }) {
  if (webp.toString('ascii', 0, 4) !== 'RIFF' || webp.toString('ascii', 8, 12) !== 'WEBP') return webp
  if (webp.toString('ascii', 12, 16) !== 'VP8X') return webp // sem VP8X não dá para marcar EXIF

  const json = Buffer.from(
    JSON.stringify({
      'sticker-pack-id': `motionframe-${Date.now()}`,
      'sticker-pack-name': packName,
      'sticker-pack-publisher': packAuthor,
      emojis: ['🔊'],
    }),
    'utf8',
  )
  const head = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
  ])
  head.writeUInt32LE(json.length, 14)
  const exif = Buffer.concat([head, json])

  // Remove um EXIF antigo, se existir, e reconstrói os chunks
  const chunks = []
  for (let off = 12; off + 8 <= webp.length; ) {
    const id = webp.toString('ascii', off, off + 4)
    const size = webp.readUInt32LE(off + 4)
    const total = 8 + size + (size & 1)
    if (id !== 'EXIF') chunks.push(Buffer.from(webp.subarray(off, off + total)))
    off += total
  }
  chunks[0][8] |= 0x08 // flag EXIF no VP8X

  const exifChunk = Buffer.alloc(8 + exif.length + (exif.length & 1))
  exifChunk.write('EXIF', 0, 'ascii')
  exifChunk.writeUInt32LE(exif.length, 4)
  exif.copy(exifChunk, 8)
  chunks.push(exifChunk)

  const body = Buffer.concat(chunks)
  const header = Buffer.alloc(12)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(body.length + 4, 4)
  header.write('WEBP', 8, 'ascii')
  return Buffer.concat([header, body])
}

/**
 * Converte um vídeo (com som) em:
 *  - webp: figurinha animada 512x512 sem borda, abaixo do limite de tamanho
 *  - ogg:  áudio Opus com a mesma duração
 */
export async function makeSoundSticker(inputBuffer, { log = () => {} } = {}) {
  if (inputBuffer.length > config.maxInputBytes) {
    throw new UserError(`O arquivo é grande demais (máx. ${Math.round(config.maxInputBytes / 1048576)} MB).`)
  }
  const dir = await mkdtemp(path.join(config.tmpDir ?? tmpdir(), 'som-'))
  try {
    const input = path.join(dir, 'input')
    const oggPath = path.join(dir, 'audio.ogg')
    await writeFile(input, inputBuffer)

    const info = await probe(input)
    if (!info.hasVideo) throw new UserError('Essa mídia não tem imagem/vídeo.')
    if (!info.hasAudio) throw new UserError('Essa mídia não tem som. Mande um vídeo com áudio.')

    // Mantém o vídeo inteiro até o limite de duração da figurinha
    let seconds = Math.min(info.duration || config.maxSeconds, config.maxSeconds)
    if (seconds <= 0) seconds = config.maxSeconds

    // o áudio é convertido em paralelo (usa a duração máxima; é cortado depois se a figurinha encurtar)
    const initialSeconds = seconds
    const audio = encodeOpus(input, oggPath, seconds)
    audio.catch(() => {}) // o erro, se houver, aparece no await abaixo
    const normPath = path.join(dir, 'norm.mp4')
    const limit = config.maxStickerBytes - 1024 // folga para o EXIF
    const t0 = Date.now()
    await normalize(input, normPath, seconds)
    log(`normalizado em ${((Date.now() - t0) / 1000).toFixed(1)}s`)

    let used
    let webpPath
    for (;;) {
      // Busca binária na lista de presets (do mais bonito ao mais leve): ~4 tentativas em vez de 13.
      let lo = 0
      let hi = PRESETS.length - 1
      let lightest = Infinity
      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        const [fps, q] = PRESETS[mid]
        const out = path.join(dir, `s${mid}-${seconds}.webp`)
        const size = await encodeWebp(normPath, out, seconds, fps, q)
        log(`webp ${seconds.toFixed(2)}s fps=${fps} q=${q} -> ${(size / 1024).toFixed(0)} KB`)
        if (size <= limit) {
          used = { fps, q }
          webpPath = out
          hi = mid - 1
        } else {
          if (mid === PRESETS.length - 1) lightest = size
          lo = mid + 1
        }
      }
      if (used) break
      // Último recurso: nem a configuração mais leve coube — encurta a duração proporcionalmente.
      const next = Math.floor(seconds * (limit / lightest) * 0.9 * 100) / 100
      if (next < 1) throw new UserError('Não consegui deixar a figurinha abaixo do limite de tamanho.')
      seconds = next
    }

    await audio
    if (seconds < initialSeconds) {
      await encodeOpus(input, oggPath, seconds) // figurinha encurtada: áudio com a mesma duração
    }
    const webp = addStickerExif(await readFile(webpPath), config)
    const ogg = await readFile(oggPath)
    return { webp, ogg, seconds, ...used }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Erro com mensagem que pode ser mostrada ao usuário no WhatsApp. */
export class UserError extends Error {}
