# Publicar num servidor próprio (VPS)

Guia genérico para quem quiser hospedar a sua própria instância. Troque IP, domínio e caminhos pelos seus.

## 1. Escolher
- **VPS**: Ubuntu 24.04, 2 vCPU, 4 GB de RAM.
  - O disco é o que mais pesa: cerca de 3,5 GB de originais por evento de 500 fotos, mais as versões. Comece com 80–160 GB, ou monte um volume extra em `./data`.
  - Exemplos: Hetzner, Contabo, Hostinger VPS, Magalu Cloud, Oracle.
- **Domínio**: por exemplo `seunome.com.br` no Registro.br. Use um subdomínio como `fotos.seunome.com.br`.
- **HTTPS**: é grátis com Let's Encrypt, e o Caddy configura e renova sozinho.

## 2. DNS
No painel do domínio, crie um registro **A** `fotos` → IP da VPS (e AAAA, se tiver IPv6). Espere propagar (`ping fotos.seunome.com.br`).

## 3. Preparar a VPS
```bash
ssh root@IP_DA_VPS
apt update && apt upgrade -y
curl -fsSL https://get.docker.com | sh
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable
```

## 4. Copiar o projeto
Do seu Mac, de dentro da pasta `plataforma`:
```bash
rsync -av --exclude node_modules --exclude data ./ root@IP_DA_VPS:/opt/plataforma/
```

## 5. Configurar
```bash
cd /opt/plataforma
cp .env.example .env
nano .env
```
Preencha pelo menos:
```
BASE_URL=https://fotos.seunome.com.br
ADMIN_PASSWORD=<senha forte>
SESSION_SECRET=<rode: openssl rand -base64 32>
COOKIE_SECURE=true
TRUST_PROXY=true
DOMINIO=fotos.seunome.com.br
EMAIL_LETSENCRYPT=seu@email.com
```

## 6. Subir com HTTPS
```bash
docker compose --profile producao up -d --build
docker compose logs -f caddy     # espere "certificate obtained successfully"
```
Abra `https://fotos.seunome.com.br/painel`. Depois disso, feche a porta 3000 para fora: tire o mapeamento `ports` do serviço `app` no `docker-compose.yml` e rode `up -d` de novo. O Caddy fala com o app pela rede interna.

## 7. Ligar o app da câmera
No painel, gere um token em **Aparelhos**. No ILCE Remote, configure o endereço `https://fotos.seunome.com.br` e o token. A página da câmera (HTTP local) pode enviar para a plataforma (HTTPS), e o CORS já aceita as origens locais.

## 8. Backup
Tudo está em `/opt/plataforma/data`: o banco `plataforma.db`, os originais e as versões. Os originais são o que importa; as versões podem ser refeitas. Exemplo diário com rclone para o Drive:
```bash
apt install -y rclone && rclone config        # crie o remoto "gdrive"
crontab -e
# 0 4 * * * sqlite3 /opt/plataforma/data/plataforma.db ".backup /opt/plataforma/data/backup.db" && rclone sync /opt/plataforma/data gdrive:backup-plataforma --exclude "versoes/**"
```
(Para o `sqlite3`: `apt install -y sqlite3`.)

## 9. Atualizar
```bash
rsync -av --exclude node_modules --exclude data ./ root@IP_DA_VPS:/opt/plataforma/
ssh root@IP_DA_VPS "cd /opt/plataforma && docker compose --profile producao build && docker compose stop app && docker compose --profile producao up -d"
```
O app roda sem root, como usuário 1000. O serviço `permissoes` passa a pasta `data` para esse usuário antes de o app subir; por isso o app para antes da troca.

O banco ganha as colunas novas sozinho, sem perder dados.

## 10. Provedores da fase 2 (quando escolher)
Edite o `.env` e reinicie (`docker compose --profile producao up -d`).

**IA**: `AI_PROVIDER=http`, `AI_API_URL`, `AI_API_KEY` e `AI_COST_PER_PHOTO_CENTS` (o custo mostrado antes de confirmar).
- O adaptador `http` envia `image` + `instrucao` (multipart) e espera a imagem editada de volta.
- Para um provedor com outro formato, crie um arquivo em `src/adapters/` com `quote()` e `edit()` e escolha-o em `createAiProvider`.

**Pagamento**: `PAYMENT_PROVIDER=http` com `PAYMENT_API_URL`, `PAYMENT_API_KEY` e `PAYMENT_WEBHOOK_SECRET`.
- Cadastre o webhook `https://fotos.seunome.com.br/webhooks/pagamento`.
- Para Mercado Pago, Stripe ou Pagar.me, escreva o adaptador em `src/adapters/payment.js` (`createCheckout` e `parseWebhook`).
- As chaves são digitadas por você no `.env` da VPS.
- Se a venda ficar com a Fotop, deixe o preço vazio nos eventos e use "Enviar para fora → Fotop".

**Número de peito**: `OCR_PROVIDER=tesseract` (já instalado na imagem).

**Rostos**: `FACE_PROVIDER=http` + `FACE_API_URL` (um serviço que devolva `{faces:[{embedding:[…]}]}`).

**Drive**: rode `docker compose exec app rclone config` e depois defina `RCLONE_REMOTE=gdrive:Fotos`.
