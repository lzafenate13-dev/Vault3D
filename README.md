# 🧊 Vault3D - Gerenciador de arquivos 3D (STL e 3MF)

Aplicativo para Windows que organiza, inspeciona e visualiza arquivos de impressão 3D (**STL**, **3MF** e **SVG**) direto do computador, sem abrir o fatiador. Só existe na versão instalada.

---

## ✨ Principais funcionalidades

- **100% local**: os arquivos 3D nunca saem do computador. O app lê as pastas que o usuário conecta.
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

O script atualiza `package.json`, `index.html` e `changelog.js`, roda `npm test`, cria o commit e a tag `vX.Y.Z` e envia para `origin` (`lzafenate13-dev/Vault3D`). A tag dispara o workflow **Build & Release Desktop App**, que compila o instalador e publica a release. Use `--dry-run` para simular, `--no-push` para gerar só localmente ou `--publish-local` (com `GH_TOKEN`) para compilar e publicar direto da sua máquina.

---

## 🛠️ Tecnologias

- **Electron** (app Desktop para Windows)
- **Three.js** (renderização 3D)
- **JSZip** (leitura dos pacotes 3MF)
- **Supabase** (login por e-mail)
- **HTML, CSS e JavaScript puro** (sem framework)
