/**
 * R094 (migrações 20261124002830 e 20261124003080), pelos serviços de verdade: o
 * token de uma sessão apagada ("sair") deixa de valer na API do banco (PostgREST,
 * gancho pre-request) e no Storage (política restritiva), e uma sessão nova da
 * mesma pessoa segue funcionando.
 *
 * A dona da semente entra pela API, lê a loja e, de uma imagem da galeria, assina a
 * URL, baixa e lista; sai (POST /auth/v1/logout?scope=local, que apaga a sessão);
 * repete os mesmos pedidos com o token antigo: a API responde 401 e o Storage recusa
 * assinar e baixar, e não lista. Entra de novo: tudo volta.
 *
 * Desde a 20261124003438 a sessão só LÊ o shop-assets; quem grava e apaga é o
 * servidor. Por isso a imagem entra e sai pela chave de serviço do Supabase local,
 * que nunca é usada nos pedidos que provam a proteção. Gravar com o token antigo
 * está em tests/sql/sessao-revogada-storage.sql: aqui, sessão nenhuma grava.
 *
 * Só fetch do Node (nem page nem request do Playwright): o trace não grava tokens.
 * O Realtime fica fora (o CI sobe sem ele); a prova dele é a de banco
 * (tests/sql/sessao-revogada-realtime-trava.sh).
 */
import { expect, test } from "@playwright/test";
import { assertMutableE2ETarget, requireE2EEnv } from "./support/safety";
import {
  chavePublica,
  sessaoPelaApi,
  urlDoSupabase,
  type SessaoSupabase,
} from "./support/sessao-pela-api";

// PNG de 1x1 px: o menor arquivo que o bucket shop-assets aceita
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const BUCKET = "shop-assets";
// recusa do Storage ou da API: nunca um 5xx (falha do serviço não prova a proteção)
const RECUSA = [400, 401, 403];
// cada chamada tem prazo: uma travada falha sozinha em vez de estourar o tempo do
// teste antes da limpeza. Pior caso: 20 chamadas, com a limpeza
const PRAZO_MS = 10_000;
const buscar: typeof fetch = (entrada, init) =>
  fetch(entrada, { ...init, signal: AbortSignal.timeout(PRAZO_MS) });

test.describe("token de sessão apagada (R094)", () => {
  test("sair invalida o token na API e no Storage; uma sessão nova segue", async () => {
    // só HTTP, sem navegador: uma vez basta, não uma por tamanho de tela
    test.skip(test.info().project.name !== "desktop-chromium", "o spec não usa a página");
    test.setTimeout(20 * PRAZO_MS + 60_000);
    assertMutableE2ETarget("sessao-revogada-api");
    const url = urlDoSupabase();
    const chave = chavePublica();
    const chaveDoServidor = requireE2EEnv("SUPABASE_SERVICE_ROLE_KEY");
    const email = requireE2EEnv("E2E_DONA_EMAIL");
    const senha = requireE2EEnv("E2E_DONA_SENHA");
    const slug = requireE2EEnv("E2E_BOOK_SLUG");
    const cabecalho = (s: SessaoSupabase, extra: Record<string, string> = {}) => ({
      apikey: chave,
      authorization: `Bearer ${s.access_token}`,
      ...extra,
    });
    const lerLoja = (s: SessaoSupabase) =>
      buscar(`${url}/rest/v1/shops?slug=eq.${encodeURIComponent(slug)}&select=id`, {
        headers: cabecalho(s),
      });
    // o preparo e a limpeza, como o app faz: pelo servidor
    const peloServidor = { apikey: chaveDoServidor, authorization: `Bearer ${chaveDoServidor}` };
    const guardar = (caminho: string) =>
      buscar(`${url}/storage/v1/object/${BUCKET}/${caminho}`, {
        method: "POST",
        headers: { ...peloServidor, "content-type": "image/png", "x-upsert": "false" },
        body: PNG,
      });
    const apagar = (caminho: string) =>
      buscar(`${url}/storage/v1/object/${BUCKET}`, {
        method: "DELETE",
        headers: { ...peloServidor, "content-type": "application/json" },
        body: JSON.stringify({ prefixes: [caminho] }),
      });
    const baixar = (s: SessaoSupabase, caminho: string) =>
      buscar(`${url}/storage/v1/object/authenticated/${BUCKET}/${caminho}`, {
        headers: cabecalho(s),
      });
    const assinar = (s: SessaoSupabase, caminho: string) =>
      buscar(`${url}/storage/v1/object/sign/${BUCKET}/${caminho}`, {
        method: "POST",
        headers: cabecalho(s, { "content-type": "application/json" }),
        body: JSON.stringify({ expiresIn: 60 }),
      });
    // só os arquivos desta prova (o sufixo sorteado): a resposta não depende de
    // quantos arquivos a galeria da dona tem
    const listar = async (
      quem: Record<string, string>,
      pasta: string,
      busca: string,
    ): Promise<{ status: number; nomes: string[] }> => {
      const r = await buscar(`${url}/storage/v1/object/list/${BUCKET}`, {
        method: "POST",
        headers: { ...quem, "content-type": "application/json" },
        body: JSON.stringify({ prefix: pasta, search: busca, limit: 100 }),
      });
      if (!r.ok) return { status: r.status, nomes: [] };
      const itens = (await r.json()) as Array<{ name?: unknown }>;
      return { status: r.status, nomes: itens.map((i) => String(i.name)) };
    };
    const sair = (s: SessaoSupabase) =>
      buscar(`${url}/auth/v1/logout?scope=local`, { method: "POST", headers: cabecalho(s) });

    const antiga = await sessaoPelaApi(email, senha, { fetch: buscar });
    // a sessão antiga sai sempre, caia o teste onde cair (preparo, cenário ou limpeza)
    try {
      const resposta = await lerLoja(antiga);
      expect(resposta.status, "a dona lê a própria loja com a sessão viva").toBe(200);
      const [loja] = (await resposta.json()) as Array<{ id: string }>;
      expect(loja?.id, "a loja da semente existe").toMatch(/^[0-9a-f-]{36}$/);
      const pasta = `gallery/${loja!.id}`;
      const sufixo = `r094-${crypto.randomUUID()}`;
      const nome = `${sufixo}.png`;
      const caminho = `${pasta}/${nome}`;

      let falha: unknown = null;
      // a saída da sessão nova é conferida com a limpeza: falhar nela não esconde
      // a falha do cenário, nem passa em silêncio quando o cenário passou
      let saidaDaNova: number | null = null;
      try {
        expect((await guardar(caminho)).status, "o servidor guarda a imagem").toBe(200);
        expect((await assinar(antiga, caminho)).status, "URL assinada com a sessão viva").toBe(200);
        expect((await baixar(antiga, caminho)).status, "imagem com a sessão viva").toBe(200);
        const antes = await listar(cabecalho(antiga), pasta, sufixo);
        expect(antes.status, "listagem com a sessão viva").toBe(200);
        expect(antes.nomes, "a imagem aparece na listagem").toContain(nome);

        expect((await sair(antiga)).status, "o Auth apaga a sessão").toBe(204);

        expect((await lerLoja(antiga)).status, "a API recusa o token da sessão apagada").toBe(401);
        expect(RECUSA, "o Storage não assina mais").toContain(
          (await assinar(antiga, caminho)).status,
        );
        expect(RECUSA, "o Storage não entrega mais a imagem").toContain(
          (await baixar(antiga, caminho)).status,
        );
        // a política esconde as linhas: a listagem responde sem a imagem (ou recusa)
        const depois = await listar(cabecalho(antiga), pasta, sufixo);
        expect([200, ...RECUSA], "a listagem não falha no serviço").toContain(depois.status);
        expect(depois.nomes, "o Storage não lista mais a imagem").not.toContain(nome);

        // a mesma imagem, com uma sessão válida: a recusa era do token, não do arquivo
        const nova = await sessaoPelaApi(email, senha, { fetch: buscar });
        try {
          expect((await lerLoja(nova)).status, "uma sessão nova lê a loja").toBe(200);
          expect((await assinar(nova, caminho)).status, "uma sessão nova assina").toBe(200);
          expect((await baixar(nova, caminho)).status, "uma sessão nova baixa").toBe(200);
          const comNova = await listar(cabecalho(nova), pasta, sufixo);
          expect(comNova.status, "listagem com a sessão nova").toBe(200);
          expect(comNova.nomes, "a imagem segue na galeria").toContain(nome);
        } finally {
          saidaDaNova = await sair(nova).then(
            (r) => r.status,
            () => 0,
          );
        }
      } catch (erro) {
        falha = erro;
      }

      // a imagem sai sempre, e a limpeza é conferida (sem sujeira na galeria da dona
      // nem sessão viva no Auth). Um erro da limpeza nunca esconde a falha do
      // cenário: com as duas, a do cenário sobe e a da limpeza vai para o log
      let apagou = 0;
      let sobrou = true;
      let listou = 0;
      let erroDaLimpeza: unknown = null;
      try {
        apagou = (await apagar(caminho)).status;
        // só uma listagem que respondeu 200 prova que o arquivo saiu
        const conferida = await listar(peloServidor, pasta, sufixo);
        listou = conferida.status;
        sobrou = conferida.nomes.includes(nome);
      } catch (erro) {
        erroDaLimpeza = erro;
      }
      const limpezaIncompleta =
        erroDaLimpeza !== null ||
        apagou !== 200 ||
        listou !== 200 ||
        sobrou ||
        (saidaDaNova !== null && saidaDaNova !== 204);
      if (limpezaIncompleta) {
        // só números e a mensagem: o objeto do erro pode levar trecho da resposta
        const motivo =
          erroDaLimpeza === null
            ? "nenhum erro lançado"
            : erroDaLimpeza instanceof Error
              ? erroDaLimpeza.message
              : String(erroDaLimpeza);
        console.error(
          `limpeza de ${BUCKET}/${caminho} incompleta: apagar ${apagou}, listar ${listou}, sobrou ${sobrou}, saída da sessão nova ${saidaDaNova}; erro: ${motivo}`,
        );
      }
      if (falha) throw falha;
      if (erroDaLimpeza) throw erroDaLimpeza;
      expect(apagou, `apagar ${BUCKET}/${caminho}`).toBe(200);
      expect(listou, `conferir ${BUCKET}/${pasta} depois de apagar`).toBe(200);
      expect(sobrou, `${BUCKET}/${caminho} ficou na galeria`).toBe(false);
      expect(saidaDaNova, "a sessão nova sai").toBe(204);
    } finally {
      await sair(antiga).catch(() => undefined);
    }
  });
});
