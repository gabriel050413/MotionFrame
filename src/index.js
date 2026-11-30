import makeWASocket, {
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  DisconnectReason,
  downloadMediaMessage,
  normalizeMessageContent,
  jidNormalizedUser,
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
else if (config.approval) console.log('APPROVAL ativo: pedidos de outras pessoas precisam do seu "Sim"')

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

// --- autorização: quando outra pessoa usa !som, o dono precisa responder "Sim" -------------------
const APPROVAL_TTL = 2 * 60 * 60 * 1000 // pedidos expiram em 2 h
const pendingApprovals = new Map() // id da mensagem de permissão -> pedido

const userOf = (jid) => (jid ?? '').split('@')[0].split(':')[0]
const selfJid = (sock) => jidNormalizedUser(sock.user?.id)
function isSelfChat(sock, jid) {
  const u = userOf(jid)
  return !!u && (u === userOf(sock.user?.id) || u === userOf(sock.user?.lid))
}
function cleanupApprovals() {
  for (const [id, p] of pendingApprovals) if (p.expires < Date.now()) pendingApprovals.delete(id)
}

/** Trata "Sim"/"Não" do dono. Retorna true se a mensagem era uma resposta de autorização. */
async function handleApprovalReply(sock, m, content, text) {
  const answer = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[!.\s]+$/g, '')
  const yes = ['sim', 's', 'pode', 'ok', 'autorizo']
  const no = ['nao', 'n', 'negar', 'recusar']
  if (!yes.includes(answer) && !no.includes(answer)) return false

  cleanupApprovals()
  const quotedId = content.extendedTextMessage?.contextInfo?.stanzaId
  let id = quotedId && pendingApprovals.has(quotedId) ? quotedId : undefined
  if (!id) {
    // sem responder a mensagem: só vale na conversa "Você" e se houver exatamente um pedido pendente
    if (!isSelfChat(sock, m.key.remoteJid) || pendingApprovals.size === 0) return false
    if (pendingApprovals.size > 1) {
      await sock.sendMessage(m.key.remoteJid, {
        text: `Há ${pendingApprovals.size} pedidos pendentes. *Responda* (deslize para o lado) a mensagem do pedido com *Sim* ou *Não*.`,
      })
      return true
    }
    id = [...pendingApprovals.keys()][0]
  }

  const req = pendingApprovals.get(id)
  pendingApprovals.delete(id)
  const approvalKey = req.approvalKey
  if (no.includes(answer)) {
    await sock.sendMessage(approvalKey.remoteJid, { react: { text: '🚫', key: approvalKey } }).catch(() => {})
    console.log(`[!som] pedido de ${req.who} recusado`)
    return true
  }
  await sock.sendMessage(approvalKey.remoteJid, { react: { text: '✅', key: approvalKey } }).catch(() => {})
  console.log(`[!som] pedido de ${req.who} autorizado`)
  await createSticker(sock, req.m, req.target)
  return true
}

async function askApproval(sock, m, target) {
  cleanupApprovals()
  const jid = m.key.remoteJid
  const sender = m.key.participant ?? jid
  const number = userOf(m.key.participantPn ?? m.key.senderPn ?? sender)
  const who = `${m.pushName ? `${m.pushName} ` : ''}(${number})`
  const where = jid.endsWith('@g.us') ? 'num grupo' : 'no privado'

  const sent = await sock.sendMessage(selfJid(sock), {
    text:
      `🔔 *Pedido de figurinha com som*\n` +
      `${who} mandou *${config.prefix}${config.command}* ${where}.\n\n` +
      `Responda esta mensagem com *Sim* para criar a figurinha ou *Não* para recusar.\n` +
      `_(expira em 2 horas)_`,
  })
  pendingApprovals.set(sent.key.id, { m, target, who, approvalKey: sent.key, expires: Date.now() + APPROVAL_TTL })
  await sock.sendMessage(jid, { react: { text: '🕓', key: m.key } }).catch(() => {})
  console.log(`[!som] aguardando autorização para ${who}`)
}

async function handleMessage(sock, m) {
  const content = normalizeMessageContent(m.message)
  if (!content) return

  const text = textOf(content).trim()

  // Respostas "Sim"/"Não" do dono aos pedidos de autorização
  if (m.key.fromMe && (await handleApprovalReply(sock, m, content, text))) return

  const cmd = `${config.prefix}${config.command}`
  if (text.split(/\s+/)[0]?.toLowerCase() !== cmd) return

  const jid = m.key.remoteJid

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
    // não responde automaticamente a terceiros sem autorização
    if (m.key.fromMe || !config.approval) {
      await sock.sendMessage(
        jid,
        { text: `Envie um vídeo com som com a legenda *${cmd}* ou responda a um vídeo com *${cmd}*.` },
        { quoted: m },
      )
    }
    return
  }

  if (!m.key.fromMe && config.approval) return askApproval(sock, m, target)
  return createSticker(sock, m, target)
}

let createStickerImpl = createStickerReal
const createSticker = (...args) => createStickerImpl(...args)

async function createStickerReal(sock, m, target) {
  const jid = m.key.remoteJid
  const reply = (t) => sock.sendMessage(jid, { text: t }, { quoted: m })
  const react = (e) => sock.sendMessage(jid, { react: { text: e, key: m.key } }).catch(() => {})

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

export const _test = { handleMessage, pendingApprovals, setCreateSticker: (fn) => (createStickerImpl = fn) }

if (process.env.SOM_NO_START !== '1') {
  start().catch((e) => {
    console.error(e)
    process.exit(1)
  })
}
