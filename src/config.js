// Configurações (podem ser alteradas por variáveis de ambiente ou por um arquivo .env / config.env)
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// Lê .env (ou config.env, caso a hospedagem não aceite arquivos começando com ponto) da pasta do
// projeto — não depende da pasta atual nem da versão do Node.
export const envFiles = []
for (const name of ['.env', 'config.env']) {
  for (const dir of new Set([ROOT, process.cwd()])) {
    const file = path.join(dir, name)
    if (!existsSync(file) || envFiles.includes(file)) continue
    envFiles.push(file)
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/)
      if (!m || line.trim().startsWith('#')) continue
      const value = m[2].replace(/^(['"])(.*)\1$/, '$2')
      if (process.env[m[1]] === undefined) process.env[m[1]] = value
    }
  }
}

const num = (v, def) => (v !== undefined && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : def)

export const config = {
  prefix: process.env.PREFIX ?? '!',
  command: process.env.COMMAND ?? 'som',

  // true = só responde a comandos enviados pelo próprio número conectado (uso no seu chip pessoal)
  onlyMe: /^(1|true|sim|yes)$/i.test(process.env.ONLY_ME ?? ''),

  // true = quando outra pessoa usa !som, o bot te pergunta na conversa "Você" e só cria depois do seu "Sim"
  approval: !/^(0|false|nao|não|no)$/i.test(process.env.APPROVAL ?? 'true'),

  // Limites da figurinha do WhatsApp
  size: 512, // figurinhas são sempre 512x512
  maxStickerBytes: num(process.env.MAX_STICKER_KB, 1000) * 1024, // oficial: 500 KB; 1000 KB dá mais qualidade
  maxSeconds: num(process.env.MAX_SECONDS, 40), // duração máxima mantida do vídeo
  maxInputBytes: num(process.env.MAX_INPUT_MB, 64) * 1024 * 1024,

  // Como preencher o quadrado sem borda: "crop" (corta as sobras, sem distorcer) ou "stretch" (estica)
  fit: process.env.FIT === 'stretch' ? 'stretch' : 'crop',

  // Pasta para arquivos temporários do FFmpeg
  tmpDir: process.env.TMP_DIR || undefined,

  // Áudio
  audioBitrate: process.env.AUDIO_BITRATE ?? '48k',

  // Formato do envio:
  //  "futureproof" -> Message.134 { 1: Message { 26: StickerMessage{... 26: AudioMessage} } }
  //  "plain"       -> Message.26 StickerMessage { ..., 26: AudioMessage }
  wrap: process.env.SOUND_STICKER_WRAP === 'plain' ? 'plain' : 'futureproof',

  // Metadados da figurinha (aparecem em "detalhes da figurinha")
  packName: process.env.PACK_NAME ?? 'MotionFrame',
  packAuthor: process.env.PACK_AUTHOR ?? 'Bot !som',
}
