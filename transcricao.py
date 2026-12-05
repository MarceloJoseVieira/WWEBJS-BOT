"""
Transcrição local de mensagens de áudio recebidas pelo WWEBJS-BOT.

O script recebe o caminho de um arquivo de áudio como argumento,
transcreve o conteúdo em português usando faster-whisper e imprime
somente o texto transcrito no stdout.
"""

import sys
from pathlib import Path

from faster_whisper import WhisperModel


MODEL_SIZE = "small"
LANGUAGE = "pt"


def transcribe(audio_path: str) -> str:
    path = Path(audio_path)

    if not path.exists():
        raise FileNotFoundError(
            f"Arquivo de áudio não encontrado: {path}"
        )

    model = WhisperModel(
        MODEL_SIZE,
        device="cpu",
        compute_type="int8"
    )

    segments, info = model.transcribe(
        str(path),
        language=LANGUAGE,
        beam_size=5,
        vad_filter=True,
        condition_on_previous_text=False
    )

    text = " ".join(
        segment.text.strip()
        for segment in segments
        if segment.text.strip()
    )

    return text.strip()


def main():
    if len(sys.argv) != 2:
        print(
            "Uso: python transcribe_local.py caminho/do/audio.ogg",
            file=sys.stderr
        )
        sys.exit(2)

    audio_path = sys.argv[1]

    try:
        text = transcribe(audio_path)
    except Exception as error:
        print(
            f"Erro na transcrição: {error}",
            file=sys.stderr
        )
        sys.exit(1)

    if not text:
        print(
            "A transcrição retornou vazia.",
            file=sys.stderr
        )
        sys.exit(1)

    print(text)


if __name__ == "__main__":
    main()