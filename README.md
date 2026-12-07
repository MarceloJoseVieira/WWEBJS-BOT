# WWEBJS-BOT — Gateway WhatsApp, Áudio e MQTT

Projeto da Unidade III da disciplina **IMD0907 – Tecnologias de Comunicação para Internet das Coisas (T01)**  
Universidade Federal do Rio Grande do Norte (UFRN) · Instituto Metrópole Digital · Bacharelado em Tecnologia da Informação

**Autores:** Marcelo José Vieira da Silva · Matheus Rodrigues do Rego  
**Natal, 2026**

> Este repositório contém exclusivamente o bot de integração com o WhatsApp (**WWEBJS-BOT**).  
> O núcleo de interpretação em linguagem natural e integração com o LLM encontra-se no repositório [**AGENTE**](https://github.com/MarceloJoseVieira/AGENTE).

---

## Sumário

- [Visão geral](#visão-geral)
- [Arquitetura](#arquitetura)
- [Fluxo de funcionamento](#fluxo-de-funcionamento)
- [Tópicos MQTT e comandos diretos](#tópicos-mqtt-e-comandos-diretos)
- [Estrutura do projeto](#estrutura-do-projeto)
- [Configuração e execução](#configuração-e-execução)
- [Segurança](#segurança)
- [Uso de IA no desenvolvimento](#uso-de-ia-no-desenvolvimento)
- [Tecnologias](#tecnologias)

---

## Visão geral

O **WWEBJS-BOT** atua como a camada de comunicação com o usuário via **WhatsApp**, utilizando a biblioteca `whatsapp-web.js`. Ele é responsável por autenticar a sessão, validar remetentes autorizados, transcrever mensagens de áudio localmente, trocar mensagens com o [**AGENTE**](https://github.com/MarceloJoseVieira/AGENTE) por meio de um broker **MQTT (Mosquitto)** e entregar respostas e notificações de volta ao usuário.

Além do fluxo principal mediado pelo agente LLM, o bot monitora a disponibilidade do [**AGENTE**](https://github.com/MarceloJoseVieira/AGENTE) e disponibiliza um **mecanismo de fallback direto** com o **Home Assistant** para comandos essenciais de controle da TV caso o agente esteja offline.

---

## Arquitetura

O sistema completo é dividido em dois repositórios principais:

| Repositório | Responsabilidade |
|---|---|
| **WWEBJS-BOT** *(este repositório)* | WhatsApp (`whatsapp-web.js`), transcrição local de áudio, comunicação MQTT e fallback direto |
| [**AGENTE**](https://github.com/MarceloJoseVieira/AGENTE) | Interpretação com LLM, execução de ferramentas e integração principal com o Home Assistant |

```mermaid
flowchart LR
    U[Usuário WhatsApp] <--> W["WWEBJS-BOT<br/>whatsapp-web.js"]
    W <--> T["Transcrição Local<br/>faster-whisper"]
    W <--> M["Broker MQTT<br/>Mosquitto"]
    M <--> A["AGENTE LLM<br/>(repositório AGENTE)"]
    W -.->|fallback direto| H[Home Assistant]
```

### Papel do WWEBJS-BOT na arquitetura

- **Camada WhatsApp (`whatsapp-web.js`)** — gerencia a conexão com o WhatsApp Web usando `LocalAuth` para persistência da sessão e exibe o QR Code no terminal na primeira autenticação.
- **Transcrição local (`transcricao.py`)** — converte áudios recebidos em texto português localmente utilizando `faster-whisper`, evitando o envio de arquivos de áudio para serviços externos.
- **Cliente MQTT (`mqtt`)** — publica mensagens recebidas no tópico de entrada do [**AGENTE**](https://github.com/MarceloJoseVieira/AGENTE) e consome respostas, status de disponibilidade do agente e notificações de estado da TV.
- **Fallback direto (Home Assistant REST API)** — aciona scripts pré-definidos no Home Assistant quando o [**AGENTE**](https://github.com/MarceloJoseVieira/AGENTE) não está online.

---

## Fluxo de funcionamento

1. O usuário envia uma mensagem pelo WhatsApp (texto ou áudio).
2. O **WWEBJS-BOT** verifica se o número do remetente está autorizado na lista `WHATSAPP_ALLOWED_NUMBERS`.
3. Caso a mensagem seja um **áudio**:
   - O bot baixa a mídia temporariamente para a pasta `audio/`;
   - Executa o script `transcricao.py` via ambiente virtual Python com `faster-whisper` (modelo `small`, idioma `pt`, execução em CPU `int8`);
   - Publica o texto transcrito no tópico MQTT `bot/entrada` com `messageType: "audio"` e remove o arquivo de áudio temporário após o envio.
4. Caso a mensagem seja um **texto**:
   - Se for `ping`, responde imediatamente com `pong`;
   - Se for `/ligar tv` ou `/desligar tv` e o [**AGENTE**](https://github.com/MarceloJoseVieira/AGENTE) estiver offline (de acordo com o último heartbeat em `bot/agente/status`), o bot aciona o script correspondente diretamente na API REST do Home Assistant;
   - Nos demais casos, publica o conteúdo no tópico `bot/entrada` com `messageType: "text"`.
5. O [**AGENTE**](https://github.com/MarceloJoseVieira/AGENTE) processa a solicitação recebida via MQTT e publica a resposta no tópico `bot/saida`.
6. O **WWEBJS-BOT** consome `bot/saida` (e também alertas em `bot/estado/tv`) e envia a mensagem formatada ao chat correspondente no WhatsApp.

> O usuário interage exclusivamente pelo WhatsApp com o **WWEBJS-BOT**, sem comunicação direta com o [**AGENTE**](https://github.com/MarceloJoseVieira/AGENTE) ou com o Home Assistant.

---

## Tópicos MQTT e comandos diretos

### Tópicos MQTT utilizados

| Tópico | Direção | Descrição |
|---|---|---|
| `bot/entrada` | Publicação (`QoS 1`) | Envia mensagens de texto e áudios transcritos (`{ from, chatId, text, messageType, messageId, timestamp }`) para o [**AGENTE**](https://github.com/MarceloJoseVieira/AGENTE) |
| `bot/saida` | Assinatura | Recebe respostas geradas pelo agente (`{ to, text }`) para envio no WhatsApp |
| `bot/estado/tv` | Assinatura | Recebe atualizações da entidade `media_player.sala_de_estar_32_semp_roku_tv` e envia notificação para `WHATSAPP_NOTIFICATION_CHAT_ID` |
| `bot/agente/status` | Assinatura | Monitora `{ status, timestamp }` para saber se o [**AGENTE**](https://github.com/MarceloJoseVieira/AGENTE) está online dentro da janela `AGENT_STATUS_MAX_AGE_MS` |

### Comandos locais e de fallback

| Comando | Condição | Ação |
|---|---|---|
| `ping` | Sempre ativo | Responde `pong` diretamente no WhatsApp (verificação rápida de conectividade) |
| `/ligar tv` | [**AGENTE**](https://github.com/MarceloJoseVieira/AGENTE) offline | Chama `POST /api/services/script/turn_on` no Home Assistant para `script.ligar_tv_e_abrir_globoplay` |
| `/desligar tv` | [**AGENTE**](https://github.com/MarceloJoseVieira/AGENTE) offline | Chama `POST /api/services/script/turn_on` no Home Assistant para `script.desligar_tv_da_sala` |

---

## Estrutura do projeto

```text
WWEBJS-BOT/
├── main.js            # Cliente WhatsApp, integração MQTT, fluxo de áudio e fallback Home Assistant
├── transcricao.py     # Script Python para transcrição local de áudio com faster-whisper
├── package.json       # Dependências Node.js do bot
├── .env.example       # Modelo de variáveis de ambiente
└── .gitignore         # Ignora segredos (.env), node_modules, sessão .wwebjs_auth e áudios temporários
```

---

## Configuração e execução

### Pré-requisitos

- **Node.js** (compatível com `whatsapp-web.js` e `fetch` nativo)
- **Python 3** com ambiente virtual contendo `faster-whisper`
- **Broker MQTT (Mosquitto)** em execução e acessível pelo bot
- **Microsoft Edge** instalado em `/usr/bin/microsoft-edge` (caminho configurado no Puppeteer em `main.js`)
- Instância do [**AGENTE**](https://github.com/MarceloJoseVieira/AGENTE) conectada ao mesmo broker MQTT (e Home Assistant acessível caso utilize o fallback)

### 1. Instalar dependências Node.js

```bash
npm install
```

### 2. Configurar ambiente Python para transcrição de áudio

```bash
python3 -m venv .venv-transcription
source .venv-transcription/bin/activate
pip install faster-whisper
```

### 3. Configurar variáveis de ambiente

Copie `.env.example` para `.env` na raiz do projeto e preencha os valores:

```bash
cp .env.example .env
```

| Variável | Descrição | Padrão no código |
|---|---|---|
| `MQTT_URL` | URL de conexão do broker Mosquitto | `mqtt://localhost:1883` |
| `MQTT_USER` | Usuário para autenticação no broker MQTT | — |
| `MQTT_PASSWORD` | Senha para autenticação no broker MQTT | — |
| `MQTT_CLIENT_ID` | Identificador do cliente MQTT | `wwebjs-bot-<timestamp>` |
| `HA_URL` | URL base do Home Assistant para o fallback direto | `""` |
| `HA_TOKEN` | Token de longa duração (Bearer) do Home Assistant | `""` |
| `WHATSAPP_ALLOWED_NUMBERS` | Números autorizados separados por vírgula | Todos (se vazio) |
| `WHATSAPP_NOTIFICATION_CHAT_ID` | Chat de destino para notificações de `bot/estado/tv` | — |
| `WHATSAPP_AUTH_PATH` | Diretório da sessão persistente do WhatsApp | `./.wwebjs_auth` |
| `TRANSCRIPTION_PYTHON` | Caminho do interpretador Python com `faster-whisper` | `./.venv-transcription/bin/python` |
| `TRANSCRIPTION_SCRIPT` | Caminho do script de transcrição | `./transcricao.py` |
| `AGENT_STATUS_MAX_AGE_MS` | Tempo máximo (ms) para considerar o agente online *(opcional)* | `60000` |

### 4. Executar o bot

```bash
node main.js
```

Na primeira execução, um **QR Code** será exibido no terminal para pareamento da conta do WhatsApp. Após a leitura, a sessão fica salva no diretório definido em `WHATSAPP_AUTH_PATH`.

---

## Segurança

- **Controle de remetentes:** apenas números listados em `WHATSAPP_ALLOWED_NUMBERS` têm suas mensagens processadas (mensagens sem número identificável ou de números não listados são ignoradas).
- **Scripts de fallback fixos no código:** o fallback direto executa exclusivamente `script.ligar_tv_e_abrir_globoplay` e `script.desligar_tv_da_sala`, sem aceitar nomes de entidades ou serviços arbitrários enviados pelo usuário.
- **Entidade restrita para notificações:** o tópico `bot/estado/tv` aceita apenas notificações referentes à entidade `media_player.sala_de_estar_32_semp_roku_tv`.
- **Privacidade e limpeza de áudios:** os áudios são transcritos localmente com `faster-whisper` e os arquivos temporários salvos em `audio/` são removidos após a publicação no MQTT.
- **Proteção de credenciais e sessão:** tokens, senhas e arquivos de sessão (`.env`, `.wwebjs_auth/`) não devem ser versionados e estão protegidos pelo `.gitignore`.

---

## Uso de IA no desenvolvimento

O projeto contou com ferramentas de inteligência artificial como apoio técnico no planejamento, desenvolvimento e documentação do **WWEBJS-BOT**, auxiliando principalmente em:

- Integração com o WhatsApp via **`whatsapp-web.js`**;
- Implementação da comunicação assíncrona via **MQTT**;
- Transcrição local de mensagens de áudio com **`faster-whisper`**;
- Chamadas de fallback à **API REST** do Home Assistant.

---

## Tecnologias

`Node.js` · `whatsapp-web.js` · `MQTT / Mosquitto` · `Python` · `faster-whisper` · `Home Assistant REST API`
