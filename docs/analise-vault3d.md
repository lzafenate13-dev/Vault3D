# Análise do projeto Vault3D

Snapshot analisado: `Vault3D.zip` (versão 1.7.17, arquivos de 31/12/2026). Análise estática: nada foi executado, instalado nem modificado. As referências são `arquivo:linha` nesse snapshot.

---

## 1. Resumo

O Vault3D é um app Electron em JavaScript puro, bem resolvido na base de segurança do Electron e com regras de domínio puras e testadas. Os problemas maiores não estão na arquitetura: são regressões recentes, um ponto de injeção de HTML e o vazamento de tokens por caminhos secundários.

**Corrigir antes do próximo release**

1. Um arquivo 3MF montado para isso executa script dentro do app, e esse script pode fazer o app abrir qualquer programa (item 1).
2. Importar por URL de `.3mf`/`.stl` não grava o arquivo: todo import termina em erro (item 2).
3. O token da Bambu Lab sai em texto puro pelo "Exportar cópia do banco", e o token de sessão do Supabase é impresso no log (item 3).

**Números do projeto**

| Área | Linhas |
|---|---|
| JavaScript do app (sem testes, sem `vendor/`) | 19.022 |
| CSS | 6.942 |
| Testes | 2.754 (19 unitários, 14 de fumaça) |
| HTML | 2.042 |
| Total próprio | cerca de 31,7 mil |

`app.js` tem 8.214 linhas e `main.js` 2.029. Todos os arquivos JS passam na checagem de sintaxe (`node --check`, só leitura).

---

## 2. Pontos fortes

- **Base do Electron correta**: `contextIsolation`, `sandbox`, `nodeIntegration: false`, `webSecurity`, lista de permissões restrita, bloqueio de navegação e de novas janelas, e links externos só abrem com `http(s)` (`main.js:81-97`, `141-163`).
- **SQL sempre parametrizado** e gravação atômica do banco (arquivo temporário e renomeação) (`db.js:95-106`).
- **Backend Supabase enxuto e bem travado**: RLS ligado sem políticas, tabela fechada para anônimo e usuário comum, funções com `search_path` fixo e checagem de administrador no servidor (`supabase/migrations/20261015_app_sessions.sql`).
- **Senha da Bambu Lab** vai direto para a API da Bambu por HTTPS, sem intermediários, e não é guardada (`main.js:613-624`, `655`).
- **Telemetria mínima**: só abertura, fechamento e versão do app; sem caminhos ou nomes de arquivo (`usage-tracker.js:60-67`).
- **OpenSCAD sem shell**: argumentos em array, valores serializados como literais, pasta temporária limpa e tempo limite (`openscad-runner.js:151-216`).
- **SVG tratado como imagem**, nunca inserido no DOM, então não executa script (`thumbnail-generator.js:120-128`).
- **Regras de domínio puras e testadas**: STL, SVG, pintura do 3MF, filamentos, custo, favoritos, links, validações de caminho e parser de `.scad`.
- **Operações destrutivas bem protegidas**: confirmação nominal, hash completo antes de apagar cópias, mover sem sobrescrever com desfazer, backup e restauração.
- **Documentação de produto**: README detalhado, vocabulário em `CONTEXT.md`, decisões em `docs/adr/`, changelog por versão.

---

## 3. Problemas críticos

### 1. Injeção de HTML a partir de um 3MF, com caminho até executar programas

- O tipo de filamento lido do `slice_info.config` entra em `innerHTML` sem escape em `app.js:5512` e `app.js:6254`. A leitura aceita qualquer caractere menos aspas (`thumbnail-generator.js:759-763`), então um valor como `<img src=x onerror=...>` passa inteiro.
- Outros pontos montam `src` com dados do 3MF sem escape: `app.js:2857`, `5494`, `6674`, `6823`, `6825`.
- Não há Content-Security-Policy em nenhuma página (`app.html`, `main.js`).
- O canal `openscad-render` aceita `exePath` enviado pela tela (`main.js:964`), e o localizador aceita qualquer arquivo existente (`openscad-runner.js:15-17`). Os canais de arquivo aceitam qualquer caminho absoluto, sem exigir pasta conectada (item 4).

Juntos, os três fatos formam uma cadeia: abrir um 3MF de origem duvidosa pode executar script, e esse script usa a ponte IPC para abrir qualquer programa. Em separado, cada um já vale correção.

O que fazer:
1. Escapar todos os valores montados em HTML e atributos (`escapeHtml` em `app.js:7420`, que hoje também não cobre apóstrofo).
2. Adicionar CSP ao `app.html`. Para isso, embutir as fontes localmente em vez de carregar do Google (`app.html:7-9`), o que também torna verdadeira a promessa de funcionar sem internet.
3. No processo principal, ignorar `exePath` vindo da renderer: usar só o OpenSCAD detectado ou o que o usuário escolher em um diálogo.

### 2. Importar por URL de `.3mf`/`.stl` não grava o arquivo

- Em `main.js:543-549`, o ramo que não é `.scad` só obtém o endereço assinado e nunca chama o download. A função `downloadToFile` (`main.js:227`) não tem nenhuma chamada no arquivo.
- Em seguida, `main.js:548` usa `result`, variável que só existe dentro do bloco do `.scad`. Isso lança erro para todo arquivo.
- Para `.scad`, o arquivo já foi gravado quando o erro acontece, então fica no disco sem registro.

O teste de fumaça `update-and-url-link.smoke.mjs` cobre esse caminho e deveria detectar o problema (ver item 7). O que fazer: chamar `downloadToFile` no ramo de 3MF/STL e usar `url` no lugar de `result.source`.

### 3. Tokens expostos

| Token | Onde aparece | Referência |
|---|---|---|
| Bambu Lab / MakerWorld | SQLite em texto puro (aceitável), mas também em "Exportar cópia do banco (JSON)" | `main.js:640`, `db.js:300-308`, `app.js:4921-4938` |
| Bambu Lab / MakerWorld | Enviado à tela sempre que as configurações são lidas | `main.js:707` |
| Sessão do Supabase | `console.log` da URL completa de login, que o processo principal copia para a saída padrão | `auth.js:660`, `main.js:100-102` |
| Sessão do Supabase | URL com os tokens fica em `process.argv` enquanto o app roda | `main.js:124`, `2000` |

O que fazer: tirar `makerworld_token` do export e do `db-get-settings`; criar funções específicas como "token definido?" e "testar token"; remover o `console.log` de `auth.js:660`. Para o argv, a página de callback pode trocar os tokens por um código curto de uso único antes de montar o link `vault3d://`.

---

## 4. Problemas de prioridade alta

| # | Problema | Onde | Correção |
|---|---|---|---|
| 4 | Renomear categoria aceita qualquer pasta como raiz; mover, lixeira e varredura aceitam qualquer caminho absoluto | `main.js:1429-1446`, `1522-1592`, `1475-1496`, `1195` | Validar no processo principal que origem e destino estão dentro de uma pasta conectada |
| 5 | Renomear categoria atualiza o caminho em disco mas não o objeto de leitura do arquivo; visualização 3D, lixeira e mover devem falhar nesses arquivos até reiniciar | `app.js:3758-3761` | Refazer `model.file` como fazem `app.js:2707` e `3880` |
| 6 | Última gravação do SQLite pode se perder ao fechar (espera de 250 ms e `closeDb` nunca chamada); banco corrompido vira modo silencioso que descarta tudo | `db.js:92`, `108-113`, `152-156`; `main.js:28-31` | Chamar `closeDb` em `before-quit`; avisar o usuário se o banco não abrir |
| 7 | Suíte de testes não reproduce: um teste importa `bun:test` mas o comando é `node --test`; outro exige OpenSCAD instalado; o bug do item 2 passou por um teste existente | `tests/makerworld-api.test.js:1`, `package.json:12`, `tests/openscad-runner.test.mjs:12-19` | Escolher um runner, pular testes que dependem de programa externo, e só liberar release com a suíte verde |
| 8 | Link `vault3d://` chega sem validação: qualquer site pode fazer o app entrar na conta de outra pessoa | `main.js:66-69`, `auth.js:400-411` | Exigir um parâmetro de estado gerado pelo app; remover os logs do item 3 |
| 9 | Botão "Selecionar .scad baixado e vincular" sempre dá erro (`electronAPI` e `scadPath` não existem no módulo) | `app.js:4713-4715` | Buscar o caminho por diálogo e usar `window.electronAPI` |
| 10 | Atualização sem assinatura de código e sem `publisherName`; a verificação manual trata versão mais antiga como "disponível" | `package.json:91-101`, `main.js:1044` | Assinar o instalador e comparar versões por ordem |

Sobre o item 7: a versão 1.7.16 corrigiu um erro de empacotamento ("Cannot find module jszip") um release depois de ele chegar ao usuário. É o mesmo sintoma, testes que não bloqueiam release.

---

## 5. Problemas de prioridade média

**`app.js` e `app.html`**
- `app.js` concentra tudo: 243 funções, `init` com 368 linhas (`app.js:487`), 15 variáveis de estado fora do objeto `state`, e 32 funções e estados expostos em `window` só para os testes (`app.js:8182-8212`).
- A busca re-renderiza a grade inteira a cada tecla, sem espera (`app.js:564-574`). Favoritar, mover e renomear também re-renderizam tudo.
- Há 14 `catch` vazios (`app.js:1154`, `1260`, `5626`, `7829` e outros). Falhas em carregar o modelo 3D aparecem só no console.
- Referências a 9 IDs que não existem no `app.html` (`btnSidebarToggle`, `modalInfoSize`, `btnToggleSelect`, `btnFavoriteSelection` e outros) e a uma função nunca definida (`favoriteSelectedModels`, `app.js:4947`).
- A tecla Delete age com o modal de edição aberto (`app.js:3512-3523`).
- Duração pode sair como "1h 60min" (`app.js:7407-7408`).

**CSS**
- `theme.css` é uma camada carregada depois de `styles.css` e redefine 155 seletores e 23 variáveis já definidos lá. São duas fontes de verdade para o mesmo estilo.
- `app.html` tem 54 estilos inline, 60 SVGs inline (vários repetidos) e mistura o atributo `hidden` com `style="display: none"`.

**Leitura de arquivos 3D**
- O STL binário aloca memória pela contagem do cabeçalho e não acusa truncamento (`stl-parser.js:39-47`). O STL em ASCII só reconhece minúsculas (`stl-parser.js:88`, `95`).
- A busca de um objeto no XML casa `id="N"` também dentro de `objectid="N"`, o que pode pegar o objeto errado (`thumbnail-generator.js:280`). Não foi testado com arquivo real.
- O ZIP do 3MF é aberto sem limite de tamanho, e o modelo inteiro é lido como texto (`thumbnail-generator.js:186`, `366`).
- Uma entidade numérica fora do intervalo derruba os metadados do 3MF (`threemf-extras.js:24-25`).
- Cada troca de mesa relê e descompacta o 3MF inteiro (`app.js:7260`, `7290`).

**Desempenho do visualizador**
- Materiais do Three.js nunca recebem `dispose()`, e o laço de animação roda com o modal fechado (`app.js:6958`, `7111-7121`).
- O modo de fallback de "Em Alta" dispara 70 requisições em paralelo (`app.js:7722-7726`).

**Privacidade**
- Ao carregar o card de um 3MF que veio do MakerOnline, o app envia o nome do arquivo local como palavra de busca para `makeronline.com` (`threemf-extras.js:524-540`, `app.js:6023`). O arquivo não sai do computador, mas o nome sim. O selo "100% Local" na tela inicial (`app.html:422`) não menciona isso.

**Duplicados**
- Acima de 2 MB o app compara por amostra, e a chave de reserva `fallback-${size}-${name}` (`app.js:1359`) colide para arquivos de mesmo nome e tamanho. Isso pode marcar arquivos diferentes como "Duplicado".

**Build e publicação**
- `build/vault3d.template.db` é gerado e vai no instalador, mas não é lido em execução: o schema é criado por outro código, duplicado em `db.js:14-56` e `scripts/db-init.mjs:13-56`.
- O `.vercelignore` publica no site módulos só do app (`db.js`, `openscad-runner.js`, `makerworld-scad.js` e outros). Nenhum segredo está entre eles.
- `.env.local` está no `.gitignore` mas não na lista de exclusão do empacotador (`package.json:82`).
- `iniciar-desktop.bat` tem um caminho pessoal fixo (`C:\Users\eustudio\...`).
- O projeto mistura gerenciadores: o README manda usar `npm`, o lockfile é do `bun` e `package-lock.json` está no `.gitignore`.

---

## 6. Higiene

- `RUN_AS_ADMIN.md` e `BACKUP_FEATURE_PROGRESS.md` são relatórios de sessão de trabalho e não pertencem à raiz do repositório.
- Nomes internos herdados de outra ferramenta: chaves `antigravity_*` no `localStorage` e base IndexedDB `antigravity_3d_db` (`favorites.js:9`, `library-db.js:4`).
- Dois itens do changelog usam ícones que a janela "Novidades" não conhece (`link` e `external`, `changelog.js:105`, `131`).
- O comentário em `openscad-parser.js:5-6` diz o oposto do que o runner faz.
- `preload.js` tem duas chaves duplicadas (`openscadLinkLocal`, `openscadReadScad`).
- Pastas `openscad/sessions` e `openscad/renders` em `userData` nunca são limpas (`main.js:731-757`, `956`).
- Em `openscad-link-local`, o tratamento de erro usa uma variável fora de escopo e esconde o erro real (`main.js:877`, `918`).
- O selo "PRO" na barra lateral (`app.html:90`) não corresponde a nenhum plano.
- `CONTEXT.md` pede evitar "galeria", mas o termo aparece em `app.html:350` e nos comentários.

---

## 7. Ordem sugerida de trabalho

1. **Corrigir os três críticos** (itens 1, 2 e 3). São mudanças pequenas e de efeito grande.
2. **Arrumar a suíte de testes** (item 7), para que ela passe a bloquear release. Adicionar um teste de fumaça que faça um import de 3MF de ponta a ponta com rede simulada.
3. **Fechar a superfície IPC** (item 4) e corrigir o renomear categoria (item 5) e a durabilidade do banco (item 6).
4. **Dividir `app.js`** em módulos por assunto (importação, mover, lixeira, visualizador, "Em Alta"), sem mudar comportamento. Os blocos já estão separados por faixas de linha.
5. **Fundir `theme.css` em `styles.css`** e embutir as fontes.
6. **Limpeza** da seção 6.

---

## 8. Método e limitações

- Quatro passadas de leitura estática, uma por área (`app.js`; processo Electron; dados, autenticação e web; parsers e testes), mais a leitura direta de `app.html`, `ui-shell.js`, da documentação e de métricas de CSS.
- Os quinze achados de maior impacto foram reconferidos linha a linha no código-fonte. Os demais vêm das passadas e não foram reconferidos.
- Nada foi executado: efeitos em execução (por exemplo, o item 5) são deduções a partir do código.
- O zip não traz `.git`, `.github/` nem `node_modules/`. O workflow de build e a versão do banco em produção não foram verificados.
- Os números de linha valem para este snapshot (1.7.17).
