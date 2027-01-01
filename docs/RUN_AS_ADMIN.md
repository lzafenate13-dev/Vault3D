# Vault3D — Handoff para nova instância (executar como Administrador)

## Contexto
- **Repo:** `E:\Projetos GIT\Vault3D` (git, branch `main`)
- **Data:** 2026-12-18
- **Motivo do admin:** o build `dist:win` (electron-builder) falhou ao extrair o cache `winCodeSign` (7zip) por falta de privilégio para criar symlinks no Windows (`ERROR: Cannot create symbolic link : O cliente não tem o privilégio necessário` em `...\electron-builder\Cache\winCodeSign\...\darwin\...\libcrypto.dylib/libssl.dylib`). Rodar o terminal como **Administrador** (ou habilitar *Developer Mode* do Windows) resolve.

## Estado atual (commits já feitos)
- `0ad2f80` — `fix: fechar detalhe antes de abrir edição do modelo`
  - `app.js`: no clique `#btnModalEdit` (modal de detalhe), fecha `closeViewerModal()` antes de `openEditCardModal(target)` para a edição não abrir por trás do detalhe.
- `c0c76ce` — `ui: mover ações do card para o topo junto ao favorito`
  - `app.js`/`styles.css`: botões **Editar nome/capa** e **Mover para a Lixeira** movidos para o topo do card, à direita do **Favoritar** (ordem: Favoritar → Editar → Lixeira), mesma sequência do detalhe. Cliques/duplo-clique no nome preservados.

## Artefatos gerados
- **Exe (unpacked, funcional):** `E:\Projetos GIT\Vault3D\dist\win-unpacked\Vault3D.exe` (validado pelo usuário).
- **Instalador NSIS:** não finalizado por causa do erro de symlink do `winCodeSign` (o empacotamento completou; a etapa de assinatura/extração do toolchain falhou).

## Como gerar o instalador (como Administrador)
1. Abrir **PowerShell** ou **Windows Terminal** como **Administrador**.
2. Ir ao projeto:
   ```powershell
   cd "E:\Projetos GIT\Vault3D"
   ```
3. (Opcional) limpar cache corrompido do winCodeSign:
   ```powershell
   Remove-Item "$env:LOCALAPPDATA\electron-builder\Cache\winCodeSign" -Recurse -Force -ErrorAction SilentlyContinue
   ```
4. Gerar o build Windows:
   ```powershell
   bun run dist:win
   # ou: npm run dist:win
   ```
5. Saída esperada: instalador em `dist\` e/ou app em `dist\win-unpacked\`.

## Alternativa (sem admin permanente)
- Habilitar **Configurações > Privacidade e segurança > Para desenvolvedores > Modo de Desenvolvedor** (permite symlinks sem admin) e então rodar o build normalmente.

## Rodar sem compilar (dev/preview no navegador)
- Servidor estático (já usado):
  ```powershell
  bunx --bun serve . -l tcp://0.0.0.0:3002
  ```
- Abrir a UI do app: **http://localhost:3002/app.html**
  - **Não** usar `/` ou `/index.html` (landing de download) nem `/app` (pode resolver para landing dependendo do server).
- Limitação: no navegador puro, APIs do Electron (`window.electronAPI`) não existem; algumas ações (pastas locais, abrir no fatiador, integrações desktop) podem não funcionar. Para comportamento completo, usar o `.exe`.

## Comandos úteis
- Verificar sintaxe/bundle (sem emitir bundle final útil, só transpile check):
  ```powershell
  bun build .\app.js --no-bundle --outfile="$env:TEMP\vault3d-app-check.js"
  ```
- Status git:
  ```powershell
  git -C "E:\Projetos GIT\Vault3D" status --short
  ```

## Ambiente
- Windows (win32), repo em `E:\Projetos GIT\Vault3D`.
- Bun: `C:\Users\phili\.bun\bin\bun.exe` (funciona). `node`/`npx` podem não estar no PATH; usar `bun`/`bunx` quando possível.
- Sem Playwright instalado/global no PATH para smoke visual automatizado.

## Observações
- Não alterar código desnecessariamente; seguir `AGENTS.md` (autonomia, commits descritivos, vanilla JS/Three.js/CSS, suporte STL/3MF).
- `dist/` e `node_modules/` existem localmente (ver `.gitignore` para o que é versionado). `bun.lock` foi removido por não ser parte da mudança.
