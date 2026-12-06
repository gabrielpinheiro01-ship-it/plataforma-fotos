# Como contribuir

A Plataforma de Fotos é um projeto aberto, mantido por uma pessoa só. Qualquer um pode sugerir. Uma pessoa confere a evidência antes de mudar qualquer coisa.

## Como sugerir

- **Problema ou melhoria:** abra uma issue com o modelo "Relatar um problema ou sugerir melhoria".
- **Testou numa câmera:** abra uma issue com o modelo "Teste de câmera". É assim que um modelo novo entra na tabela de câmeras testadas.
- **Código:** faça um fork, trabalhe num branch do seu fork e abra um pull request contra o `main`.

## Mudança só entra com evidência

Evidência pode ser:

- um teste automatizado novo ou alterado, passando no `npm test`;
- um passo a passo que reproduz o problema, de preferência com a câmera simulada (`npm run camera`);
- um print, vídeo curto ou log de um teste real numa câmera;
- a documentação de uma biblioteca ou API usada.

Sem evidência, a sugestão não vira mudança. Isso vale para qualquer pessoa, inclusive quem mantém o projeto.

## Usou IA para escrever?

Tudo bem. Mas IA costuma inventar opções da câmera, endpoints e parâmetros que não existem. Confira antes de mandar e diga no PR ou na issue que usou.

Quem mantém o projeto também usa IA para ajudar a revisar. Mesmo assim, a decisão final é de uma pessoa olhando a evidência.

## Regras do projeto

- **O original é sagrado.** A plataforma recebe e guarda o JPEG original em qualidade total, sem recomprimir. Toda edição vira uma versão nova. Não entra mudança que reduza a qualidade, redimensione ou reescreva o original.
- **Câmera: nunca gravar firmware.** Contribuições ligadas à câmera só podem instalar apps por cima do sistema dela (PlayMemories Camera Apps). Nada que regrave, modifique ou "atualize" o firmware.
- **Textos em português.** Interface, mensagens de erro, comentários e documentação ficam em português do Brasil.
- **Sem segredos no código.** Chaves, senhas e tokens vão no `.env`, que não entra no git. Configuração nova vira uma variável no `.env.example` com valor vazio ou de exemplo.
- **Provedores externos atrás de adaptador.** IA, rostos, OCR e pagamento ficam em `src/adapters/`, cada um com modo `fake`. Um provedor novo entra como adaptador, e o modo `fake` continua funcionando para quem não tem chave.
- **Sem dados reais.** Use fotos sintéticas (veja `scripts/seed.js`) e nomes fictícios. Nunca suba fotos de eventos, rostos ou dados de clientes, nem em issue.

## Quem decide

- Todo pull request passa pela revisão do dono do repositório antes do merge. Ninguém mais tem acesso direto ao `main`.
- Ninguém recebe acesso a servidores de produção. O deploy é feito manualmente pelo dono.

## Checklist do pull request

- [ ] `npm test` passou (no Windows, rode pelo Docker; veja o README).
- [ ] A evidência está descrita no PR.
- [ ] Informei se usei IA.
- [ ] O original continua intacto.
- [ ] Nenhum segredo, token, foto real ou dado de cliente no diff.
- [ ] Textos em português.

## Rodando localmente

Veja a seção "Rodar sem câmera e sem VPS" do [README](README.md).

## Segurança

Achou uma falha de segurança? Não abra issue pública: veja [SECURITY.md](SECURITY.md).
