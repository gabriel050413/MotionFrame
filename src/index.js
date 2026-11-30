import makeWASocket, {
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  DisconnectReason,
  downloadMediaMessage,
  normalizeMessageContent,
} from '@whiskeysockets/baileys'
import pino from 'pino'
import qrcode from 'qrcode-terminal'
import { rmSync } from 'node:fs'
import path from 'node:path'
import { config, envFiles, ROOT } from './config.js'
import { makeSoundSticker, UserError } from './media.js'
import { installSoundStickerPatch, sendSoundSticker } from './soundSticker.js'

const logger = pino({ level: process.env.LOG_LEVEL ?? 'warn' })
const AUTH_DIR = path.resolve(ROOT, process.env.AUTH_DIR ?? 'auth')

console.log(`Node ${process.version} | config: ${envFiles.length ? envFiles.join(', ') : 'nenhum .env encontrado'}`)
console.log(
  process.env.PAIR_NUMBER
    ? `Pareamento por código para o número ${process.env.PAIR_NUMBER}`
    : 'PAIR_NUMBER não definido: usando QR code',
)
if (config.onlyMe) console.log('ONLY_ME ativo: só respondo aos seus próprios comandos')

installSoundStickerPatch()

/** Texto (ou legenda) de uma mensagem. */
function textOf(content) {
  return (
    content?.conversation ??
    content?.extendedTextMessage?.text ??
    content?.videoMessage?.caption ??
    content?.imageMessage?.caption ??
    content?.documentMessage?.caption ??
    content?.documentWithCaptionMessage?.message?.documentMessage?.caption ??
    ''
  )
}

/** Retorna { type, content } se a mensagem tiver uma mídia que pode ter som. */
function mediaOf(content) {
  content = normalizeMessageContent(content)
  if (!content) return undefined
  if (content.videoMessage) return { type: 'video', content }
  if (content.ptvMessage) return { type: 'video', content: { videoMessage: content.ptvMessage } }
  const doc = content.documentMessage ?? content.documentWithCaptionMessage?.message?.documentMessage
  if (doc && /^video\//.test(doc.mimetype ?? '')) return { type: 'document', content: { documentMessage: doc } }
  return undefined
}

// Fila: converte uma figurinha por vez (a hospedagem tem pouca CPU/memória)
let queue = Promise.resolve()
let waiting = 0
function enqueue(job) {
  waiting++
  const run = queue.then(job).finally(() => waiting--)
  queue = run.catch(() => {})
  return run
}

async function handleMessage(sock, m) {
  const content = normalizeMessageContent(m.message)
  if (!content) return

  const text = textOf(content).trim()
  const cmd = `${config.prefix}${config.command}`
  if (text.split(/\s+/)[0]?.toLowerCase() !== cmd) return

  const jid = m.key.remoteJid
  const reply = (t) => sock.sendMessage(jid, { text: t }, { quoted: m })
  const react = (e) => sock.sendMessage(jid, { react: { text: e, key: m.key } }).catch(() => {})

  // 1) mídia na própria mensagem (vídeo com legenda !som) ou 2) mídia respondida com !som
  let target = mediaOf(content) && { message: content, key: m.key }
  if (!target) {
    const ctx =
      content.extendedTextMessage?.contextInfo ??
      content.videoMessage?.contextInfo ??
      content.imageMessage?.contextInfo
    if (ctx?.quotedMessage && mediaOf(ctx.quotedMessage)) {
      target = {
        message: ctx.quotedMessage,
        key: { remoteJid: jid, id: ctx.stanzaId, participant: ctx.participant, fromMe: false },
      }
    }
  }
  if (!target) {
    await reply(`Envie um vídeo com som com a legenda *${cmd}* ou responda a um vídeo com *${cmd}*.`)
    return
  }

  await react('⏳')
  try {
    const media = mediaOf(target.message)
    const buffer = await downloadMediaMessage(
      { key: target.key, message: media.content },
      'buffer',
      {},
      { logger, reuploadRequest: sock.updateMediaMessage },
    )
    const result = await enqueue(async () => {
      const r = await makeSoundSticker(buffer, { log: (s) => logger.debug(s) })
      await sendSoundSticker(sock, jid, r, { quoted: m })
      return r
    })
    console.log(
      `[!som] ${jid}: ${result.seconds.toFixed(1)}s, ${(result.webp.length / 1024).toFixed(0)} KB, fps=${result.fps}, q=${result.q}`,
    )
    await react('🔊')
  } catch (err) {
    await react('❌')
    if (err instanceof UserError) await reply(err.message)
    else {
      logger.error(err)
      console.error('[!som] erro:', err)
      await reply('Não consegui criar a figurinha com som. Tente outro vídeo.')
    }
  }
}

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR)
  const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }))

  const sock = makeWASocket({
    auth: state,
    logger,
    ...(version ? { version } : {}),
    markOnlineOnConnect: false,
  })

  sock.ev.on('creds.update', saveCreds)

  let pairingRequested = false
  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      if (process.env.PAIR_NUMBER && !sock.authState.creds.registered) {
        if (pairingRequested) return
        pairingRequested = true
        let code
        try {
          code = await sock.requestPairingCode(process.env.PAIR_NUMBER.replace(/\D/g, ''))
        } catch (e) {
          console.error('Falha ao pedir o código de pareamento:', e?.message ?? e)
          return
        }
        const pretty = code?.match(/.{1,4}/g)?.join('-') ?? code
        console.log('==============================')
        console.log(`CÓDIGO DE PAREAMENTO: ${pretty}`)
        console.log('WhatsApp > Aparelhos conectados > Conectar aparelho > Conectar com número de telefone')
        console.log('==============================')
      } else {
        console.log('Escaneie o QR code no WhatsApp > Aparelhos conectados:')
        qrcode.generate(qr, { small: true })
      }
    }
    if (connection === 'open') console.log(`✅ Conectado como ${sock.user?.id}. Mande ${config.prefix}${config.command} com um vídeo.`)
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode
      if (code === DisconnectReason.loggedOut) {
        // Sessão inválida/desconectada: apaga a sessão e gera um novo código/QR em vez de desligar
        console.log('Sessão encerrada pelo WhatsApp. Apagando a sessão salva e gerando um novo código...')
        rmSync(AUTH_DIR, { recursive: true, force: true })
        setTimeout(start, 3000)
        return
      }
      if (code === DisconnectReason.timedOut && !sock.authState.creds.registered) {
        console.log('O código/QR expirou sem pareamento. Gerando um novo...')
      } else {
        console.log('Conexão caiu, reconectando...', code ?? '')
      }
      setTimeout(start, 3000)
    }
  })

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return
    for (const m of messages) {
      if (!m.message || m.key.remoteJid === 'status@broadcast') continue
      if (config.onlyMe && !m.key.fromMe) continue // número pessoal: ignora comandos de outras pessoas
      handleMessage(sock, m).catch((e) => console.error('[!som] falha:', e))
    }
  })
}

// Não deixa um erro solto derrubar o bot (na Discloud o auto-restart é só em planos pagos)
process.on('unhandledRejection', (e) => console.error('[erro não tratado]', e))
process.on('uncaughtException', (e) => console.error('[exceção não tratada]', e))

start().catch((e) => {
  console.error(e)
  process.exit(1)
})
