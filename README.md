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
- **Mantém o vídeo até o limite:** usa a duração inteira até `MAX_SECONDS` (40 s por padrão; vídeos longos ficam com menos quadros por segundo para caber no limite de tamanho).
- **Cabe no limite de tamanho:** escolhe a melhor qualidade/fps que fica abaixo de `MAX_STICKER_KB`
  (1 MB por padrão), estimando numa amostra curta do vídeo para ser rápido. Só se nem a configuração mais leve couber, encurta a duração.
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

## Usar no seu próprio número

Não precisa de um chip só para o bot: ele entra como **aparelho conectado** do seu WhatsApp,
igual ao WhatsApp Web, e o celular continua funcionando normal.

- Coloque `ONLY_ME=true` (no `.env`) para o bot obedecer só a você.
- Mande o vídeo com `!som` na conversa **"Você"** (mensagem para si mesmo). Se mandar `!som` na
  conversa com um amigo, a figurinha é enviada direto para ele.

### Autorizar pedidos de outras pessoas

Com `ONLY_ME=false` e `APPROVAL=true`, quando alguém te manda um vídeo com `!som`:

1. a mensagem da pessoa ganha a reação 🕓;
2. chega na sua conversa **"Você"** um aviso com o nome/número de quem pediu;
3. **responda esse aviso** com **Sim** para criar a figurinha (ou **Não** para recusar).
   Se só houver um pedido pendente, basta mandar *Sim* na conversa "Você".

Pedidos sem resposta expiram em 2 horas.

## Hospedar na Discloud

O projeto já vem com `discloud.config` (Node LTS + FFmpeg via `APT=ffmpeg`) e `.discloudignore`.

1. Copie `.env.example` para `.env` (ou `config.env`, se a hospedagem ignorar arquivos com ponto) e coloque o número do bot em `PAIR_NUMBER`
   (só dígitos, com DDI e DDD, ex.: `5511999999999`).
2. Compacte a **raiz do projeto** num `.zip` (sem `node_modules`). O `discloud.config` tem que
   ficar na raiz do zip, não dentro de uma subpasta.
3. Envie pelo site/dashboard da Discloud (ou pelo bot `.upload` no Discord / CLI).
4. Abra os **logs** do app: vai aparecer `CÓDIGO DE PAREAMENTO: XXXX-XXXX`. Se o código expirar,
   o bot gera outro sozinho. No celular do número do
   bot: *WhatsApp > Aparelhos conectados > Conectar aparelho > Conectar com número de telefone* e
   digite o código.
5. Pronto: quem mandar `!som` com um vídeo para esse número recebe a figurinha. Divulgue o link
   `https://wa.me/5511999999999?text=!som`.

**Dica para não perder a sessão:** se a Discloud apagar a pasta `auth/` ao reiniciar, você
teria que parear de novo. Para evitar, pareie uma vez no seu PC (`npm start`) e envie a pasta
`auth/` junto no `.zip`.

`RAM=512` é o recomendado (Baileys + FFmpeg convertendo vídeo). Com menos memória o FFmpeg pode
ser encerrado no meio da conversão.

## Configuração (variáveis de ambiente)

Podem ser definidas no ambiente ou num arquivo `.env` na raiz (veja `.env.example`).

| Variável | Padrão | Descrição |
|---|---|---|
| `PREFIX` / `COMMAND` | `!` / `som` | comando |
| `MAX_SECONDS` | `40` | duração máxima da figurinha |
| `MAX_STICKER_KB` | `1000` | tamanho máximo do WebP (limite oficial: 500; use 500 se as figurinhas não forem aceitas) |
| `MAX_INPUT_MB` | `64` | tamanho máximo do vídeo recebido |
| `FIT` | `crop` | `crop` (sem borda, corta) ou `stretch` (sem borda, estica) |
| `AUDIO_BITRATE` | `48k` | bitrate do Opus |
| `SOUND_STICKER_WRAP` | `futureproof` | formato do proto: `futureproof` ou `plain` (ver abaixo) |
| `PACK_NAME` / `PACK_AUTHOR` | `MotionFrame` / `Bot !som` | metadados da figurinha |
| `ONLY_ME` | `false` | `true` = só responde a você (para usar no seu número pessoal) |
| `APPROVAL` | `true` | com `ONLY_ME=false`: pedidos de outras pessoas só são feitos depois do seu *Sim* |
| `PAIR_NUMBER` | — | número do bot; mostra código de pareamento em vez de QR |
| `TMP_DIR` | pasta temporária do sistema | onde o FFmpeg trabalha |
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
