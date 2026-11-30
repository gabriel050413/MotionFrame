// Fluxo de autorização com um socket falso (sem WhatsApp de verdade).
process.env.SOM_NO_START = '1'
process.env.ONLY_ME = 'false'
process.env.APPROVAL = 'true'
const assert = (await import('node:assert/strict')).default
const { _test } = await import('../src/index.js')

const sent = []
let n = 0
const sock = {
  user: { id: '5537999043034:5@s.whatsapp.net', lid: '123456:5@lid' },
  sendMessage: async (jid, content) => {
    const key = { remoteJid: jid, id: `BOT${++n}`, fromMe: true }
    sent.push({ jid, content, key })
    return { key }
  },
}
const created = []
_test.setCreateSticker(async (_s, m) => created.push(m.key.id))
const video = { videoMessage: { caption: '!som', mimetype: 'video/mp4' } }

// pedido de outra pessoa -> pede autorização, não cria
await _test.handleMessage(sock, { key: { remoteJid: '5511888887777@s.whatsapp.net', id: 'REQ1', fromMe: false }, pushName: 'Ana', message: video })
assert.equal(created.length, 0)
const ask = sent.find((s) => s.content.text?.includes('Pedido de figurinha'))
assert.ok(ask && ask.jid === '5537999043034@s.whatsapp.net', 'aviso vai para a conversa Você')
assert.ok(ask.content.text.includes('Ana') && ask.content.text.includes('5511888887777'))
assert.ok(sent.some((s) => s.content.react?.text === '🕓'))

// "sim" numa conversa qualquer sem responder ao aviso -> ignorado
await _test.handleMessage(sock, { key: { remoteJid: '5511000000000@s.whatsapp.net', id: 'X', fromMe: true }, message: { conversation: 'sim' } })
assert.equal(created.length, 0)

// dono responde o aviso com "Sim" -> cria
await _test.handleMessage(sock, { key: { remoteJid: '123456@lid', id: 'OK1', fromMe: true },
  message: { extendedTextMessage: { text: 'Sim', contextInfo: { stanzaId: ask.key.id } } } })
assert.deepEqual(created, ['REQ1'])
assert.equal(_test.pendingApprovals.size, 0)

// segundo pedido, "Não" direto na conversa Você (pedido único) -> recusa
await _test.handleMessage(sock, { key: { remoteJid: '5511777776666@s.whatsapp.net', id: 'REQ2', fromMe: false }, message: video })
await _test.handleMessage(sock, { key: { remoteJid: '5537999043034@s.whatsapp.net', id: 'NO1', fromMe: true }, message: { conversation: 'Não' } })
assert.deepEqual(created, ['REQ1'])
assert.equal(_test.pendingApprovals.size, 0)
assert.ok(sent.some((s) => s.content.react?.text === '🚫'))

// "Sim" sem pedido pendente na conversa Você -> não faz nada
await _test.handleMessage(sock, { key: { remoteJid: '5537999043034@s.whatsapp.net', id: 'S2', fromMe: true }, message: { conversation: 'sim' } })
assert.deepEqual(created, ['REQ1'])

// o próprio dono usando !som -> cria direto
await _test.handleMessage(sock, { key: { remoteJid: '5537999043034@s.whatsapp.net', id: 'MINE', fromMe: true }, message: video })
assert.deepEqual(created, ['REQ1', 'MINE'])

// terceiro manda !som sem vídeo -> bot não responde nada
const before = sent.length
await _test.handleMessage(sock, { key: { remoteJid: '5511555554444@s.whatsapp.net', id: 'T', fromMe: false }, message: { conversation: '!som' } })
assert.equal(sent.length, before)
console.log('ok autorização')
