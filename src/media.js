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
  [25, 90], [20, 85], [20, 75], [15, 75], [15, 65], [12, 65], [12, 55],
  [10, 55], [10, 45], [8, 45], [8, 35], [6, 35], [6, 25],
  // para vídeos longos (até 40 s): menos quadros por segundo em vez de cortar o vídeo
  [5, 25], [4, 20], [3, 15], [2, 10], [2, 0],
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

async function encodeWebp(input, output, seconds, fps, quality, pre = '') {
  await run('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', input,
    '-t', seconds.toFixed(3),
    '-an',
    '-vf', `${pre}fps=${fps},format=yuv420p`,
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

const SAMPLE_PARTS = 3 // pedaços de 1 s espalhados pelo vídeo

/**
 * Escolhe o melhor preset que cabe no limite.
 * Vídeos curtos: busca binária direto no vídeo. Vídeos longos: a busca é feita numa amostra de 3 s
 * (3 pedaços de 1 s do começo, meio e fim), o que é bem mais rápido; depois o vídeo inteiro é
 * codificado 1-2 vezes para confirmar.
 */
async function pickPreset(normPath, dir, seconds, limit, log) {
  const n = PRESETS.length
  const encodeAt = async (i, sample) => {
    const [fps, q] = PRESETS[i]
    const out = path.join(dir, `${sample ? 'a' : 's'}${i}-${seconds}.webp`)
    const pre = sample
      ? `select='lt(mod(t\\,${(seconds / SAMPLE_PARTS).toFixed(3)})\\,1)',setpts=N/${MAX_FPS}/TB,`
      : ''
    const size = await encodeWebp(normPath, out, sample ? SAMPLE_PARTS : seconds, fps, q, pre)
    log(`${sample ? 'amostra' : 'webp'} ${seconds.toFixed(2)}s fps=${fps} q=${q} -> ${(size / 1024).toFixed(0)} KB`)
    return { size, path: out, fps, q, i }
  }
  const search = async (sample, maxBytes) => {
    let lo = 0
    let hi = n - 1
    let best
    let lightest
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const r = await encodeAt(mid, sample)
      if (r.size <= maxBytes) {
        best = r
        hi = mid - 1
      } else {
        if (mid === n - 1) lightest = r
        lo = mid + 1
      }
    }
    return { best, lightest }
  }

  if (seconds <= SAMPLE_PARTS * 2) {
    const { best, lightest } = await search(false, limit)
    return best ? { fits: true, ...best } : { fits: false, size: lightest.size }
  }

  // estimativa pela amostra (limite proporcional à duração, com 5% de folga)
  const { best: guess } = await search(true, (limit * SAMPLE_PARTS) / seconds * 0.95)
  let i = guess ? guess.i : n - 1
  let r = await encodeAt(i, false)
  if (r.size <= limit) {
    // sobrou bastante espaço: tenta um degrau mais bonito
    if (i > 0 && r.size < limit * 0.75) {
      const up = await encodeAt(i - 1, false)
      if (up.size <= limit) r = up
    }
    return { fits: true, ...r }
  }
  while (i < n - 1) {
    r = await encodeAt(++i, false)
    if (r.size <= limit) return { fits: true, ...r }
  }
  return { fits: false, size: r.size }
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
      const r = await pickPreset(normPath, dir, seconds, limit, log)
      if (r.fits) {
        used = { fps: r.fps, q: r.q }
        webpPath = r.path
        break
      }
      // Último recurso: nem a configuração mais leve coube — encurta a duração proporcionalmente.
      const next = Math.floor(seconds * (limit / r.size) * 0.9 * 100) / 100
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
