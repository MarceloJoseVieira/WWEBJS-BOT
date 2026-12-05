require('dotenv').config();

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const mqtt = require('mqtt');
const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');

const MQTT_URL = process.env.MQTT_URL || 'mqtt://localhost:1883';
const MQTT_USER = process.env.MQTT_USER;
const MQTT_PASSWORD = process.env.MQTT_PASSWORD;

const HA_URL = (process.env.HA_URL || '').replace(/\/+$/, '');
const HA_TOKEN = process.env.HA_TOKEN || '';

const TOPIC_INPUT = 'bot/entrada';
const TOPIC_OUTPUT = 'bot/saida';
const TOPIC_STATE_TV = 'bot/estado/tv';
const TOPIC_AGENT_STATUS = 'bot/agente/status';

const AGENT_STATUS_MAX_AGE_MS = Number(
    process.env.AGENT_STATUS_MAX_AGE_MS || 60_000
);

let lastAgentStatus = {
    status: 'unknown',
    timestamp: null
};

/**
 * Verifica se o agente está online.
 */
function isAgentOnline() {
    if (
        lastAgentStatus.status !== 'online' ||
        !lastAgentStatus.timestamp
    ) {
        return false;
    }

    const timestamp = Date.parse(lastAgentStatus.timestamp);

    if (!Number.isFinite(timestamp)) {
        return false;
    }

    const age = Date.now() - timestamp;

    return age >= 0 && age <= AGENT_STATUS_MAX_AGE_MS;
}

const FALLBACK_COMMANDS = new Map([
    [
        '/ligar tv',
        {
            script: 'script.ligar_tv_e_abrir_globoplay',
            response: 'Comando direto enviado: ligando a TV e abrindo o Globoplay.'
        }
    ],
    [
        '/desligar tv',
        {
            script: 'script.desligar_tv_da_sala',
            response: 'Comando direto enviado: desligando a TV da sala.'
        }
    ]
]);

/**
 * Executa um script autorizado por meio da API REST do Home Assistant.
 */
async function executeHomeAssistantScript(scriptEntityId) {
    if (!HA_URL || !HA_TOKEN) {
        throw new Error(
            'HA_URL ou HA_TOKEN não configurado no WWEBJS-BOT.'
        );
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => {
        controller.abort();
    }, 15_000);

    try {
        const response = await fetch(
            `${HA_URL}/api/services/script/turn_on`,
            {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${HA_TOKEN}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    entity_id: scriptEntityId
                }),
                signal: controller.signal
            }
        );

        if (!response.ok) {
            const details = await response.text();

            throw new Error(
                `Home Assistant HTTP ${response.status}: ${details}`
            );
        }
    } finally {
        clearTimeout(timeout);
    }
}

const WHATSAPP_NOTIFICATION_CHAT_ID = process.env.WHATSAPP_NOTIFICATION_CHAT_ID;

const AUDIO_DIR = path.join(__dirname, 'audio');
fs.mkdirSync(AUDIO_DIR, { recursive: true });

const TRANSCRIPTION_PYTHON =
    process.env.TRANSCRIPTION_PYTHON ||
    path.join(
        __dirname,
        '.venv-transcription',
        'bin',
        'python'
    );

const TRANSCRIPTION_SCRIPT =
    process.env.TRANSCRIPTION_SCRIPT ||
    path.join(__dirname, 'transcricao.py');

const allowedNumbers = new Set(
    (process.env.WHATSAPP_ALLOWED_NUMBERS || '')
        .split(',')
        .map(number => number.trim().replace(/\D/g, ''))
        .filter(Boolean)
);

const mqttOptions = {
    clientId: process.env.MQTT_CLIENT_ID || `wwebjs-bot-${Date.now()}`,
    username: MQTT_USER,
    password: MQTT_PASSWORD,
    clean: true,
    reconnectPeriod: 5000
};

const mqttClient = mqtt.connect(MQTT_URL, mqttOptions);

/**
 * Ao conectar, o bot assina todos os tópicos de entrada necessários.
 */
mqttClient.on('connect', () => {
    console.log('Conectado ao MQTT:', MQTT_URL);

    mqttClient.subscribe(TOPIC_OUTPUT, error => {
        if (error) {
            console.error('Erro ao assinar bot/saida:', error);
        } else {
            console.log('Assinado no tópico:', TOPIC_OUTPUT);
        }
    });

    mqttClient.subscribe(TOPIC_STATE_TV, error => {
        if (error) {
            console.error(
                'Erro ao assinar bot/estado/tv:',
                error
            );
        } else {
            console.log(
                'Assinado no tópico:',
                TOPIC_STATE_TV
            );
        }
    });

    mqttClient.subscribe(TOPIC_AGENT_STATUS, error => {
        if (error) {
            console.error(
                'Erro ao assinar o status do agente:',
                error
            );
        } else {
            console.log(
                'Assinado no tópico:',
                TOPIC_AGENT_STATUS
            );
        }
    });

});

/**
 * Informa tentativas de reconexão ao broker MQTT.
 */
mqttClient.on('reconnect', () => {
    console.log('Tentando reconectar ao MQTT...');
});

/**
 * Registra erros do cliente MQTT.
 */
mqttClient.on('error', error => {
    console.error('Erro MQTT:', error.message);
});

/**
 * Inicializa o cliente WhatsApp com autenticação local persistente.
 */
const WHATSAPP_AUTH_PATH =
    process.env.WHATSAPP_AUTH_PATH ||
    path.join(__dirname, '.wwebjs_auth');

const client = new Client({
    authStrategy: new LocalAuth({
        clientId: 'WABot',
        dataPath: WHATSAPP_AUTH_PATH
    }),

    puppeteer: {
        executablePath: '/usr/bin/microsoft-edge',
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox'
        ]
    }
});

/**
 * Indica que o WhatsApp terminou a inicialização e pode enviar mensagens.
 */
client.on('ready', () => {
    console.log('WhatsApp conectado!');
});

/**
 * Exibe o QR Code para autenticação inicial da sessão do WhatsApp.
 */
client.on('qr', qr => {
    qrcode.generate(qr, {small: true});
});

/**
 * Registra mensagens criadas pelo cliente para fins de acompanhamento local.
 */
client.on('message_create', message => {
    console.log(message.body);
});

/**
 * Recebe mensagens do agente/Home Assistant no tópico bot/saida
 * e envia para o WhatsApp.
 */
mqttClient.on('message', async (topic, payload) => {

    if (topic === TOPIC_AGENT_STATUS) {
        try {
            const status = JSON.parse(payload.toString());

            lastAgentStatus = {
                status: status.status,
                timestamp: status.timestamp || null
            };

            console.log(
                'Status do agente recebido:',
                lastAgentStatus
            );

            console.log(
                'Agente disponível:',
                isAgentOnline()
            );
        } catch (error) {
            console.error(
                'Status inválido recebido do agente:',
                error.message
            );
        }

        return;
    }

    if (topic !== TOPIC_OUTPUT && topic !== TOPIC_STATE_TV) {
        return;
    }

    try {
        const data = JSON.parse(payload.toString());

        console.log('Mensagem recebida no MQTT:', data);

        if (topic === TOPIC_STATE_TV) {
            if (!WHATSAPP_NOTIFICATION_CHAT_ID) {
                console.error('WHATSAPP_NOTIFICATION_CHAT_ID não foi configurado.');
                return;
            }

            if (data.entity_id !== 'media_player.sala_de_estar_32_semp_roku_tv') {
                console.error('Entidade não autorizada para notificação:', data.entity_id);
                return;
            }

            const state = data.new_state || 'desconhecido';

            const source = data.source ? ` Fonte: ${data.source}.` : '';

            const notification = `A TV da sala está agora em "${state}".` + source;

            const chatId = normalizeChatId(WHATSAPP_NOTIFICATION_CHAT_ID);

            await client.sendMessage(chatId, notification);

            console.log('Notificação de estado da TV enviada para:', chatId);

            return;
        }

        if (!data.to || !data.text) {
            console.error('Payload inválido. Esperado: { to, text }');
            return;
        }

        const chatId = normalizeChatId(data.to);

        await client.sendMessage(chatId, data.text);

        console.log('Mensagem enviada para o WhatsApp:', chatId);
    } catch (error) {
        console.error('Erro ao processar mensagem MQTT:', error);
    }
});

/**
 * Executa o transcritor Python para converter áudio em texto.
 */
async function transcribeAudio(filePath) {
    const { stdout } = await execFileAsync(
        TRANSCRIPTION_PYTHON,
        [
            TRANSCRIPTION_SCRIPT,
            filePath
        ],
        {
            cwd: __dirname,
            timeout: 120_000,
            maxBuffer: 1024 * 1024
        }
    );

    const text = stdout.trim();

    if (!text) {
        throw new Error(
            'O transcritor não retornou texto.'
        );
    }

    return text;
}

/**
 * Recebe mensagens dos usuários no WhatsApp
 * e publica no tópico bot/entrada para o agente LLM.
 */
client.on('message', async message => {
    const contact = await message.getContact();

    const sender = String(contact.number || '')
        .replace(/\D/g, '');

    // Pegar LID do numero
    //console.log('sender:', JSON.stringify(sender));

    if (!sender) {
        console.log(
            'Não foi possível identificar o número. ' +
            'Mensagem ignorada.'
        );

        return;
    }

    if (
        allowedNumbers.size > 0 &&
        !allowedNumbers.has(sender)
    ) {
        console.log(
            'Número não autorizado. Mensagem ignorada.'
        );

        return;
    }

    /**
     * Mensagem de áudio:
     * baixa, transcreve localmente e publica o texto no MQTT.
     */
    if (message.hasMedia) {
        try {
            const audio = await downloadAudioMessage(message);

            if (audio) {
                console.log('Áudio recebido e salvo:', {
                    path: audio.filePath,
                    mimetype: audio.mimetype,
                    sizeBytes: audio.sizeBytes,
                    messageId: message.id.id
                });

                const transcription =
                    await transcribeAudio(audio.filePath);

                const inputPayload = {
                    from: sender,
                    chatId: message.from,
                    text: transcription,
                    messageType: 'audio',
                    messageId: message.id.id,
                    timestamp: new Date().toISOString()
                };

                mqttClient.publish(
                    TOPIC_INPUT,
                    JSON.stringify(inputPayload),
                    { qos: 1 },
                    error => {
                        if (error) {
                            console.error(
                                'Erro ao publicar transcrição ' +
                                'em bot/entrada:',
                                error
                            );

                            return;
                        }

                        console.log(
                            'Transcrição publicada em:',
                            TOPIC_INPUT
                        );

                        fs.promises.unlink(audio.filePath)
                            .then(() => {
                                console.log(
                                    'Arquivo de áudio removido:',
                                    audio.filePath
                                );
                            })
                            .catch(unlinkError => {
                                console.error(
                                    'Erro ao remover o áudio:',
                                    unlinkError.message
                                );
                            });
                    }
                );

                return;
            }
        } catch (error) {
            console.error(
                'Erro ao processar áudio:',
                error.message
            );

            return;
        }
    }

    /**
     * Mensagem de texto
     */
    const text = String(message.body || '').trim();

    if (!text) {
        console.log(
            'Mensagem sem texto ou áudio reconhecido. Ignorada.'
        );

        return;
    }

    const normalizedCommand = text.toLowerCase();

    if (normalizedCommand === 'ping') {
        client.sendMessage(message.from, 'pong');
        return;
    }

    const fallbackCommand =
        FALLBACK_COMMANDS.get(normalizedCommand);

    if (fallbackCommand && !isAgentOnline()) {
        try {
            await executeHomeAssistantScript(
                fallbackCommand.script
            );

            await client.sendMessage(
                message.from,
                fallbackCommand.response
            );

            console.log(
                'Comando de fallback executado:',
                normalizedCommand
            );
        } catch (error) {
            console.error(
                'Erro ao executar fallback:',
                error.message
            );

            await client.sendMessage(
                message.from,
                'Não foi possível executar o comando diretamente no Home Assistant.'
            );
        }

        return;
    }

    const inputPayload = {
        from: sender,
        chatId: message.from,
        text,
        messageType: 'text',
        messageId: message.id.id,
        timestamp: new Date().toISOString()
    };

    mqttClient.publish(
        TOPIC_INPUT,
        JSON.stringify(inputPayload),
        { qos: 1 },
        error => {
            if (error) {
                console.error(
                    'Erro ao publicar em bot/entrada:',
                    error
                );
            } else {
                console.log(
                    'Mensagem publicada em:',
                    TOPIC_INPUT
                );
            }
        }
    );
});

/**
 * Converte MIME de áudio em uma extensão segura para o arquivo temporário.
 */
function extensionFromMimeType(mimetype) {
    const baseMimeType = String(mimetype)
        .toLowerCase()
        .split(';', 1)[0]
        .trim();

    const mimeExtensions = {
        'audio/ogg': 'ogg',
        'audio/opus': 'opus',
        'audio/mpeg': 'mp3',
        'audio/mp3': 'mp3',
        'audio/wav': 'wav',
        'audio/x-wav': 'wav',
        'audio/mp4': 'm4a',
        'audio/aac': 'aac',
        'audio/webm': 'webm'
    };

    return mimeExtensions[baseMimeType] || 'bin';
}

/**
 * Baixa e salva uma mídia de áudio recebida pelo WhatsApp.
 */
async function downloadAudioMessage(message) {
    if (!message.hasMedia) {
        return null;
    }

    const media = await message.downloadMedia();

    if (!media) {
        throw new Error('Não foi possível baixar a mídia do WhatsApp.');
    }

    if (!media.mimetype || !media.mimetype.startsWith('audio/')) {
        return null;
    }

    const messageId = String(message.id.id).replace(
        /[^a-zA-Z0-9_-]/g,
        ''
    );

    const extension = extensionFromMimeType(media.mimetype);
    const filename = `${Date.now()}-${messageId}.${extension}`;
    const filePath = path.join(AUDIO_DIR, filename);

    await fs.promises.writeFile(
        filePath,
        Buffer.from(media.data, 'base64')
    );

    return {
        filePath,
        mimetype: media.mimetype,
        sizeBytes: Buffer.byteLength(media.data, 'base64')
    };
}

function normalizeChatId(number) {
    if (number.includes('@')) {
        return number;
    }

    return `${number}@c.us`;
}

client.initialize();
