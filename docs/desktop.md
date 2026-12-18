# App para Windows (YT Guitar Tabs)

Um único `YTGuitarTabs.exe` que roda o player e o **Estúdio** no seu navegador, sem instalar Node, npm ou Python.

## Instalar

1. Baixe o `YTGuitarTabs.exe` na release **app** do GitHub (gerada automaticamente a cada mudança no `main`).
2. Abra o arquivo. Uma janela de console fica aberta enquanto o app roda e o navegador abre em `http://localhost:4188`.
   Feche a janela para encerrar.
3. Na primeira vez que você baixar um vídeo, o app baixa o yt-dlp, o FFmpeg e o Deno para
   `%LOCALAPPDATA%\YTGuitarTabs\bin`. Vídeos e tabs ficam em `%LOCALAPPDATA%\YTGuitarTabs`.

O Windows SmartScreen pode avisar que o app não é reconhecido, porque o .exe não é assinado. Clique em
**Mais informações → Executar assim mesmo**.

## Estúdio

Abra pelo link **Estúdio** no player ou em `http://localhost:4188/estudio/`.

1. Cole o link do YouTube e clique em **Baixar vídeo**.
2. Escolha uma das opções:
   - **Tenho o arquivo Guitar Pro** (`.gp3`, `.gp4`, `.gp5`): escolha a faixa e clique em **Sincronizar com o vídeo e salvar**.
     O app une repetições como o Guitar Pro toca, alinha a partitura ao áudio (cromagrama + DTW) e encaixa cada ataque
     no início real da nota. Se o vídeo tem banda completa, marque a opção para usar todas as faixas na sincronização.
   - **Transcrever automaticamente**: o GAPS (modelo de transcrição treinado com guitarra, licença MIT) detecta as
     notas no seu computador e o mapeador de braço escolhe corda e traste. O modelo é convertido para ONNX pelo
     workflow **Modelos** e baixado da release `modelos` na primeira vez; sem ele, o app usa o Basic Pitch. Com **Separar as guitarras** marcado (padrão):
     1. O Demucs 6s (Meta, via onnxruntime-web com WebGPU, ou WebAssembly sem GPU) isola as guitarras de voz,
        baixo, bateria e teclado. O modelo (285 MB) é baixado do Hugging Face na primeira vez para
        `%LOCALAPPDATA%\YTGuitarTabs\models`; se o download falhar, dá para escolher o arquivo manualmente.
     2. Se as guitarras estão em lados opostos do estéreo, cada lado vira uma faixa. Se não, as notas são divididas
        por registro: base (riffs e acordes graves) e solo (melodias agudas).
     3. Cada parte é transcrita pelo GAPS, e o player ganha um seletor de faixa, com uma faixa extra "Todas as guitarras".
3. Na **Biblioteca**:
   - **Ajustar sincronia** move a tab inteira em ±20 ou ±100 ms.
   - **Revisar com IA** (só transcrições) manda cada trecho de 15 s, com áudio e imagens do vídeo, para o GPT-6.3 Astra via
     OpenRouter. O custo sai dos seus créditos e a estimativa aparece antes de confirmar. Salve a chave em **Configurações**.

## Desenvolvimento

```sh
npm ci
npm run desktop        # gera o Estúdio e abre o servidor local a partir do código
npm run test:estudio   # testes do import GP, sincronia, exportações e revisão
npm run build:exe      # dist/YTGuitarTabs.exe (precisa do Bun)
```

- `estudio/lib/gp.js`: leitura de Guitar Pro com o alphaTab, repetições desenroladas.
- `estudio/lib/sync.js`: alinhamento automático (DTW multiescala + ajuste por onsets).
- `estudio/lib/transcribe.js` e `fretboard.js`: Basic Pitch e o mapeador de cordas (port do `runner/engine/fingerings.py`).
- `estudio/lib/gaps.js`: GAPS em ONNX e o decodificador de ataques (port do piano_transcription_inference).
- `scripts/export-gaps-onnx.py`: conversão do checkpoint GAPS para ONNX, com checagem contra o PyTorch.
- `estudio/lib/demucs.js`, `split.js` e `roles.js`: separação do stem de guitarra, divisão por estéreo e por registro.
- `estudio/lib/score.js`: `score.json` do player, ASCII, MIDI e Guitar Pro (`.gp`).
- `desktop/`: servidor local, download com yt-dlp, revisão via OpenRouter.
