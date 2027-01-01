/**
 * Dimensão 6 (acessibilidade), fatia 5: as páginas públicas que só abrem com um token VÁLIDO, gerado
 * na hora no banco descartável pelo roteiro (agendamento-banco-local.sh, grupo 3):
 *   /checkin/<token>   o atendimento da semente com a chegada registrada ("Chegada já registrada");
 *   /reivindicar/convite/<token>   o convite de uma loja de teste ainda não reivindicada.
 * O token nunca está no código, no nome do teste, no log (::add-mask::) nem nos arquivos do e2e: este
 * arquivo desliga trace, vídeo e captura de tela (a URL apareceria neles; test.use só vale no topo do
 * arquivo), e o erro de uma falha troca o token por <token> (support/sem-token.ts). O registro de
 * rotas já grava só "x" no lugar do token (anonimizarCaminho). WCAG 2.2 AA (axe), nos dois temas, em
 * 390 e 1280 px; sem login.
 */
import { test } from "@playwright/test";

import { abrirContexto, carregarTela, conferirAxe, LARGURAS, TEMAS } from "./support/axe";
import { requireE2EEnv } from "./support/safety";
import { semToken } from "./support/sem-token";

test.use({ trace: "off", video: "off", screenshot: "off" });
test.describe.configure({ timeout: 120_000 });

const TELAS = [
  {
    nome: "chegada com token válido",
    variavel: "E2E_CHECKIN_TOKEN",
    caminho: (token: string) => `/checkin/${token}`,
    titulo: /^Chegada já registrada$/,
  },
  {
    nome: "convite de reivindicação válido",
    variavel: "E2E_CONVITE_TOKEN",
    caminho: (token: string) => `/reivindicar/convite/${token}`,
    titulo: /^CI Semente Convite$/,
  },
];

for (const tela of TELAS)
  for (const l of LARGURAS)
    for (const tema of TEMAS)
      test(`axe: ${tela.nome}, ${l.nome}, ${tema}`, async ({ browser }) => {
        const token = requireE2EEnv(tela.variavel);
        const ctx = await abrirContexto(browser, l, tema);
        const page = await ctx.newPage();
        try {
          await semToken([token], async () => {
            await carregarTela(page, tela.caminho(token), tela.titulo, tema);
            await conferirAxe(page, `${tela.nome} ${l.nome} ${tema}`);
          });
        } finally {
          await ctx.close();
        }
      });
