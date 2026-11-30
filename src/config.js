// Configurações (podem ser alteradas por variáveis de ambiente ou por um arquivo .env)
try {
  process.loadEnvFile?.()
} catch {
  // sem .env: segue com as variáveis de ambiente
}

const num = (v, def) => (v !== undefined && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : def)

export const config = {
  prefix: process.env.PREFIX ?? '!',
  command: process.env.COMMAND ?? 'som',

  // true = só responde a comandos enviados pelo próprio número conectado (uso no seu chip pessoal)
  onlyMe: /^(1|true|sim|yes)$/i.test(process.env.ONLY_ME ?? ''),

  // Limites da figurinha do WhatsApp
  size: 512, // figurinhas são sempre 512x512
  maxStickerBytes: num(process.env.MAX_STICKER_KB, 500) * 1024, // WhatsApp: figurinha animada até ~500 KB
  maxSeconds: num(process.env.MAX_SECONDS, 10), // duração máxima mantida do vídeo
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
