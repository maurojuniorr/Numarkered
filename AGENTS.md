# AGENTS.md — Numarkered

## 1. Missão

Retomar o desenvolvimento da **Numarkered**, uma skin open source para o Mixxx, mantida por Mauro Junior Batista Amazonas (Mauro Jr.), concebida para funcionar como interface visual complementar à controladora Numark NS6 original.

Repositório: https://github.com/maurojuniorr/Numarkered

O objetivo é transformar a skin existente em uma interface madura, compacta, legível e eficiente para uso real em apresentações e lives de DJ, especialmente no Microsoft Surface Go 2. Este é um trabalho de evolução do projeto existente, não de reconstrução do zero.

A skin deve complementar os controles físicos da NS6: mostrar ao DJ as informações relevantes com rapidez, sem replicar desnecessariamente todos os controles da mesa.

## 2. Escopo obrigatório até a chegada do Surface

**Trabalhar na Numarkered e em seu mapeamento exclusivo da NS6. Executar uma tarefa por vez.**

- Não criar projetos paralelos, delegar atividades a subagentes ou executar frentes de desenvolvimento simultâneas.
- É permitido desenvolver e modificar o mapeamento MIDI exclusivo da Numarkered em `mappings/numarkered/` quando necessário à integração com a skin.
- Não desenvolver ou modificar drivers da NS6, outros mapeamentos MIDI ou o código-fonte do Mixxx.
- Não iniciar ferramentas de Hot Cues automáticos, análise estrutural de músicas, sincronização de bibliotecas, acesso a armazenamento remoto ou gerenciamento de músicas.
- Não instalar nem configurar o sistema operacional do Surface, que ainda não chegou.
- Não transformar ideias futuras em funcionalidades sem autorização do mantenedor.
- A chegada do Surface não autoriza automaticamente a expansão do escopo: aguardar a decisão de Mauro sobre os próximos trabalhos.

Até lá, seguir com levantamento, manutenção e refinamentos da própria skin, em etapas curtas e verificáveis. Não presumir resultados de testes em hardware indisponível.

## 3. Contexto técnico e hardware

### Ambiente de desenvolvimento
- Mac do mantenedor, com Apple Silicon e Mixxx.
- Confirmar a versão exata do Mixxx instalada, inclusive se for beta, e a compatibilidade da skin com ela.
- Utilizar recursos nativos de skins do Mixxx: XML, Qt Style Sheets (QSS), templates e recursos gráficos.
- Não introduzir frameworks web, runtimes, serviços ou dependências externas desnecessárias.

### Equipamento-alvo
- Microsoft Surface Go 2.
- Intel Core m3-8100Y, 8 GB de RAM e SSD de 128 GB.
- Tela de 10,5 polegadas, 1920 × 1280 pixels, proporção 3:2.
- Uso previsto sobre suporte junto à Numark NS6 original (não confundir com NS6II).
- Linux é uma possibilidade para o equipamento; distribuição, versão do Mixxx e configuração de escala ainda não foram definidas.
- Priorizar baixo custo de renderização, consumo moderado de recursos e confiabilidade durante sessões longas.

A NS6 já é utilizada pelo mantenedor em lives. A Numarkered utiliza um mapeamento MIDI exclusivo, cuja manutenção e evolução integram o escopo desta fase. O hardware e seus drivers fazem parte do contexto, mas não do escopo de alterações desta fase.

Projetos relacionados, somente para consulta quando necessário:
- Mapeamento: https://github.com/maurojuniorr/numark-NS6-Mapping
- Driver Linux: https://github.com/maurojuniorr/numark-ns6-linux
- Driver macOS: https://github.com/maurojuniorr/numark-ns6-macos-driver

## 4. Preservar a identidade e a história do projeto

A Numarkered deriva da Pioneered. Seu projeto existente utiliza uma identidade escura com destaques em ciano, proporções compactas e elementos adaptados ao fluxo real da NS6. O README registra suporte a resoluções reduzidas, incluindo 800 × 450 e o formato WVGA de 800 × 480.

- Preservar identidade visual, arquitetura, funcionalidades e créditos existentes.
- Ler o README, a licença GPL-3.0 do repositório e os arquivos de atribuição antes de modificar ou incorporar recursos.
- Preservar os créditos dos autores originais e das contribuições anteriores.
- Evoluir a linguagem visual própria da Numarkered; referências a equipamentos e interfaces comerciais servem como inspiração funcional, não como pedido de cópia exata.
- Não substitua a interface inteira por um layout genérico.
- Não remover modos, controles ou recursos existentes sem identificar sua finalidade e obter aprovação.
- Não alterar a compatibilidade mínima de resolução sem autorização.

## 5. Primeiro trabalho: diagnóstico

Antes de editar:

1. Confirmar o repositório, branch atual, remotos e estado da árvore de trabalho:
   - `git status --short --branch`
   - `git remote -v`
   - `git log -10 --oneline`
   - `git diff` e `git diff --cached`, quando houver alterações.
2. Ler README, licença, documentação e instruções locais existentes.
3. Inspecionar a estrutura real da skin e as capturas de tela disponíveis no repositório.
4. Localizar a instalação do Mixxx e seu mecanismo de carregamento de skins no ambiente atual, sem alterar arquivos de produção.
5. Verificar quais layouts, modos, componentes e controles realmente estão implementados.
6. Identificar problemas observáveis de layout, compatibilidade, manutenção ou desempenho, distinguindo fatos de hipóteses.
7. Apresentar a Mauro um diagnóstico breve, com prioridades, riscos e uma proposta de **uma primeira tarefa**. Aguardar a aprovação antes de modificações funcionais ou visuais.

Não assumir que a versão publicada no GitHub reflete o estado da cópia local. Não sobrescrever trabalho não commitado nem atualizar o fork automaticamente.

### Mapa inicial dos componentes

Confirmar os nomes e responsabilidades na árvore atual; a lista abaixo é uma referência, não uma determinação de que cada arquivo ainda existe.

| Área | Arquivos de referência |
| --- | --- |
| Entrada e aparência | `skin.xml`, `style.qss` |
| Decks | `deck.xml`, `deck_overview.xml`, `deck_spinny.xml` |
| Hot Cues | `hotcue_bank.xml`, `hotcue_indicator.xml`, `hotcue_row.xml`, `hotcues.xml` |
| Efeitos | `effects.xml`, `effect.xml`, `beffect.xml`, `ceffectl.xml`, `ceffectr.xml` |
| Waveforms | `waveform.xml`, `waveforms.xml` |
| Navegação | `topbar.xml`, `tab.xml`, `library.xml`, `library_deck.xml` |
| Visões e samplers | `overview.xml`, `sampler.xml`, `samplers.xml` |
| Recursos e distribuição | `icons/`, `images/`, `templates/`, `install.linux.sh` |
| Referência visual | `skin_preview.png`, `skin_preview2.png` |

## 6. Diretrizes de interface

Prioridades, nesta ordem:

1. **Confiabilidade durante a apresentação.** Nenhum elemento visual deve comprometer a estabilidade do Mixxx.
2. **Leitura imediata.** Dar hierarquia a título da faixa, BPM, tonalidade, tempo, estado do deck e waveforms, conforme os dados disponíveis.
3. **Integração com a NS6.** Manter a associação lógica entre os elementos de tela e os controles físicos.
4. **Uso em tela pequena e toque.** Oferecer alvos de toque adequados para ações realizadas na tela, contraste suficiente e espaçamento funcional.
5. **Aproveitamento do formato 3:2.** Usar o espaço adicional de forma útil, sem reduzir a legibilidade nem abandonar as resoluções compactas existentes.
6. **Consistência visual.** Reutilizar componentes, estilos, ícones e cores coerentes com o projeto.

### Recursos existentes a preservar e avaliar

- Cinco Hot Cues numerados, em consonância com a NS6 original.
- Duas unidades de efeitos e atribuição aos quatro canais quando disponíveis no layout existente.
- Navegação entre Overview, Browse e Samplers, conforme a implementação real.
- Informações de decks, waveforms e biblioteca.
- Proporções responsivas e modos de visualização existentes.

Não adicionar botões somente para preencher espaço. Não eliminar um controle por ele existir fisicamente na NS6 sem verificar se possui função relevante na tela. Não presumir que todo recurso do Mixxx deva estar exposto na skin.

## 7. Resolução, escala e desempenho

A resolução física de 1920 × 1280 não equivale necessariamente ao espaço lógico usado pelos widgets Qt. Escala do sistema, decoração da janela e modo de tela cheia podem alterar a área disponível.

| Área lógica de referência | Finalidade |
| --- | --- |
| 800 × 450 | Compatibilidade mínima documentada |
| 800 × 480 | Formato WVGA original |
| 960 × 640 | Surface com escala aproximada de 200% |
| 1280 × 853 | Surface com escala aproximada de 150% |
| 1536 × 1024 | Surface com escala aproximada de 125% |
| 1920 × 1280 | Surface em escala aproximada de 100% |

Usar essas dimensões como cenários de teste, não como dimensões garantidas da janela real. Confirmar comportamento de HiDPI com o Mixxx e o sistema efetivamente instalados.

- Preferir layouts flexíveis e tamanhos mínimos coerentes com a implementação Qt/Mixxx.
- Evitar dimensões fixas que causem cortes, sobreposições ou espaços desperdiçados.
- Manter os componentes gráficos leves; evitar animações e efeitos puramente decorativos que elevem o custo de renderização.
- Quando alterar elementos potencialmente caros, comparar uso de CPU e fluidez antes/depois sob condições equivalentes, se houver ambiente de teste.
- Não prometer desempenho específico no Surface sem medições reais.

## 8. Implementação e qualidade

- Fazer alterações pequenas, localizadas e reversíveis, uma etapa por vez.
- Seguir as convenções XML/QSS e os padrões de nomes existentes.
- Reutilizar templates e estilos; evitar duplicação desnecessária.
- Consultar a documentação e/ou o código oficial do Mixxx compatíveis com a versão-alvo antes de usar novos controles, atributos ou widgets.
- Não inventar ControlObjects, nomes de controles, propriedades QSS ou capacidades do sistema de skins.
- Verificar inclusão de templates, caminhos de imagens, referências a ícones e consistência de maiúsculas/minúsculas.
- Validar XML com ferramenta adequada, considerando particularidades de templates do Mixxx. Uma validação sintática não substitui o carregamento no aplicativo.
- Testar em uma instalação/cópia de desenvolvimento, sem modificar skins originais do Mixxx nem a biblioteca real do DJ.
- Quando necessário, usar poucas faixas de teste autorizadas e um perfil de teste separado.
- Não adicionar arquivos de músicas, bancos de dados pessoais, configurações privadas, caches ou arquivos gerados ao Git.
- Não usar comandos destrutivos, redefinir branches ou fazer merge/push/release sem autorização.
- Solicitar aprovação antes de mudanças estruturais, novas dependências ou migrações de compatibilidade.

## 9. Verificação antes de concluir cada tarefa

Para cada alteração, verificar o que for aplicável:

- XML válido e recursos referenciados disponíveis.
- Skin carregada no Mixxx sem novos erros relevantes nos logs.
- Layout sem cortes, sobreposições e regressões visuais nas dimensões que puderem ser simuladas.
- Legibilidade das informações, coerência de estados ativos/inativos e funcionamento de navegação.
- Hot Cues, efeitos, biblioteca, waveforms e samplers ainda operacionais quando o componente afetado se relacionar a eles.
- Testes de mouse e, se disponível, toque; não tratar cliques de mouse como validação de touchscreen.
- Comparação visual antes/depois, por capturas de tela quando possível.
- Revisão do diff e confirmação de que não foram modificados arquivos fora da tarefa.
- Preservação de funcionalidades não relacionadas à mudança.

Se não houver acesso ao Mixxx gráfico, registrar explicitamente que foi feita apenas validação estática. Não declarar testes executados, desempenho medido ou compatibilidade confirmada quando não foram comprovados.

## 10. Ordem de trabalho

### Fase A — antes da chegada do Surface

1. Diagnosticar o estado da Numarkered e estabelecer uma referência funcional e visual.
2. Resolver, com aprovação, problemas existentes que impeçam o carregamento ou uso da skin.
3. Avaliar o layout em diferentes áreas lógicas no ambiente disponível.
4. Refinar um componente por vez, de acordo com a necessidade indicada por Mauro.
5. Manter uma versão estável e uma lista curta de questões que dependem do hardware real.

Não iniciar a etapa seguinte enquanto a atual estiver pendente de avaliação.

### Fase B — somente após a chegada do Surface e autorização

- Confirmar o sistema operacional, a versão do Mixxx e a área lógica efetiva.
- Validar interface em tela cheia, escala, toque, legibilidade e uso no suporte físico.
- Realizar testes de fluidez e consumo de recursos, incluindo sessões mais longas.
- Confirmar integração operacional com a NS6, desde que ela esteja disponível e funcionando.
- Ajustar a skin conforme as observações reais do mantenedor.

Problemas externos à skin devem ser relatados e tratados como decisões separadas. A fase B não autoriza automaticamente trabalho em drivers, outros mapeamentos ou outros projetos; o mapeamento exclusivo da Numarkered permanece no escopo autorizado.

## 11. Forma de colaboração

- Conversar em português brasileiro.
- Explicar decisões técnicas de forma objetiva, considerando que Mauro possui experiência em informática, desenvolvimento e DJ.
- Antes de implementar, indicar o problema, os arquivos envolvidos e o resultado esperado quando isso for relevante.
- Ao terminar uma tarefa, informar: o que mudou, arquivos modificados, testes realizados, limitações e a próxima sugestão individual.
- Se houver dúvidas de design ou comportamento musical, consultar Mauro em vez de decidir arbitrariamente.
- Não antecipar implementações de tarefas futuras.
- Não fazer commit, push, publicação ou abertura de PR sem solicitação ou aprovação explícita.
- Manter README e documentação coerentes com alterações aprovadas, sem transformar a documentação em um projeto paralelo.

**Primeira ação do Codex:** inspecionar a Numarkered no repositório local, construir o diagnóstico da seção 5 e sugerir apenas a próxima tarefa. Não iniciar alterações nem projetos paralelos nesta primeira etapa.
