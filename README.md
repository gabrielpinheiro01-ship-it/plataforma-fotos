<p align="center"><img src="docs/img/banner.png" alt="Plataforma de Fotos de eventos: da câmera Sony ao cliente, com o original intacto" width="100%"></p>

# Plataforma de Fotos de eventos

Plataforma para fotógrafos de eventos (corridas, casamentos, formaturas) que recebe as fotos **enquanto o evento acontece**, organiza, edita e entrega ao cliente numa galeria com link. Pensada para uma pessoa só montar e manter: uma aplicação Node com SQLite e uma pasta `data/`.

## Como funciona

```text
Câmera Sony  ──Wi-Fi──▶  iPhone (página do app da câmera)  ──internet──▶  Plataforma  ──link──▶  Cliente
```

1. **Na câmera** roda o app [ILCE Remote](https://github.com/gabrielpinheiro01-ship-it/sony-remote-reboot) (instalado por cima do sistema, sem mexer no firmware).
2. **No iPhone**, a página do app puxa cada foto nova da câmera e envia o JPEG original para a plataforma.
3. **Na plataforma** o fotógrafo seleciona, edita, aplica moldura e marca d'água e publica.
4. **O cliente** recebe um link da galeria, acha as próprias fotos (inclusive pelo número de peito) e baixa.

Sem a câmera Sony, as fotos também entram pelo painel (**Importar**, direto do cartão ou do celular), e qualquer câmera serve.

## O que ela faz

- **Original nunca alterado**: fica em `data/originais/<evento>/`, somente leitura. Cada edição, variação, recorte ou resultado de IA é uma **versão nova** gerada a partir dele. Dá para voltar ao original ou a qualquer versão anterior.
- **Qualidade**: as versões finais saem em JPEG 96 com croma 4:4:4 (`JPEG_QUALITY`). Uma foto entregue sem edição é uma cópia **sem perdas** do original com os dados do fotógrafo acrescentados (os pixels não são recomprimidos).
- **Edição**: predefinições, LUT `.cube`, importação de predefinições do Lightroom (`.xmp`), variações automáticas e recortes para redes.
- **Seleção**: favoritas, estrelas, rejeição, triagem por nitidez e tela ao vivo para um segundo monitor.
- **Entrega**: galeria do cliente com senha opcional, moldura e marca d'água só nas prévias, download em ZIP e busca por número de peito.
- **Provedores plugáveis**: IA, reconhecimento de rosto, OCR e pagamento entram por adaptador e têm modo `fake` para rodar sem chave.

## Câmeras

O envio automático depende do app da câmera, que roda em câmeras Sony com **PlayMemories Camera Apps** (o sistema de apps da Sony, baseado em Android). Em tese ele pode funcionar nestes modelos, entre outros: α5000, α5100, α6000, α6300, α6500, α7, α7R, α7S, α7 II, α7R II, α7S II, RX100 III/IV/V e RX10 II/III.

**Até agora, só a α7 II foi testada com esta plataforma.** Cada modelo pode se comportar diferente, então a tabela abaixo só marca "testado" quando alguém confirma na prática.

| Câmera | Firmware | Situação | Quem testou |
|---|---|---|---|
| Sony α7 II (ILCE-7M2) | 4.01 | ✅ testado: fotos chegam à plataforma | mantenedor |
| Sony α5000 (ILCE-5000) | 1.10 | testado só o app da câmera, pelo autor original; não com esta plataforma | [Oein](https://github.com/Oein/sony-remote-reboot) |
| Outros modelos com PlayMemories Camera Apps | — | não testado | — |

**Testou em outra câmera?** Abra uma issue com o modelo **"Teste de câmera"**: informe o modelo, o firmware, a versão do app e o que funcionou. Depois de conferido, o modelo entra na tabela como testado, com o seu nome.

## Rodar sem câmera e sem VPS

Você não precisa de câmera, iPhone, servidor nem chave de API para rodar e contribuir. O `.env.example` já vem com todos os provedores (IA, rostos, OCR e pagamento) em modo `fake`, e um script faz o papel da câmera.

### Com Docker (recomendado, igual à produção)
```bash
cp .env.example .env        # troque ADMIN_PASSWORD e SESSION_SECRET
docker compose up --build
```
Abra http://localhost:3000/painel. A imagem já traz FFmpeg, exiftool, tesseract, rclone e fontes. Testes dentro do contêiner:
```bash
docker compose run --rm app node --disable-warning=ExperimentalWarning --test --test-concurrency=1 "test/**/*.test.js"
```

### Sem Docker (Mac ou Linux)
Precisa de Node 22.13+ (testado no 24) e do `exiftool` (`brew install exiftool` ou `apt install libimage-exiftool-perl`). O FFmpeg vem do pacote `ffmpeg-static` se não houver um no sistema. No Windows, use o Docker ou o WSL: alguns testes de vídeo e de metadados dependem de caminhos e ferramentas de Linux.
```bash
npm install
cp .env.example .env
npm run seed     # evento de demonstração com 14 fotos sintéticas; imprime um token de aparelho
npm start        # http://localhost:3000
npm test         # testes automatizados
```

### Câmera simulada
Com a plataforma rodando, envie fotos sintéticas pela mesma API que o app da câmera usa:
```bash
npm run camera -- --token ilce_xxx --fotos 10 --intervalo 2
```
O token sai do `npm run seed` ou do painel (**Aparelhos**). Sem `--evento`, usa o primeiro evento ativo. Cada foto deve voltar `201 recebida`; repetir o envio devolve `200 duplicada` com o mesmo id.

## Usar

1. **Painel** em `/painel` (senha `ADMIN_PASSWORD`).
2. **Ajustes**: nome, e-mail, site, Instagram e direitos autorais do fotógrafo. Vão para o EXIF/IPTC/XMP de todas as versões.
3. **Aparelhos**: gere um token para o iPhone. No app da câmera, use o endereço da plataforma e esse token.
4. **Eventos → Novo evento**: nome, tipo (corrida, casamento, outro), data e local. O evento aparece em `GET /api/events` para a câmera.
5. **Galeria** do evento:
   - **Filtros**: destaques (C1), favoritas, sem avaliação, rejeitadas, amostras, editadas, horizontais, verticais, em espera e tiradas pelas regras.
   - **Marcar**: ★ favorita, ✕ rejeita, estrelas de 1 a 5.
   - **Visor**: toque numa foto para abrir. Mostra a nota de nitidez e, se a foto foi tirada por uma regra, o motivo. Atalhos: ← →, F, X, 0–5, S.
   - **Atalhos na grade**: setas movem, Enter abre, F (ou P) favorita, X rejeita, U tira a marcação, D destaque, S amostra, Espaço seleciona, ⌘A seleciona todas, Esc limpa. O botão ⌨ mostra a lista.
   - **Tela ao vivo**: abre uma página para um segundo monitor ou TV que mostra cada foto nova (prévia com moldura e marca) assim que fica pronta. Espaço liga/desliga o "ao vivo", ← → navegam, F tela cheia, L esconde as informações. Não mostra rejeitadas nem fotos em espera.
   - **Lote**: selecione várias fotos (círculo no canto, ou Shift+clique) para favoritar, rejeitar, marcar amostra, aplicar predefinição, gerar variações, recortes ou IA, ou baixar em ZIP.
6. **Edição**: ajuste ângulo, exposição, temperatura, contraste, saturação, realces, sombras, brancos, pretos, nitidez, vinheta, LUT `.cube` (com força) e recorte, com prévia ao vivo numa foto do evento.
   - Salve como predefinição e aplique em lote.
   - **Importar .xmp**: predefinições do Lightroom (uma ou várias). Exposição, contraste, realces, sombras, brancos, pretos, temperatura (JPEG), saturação + vibratilidade, nitidez, vinheta e ângulo são convertidos; o que não tem equivalente aqui (claridade, textura, HSL, curva por pontos…) aparece no aviso. A conversão é aproximada: compare numa foto e ajuste.
   - **Fluxo de chegada**:
     - *Manual*: as fotos chegam sem ajuste.
     - *Automático*: cada foto nova sai com os "ajustes do fluxo" (botão "Usar os ajustes ao lado").
     - *Aprovar o lote*: as fotos novas ficam **em espera** (o cliente não vê). A prévia mostra a primeira; ajuste e clique "Aprovar e liberar o lote": o ajuste vai para todas as fotos em espera e para as próximas. Depois de N minutos sem fotos (padrão 30; 0 = nunca) o lote trava de novo, para conferir a luz do próximo momento.
   - A mesma LUT composta serve para os vídeos, então foto e vídeo saem com a mesma cor.
7. **Variações automáticas** (aba Edição, ou o botão "Variações" na galeria): até 4 versões por foto. Também podem ser geradas sozinhas a cada foto recebida.
   - **Correção de cor e ângulo**: exposição pela luminância, balanço de branco, contraste e nitidez, mantendo o ângulo que você definiu.
   - **Enquadrada na pessoa**: mesmas correções, recorte mais fechado no assunto, na orientação da foto.
   - **P&B clássico**: contraste maior e vinheta.
   - **Vertical 9:16 para redes**: só quando a foto é horizontal.
   - Qualquer variação pode virar a edição atual (Visor → Versões).
7b. **Pessoas** (por enquanto agrupadas pelo **número de peito**; o reconhecimento facial entra quando houver um provedor real):
   - Um cartão por número, com a melhor foto de capa (destaque, favorita, mais nítida), quantas fotos tem e um nome opcional.
   - **Ver fotos** abre a Galeria filtrada no número (aparece o filtro "Peito 285 ✕"). Há também o filtro "Sem número" para marcar o que faltou.
   - **ZIP** baixa só as fotos daquele número; **Link** copia o link do cliente já filtrado (`/g/<link>?peito=285`); **WhatsApp** manda esse link.
   - **Juntar…**: quando a leitura errou (258 no lugar de 285), passa as fotos para o número certo.
   - **Não fotografar**: tira da galeria todas as fotos com aquele número (inclusive as que chegarem depois); **Liberar** devolve.
   - Os números vêm do OCR (`OCR_PROVIDER=tesseract`) ou do que você digita no visor (botão "Peito…").
8. **Triagem** (automática; nada é apagado, as fotos vão para Rejeitadas com o motivo e voltam se a regra mudar):
   - **Desfocadas**: cada foto ganha uma nota de nitidez de 0 a 100, medida nas partes mais nítidas (fundo desfocado não pesa). Abaixo da nota mínima, vai para Rejeitadas. Comece com 30–40.
   - **Olhos fechados**: rejeita quando o rosto principal piscou. Precisa de um provedor de rostos que informe isso (`FACE_PROVIDER=http` devolvendo `olhos_fechados` por rosto); o `fake` não detecta.
   - **Limite por pessoa**: agrupa as fotos por rosto e, em cada pessoa, fica com as N melhores (favoritas, destaques, mais nítidas). Foto com várias pessoas só sai se todas já passaram do limite.
   - **Quem não quer ser fotografado**: cadastre uma foto do rosto (neste evento ou em todos). Toda foto com essa pessoa sai da galeria; tirar da lista devolve as fotos.
   - Se você rejeitar ou aceitar uma foto à mão, as regras deixam essa foto em paz.
9. **Moldura e marca**:
   - **Orientação**: vem do sensor da câmera (EXIF Orientation) e, nos vídeos, da rotação gravada.
   - **Molduras**: uma horizontal e uma vertical por evento. Cada foto, recorte ou vídeo usa a da sua orientação.
   - **Modelos prontos**: "Gerar modelos" cria as duas molduras de uma vez (faixa, borda ou selo, com patrocinador e logo).
   - **Moldura própria**: baixe os guias 6000×3376 e 3376×6000, desenhe no Canva ou no Photoshop e envie o PNG.
   - **Marca d'água** (texto com `{evento}`, `{data}`, `{local}`, `{fotografo}`, `{instagram}`, `{site}`, mais logo, opacidade, posição e modo repetido): entra **só** nas prévias e nas amostras.
10. **Entrega**: link da galeria (copiar, abrir, WhatsApp), senha opcional, o que a galeria mostra, liberação do download em resolução total, tamanho das amostras, ZIPs, envio para Fotop/Drive/pasta e venda.
11. **Importar** (cartão inteiro pelo USB-C no iPhone 15): escolha as fotos no app Arquivos.
    - A fila envia 2 por vez e tenta de novo sozinha se a rede cair (até 6 vezes).
    - Pula o que já chegou. Dá para pausar e retomar.
    - A mesma foto que já veio pelo app da câmera não duplica, porque o conteúdo é comparado.
12. **Vídeos**: envie MP4 e gere versões com LUT/predefinição, marca d'água, moldura, corte (início e fim) e 9:16.

### Galeria do cliente (`/g/<link>`)
- **O que mostra**: prévias com marca d'água. As fotos marcadas como amostra podem ser baixadas.
- **Entrega completa**: com o download liberado (ex.: casamento já pago), baixa em resolução total, sem marca.
- **Compartilhar em lote** (WhatsApp etc.) usa `navigator.share` com arquivos, que só funciona em **HTTPS**. Sem HTTPS, cai para um link do WhatsApp com o endereço da galeria.
- **Busca por número de peito** (corrida) e **por selfie**.
- **Compra** (se o evento tiver preço): depois do pagamento, o cliente recebe um link com as fotos compradas em resolução total, sem marca.

## Contrato da API da câmera
Mantido exatamente como pedido:

| Chamada | O que faz |
|---|---|
| `GET /api/events` | `[{id, nome, tipo, data}]` dos eventos ativos |
| `POST /api/events/{id}/photos` | multipart `file`, `name`, `cameraFile`, `takenAt` (ms), `highlight` (`true`/`false`) |

**Resposta do envio**: `{id, status}`.
- `201` com `status: "recebida"` na primeira vez.
- `200` com `status: "duplicada"` e o **mesmo id** nas repetições.
- Idempotente por `(evento, name)` e também pelo conteúdo (sha256) dentro do evento.
- Reenviar com `highlight=true` marca a foto como destaque.

**Erros**:
- `400`: name inválido ou sem arquivo.
- `401`: token.
- `404`: evento.
- `413`: arquivo grande demais.
- `415`: não é um JPEG válido (o arquivo é aberto até o fim, não basta a extensão).

**Autenticação**: `Authorization: Bearer <token do aparelho>`.

**CORS**: aceita `Origin` `http://` de IP privado (192.168.x, 172.16–31.x, inclusive o Acesso Pessoal 172.20.10.x, 10.x, localhost). Responde ao preflight `OPTIONS` com 204 e expõe `Location, Retry-After, Content-Length`.

**Extras (opcionais, não mudam o contrato)**:
- `POST /api/events/{id}/photos/exists` `{names:[…]}` devolve `{existentes:[…]}`, para retomar uma fila.
- `POST /api/events/{id}/videos` recebe vídeo.
- `GET /api/ping` testa o token.
- A fila do navegador fica em `public/js/fila-envio.js` e pode ser reaproveitada.

## Fase 2 e o que depende de escolha sua
Cada provedor é um adaptador trocado no `.env`. Por padrão todos são `fake`: funcionam para testar o fluxo e não chamam nenhum serviço pago.

| Função | Estado | Configuração |
|---|---|---|
| Edição por IA | Orçamento antes (custo por foto × fotos), confirmação, resultado vira versão nova e base da edição | `AI_PROVIDER=http`, `AI_API_URL`, `AI_API_KEY`, `AI_COST_PER_PHOTO_CENTS` |
| Recorte 4:5, 9:16, 1:1 | Pronto (região de interesse do libvips) | — |
| Variações automáticas | Pronto | aba Edição |
| Nota de nitidez e aprovação do lote | Pronto (sem serviço externo) | abas Triagem e Edição |
| Olhos fechados | Regra pronta; depende do provedor de rostos informar | `FACE_PROVIDER=http` |
| Vídeo | Pronto (FFmpeg: LUT, marca, moldura, corte, 9:16) | — |
| Número de peito | Pronto com `tesseract` (na imagem Docker); também dá para digitar no visor | `OCR_PROVIDER=tesseract` |
| Busca por rosto, limite por pessoa e lista de bloqueio | Interface e comparação prontas; o `fake` só compara aparência geral, **não reconhece rosto** | `FACE_PROVIDER=http`, `FACE_API_URL` |
| Venda | Pedido, link de pagamento, webhook com HMAC, liberação do original sem marca | `PAYMENT_PROVIDER=http` + chaves; `fake` simula o pagamento |
| Fotop | Monta a pasta para o uploader deles (sem API pública conhecida) | — |
| Google Drive | Via `rclone` | `RCLONE_REMOTE=gdrive:Fotos` |

## Organização
```text
src/
  app.js, index.js, config.js, db.js, jobs.js (fila persistente), services.js (regras), video.js, auth.js
  imaging/  render.js (pipeline), lut.js (.cube + LUT composta), watermark.js, templates.js, metadata.js (exiftool),
            qualidade.js (nota de nitidez), xmp.js (predefinições do Lightroom)
  adapters/ ai.js, ocr.js, faces.js, payment.js, exporters.js
  routes/   api.js (câmera), admin.js (painel), public.js (galeria)
public/     painel/ (inclui ao-vivo.html), galeria/, js/fila-envio.js
test/       upload/CORS/idempotência, predefinição/LUT/moldura/marca, entrega e fase 2, variações/orientação, triagem/lote/.xmp, pessoas por número
```
O processamento pesado roda numa fila gravada no SQLite. Se o servidor reiniciar, o que estava rodando volta para a fila.

## Contribuir

Leia o [CONTRIBUTING.md](CONTRIBUTING.md): fork + pull request, `npm test` verde, original sempre em qualidade total, textos em português. Falhas de segurança: [SECURITY.md](SECURITY.md).

## Agradecimentos

Este projeto só existe porque outras pessoas abriram o caminho antes. Obrigado a:

- **[Oein](https://github.com/Oein)**, autor do [ILCE Remote (sony-remote-reboot)](https://github.com/Oein/sony-remote-reboot): o app que roda dentro da câmera, serve a página do celular e lê as fotos do cartão. O nosso app da câmera é um fork dele.
- **[ma1co](https://github.com/ma1co)**, pelo trabalho que tornou possível instalar apps nas câmeras Sony:
  - [Sony-PMCA-RE](https://github.com/ma1co/Sony-PMCA-RE) (MIT): engenharia reversa das câmeras e a ferramenta de instalação (`pmca-console`);
  - [OpenMemories-Framework](https://github.com/ma1co/OpenMemories-Framework) (MIT): os stubs e wrappers das APIs `com.sony.scalar.*` usados para compilar o app;
  - [PMCADemo](https://github.com/ma1co/PMCADemo) (MIT): o app de exemplo, inclusive o modo de ponto de acesso Wi-Fi da câmera (`WifiDirectActivity`).
- Às bibliotecas abertas em que a plataforma se apoia: [Express](https://expressjs.com/), [Multer](https://github.com/expressjs/multer), [sharp](https://sharp.pixelplumbing.com/) e libvips, [archiver](https://github.com/archiverjs/node-archiver), [exif-reader](https://github.com/devongovett/exif-reader), [FFmpeg](https://ffmpeg.org/), [ExifTool](https://exiftool.org/) (Phil Harvey) e [Tesseract](https://github.com/tesseract-ocr/tesseract).
- A toda a comunidade que mantém viva a modificação de câmeras Sony sem gravar firmware.

## Licença e créditos

Código desta plataforma: [MIT](LICENSE).

O app da câmera vive em outro repositório, o [fork do ILCE Remote](https://github.com/gabrielpinheiro01-ship-it/sony-remote-reboot), criado por [Oein](https://github.com/Oein/sony-remote-reboot) e baseado no [OpenMemories-Framework](https://github.com/ma1co/OpenMemories-Framework) (MIT). O repositório original ainda não declara licença; o pedido está em [Oein/sony-remote-reboot#1](https://github.com/Oein/sony-remote-reboot/issues/1). Até lá, o código do app segue as condições do autor original, e a licença MIT deste repositório não se estende a ele.

Dependências principais: Express, Multer, archiver e exif-reader (MIT), sharp (Apache-2.0). O `ffmpeg-static` (opcional) baixa um binário do FFmpeg sob GPL-3.0 na instalação; ele não faz parte deste repositório. A imagem Docker usa o FFmpeg, o ExifTool e o Tesseract dos pacotes do Debian, cada um com a sua licença.
