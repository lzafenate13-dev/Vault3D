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

1. Cole a URL da página do modelo (`https://www.printables.com/model/...` ou `https://makerworld.com/pt/models/3554799-flexi-black-panther#profileId-4067386`; o `#profileId-N` seleciona um perfil de impressão específico).
2. Clique em **Buscar arquivos** e marque os arquivos que deseja baixar. **Esta etapa é pública e funciona sem token** tanto no Printables quanto no MakerWorld.
3. Escolha a **pasta de destino** (precisa estar conectada ao app; o nome exibido é o da pasta conectada, não "Caminho não encontrado") e, se quiser, uma **subpasta**.
4. Clique em **Importar selecionados**. A biblioteca é atualizada automaticamente ao terminar.

**Printables não exige token.** Para **baixar** arquivos do **MakerWorld**, a API da Bambu Lab exige o token da sua conta Bambu Cloud (`403 Please log in to download models` sem ele):

### Como conseguir o token no MakerWorld (sem botão "Gerar token")

Atualmente o site do MakerWorld **não tem mais uma tela para "gerar uma chave de API"** — o token é o *access token* da sessão logada da sua conta Bambu Cloud, criado quando você entra no site. Para copiá-lo:

1. Abra **https://makerworld.com** no **Chrome ou Edge** e **faça login** com a sua conta **Bambu Lab** (a mesma do Bambu Studio / impressora).
2. Pressione **F12** para abrir as Ferramentas do Desenvolvedor.
3. Vá em **Aplicativo** (*Application*) → **Armazenamento** → **Cookies** → **https://makerworld.com**.
4. Encontre a linha cujo **Nome é `token`** e copie todo o **Valor** (*Cookie Value*). É uma string longa (geralmente começa com `eyJ` ou `AAB_`).
   - **Alternativa:** na aba **Rede** (*Network*), clique em **Baixar** em qualquer modelo do MakerWorld e copie o texto depois de `Bearer ` no cabeçalho `Authorization` da requisição feita a `api.bambulab.com`.
   - Não confundir com o *código de acesso da impressora* (número de 8 dígitos mostrado na tela da impressora para a rede local): esse não serve para a API.
5. No **Vault3D**, cole o token em um destes dois lugares:
   - **Configurações → Banco local (SQLite) e importação por URL → Token MakerWorld / Bambu** → **Salvar token**; ou
   - direto no modal **Importar URL → Token MakerWorld/Bambu** (é salvo no SQLite antes de buscar).
6. Volte ao modal **Importar URL**, busque os arquivos e clique em **Importar selecionados**.

> **Segurança:** o token dá acesso à sua conta Bambu Cloud — trate como uma senha e não o compartilhe. Ele fica salvo **apenas localmente** no SQLite (`vault3d.db`, na pasta de dados do Vault3D) e só é enviado ao `api.bambulab.com` como `Authorization: Bearer <token>` para obter o link de download do `.3mf`; o Vault3D não envia o token a nenhum outro servidor. No modal e em Configurações, deixar o campo vazio mantém o token já salvo.

**Como confirmar se o token é válido:** em **Configurações → Banco local (SQLite)**, clique em **Testar token** (ou salve um novo token — o teste roda automaticamente). O app consulta `/v1/design-user-service/my/preference` na API Bambu Lab e informa *Token válido na conta Bambu Lab* ou *Token recusado (HTTP 401/403)* antes de você tentar baixar.

**Validade e solução de problemas:** o token da Bambu Lab dura cerca de **90 dias** (veja o cookie `expiresIn`). Se o download falhar com `HTTP 401`/`403`, "Token inválido ou expirado" ou "não retornou URL de download":
- o token foi recusado pela própria API Bambu Lab — ele expirou ou você copiou o cookie errado;
- confira na aba **Aplicativo → Cookies** se copiou o **Valor** do cookie `token` (não `refreshToken`, não `expiresIn`);
- garanta que a cópia não tenha espaços ou quebras de linha no início/fim;
- se ainda falhar, na aba **Rede** do F12 clique em **Baixar** em qualquer modelo e copie exatamente o texto após `Bearer ` no cabeçalho `Authorization` de uma requisição a `api.bambulab.com`;
- conta da região China (`bambulab.cn`) exige token obtido com login nessa região;
- repita o login no site e salve o novo token no Vault3D.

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
