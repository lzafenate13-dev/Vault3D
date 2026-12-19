# Backup de modelos - progresso

Este arquivo registra o andamento da implementação para retomada caso a sessão seja interrompida.

## Objetivo
- Permitir criar backup do arquivo do modelo (STL/3MF/SVG) no mesmo diretório.
- Guardar backup em pasta oculta de backups dentro do diretório do modelo.
- Ignorar essa pasta no scan/listagem da biblioteca.
- Mostrar no card/modal quando existe backup.
- Permitir restaurar backup (substituir arquivo atual pelo backup).
- Adicionar seção "Backups" na sidebar (Biblioteca) para listar modelos com backup.

## Status
- [x] Plano definido
- [x] main.js: helpers de backup (`.vault3d-backups`), ignorar pasta no scan, sync de backup ao renomear/mover, IPCs `get-model-backup-statuses/create-model-backup/restore-model-backup`
- [x] preload.js: exposição das APIs de backup
- [x] app.html: item de navegação "Backups" + botão de backup no modal + modal de ação de backup
- [x] app.js: estado/helpers de backup (status em lote, criar/restaurar, modal de ação, badge/botão no card, seção Backups/filtro/contador)
- [x] app.js: wiring final (handlers modal/card, refresh após add/scan/restore/move/rename, atualização do botão no modal)
- [x] styles.css: estilos de badge/botão/modal de backup
- [x] Validação: `bun build .\app.js --no-bundle --outfile=$env:TEMP\vault3d-app-check.js` (OK)
- [ ] Commit final

## Log
- 2026-12-18: Plano aprovado pelo usuário. Iniciando implementação.
- 2026-12-18: main.js/preload.js/app.html atualizados com base da feature de backup.
- 2026-12-18: app.js parcialmente atualizado (refs/nav + helpers de backup). Scripts automáticos de patch falharam por encoding/mojibake em alguns blocos; faltava aplicar wiring final com patches pontuais.
- 2026-12-18: styles.css recebeu estilos de backup (badge/card/modal/sidebar).
- 2026-12-18: Wiring final concluído em app.js (seção Backups no filtro/render/sidebar, botão/handlers de backup no modal e no card, refresh de status após scan/add/restore/move/rename). Build de verificação passou.
