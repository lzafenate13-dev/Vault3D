# 🧊 Vault3D - Gerenciador de arquivos 3D (STL e 3MF)

Aplicativo para Windows que organiza, inspeciona e visualiza arquivos de impressão 3D (**STL**, **3MF** e **SVG**) direto do computador, sem abrir o fatiador. Só existe na versão instalada.

---

## ✨ Principais funcionalidades

- **100% local**: os arquivos 3D nunca saem do computador. O app lê as pastas que o usuário conecta.
- **Banco SQLite local**: favoritos, links, pastas, token e histórico de importação ficam em `vault3d.db` na pasta de dados do app (com migração automática dos dados antigos). Em **Configurações → Banco local (SQLite)** você vê o status, o caminho e pode exportar uma cópia em JSON.
- **Importar por URL**: baixe modelos direto de links do **Printables** ou **MakerWorld** para uma pasta conectada, escolhendo os arquivos `.3mf`/`.stl` e a subpasta de destino.
- **Personalizar modelos paramétricos (.scad)**: ajuste parâmetros de modelos do *Parametric Model Maker* (ou de um `.scad` local) com prévia 3D usando o **OpenSCAD instalado no computador** e salve o `.3mf`/`.stl` direto na biblioteca.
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

`npm test` roda os testes automáticos com o Node (leitor de STL, favoritos, regras de arquivos do processo principal, download de `.scad` e changelog). Os dois testes que compilam com o OpenSCAD são pulados automaticamente quando o programa não está instalado.

### Bibliotecas (pasta `vendor/`)

Three.js, JSZip, o cliente do Supabase e as fontes (`vendor/fonts/`) ficam empacotados em `vendor/`, para o app abrir sem depender de CDN e funcionar sem internet (menos o login). Para atualizar uma versão: mude a versão em `devDependencies` no `package.json`, rode `npm install` e depois `npm run vendor`.

---

## 🔗 Importar modelos por URL (Printables / MakerWorld)

No topo da biblioteca, clique em **Importar URL** (ou em **Configurações → Importar modelo por URL**):

1. Cole a URL da página do modelo (`https://www.printables.com/model/...` ou `https://makerworld.com/pt/models/3554799-flexi-black-panther#profileId-4067386`; o `#profileId-N` seleciona um perfil de impressão específico).
2. Clique em **Buscar arquivos** e marque os arquivos que deseja baixar. **Esta etapa é pública e funciona sem token** tanto no Printables quanto no MakerWorld.
3. Escolha a **pasta de destino** (precisa estar conectada ao app; o nome exibido é o da pasta conectada, não "Caminho não encontrado") e, se quiser, uma **subpasta**.
4. Clique em **Importar selecionados**. A biblioteca é atualizada automaticamente ao terminar.

**Printables não exige token.** Para **baixar** arquivos do **MakerWorld**, a API da Bambu Lab exige o token da sua conta Bambu Cloud (`403 Please log in to download models` sem ele):

### Forma recomendada: entrar com a conta Bambu Lab dentro do Vault3D

Em **Configurações → Banco local (SQLite) e importação por URL → Entrar com conta Bambu Lab (recomendado)**:

1. Informe o **e-mail** da conta Bambu Lab e selecione a **região** (`bambulab.com` global ou `bambulab.cn` China).
2. Informe a **senha** e clique em **Enviar código / Entrar**. Se a conta usa login por Google/Apple ou você prefere não digitar a senha, deixe a senha vazia para receber só o código por e-mail.
3. A Bambu Lab envia um **código de 6 dígitos** para o seu e-mail. Digite-o no campo que aparece e clique em **Confirmar código**.
4. O Vault3D valida o token recebido contra a API e o salva no SQLite automaticamente. Volte ao modal **Importar URL**, busque os arquivos e clique em **Importar selecionados**.

> Se a sua conta usa **2FA por aplicativo (TOTP)**, o login por código não se aplica: use o método do navegador abaixo.

### Alternativa: copiar o token do navegador (sem botão "Gerar token")

O site do MakerWorld **não tem tela de "gerar chave de API"** — o token é o *access token* da sessão da conta Bambu Cloud:

1. Abra **https://makerworld.com** (ou **https://bambulab.com**) no Chrome/Edge e entre com a conta **Bambu Lab**.
2. Pressione **F12** → **Aplicativo** (*Application*) → **Cookies** → **https://makerworld.com**.
3. Copie o **Valor** da linha cujo **Nome é exatamente `token`** (não `__cf_bm`, `bbl_csrf_token`, `mall_token`, `TAconsentID`, `refreshToken` nem `expiresIn`).
   - **Alternativa mais confiável:** na aba **Rede** (*Network*), clique em **Baixar** em qualquer modelo e copie o texto após `Bearer ` no cabeçalho `Authorization` de uma requisição a `api.bambulab.com`.
   - Não confundir com o *código de acesso da impressora* (número de 8 dígitos na tela da impressora, usado só na rede local).
4. Cole em **Configurações → Banco local (SQLite) → Token MakerWorld / Bambu → Salvar token** (ou direto no modal **Importar URL**). O botão **Testar token** confirma na hora se a Bambu Lab aceitou o valor.

> **Segurança:** o token dá acesso à sua conta Bambu Cloud — trate como uma senha e **não o compartilhe** em chats, e-mails ou issues. Se você colou um token em outro lugar, renove-o entrando novamente. Ele fica salvo **apenas localmente** no SQLite (`vault3d.db`, na pasta de dados do Vault3D) e só é enviado a `api.bambulab.com` / `api.bambulab.cn` como `Authorization: Bearer <token>`; o Vault3D não o envia a nenhum outro servidor.

**Validade e solução de problemas:** o token da Bambu Lab dura cerca de **90 dias**. Se **Testar token** ou o download falhar com `HTTP 401`/`403`:
- a própria API Bambu Lab recusou o token (expirado ou cookie errado) — use o login embutido no app ou copie novamente o cookie `token` / `Bearer `;
- confira se não há espaços ou quebras de linha no início/fim do valor copiado;
- conta da região China (`bambulab.cn`) exige login/token dessa região (selecione **Região China** no login do app);
- se o login do app informar CAPTCHA da Bambu Lab, aguarde algumas horas e tente de novo ou entre no site em um navegador e copie o cookie `token`.

---

## 🛠️ Personalizar modelos (.scad) com OpenSCAD

No modal **Importar URL** há a área **Personalizar parâmetros (.scad) com OpenSCAD**:

1. **De um modelo MakerWorld:** cole a URL do modelo, clique em **Buscar arquivos** e, quando o modelo tiver um `.scad` (*Parametric Model Maker*), o botão **Personalizar (.scad)** aparece. Ele baixa o script com o token da conta Bambu Lab, lê os parâmetros do Customizer (abas `/* [Nome] */`, descrições, sliders `[min:passo:max]`, listas `[opção:Rótulo]`, cores, booleanos, textos e vetores) e monta os campos automaticamente.
2. **De um arquivo local:** clique em **Abrir arquivo .scad local** e selecione o `.scad` (arquivos auxiliares na mesma pasta, como `include <...>`, SVG, STL e fontes, são copiados junto para a renderização).
3. Ajuste os parâmetros: a **pré-visualização 3D** é gerada pelo OpenSCAD instalado (detecção automática no Windows/macOS/Linux; também aceita `OPENSCAD_PATH`), com órbita, zoom e dimensões da peça. Use **Restaurar padrões**, **Atualizar prévia** ou **Abrir .scad no OpenSCAD** para editar o código no editor do OpenSCAD.
4. Escolha **3MF** (recomendado) ou **STL**, a pasta conectada e a subpasta, e clique em **Salvar ... no Vault3D**. O arquivo é compilado com os parâmetros escolhidos, gravado no disco, registrado no SQLite e a URL de origem é salva como link personalizado.

Um `.scad` que já está em uma pasta conectada aparece na biblioteca como qualquer Modelo: no card dele, o botão **Personalizar** (no lugar de *Abrir no Fatiador*) abre esta mesma tela, com a pasta de destino já apontando para a pasta do modelo.

> **Arquivos `.scad` "protegidos":** o marcador *protegido* é o estado normal dos arquivos do *Parametric Model Maker* e não impede o download: com o login da conta Bambu Lab, o Vault3D baixa o `.scad` tanto no **Importar URL** (marque o arquivo) quanto no **Personalizar (.scad)**. Somente se o download falhar de fato, baixe o `.scad` na tela **Personalizar** do site do MakerWorld e use **Selecionar .scad baixado e vincular**. A compilação e o salvamento continuam 100% locais, feitos pelo seu OpenSCAD.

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
