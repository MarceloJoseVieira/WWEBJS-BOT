require('dotenv').config();

const mqtt = require('mqtt');
const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');

const MQTT_URL = process.env.MQTT_URL || 'mqtt://localhost:1883';
const MQTT_USER = process.env.MQTT_USER;
const MQTT_PASSWORD = process.env.MQTT_PASSWORD;

const TOPIC_INPUT = 'bot/entrada';
const TOPIC_OUTPUT = 'bot/saida';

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

mqttClient.on('connect', () => {
    console.log('Conectado ao MQTT:', MQTT_URL);

    mqttClient.subscribe(TOPIC_OUTPUT, error => {
        if (error) {
            console.error('Erro ao assinar bot/saida:', error);
        } else {
            console.log('Assinado no tópico:', TOPIC_OUTPUT);
        }
    });
});

mqttClient.on('reconnect', () => {
    console.log('Tentando reconectar ao MQTT...');
});

mqttClient.on('error', error => {
    console.error('Erro MQTT:', error.message);
});

const client = new Client({
    authStrategy: new LocalAuth({
        clientId: 'WABot',
        dataPath: '/home/marcelo/Documents/BTI/2026.2/TCIOT/.wwebjs_auth'
    }),

    puppeteer: {
        executablePath: '/usr/bin/microsoft-edge',
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox'
        ]
    }
});

client.on('ready', () => {
    console.log('WhatsApp conectado!');
});

client.on('qr', qr => {
    qrcode.generate(qr, {small: true});
});

client.on('message_create', message => {
    console.log(message.body);
});

/*
 * Recebe mensagens do agente/Home Assistant no tópico bot/saida
 * e envia para o WhatsApp.
 */
mqttClient.on('message', async (topic, payload) => {
    if (topic !== TOPIC_OUTPUT) {
        return;
    }

    try {
        const data = JSON.parse(payload.toString());

        console.log('Mensagem recebida no MQTT:', data);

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

/*
 * Recebe mensagens dos usuários no WhatsApp
 * e publica no tópico bot/entrada para o agente LLM.
 */
client.on('message', async message=> {
    const contact = await message.getContact();

    const sender = String(contact.number || '')
        .replace(/\D/g, '');

    //Pegar LID do numero
    console.log('sender:', JSON.stringify(sender));

    if (!sender) {
        console.log('Não foi possível identificar o número. Mensagem ignorada.');
        return;
    }

    if (
        allowedNumbers.size > 0 &&
        !allowedNumbers.has(sender)
    ) {
        console.log('Número não autorizado. Mensagem ignorada.');
        return;
    }

    if (message.body.trim().toLowerCase() === 'ping') {
        client.sendMessage(message.from, 'pong');
    }

    const inputPayload = {
        from: sender,
        chatId: message.from,
        text: message.body,
        messageId: message.id.id,
        timestamp: new Date().toISOString()
    };

    mqttClient.publish(
        TOPIC_INPUT,
        JSON.stringify(inputPayload),
        { qos: 1 },
        error => {
            if (error) {
                console.error('Erro ao publicar em bot/entrada:', error);
            } else {
                console.log('Mensagem publicada em:', TOPIC_INPUT);
            }
        }
    );
});

function normalizeChatId(number) {
    if (number.includes('@')) {
        return number;
    }

    return `${number}@c.us`;
}

client.initialize();
