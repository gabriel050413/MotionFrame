/**
 * Envio de "figurinha com som" (sound sticker) do WhatsApp via Baileys.
 *
 * O Baileys ainda não conhece esse tipo de mensagem, então o proto é estendido na hora da
 * codificação. Formato (engenharia reversa, o mesmo usado pelos bots públicos de sound sticker):
 *
 *   StickerMessage {
 *     ...campos normais (url, mediaKey, fileSha256, isAnimated = true, ...)
 *     24: 0                       (varint)
 *     26: AudioMessage { url, mediaKey, fileSha256, fileEncSha256, directPath, seconds, mimetype ogg/opus ... }
 *   }
 *
 * e, no modo "futureproof" (padrão), a figurinha vai embrulhada como
 *   Message { 134: { 1: Message { 26: StickerMessage } } }
 * No modo "plain" ela vai direto em Message.26 (stickerMessage).
 */
import { proto, prepareWAMessageMedia, generateWAMessageFromContent } from '@whiskeysockets/baileys'
import { config } from './config.js'

// --- helpers de protobuf ----------------------------------------------------------------------
const varint = (n) => {
  const out = []
  let v = BigInt(n)
  do {
    let b = Number(v & 0x7fn)
    v >>= 7n
    if (v) b |= 0x80
    out.push(b)
  } while (v)
  return Buffer.from(out)
}
const tag = (field, wire) => varint((field << 3) | wire)
const fieldVarint = (field, value) => Buffer.concat([tag(field, 0), varint(value)])
const fieldBytes = (field, bytes) => Buffer.concat([tag(field, 2), varint(bytes.length), bytes])

// --- registro das figurinhas com som a serem enviadas -------------------------------------------
// chave: fileSha256 (base64) da figurinha -> AudioMessage codificado
// Mantido por 1h para que reenvios/retries do Baileys continuem levando o áudio.
const pending = new Map()
const TTL = 60 * 60 * 1000

function register(stickerSha256, audioBytes) {
  const key = Buffer.from(stickerSha256).toString('base64')
  pending.set(key, { audioBytes, expires: Date.now() + TTL })
  for (const [k, v] of pending) if (v.expires < Date.now()) pending.delete(k)
}

function lookup(sticker) {
  if (!sticker?.fileSha256) return undefined
  return pending.get(Buffer.from(sticker.fileSha256).toString('base64'))
}

// --- patch do encoder do Baileys ---------------------------------------------------------------
const PATCHED = Symbol.for('motionframe.soundStickerPatch')

export function installSoundStickerPatch() {
  if (proto.Message.encode[PATCHED]) return
  const originalEncode = proto.Message.encode
  const encodeSticker = proto.Message.StickerMessage.encode

  const patched = function encode(m, w) {
    const entry = m && lookup(m.stickerMessage)
    if (!entry) return originalEncode.call(this, m, w)

    // Codifica a mensagem sem a figurinha...
    const rest = Object.assign(Object.create(Object.getPrototypeOf(m)), m)
    delete rest.stickerMessage
    const writer = originalEncode.call(this, rest, w)

    // ...e acrescenta a figurinha estendida com o áudio
    const stickerBytes = Buffer.concat([
      Buffer.from(encodeSticker(m.stickerMessage).finish()),
      fieldVarint(24, 0),
      fieldBytes(26, entry.audioBytes),
    ])
    if (config.wrap === 'plain') {
      writer.uint32((26 << 3) | 2).bytes(stickerBytes)
    } else {
      const inner = fieldBytes(26, stickerBytes) // Message { stickerMessage }
      writer.uint32((134 << 3) | 2).bytes(fieldBytes(1, inner)) // FutureProof { message }
    }
    return writer
  }
  patched[PATCHED] = true
  proto.Message.encode = patched
}

// --- envio -----------------------------------------------------------------------------------
/**
 * Envia uma figurinha com som.
 * @param sock   socket do Baileys
 * @param jid    destino
 * @param webp   Buffer da figurinha animada (512x512)
 * @param ogg    Buffer do áudio ogg/opus
 * @param seconds duração do áudio
 * @param quoted mensagem a ser respondida (opcional)
 */
export async function sendSoundSticker(sock, jid, { webp, ogg, seconds }, { quoted } = {}) {
  installSoundStickerPatch()
  const upload = sock.waUploadToServer

  const { audioMessage } = await prepareWAMessageMedia(
    { audio: ogg, mimetype: 'audio/ogg; codecs=opus', seconds: Math.max(1, Math.round(seconds)), ptt: false },
    { upload },
  )
  const { stickerMessage } = await prepareWAMessageMedia({ sticker: webp }, { upload })

  stickerMessage.isAnimated = true
  stickerMessage.width = config.size
  stickerMessage.height = config.size
  stickerMessage.stickerSentTs = Date.now()

  if (!stickerMessage.fileSha256 || !audioMessage?.url || !audioMessage?.mediaKey) {
    throw new Error('Falha no upload da figurinha ou do áudio')
  }

  register(stickerMessage.fileSha256, Buffer.from(proto.Message.AudioMessage.encode(audioMessage).finish()))

  const msg = generateWAMessageFromContent(jid, { stickerMessage }, { userJid: sock.user?.id, quoted })
  await sock.relayMessage(jid, msg.message, { messageId: msg.key.id })
  return msg
}

// exportado para testes
export const _internal = { varint, fieldBytes, fieldVarint, register, pending }
