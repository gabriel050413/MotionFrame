# MotionFrame — bot de figurinhas com som 🔊

Bot de WhatsApp (Baileys + FFmpeg) que transforma um vídeo com áudio em uma **figurinha com som**
(o novo tipo de sticker do WhatsApp).

## Como usar

- Envie um **vídeo com som** com a legenda `!som`, **ou**
- **responda** a um vídeo com `!som`.

O bot reage com ⏳, gera a figurinha e devolve com 🔊.

### O que ele faz com o vídeo
- **Sem borda:** o vídeo preenche todo o quadrado 512×512 (corta as sobras no centro, sem barras).
  Use `FIT=stretch` para esticar em vez de cortar.
- **Mantém o vídeo até o limite:** usa a duração inteira até `MAX_SECONDS` (10 s por padrão).
- **Cabe no limite de tamanho:** tenta da melhor qualidade/fps para a mais leve até ficar abaixo
  de 500 KB. Só se nem a configuração mais leve couber, encurta a duração.
- Áudio em Ogg/Opus mono 48 kHz com a mesma duração da figurinha.

## Instalação

Requisitos: **Node 20+** e **FFmpeg** (com `libwebp` e `libopus`) no PATH.

```bash
npm install
npm start
```

Escaneie o QR code em *WhatsApp > Aparelhos conectados*. Para conectar por código em vez de QR:

```bash
PAIR_NUMBER=5511999999999 npm start
```

A sessão fica salva na pasta `auth/` (apague-a para trocar de número).

## Configuração (variáveis de ambiente)

| Variável | Padrão | Descrição |
|---|---|---|
| `PREFIX` / `COMMAND` | `!` / `som` | comando |
| `MAX_SECONDS` | `10` | duração máxima da figurinha |
| `MAX_STICKER_KB` | `500` | tamanho máximo do WebP |
| `MAX_INPUT_MB` | `64` | tamanho máximo do vídeo recebido |
| `FIT` | `crop` | `crop` (sem borda, corta) ou `stretch` (sem borda, estica) |
| `AUDIO_BITRATE` | `48k` | bitrate do Opus |
| `SOUND_STICKER_WRAP` | `futureproof` | formato do proto: `futureproof` ou `plain` (ver abaixo) |
| `PACK_NAME` / `PACK_AUTHOR` | `MotionFrame` / `Bot !som` | metadados da figurinha |
| `LOG_LEVEL` | `warn` | nível de log do Baileys |

## Como a figurinha com som é enviada

O Baileys ainda não tem esse tipo de mensagem, então `src/soundSticker.js` estende o encoder do proto
apenas para as figurinhas registradas pelo bot (as demais mensagens não mudam):

- a figurinha (WebP) e o áudio (Ogg/Opus) são enviados ao servidor de mídia do WhatsApp;
- o `AudioMessage` completo vai no **campo 26** do `StickerMessage` (com `isAnimated = true`);
- no modo `futureproof` a figurinha vai embrulhada em `Message.134 { 1: Message { stickerMessage } }`;
  no modo `plain` vai direto em `Message.stickerMessage`. Se as figurinhas chegarem sem som,
  troque o modo.

Esse formato vem de engenharia reversa e pode quebrar se o WhatsApp mudar o protocolo.
Quem está numa versão do WhatsApp sem sound stickers vê só a figurinha animada.

> ⚠️ Baileys é um cliente não oficial. Use um número secundário: automação pode levar a restrições
> na conta.

## Testes

```bash
npm test
```

Gera vídeos de teste com FFmpeg e confere: 512×512, animado, < 500 KB, duração mantida/limitada,
recusa vídeo sem som e a estrutura do proto nos dois modos.
