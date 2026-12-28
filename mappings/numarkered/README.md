# Numark NS6 — Numarkered

Variante para a skin Numarkered e Mixxx 2.5. Baseada nos arquivos locais do [mapeamento de Mauro Jr.](https://github.com/maurojuniorr/numark-NS6-Mapping).

- FILES alterna Browse e Overview. O LED acende em Browse e apaga ao sair.
- CRATES alterna a lateral em Browse e foca a lateral quando aberta. Ao fechar, o foco volta à tabela. Fora de Browse, abre Browse com a lateral visível.
- BACK e FWD alternam o foco entre lateral e tabela quando a lateral está aberta. Com ela fechada, mantêm o foco na tabela.
- PREPARE fica sem ação e com o LED apagado.
- O botão FX (MIDI 0x30) alterna a visibilidade do painel de efeitos da skin.

Os demais controles seguem a cópia original usada como base.

## Instalação

Copie `Numarkered NS6.midi.xml` e `Numarkered-NS6.scripts.js` para a pasta `controllers/` das configurações do Mixxx. No macOS com Mixxx 2.5.6, ela está em `~/Library/Containers/org.mixxx.mixxx/Data/Library/Application Support/Mixxx/controllers/`. No Linux, use `~/.mixxx/controllers/`.

Reabra o Mixxx, selecione **Numark NS6 — Numarkered** em Preferências → Controladores e use a skin Numarkered em Interface. O mapeamento original pode permanecer instalado.

## Verificação

Execute `node test-navigation.cjs`, `node test-layers.cjs` e `node test-effects.cjs` nesta pasta para simular a navegação e os LEDs. A simulação não substitui o teste com a NS6 e o Mixxx.
