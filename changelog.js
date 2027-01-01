/**
 * Novidades de cada versão, mostradas na janela "Novidades" depois de uma atualização.
 * A primeira entrada é sempre a versão deste instalador. De 3 a 5 itens curtos por versão.
 * icon: spool | palette | tag | gift | shield | offline | star | rename | layers | filter | settings | vector
 * action (opcional): 'filaments' ou 'settings' mostra um botão que leva até a tela
 */
export const CHANGELOG = [
  {
    version: '1.7.26',
    date: '2027-01-01',
    title: 'Atualização',
    items: [
      { icon: 'star', title: 'Atualização', text: 'Atualização para a versão 1.7.26.' }
    ]
  },
  {
    version: '1.7.25',
    date: '2027-01-01',
    title: 'Atualização',
    items: [
      { icon: 'star', title: 'Atualização', text: 'Atualização para a versão 1.7.25.' }
    ]
  },
  {
    version: '1.7.24',
    date: '2027-01-01',
    title: 'Atualização',
    items: [
      { icon: 'star', title: 'Atualização', text: 'Atualização para a versão 1.7.24.' }
    ]
  },
  {
    version: '1.7.23',
    date: '2027-01-01',
    title: 'Atualização',
    items: [
      { icon: 'star', title: 'Atualização', text: 'Atualização para a versão 1.7.23.' }
    ]
  },
  {
    version: '1.7.22',
    date: '2027-01-01',
    title: 'Atualização',
    items: [
      { icon: 'star', title: 'Atualização', text: 'Atualização para a versão 1.7.22.' }
    ]
  },
  {
    version: '1.7.21',
    date: '2027-01-01',
    title: 'Atualização',
    items: [
      { icon: 'star', title: 'Atualização', text: 'Atualização para a versão 1.7.21.' }
    ]
  },
  {
    version: '1.7.20',
    date: '2027-01-01',
    title: 'Atualização',
    items: [
      { icon: 'layers', title: 'Importar URL e Personalizar .scad em tela larga', text: 'As duas telas ocupam a largura necessária (a de personalização usa a tela inteira), sem cortar informações. O download de modelos recentes do MakerWorld passa a usar o mesmo caminho do site, o filtro de formato mostra os cinco botões em uma linha e o OpenSCAD usado nos comandos passa a informar o motivo de uma falha.' },
      { icon: 'offline', title: 'Abre com o visual completo sem internet', text: 'As fontes do app agora vêm embutidas, sem consultar o Google ao abrir. A leitura de arquivos 3D fica mais robusta (STL truncado ou em maiúsculas, objetos de 3MF, pacotes grandes) e renomear uma categoria não invalida mais a visualização 3D, a Lixeira e o mover dos arquivos dela.' }
    ]
  },
  {
    version: '1.7.19',
    date: '2027-01-01',
    title: 'Segurança, confiabilidade do banco local e leitura de arquivos',
    items: [
      { icon: 'shield', title: 'Operações só nas pastas conectadas', text: 'Renomear, mover, enviar à Lixeira, backup e leitura de modelos passam a exigir que o arquivo esteja em uma pasta conectada. O OpenSCAD usado pelo app é sempre o detectado ou o configurado, nunca um caminho informado pela tela.' },
      { icon: 'shield', title: 'Login por link de acesso mais seguro', text: 'Um link de acesso aberto a partir de outro site só é aceito se pertencer ao e-mail digitado no app; tokens de outra conta são recusados.' },
      { icon: 'settings', title: 'Banco local mais confiável', text: 'As últimas alterações são gravadas ao fechar o app. Se o arquivo do banco estiver corrompido, o app avisa, guarda uma cópia e recria o banco em vez de seguir sem salvar nada.' },
    ]
  },
  {
    version: '1.7.18',
    date: '2027-01-01',
    title: 'Personalização de .scad na biblioteca e correções de segurança',
    items: [
      { icon: 'layers', title: 'Personalizar direto no card do .scad', text: 'No card de um arquivo .scad de uma pasta conectada, o botão Personalizar abre os parâmetros e a prévia 3D no lugar de Abrir no Fatiador.' },
      { icon: 'shield', title: 'Importar por URL funcionando', text: 'O download de .3mf e .stl do MakerWorld e do Printables volta a gravar os arquivos. O .scad de modelos do Parametric Model Maker, inclusive os marcados como protegidos, agora é baixado automaticamente com a sua conta Bambu Lab.' },
      { icon: 'shield', title: 'Proteção contra arquivos 3MF maliciosos', text: 'Os dados lidos de um 3MF não podem mais executar comandos dentro do app, e a tela do app passou a ter uma política de conteúdo restritiva.' },
      { icon: 'shield', title: 'Tokens de conta mais protegidos', text: 'O token da Bambu Lab não sai mais pela cópia de segurança do banco (JSON) nem chega à tela, e o link de login não é mais registrado nos logs.' },
      { icon: 'settings', title: 'Ajustes', text: 'O botão Selecionar .scad baixado e vincular volta a funcionar, a atualização disponível só aparece para versões mais novas e o painel do site escapou as versões enviadas pelos apps.' }
    ]
  },
  {
    version: '1.7.17',
    date: '2026-12-31',
    title: 'Correção: Importação arquivo scad',
    items: [
      { icon: 'shield', title: 'Importação e leitura de arquivo .scad', text: 'Agora será carregado arquivo stl, 3mf, svg e scad.' }
    ]
  },
  {
    version: '1.7.16',
    date: '2026-12-31',
    title: 'Correção: dependência JSZip no aplicativo instalado',
    items: [
      { icon: 'shield', title: 'Abertura corrigida no instalador', text: 'Corrige o erro "Cannot find module jszip" ao abrir o Vault3D após a atualização 1.7.15: o JSZip usado para baixar e ler pacotes .scad do MakerWorld agora é empacotado com o aplicativo.' }
    ]
  },
  {
    version: '1.7.15',
    date: '2026-12-31',
    title: 'Personalizar modelos .scad com OpenSCAD e prévia 3D',
    items: [
      { icon: 'layers', title: 'Customizador de parâmetros .scad', text: 'Modelos do Parametric Model Maker do MakerWorld e arquivos .scad locais abrem com os campos do Customizer (abas, sliders, listas, cores, booleanos), prévia 3D ao vivo e salvamento direto de 3MF/STL na pasta conectada.' },
      { icon: 'settings', title: 'OpenSCAD instalado, sem servidor', text: 'O app detecta automaticamente o OpenSCAD local, compila o .scad com os parâmetros escolhidos e grava o resultado no SQLite com o link de origem, sem depender de serviços externos.' },
      { icon: 'shield', title: 'Fallback para .scad protegido', text: 'Quando o autor protege o código no MakerWorld, use "Abrir arquivo .scad local" depois de baixar o .scad no site para continuar personalizando e salvando o 3MF.' }
    ]
  },
  {
    version: '1.7.14',
    date: '2026-12-27',
    title: 'Link da URL importada e botão Verificar Atualização',
    items: [
      { icon: 'tag', title: 'URL de origem salva ao importar', text: 'Modelos importados por URL (MakerWorld/Printables) agora gravam o link da página de origem como link personalizado no SQLite e no localStorage, exatamente como na edição dos dados do modelo.' },
      { icon: 'settings', title: 'Botão Verificar Atualização', text: 'Novo botão na sidebar e em Configurações → Atualizações do aplicativo: verifica se existe versão nova, baixa automaticamente e mostra o status sem precisar fechar e reabrir o Vault3D.' },
      { icon: 'shield', title: 'Edição de link sincronizada', text: 'Ao editar o link de um modelo, ele também é gravado no SQLite (além do localStorage), mantendo favoritos e links no mesmo banco.' }
    ]
  },
  {
    version: '1.7.13',
    date: '2026-12-26',
    title: 'Correção do link de download do MakerWorld',
    items: [
      { icon: 'settings', title: 'Download do MakerWorld corrigido', text: 'O link assinado do 3MF vem no topo do JSON de /instance/{id}/f3mf; antes era descartado por esperar um wrapper "data", gerando HTTP 401 mesmo com token válido.' },
      { icon: 'shield', title: 'Diagnóstico por endpoint', text: 'Quando o download falha, a mensagem lista os status HTTP de cada região/endpoint tentado, facilitando identificar token expirado vs. perfil indisponível.' }
    ]
  },
  {
    version: '1.7.12',
    date: '2026-12-26',
    title: 'Login Bambu Lab embutido para downloads do MakerWorld',
    items: [
      { icon: 'shield', title: 'Login com conta Bambu Lab no app', text: 'Em Configurações → Banco local (SQLite), entre com e-mail + código (ou senha) e o Vault3D obtém e valida o token automaticamente, sem depender de cookies do navegador.' },
      { icon: 'settings', title: 'Download do MakerWorld mais confiável', text: 'O download usa primeiro o endpoint iot-service com Bearer e tenta as regiões global e China antes de reportar erro.' },
      { icon: 'offline', title: 'Orientação atualizada', text: 'O README e as mensagens do app explicam quais cookies servem (token) e quais não servem (__cf_bm, bbl_csrf_token, mall_token, TAconsentID).' }
    ]
  },
  {
    version: '1.7.11',
    date: '2026-12-26',
    title: 'Teste de token MakerWorld no app',
    items: [
      { icon: 'shield', title: 'Testar token no app', text: 'Novo botão "Testar token" em Configurações valida o cookie da conta Bambu Lab antes de tentar baixar e avisa se ele foi recusado ou expirou.' },
      { icon: 'settings', title: 'Diagnóstico claro de falha', text: 'Ao salvar um token inválido, o app mostra imediatamente o HTTP 401/403 e como copiar o cookie "token" correto (não refreshToken).' }
    ]
  },
  {
    version: '1.7.10',
    date: '2026-12-26',
    title: 'Pasta de destino e token MakerWorld corrigidos',
    items: [
      { icon: 'vector', title: 'Pasta de destino corrigida', text: 'A pasta conectada aparece com seu nome real, sem o aviso "Caminho não encontrado", e o caminho é sincronizado com o SQLite.' },
      { icon: 'shield', title: 'Token MakerWorld esclarecido', text: 'Buscar arquivos é público; baixar do MakerWorld exige o cookie "token" da conta Bambu Lab. A mensagem de erro agora explica exatamente onde copiá-lo.' },
      { icon: 'settings', title: 'Download mais confiável', text: 'Usa o perfil de impressão correto da URL (#profileId) e tenta os dois endpoints oficiais da API Bambu antes de reportar falha.' },
      { icon: 'offline', title: 'Guia no README', text: 'Passo a passo atualizado para conseguir o token no MakerWorld, sem depender de botão inexistente de "Gerar token".' }
    ]
  },
  {
    version: '1.7.9',
    date: '2026-12-26',
    title: 'Acentos corrigidos e guia do token',
    items: [
      { icon: 'star', title: 'Acentos corrigidos e guia do token', text: 'Correção dos caracteres acentuados na tela Importar modelo por URL e passo a passo no README para gerar o token do MakerWorld.' }
    ]
  },
  {
    version: '1.7.8',
    date: '2026-12-26',
    title: 'Importação por URL e banco SQLite visíveis',
    items: [
      { icon: 'star', title: 'Importação por URL e banco SQLite visíveis', text: 'Botão Importar URL na biblioteca, token MakerWorld e status do banco SQLite em Configurações.' }
    ]
  },
  {
    version: '1.7.7',
    date: '2026-12-25',
    title: 'Banco local, importação por URL e ações em lote',
    items: [
      { icon: 'settings', title: 'Banco SQLite local', text: 'Metadados da biblioteca agora ficam em um banco SQLite local, com migração automática dos dados antigos do navegador.' },
      { icon: 'tag', title: 'Importar por URL', text: 'Novo botão para importar modelos direto de links do Printables e MakerWorld para uma pasta conectada.' },
      { icon: 'star', title: 'Ações em lote', text: 'A seleção múltipla agora permite favoritar vários modelos de uma vez; arrastar cards para pastas ficou mais seguro.' }
    ]
  },
  {
    version: '1.7.6',
    date: '2026-12-24',
    title: 'Atualização',
    items: [
      { icon: 'star', title: 'Atualização', text: 'Atualização para a versão 1.7.6.' }
    ]
  },
  {
    version: '1.7.5',
    date: '2026-12-24',
    title: 'Cores originais e capas das mesas',
    items: [
      { icon: 'star', title: 'Cores originais e capas das mesas', text: 'O visualizador 3D mostra as cores originais dos filamentos e a pintura feita no fatiador; ao editar o modelo, você também pode escolher qualquer Foto da mesa como nova Foto de capa.' }
    ]
  },
  {
    version: '1.7.4',
    date: '2026-12-22',
    title: 'Link direto do arquivo',
    items: [
      { icon: 'tag', title: 'Link no botão Editar', text: 'O modal de edição do card agora tem um campo para colar o endereço da página do modelo (3MF, STL e SVG).' },
      { icon: 'star', title: 'Abrir direto, sem pesquisa', text: 'Com o link salvo, o botão da tela de detalhes abre a página exata em vez de pesquisar no MakerWorld.' },
      { icon: 'star', title: 'Salvo de verdade', text: 'O link acompanha o arquivo mesmo depois de Atualizar lista, renomear ou mover de pasta, usando o mesmo padrão dos favoritos.' }
    ]
  },
  {
    version: '1.7.3',
    date: '2026-12-22',
    title: 'Em Alta mais completo',
    items: [
      { icon: 'filter', title: 'Filtro de 30 dias', text: 'A aba Em Alta agora tem o período de 30 dias, além de 48h, 7 dias e 15 dias.' },
      { icon: 'star', title: 'Filtrar por loja', text: 'Escolha Todos, somente MakerWorld ou somente MakerOnline no ranking Em Alta.' },
      { icon: 'layers', title: 'Top 30', text: 'O ranking passou de 25 para 30 modelos mais baixados, unificando as duas lojas.' }
    ]
  },
  {
    version: '1.7.2',
    date: '2026-12-22',
    title: 'Cores certas no 3D',
    items: [
      { icon: 'palette', title: 'Cor do filamento no 3D', text: 'Ao abrir a aba 3D de um 3MF, o modelo aparece com a cor do filamento configurada no arquivo, em vez de ficar todo verde.' },
      { icon: 'layers', title: 'Cores do modelo preservadas', text: 'Quando o 3MF traz cores por peça ou por material, o visualizador 3D mostra essas cores no modelo.' }
    ]
  },
  {
    version: '1.7.1',
    date: '2026-11-29',
    title: 'Suas pastas não somem mais',
    items: [
      { icon: 'shield', title: 'Pasta arrastada fica salva', text: 'A pasta arrastada para a janela agora volta ao abrir o app, igual à escolhida no botão Adicionar pasta.' },
      { icon: 'star', title: 'Pasta não encontrada', text: 'Se uma pasta mudou de lugar, foi renomeada ou está num HD externo desligado, ela fica na barra lateral com Localizar e Remover. Ao localizar, os favoritos voltam.' },
      { icon: 'filter', title: 'Topo fixo', text: 'Título, filtros, Ordenar e o resumo da coleção ficam no topo enquanto você rola a Biblioteca.' }
    ]
  },
  {
    version: '1.7.0',
    date: '2026-11-29',
    title: 'Calculadora de custo e preço',
    items: [
      { icon: 'tag', title: 'Calculadora', text: 'Nova página na barra lateral, abaixo de Filamentos. Informe filamentos, energia, desgaste, falhas e lucro e veja o custo da peça e o preço de venda na hora.' },
      { icon: 'spool', title: 'Direto do Estoque', text: 'Escolha o carretel do seu Estoque (com a cor ao lado do nome) ou digite o filamento à mão.' },
      { icon: 'filter', title: 'Carretel novo mais limpo', text: 'Ao cadastrar um carretel, o campo Marca não vem mais preenchido com a do último, e as sugestões mostram todas as marcas.' }
    ]
  },
  {
    version: '1.6.0',
    date: '2026-11-04',
    title: 'Arquivos SVG na Biblioteca',
    items: [
      { icon: 'vector', title: 'SVG na Biblioteca', text: 'Os arquivos .SVG das suas pastas ganham card, filtro próprio, visualização com zoom e medidas em mm. O botão do fatiador só mostra os fatiadores que abrem SVG.' },
      { icon: 'layers', title: 'Projetos removidos', text: 'A função de juntar vários arquivos em um Projeto saiu do app, porque quase ninguém usava.' },
      { icon: 'shield', title: 'Seus arquivos continuam lá', text: 'Nenhum arquivo foi movido nem apagado. Os que estavam em um Projeto voltam a aparecer soltos na Biblioteca.' },
      { icon: 'filter', title: 'Filtro STL e 3MF corrigido', text: 'Ao filtrar por um formato que não está nas suas pastas, os botões Todos, STL e 3MF sumiam. Agora continuam lá para você trocar de filtro.' }
    ]
  },
  {
    version: '1.5.0',
    date: '2026-10-23',
    title: 'Estoque de filamentos',
    items: [
      { icon: 'spool', title: 'Página Filamentos', text: 'Cadastre seus carretéis com marca, material, cor e quanto resta em cada um.', action: 'filaments' },
      { icon: 'palette', title: 'Tem essa cor?', text: 'Ao abrir um 3MF, cada filamento mostra se você tem o material e a cor: Tem, Sem a cor ou Sem PETG, por exemplo.' },
      { icon: 'tag', title: 'Mais de 100 marcas', text: 'Nacionais e importadas. Se a sua não estiver na lista, é só digitar que ela fica salva.' },
      { icon: 'gift', title: 'Novidades', text: 'Este quadro aparece depois de cada atualização. Para ver de novo, clique no presente ao lado de Cards.' }
    ]
  },
  {
    version: '1.4.1',
    date: '2026-10-23',
    title: 'Mais seguro e mais rápido',
    items: [
      { icon: 'shield', title: 'Mais seguro', text: 'O app só abre arquivos STL e 3MF das pastas que você conectou.' },
      { icon: 'offline', title: 'Funciona sem internet', text: 'Visualizador e miniaturas não dependem mais de internet (só o login precisa).' },
      { icon: 'star', title: 'Favoritos fiéis', text: 'Continuam marcados mesmo depois de renomear ou mover o arquivo.' },
      { icon: 'rename', title: 'Renomear sem conflito', text: 'Agora dá para usar o mesmo nome de um arquivo que está em outra pasta.' }
    ]
  },
  {
    version: '1.4.0',
    date: '2026-10-19',
    title: 'Escolha o fatiador',
    items: [
      { icon: 'layers', title: 'Abrir com outro fatiador', text: 'A setinha ao lado de Abrir no Fatiador mostra os fatiadores instalados no seu PC.' },
      { icon: 'star', title: 'Cada arquivo lembra', text: 'O card mostra o último fatiador usado naquele arquivo.' },
      { icon: 'settings', title: 'Página Configurações', text: 'Escolha o fatiador padrão ou adicione outro.', action: 'settings' }
    ]
  }
];
