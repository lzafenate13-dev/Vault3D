# 🧊 Vault3D - Gerenciador de arquivos 3D (STL e 3MF)

Aplicativo para Windows que organiza, inspeciona e visualiza arquivos de impressão 3D (**STL**, **3MF** e **SVG**) direto do computador, sem abrir o fatiador. Só existe na versão instalada.

---

## ✨ Principais funcionalidades

- **100% local**: os arquivos 3D nunca saem do computador. O app lê as pastas que o usuário conecta.
- **Banco SQLite local**: favoritos, links, pastas, token e histórico de importação ficam em `vault3d.db` na pasta de dados do app (com migração automática dos dados antigos). Em **Configurações → Banco local (SQLite)** você vê o status, o caminho e pode exportar uma cópia em JSON.
- **Importar por URL**: baixe modelos direto de links do **Printables** ou **MakerWorld** para uma pasta conectada, escolhendo os arquivos `.3mf`/`.stl` e a subpasta de destino.
- **3MF com várias mesas**: miniatura de cada mesa, tempo e gramas de filamento, cores, autor, licença e origem (MakerWorld e MakerOnline).
- **Visualizador 3D** (Three.js) com órbita, zoom e várias peças ao mesmo tempo.
- **Abrir no fatiador**: detecta os fatiadores instalados, lembra o último usado em cada arquivo.
- **Organização**: favoritos, renomear, mover entre pastas, duplicados e Lixeira do Windows.
- **Filamentos**: cadastro dos carretéis (marca, material, cor e quanto resta) e aviso no 3MF se você tem o material e a cor.
- **Calculadora**: formulário que soma filamentos, energia, desgaste e falhas e devolve o custo da peça e o preço de venda.
- **Novidades**: janela com o que mudou em cada versão (textos em `changelog.js`).
- **Em Alta**: modelos mais baixados do MakerWorld e do MakerOnline.
- **Atualização automática** pelo GitHub Releases.

---

## 🚀 Como executar em desenvolvimento

1. `npm install`
2. `npm start` (ou dê um duplo clique em **iniciar-desktop.bat**)

Mudanças em `main.js` ou `preload.js` pedem fechar e abrir o app de novo. Mudanças só na tela atualizam com `Ctrl+R`.

### Testes

`npm test` roda os testes automáticos (leitor de STL, favoritos e regras de arquivos do processo principal).

### Bibliotecas (pasta `vendor/`)

Three.js, JSZip e o cliente do Supabase ficam empacotados em `vendor/`, para o app abrir sem depender de CDN e funcionar sem internet (menos o login). Para atualizar uma versão: mude a versão em `devDependencies` no `package.json`, rode `npm install` e depois `npm run vendor`.

---

## 🔗 Importar modelos por URL (Printables / MakerWorld)

No topo da biblioteca, clique em **Importar URL** (ou em **Configurações → Importar modelo por URL**):

1. Cole a URL da página do modelo (`https://www.printables.com/model/...` ou `https://makerworld.com/models/...`; no MakerWorld também aceita `?profileId=...` para escolher um perfil de impressão específico).
2. Clique em **Buscar arquivos** e marque os arquivos que deseja baixar.
3. Escolha a **pasta de destino** (precisa estar conectada ao app) e, se quiser, uma **subpasta**.
4. Clique em **Importar selecionados**. A biblioteca é atualizada automaticamente ao terminar.

**Printables não exige token.** Para baixar arquivos do **MakerWorld**, é preciso um token de acesso da conta Bambu Lab / MakerWorld:

### Como gerar o token no MakerWorld

1. Acesse **https://makerworld.com** e faça login com a sua conta **Bambu Lab** (a mesma conta usada no Bambu Studio / impressora).
2. Abra o **Perfil / Minha conta** (menu do usuário no canto superior direito) e entre em **Configurações da conta** (*Account Settings*).
3. Procure a seção **Token de acesso / Access Token** (também chamada de *Security → Access Token* ou *Developer / API Token*; em algumas versões o token é gerado no app **Bambu Handy** → *Perfil* → *Access Token*).
4. Clique em **Gerar token** (*Generate Access Token*), conclua a verificação de segurança (senha, código de e-mail ou 2FA, se pedido) e **copie o token** exibido.
   - Se já existir um token ativo, você pode copiá-lo; gerar um novo **invalida o anterior**.
   - O token começa com `...` e é usado pelo Vault3D como `Authorization: Bearer <token>` na API `api.bambulab.com` para obter o link de download do `.3mf`.
5. No **Vault3D**, cole o token em um destes dois lugares:
   - **Configurações → Banco local (SQLite) e importação por URL → Token MakerWorld / Bambu** → **Salvar token**; ou
   - direto no modal **Importar URL → Token MakerWorld/Bambu**, antes de clicar em **Buscar arquivos**.
6. Pronto: volte ao modal **Importar URL**, busque os arquivos de um modelo MakerWorld e clique em **Importar selecionados**.

> **Segurança:** o token dá acesso à sua conta Bambu Cloud — trate como uma senha e não o compartilhe. Ele fica salvo **apenas localmente** no SQLite (`vault3d.db`, na pasta de dados do Vault3D) e só é enviado ao `api.bambulab.com` para buscar o link de download; o Vault3D não envia o token a nenhum outro servidor. No modal e em Configurações, deixar o campo vazio mantém o token já salvo.

**Se o download falhar** com erro `HTTP 401`/`403` ou "não retornou URL de download": o token expirou ou foi revogado. Gere um novo no MakerWorld e salve novamente no Vault3D.

---

## 🌐 Site

O mesmo repositório publica na Vercel a parte web, que não é o app:

- `index.html`: página de download
- `indicacoes.html`: produtos indicados, abertos a partir do app
- `dash/`: painel de administração (uso do app)
- `auth/callback/`: recebe o link de login do e-mail e abre o app instalado

O `.vercelignore` deixa os arquivos do app fora do site. Um arquivo novo do app na raiz precisa entrar nele.

---

## 📦 Versões

As atualizações automáticas buscam as releases de **https://github.com/lzafenate13-dev/Vault3D/releases** (`latest.yml` + `Vault3D-Setup-X.Y.Z.exe`).

Para gerar e publicar uma versão no seu repositório:

```bash
npm run release                # 1.7.4 -> 1.7.5 (patch)
npm run release:minor          # 1.7.4 -> 1.8.0
npm run release:major          # 1.7.4 -> 2.0.0
node scripts/release.mjs 1.8.0 --title "Novo recurso" --notes "O que mudou"
```

O script atualiza `package.json`, `index.html` e `changelog.js`, roda `npm run db:init` (gera/atualiza o template do schema SQLite em `build/vault3d.template.db`), roda `npm test`, cria o commit e a tag `vX.Y.Z` e envia para `origin` (`lzafenate13-dev/Vault3D`). A tag dispara o workflow **Build & Release Desktop App**, que também executa `npm run db:init`, compila o instalador e publica a release. Use `--dry-run` para simular, `--no-push` para gerar só localmente ou `--publish-local` (com `GH_TOKEN`) para compilar e publicar direto da sua máquina.

Para gerar só o banco template sem publicar: `npm run db:init` (ou `bun run db:init:bun`). Em execução, o banco fica em `vault3d.db` dentro da pasta de dados do usuário (`app.getPath('userData')`).

---

## 🛠️ Tecnologias

- **Electron** (app Desktop para Windows)
- **Three.js** (renderização 3D)
- **JSZip** (leitura dos pacotes 3MF)
- **Supabase** (login por e-mail)
- **sql.js / SQLite** (metadados locais da biblioteca)
- **HTML, CSS e JavaScript puro** (sem framework)
