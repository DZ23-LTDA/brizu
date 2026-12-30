import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * R66, fatia 3: enviar, conferir e guardar a nota da comanda. Emissor falso (fetch trocado), cofre de verdade.
 * Dois cliques, papéis, valor e recusas são do banco (tests/sql/nota-da-comanda.sql).
 */
const m = vi.hoisted(() => ({ rpc: vi.fn(), presa: vi.fn(), registro: [] as unknown[] }));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: (nome: string, args: unknown) =>
      nome === "get_vault_secret"
        ? Promise.resolve({ data: "chave-mestra-de-teste", error: null })
        : m.rpc(nome, args),
  },
}));
vi.mock("@/lib/fiscal/aviso-da-chave.server", () => ({ avisarDonaDoParado: m.presa }));
vi.mock("@/lib/config/publico", () => ({ origemDoSite: () => "https://brizu.teste.invalid" }));
vi.mock("@/lib/infra/logger", () => {
  const anota = (...a: unknown[]) => void m.registro.push(a);
  return { logger: { info: anota, warn: anota, error: anota, debug: anota } };
});

const {
  baixarPdfDoMotor,
  baixarXmlDoMotor,
  cancelarNoMotor,
  emitirNoMotor,
  numeroDaNota,
  xmlEhDeNota,
} = await import("@/lib/fiscal/motor-brizu-nota.server");
const { rodarNotasFiscais } = await import("@/lib/fiscal/rotina-das-notas.server");
const { cadastrarAvisoNoEmissor, enderecoDoAviso, receberAvisoDaNota } =
  await import("@/lib/fiscal/aviso-do-emissor.server");
const { abrirChave, fecharChave } = await import("@/lib/fiscal/cofre-do-emissor.server");
const { cpfValido, documentoDaNota, podePedirNota } = await import("@/lib/fiscal/nota");

const LOJA = "11111111-1111-4111-8111-111111111111";
const NOTA = "22222222-2222-4222-8222-222222222222";
const RESERVA = "33333333-3333-4333-8333-333333333333";
const NO_EMISSOR = "44444444-4444-4444-8444-444444444444";
const REFERENCIA = "55555555-5555-4555-8555-555555555555";
const CHAVE = "onb_teste_ABCDEFGHIJKLMNOP_7890";
const MOTOR = "https://motor.teste.invalid";
const ENVIO = "/v1/integracoes/brizu/atendimentos";
const CONSULTA = `/v1/emissoes/${NO_EMISSOR}`;
const DO_BRIZU = { emissor: "motor_brizu", ambiente: "homologacao" };
const PEDIDO = {
  id: NOTA,
  valorCentavos: 7205,
  descricao: "Corte",
  dia: "2026-12-26",
  documento: null as string | null,
  nome: null as string | null,
  idNoEmissor: null as string | null,
};

type Resposta = { status?: number; corpo?: unknown; cabecalhos?: Record<string, string> } | Error;
const pedidos: Array<{ metodo: string; caminho: string; corpo: Record<string, unknown> | null }> =
  [];
/** com que chave cada pedido foi feito */
const chaves: string[] = [];
/** o motor falso: por método e caminho; lista = uma resposta por vez; função = conforme a chave */
function motor(respostas: Record<string, Resposta | Resposta[] | ((chave: string) => Resposta)>) {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const caminho = new URL(url).pathname;
    const metodo = init.method ?? "GET";
    pedidos.push({ metodo, caminho, corpo: init.body ? JSON.parse(String(init.body)) : null });
    const achado = respostas[`${metodo} ${caminho}`];
    const chave = String(new Headers(init.headers).get("x-api-key"));
    chaves.push(chave);
    const r =
      typeof achado === "function"
        ? achado(chave)
        : Array.isArray(achado)
          ? achado.shift()
          : achado;
    if (!r) throw new Error(`caminho inesperado ${metodo} ${caminho}`);
    if (r instanceof Error) throw r;
    const corpo = typeof r.corpo === "string" ? r.corpo : JSON.stringify(r.corpo ?? {});
    return new Response(corpo, { status: r.status ?? 200, headers: r.cabecalhos });
  });
}
const emitir = (p: Partial<typeof PEDIDO> = {}) => emitirNoMotor(MOTOR, CHAVE, { ...PEDIDO, ...p });

beforeEach(() => {
  pedidos.length = 0;
  chaves.length = 0;
  m.registro = [];
  m.presa.mockReset().mockResolvedValue(true);
  m.rpc.mockReset().mockResolvedValue({ data: null, error: null });
  vi.stubEnv("MOTOR_FISCAL_URL", MOTOR);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("emitir no motor", () => {
  it("manda a referência da nota, o valor exato em texto e nada do cliente que não informou", async () => {
    motor({
      [`POST ${ENVIO}`]: { status: 201, corpo: { invoice_id: NO_EMISSOR, status: "authorized" } },
    });
    expect(await emitir()).toMatchObject({ resposta: "emitida", idNoEmissor: NO_EMISSOR });
    expect(pedidos[0]!.corpo).toEqual({
      evento_id: NOTA,
      valor: "72.05",
      servico: "Corte",
      competencia: "2026-12",
      data_competencia: "2026-12-26",
    });
    await emitir({ documento: "52998224725", nome: "Bia" }).catch(() => null);
    expect(pedidos[1]!.corpo).toMatchObject({
      cliente: { nome: "Bia", documento: "52998224725" },
    });
  });

  it("o texto vai como foi escrito, sem caractere de controle: quem monta o XML é o motor", async () => {
    motor({
      [`POST ${ENVIO}`]: { status: 201, corpo: { invoice_id: NO_EMISSOR, status: "authorized" } },
    });
    await emitir({
      descricao: "Corte\u0000 & barba\r\n<teste>\u0007 \ud800 \uffff",
      documento: "52998224725",
      nome: "Bia\tD'Ávila 💈",
    });
    expect(pedidos[0]!.corpo).toMatchObject({
      servico: "Corte & barba <teste>",
      cliente: { nome: "Bia D'Ávila 💈" },
    });
  });

  it.each<[string, Resposta, string, string | null]>([
    ["queda de rede", new Error("rede"), "incerta", "sem_resposta"],
    ["500", { status: 500 }, "incerta", "sem_resposta"],
    ["409", { status: 409 }, "incerta", "resposta_estranha"],
    [
      "422 ambíguo",
      { status: 422, corpo: { detail: { motivo: "ambiguo" } } },
      "incerta",
      "resposta_estranha",
    ],
    ["422 sem motivo", { status: 422, corpo: "<html>" }, "incerta", "resposta_estranha"],
    ["200 ilegível", { corpo: "<html>" }, "incerta", "resposta_estranha"],
    ["autorizada sem o id", { corpo: { status: "authorized" } }, "incerta", "resposta_estranha"],
    ["429", { status: 429 }, "repetir", "sem_resposta"],
    ["401", { status: 401 }, "falta_configurar", "chave_recusada"],
    ["403", { status: 403 }, "falta_configurar", "conta_parada"],
    [
      "sem certificado",
      { status: 422, corpo: { codigo: "CERTIFICADO_AUSENTE" } },
      "falta_configurar",
      "certificado",
    ],
    [
      "sem cadastro",
      { status: 422, corpo: { detail: { motivo: "tenant_sem_pre_requisito" } } },
      "falta_configurar",
      "falta_cadastro",
    ],
    [
      "órgão recusou",
      { status: 422, corpo: { detail: { motivo: "rejeicao" } } },
      "recusada",
      "orgao_recusou",
    ],
  ])("%s", async (_nome, resposta, esperada, motivo) => {
    motor({ [`POST ${ENVIO}`]: resposta });
    expect(await emitir()).toMatchObject({ resposta: esperada, motivo });
  });

  it("respeita a espera pedida e tira o CPF do texto para o contador", async () => {
    motor({ [`POST ${ENVIO}`]: { status: 429, cabecalhos: { "retry-after": "90" } } });
    expect((await emitir()).esperaSegundos).toBe(90);
    motor({
      [`POST ${ENVIO}`]: {
        status: 422,
        corpo: { detail: { motivo: "rejeicao", mensagem: "CPF 529.982.247-25 inválido" } },
      },
    });
    expect((await emitir()).detalhe).toBe("CPF [CPF] inválido");
  });

  it.each([
    "11.222.333/0001-81",
    "11222333000181",
    "11 222 333 0001 81",
    "12.ABC.345/01DE-35",
    "12abc34501de35",
  ])("tira o CNPJ %s do texto para o contador", async (cnpj) => {
    const mensagem = `tomador ${cnpj} inválido`;
    motor({
      [`POST ${ENVIO}`]: { status: 422, corpo: { detail: { motivo: "rejeicao", mensagem } } },
    });
    expect((await emitir()).detalhe).toBe("tomador [CNPJ] inválido");
  });

  it("com o id em mãos pergunta antes; só reenvia o que o emissor não autorizou", async () => {
    motor({ [`GET ${CONSULTA}`]: { corpo: { id: NO_EMISSOR, status: "authorized" } } });
    expect((await emitir({ idNoEmissor: NO_EMISSOR })).resposta).toBe("emitida");
    motor({
      [`GET ${CONSULTA}`]: { corpo: { id: NO_EMISSOR, status: "processing" } },
      [`POST ${CONSULTA}/reconciliar`]: { corpo: { id: NO_EMISSOR, status: "authorized" } },
    });
    expect((await emitir({ idNoEmissor: NO_EMISSOR })).resposta).toBe("emitida");
    motor({ [`GET ${CONSULTA}`]: { status: 500 } });
    expect((await emitir({ idNoEmissor: NO_EMISSOR })).resposta).toBe("incerta");
    expect(pedidos.filter((p) => p.caminho === ENVIO)).toEqual([]);
  });

  it("só guarda XML que é XML e PDF que é PDF", async () => {
    motor({
      [`GET ${CONSULTA}`]: [
        { corpo: { xml_autorizado: "<NFSe></NFSe>" } },
        { corpo: {} },
        { corpo: { xml_autorizado: "<html><NFSe></NFSe></html>" } },
      ],
      [`GET ${CONSULTA}/danfse`]: [{ corpo: "%PDF-1.7 x" }, { corpo: "<html>" }],
    });
    expect(await baixarXmlDoMotor(MOTOR, CHAVE, NO_EMISSOR)).toBe("<NFSe></NFSe>");
    expect(await baixarXmlDoMotor(MOTOR, CHAVE, NO_EMISSOR)).toBeNull();
    expect(await baixarXmlDoMotor(MOTOR, CHAVE, NO_EMISSOR)).toBeNull();
    expect(await baixarPdfDoMotor(MOTOR, CHAVE, NO_EMISSOR)).toBe(
      Buffer.from("%PDF-1.7 x").toString("base64"),
    );
    expect(await baixarPdfDoMotor(MOTOR, CHAVE, NO_EMISSOR)).toBeNull();
    expect(await baixarPdfDoMotor(MOTOR, CHAVE, "../me")).toBeNull();
  });
});

describe("a rotina", () => {
  const linha = async (id = NOTA, loja = LOJA) => ({
    id,
    reserva: RESERVA,
    shop_id: LOJA,
    estado: "enviando",
    ...DO_BRIZU,
    chave_cifrada: await fecharChave({ loja, ...DO_BRIZU }, CHAVE),
    valor_centavos: 7205,
    descricao: "Corte",
    dia_do_servico: "2026-12-26",
    cpf_ou_cnpj: "52998224725",
    nome_na_nota: "Bia",
    id_no_emissor: null,
  });
  const banco = (notas: unknown[], presas = { quantas: 0, avisar: [] as string[] }) =>
    m.rpc.mockImplementation(async (nome: string) => ({
      data: nome === "brizu_notas_reservar" ? notas : nome === "brizu_notas_presas" ? presas : null,
      error: null,
    }));
  const resultados = () =>
    m.rpc.mock.calls.filter(([n]) => n === "brizu_nota_resultado").map(([, a]) => a);

  it("envia e grava com a reserva; nem a chave nem o CPF vão para o registro", async () => {
    motor({ [`POST ${ENVIO}`]: new Error(`rede ${CHAVE}`) });
    banco([await linha()]);
    expect(await rodarNotasFiscais()).toEqual({
      feitas: 1,
      falhas: 0,
      presas: 0,
      cancelamentosSemDefinicao: 0,
    });
    expect(resultados()).toEqual([
      expect.objectContaining({ _id: NOTA, _reserva: RESERVA, _resposta: "incerta" }),
    ]);
    expect(JSON.stringify(m.registro)).not.toMatch(/onb_teste|52998224725/);
  });

  it("chave de outro estabelecimento não abre: nada sai", async () => {
    motor({});
    banco([await linha(NOTA, REFERENCIA)]);
    await rodarNotasFiscais();
    expect(pedidos).toEqual([]);
    expect(resultados()[0]).toMatchObject({ _resposta: "repetir" });
  });

  describe("a chave da nota e a de hoje, do mesmo CNPJ", () => {
    const HOJE = "onb_teste_hoje";
    const comAsDuas = async () => ({
      ...(await linha()),
      chave_atual: await fecharChave({ loja: LOJA, ...DO_BRIZU }, HOJE),
    });

    it("a da nota responde: a de hoje não é usada, nem quando fica a dúvida", async () => {
      for (const resposta of [
        { corpo: { status: "authorized", invoice_id: NO_EMISSOR } },
        { status: 500 },
        { status: 403 },
        new Error("rede"),
      ]) {
        chaves.length = 0;
        motor({ [`POST ${ENVIO}`]: resposta });
        banco([await comAsDuas()]);
        await rodarNotasFiscais();
        expect(chaves).toEqual([CHAVE]);
      }
    });

    it("o emissor recusou a da nota: vale o que ele diz à de hoje", async () => {
      motor({
        [`POST ${ENVIO}`]: (chave) =>
          chave === HOJE
            ? { corpo: { status: "authorized", invoice_id: NO_EMISSOR } }
            : { status: 401 },
      });
      banco([await comAsDuas()]);
      await rodarNotasFiscais();
      expect(chaves).toEqual([CHAVE, HOJE]);
      expect(resultados()).toEqual([expect.objectContaining({ _resposta: "emitida" })]);
    });

    it("sem a de hoje, a recusa é a resposta", async () => {
      motor({ [`POST ${ENVIO}`]: { status: 401 } });
      banco([{ ...(await linha()), chave_atual: null }]);
      await rodarNotasFiscais();
      expect(chaves).toEqual([CHAVE]);
      expect(resultados()[0]).toMatchObject({ _motivo: "chave_recusada" });
    });

    it("arquivo que a da nota não traz vem pela de hoje", async () => {
      motor({
        [`GET ${CONSULTA}`]: (chave) =>
          chave === HOJE
            ? { corpo: { xml_autorizado: "<NFSe><nNFSe>9</nNFSe></NFSe>" } }
            : { status: 401 },
      });
      const nota = { ...(await comAsDuas()), id_no_emissor: NO_EMISSOR };
      m.rpc.mockImplementation(async (nome: string) => ({
        data: nome === "brizu_notas_a_baixar" ? [{ ...nota, falta_xml: true }] : null,
        error: null,
      }));
      await rodarNotasFiscais();
      expect(m.rpc.mock.calls.find(([n]) => n === "brizu_nota_guardar")?.[1]).toMatchObject({
        _numero: "9",
      });
    });

    it("arquivo cuja chave não abre: acusa, sem ficar em silêncio", async () => {
      motor({});
      const nota = { ...(await linha(NOTA, REFERENCIA)), id_no_emissor: NO_EMISSOR };
      m.rpc.mockImplementation(async (nome: string) => ({
        data: nome === "brizu_notas_a_baixar" ? [{ ...nota, falta_xml: true }] : null,
        error: null,
      }));
      expect((await rodarNotasFiscais()).falhas).toBe(1);
      expect(chaves).toEqual([]);
    });
  });

  it("XML e PDF: guardados, nada a acusar; o banco não gravou, acusa", async () => {
    const XML = "<NFSe><infNFSe><nNFSe>1234</nNFSe></infNFSe></NFSe>";
    const respostas = () => ({
      [`GET ${CONSULTA}`]: { corpo: { xml_autorizado: XML } },
      [`GET ${CONSULTA}/danfse`]: { corpo: "%PDF-1.7 x" },
    });
    const emitida = { ...(await linha()), id_no_emissor: NO_EMISSOR, falta_xml: true };
    const guardando = (erro: { code: string } | null) =>
      m.rpc.mockImplementation(async (nome: string) => ({
        data: nome === "brizu_notas_a_baixar" ? [{ ...emitida, falta_pdf: true }] : null,
        error: nome === "brizu_nota_guardar" ? erro : null,
      }));
    motor(respostas());
    guardando(null);
    expect((await rodarNotasFiscais()).falhas).toBe(0);
    expect(m.rpc.mock.calls.find(([n]) => n === "brizu_nota_guardar")?.[1]).toMatchObject({
      _id: NOTA,
      _xml: XML,
      _numero: "1234",
      _pdf_base64: Buffer.from("%PDF-1.7 x").toString("base64"),
    });
    motor(respostas());
    guardando({ code: "57014" });
    expect((await rodarNotasFiscais()).falhas).toBe(1);
  });

  it.each([
    ["<ns:nNFSe> 77 </ns:nNFSe>", "77"],
    ["<nNFSe>0012</nNFSe>", "0012"],
    ["<nfse/>", null],
    ["<nNFSe>12a</nNFSe>", null],
    ["<nNFSe></nNFSe>", null],
    [`<nNFSe>${"9".repeat(16)}</nNFSe>`, null],
    ["<!--<nNFSe>1</nNFSe>--><nNFSe>2</nNFSe>", "2"],
    ["<!--<nNFSe>1</nNFSe>-->", null],
    ["<x><![CDATA[<nNFSe>1</nNFSe>]]></x>", null],
    ["<nNFSe><![CDATA[7]]>1</nNFSe>", null],
    ["<NFSe><!-- <nNFSe>123</nNFSe></NFSe>", null],
    ["<a:nNFSe>123</b:nNFSe>", null],
    ["<nNFSe>1</nNFSe><nNFSe>2</nNFSe>", null],
    ["<nNFSe>1<b/></nNFSe><xnNFSe>5</xnNFSe>", null],
  ])("número da nota em %s", (xml, numero) => {
    expect(numeroDaNota(xml)).toBe(numero);
  });

  it.each([
    ["<NFSe versao='1.01'><infNFSe/></NFSe>", true],
    ['\uFEFF<?xml version="1.0" encoding="UTF-8"?>\n<NFSe xmlns="x"></NFSe>\n', true],
    ['<?xml version="1.0"?><!-- emitido por <x> --><?y z?><ns2:CompNfse></ns2:CompNfse>', true],
    ["<html><NFSe></NFSe></html>", false],
    ['<?xml version="1.0"?><!DOCTYPE html><html></html>', false],
    ["<!-- <NFSe> --><html></html><!-- </NFSe> -->", false],
    ["<NFSe><infNFSe>", false],
    ["<NFSe><![CDATA[a <!-- b]]></NFSe>", true],
    ["<NFSe><!-- a <![CDATA[ b --></NFSe>", true],
    ["<NFSe><![CDATA[sem fim </NFSe>", false],
    ["<NFSe><!-- sem fim </NFSe>", false],
    ["<NFSe ", false],
    ["<nfse></nfse>", false],
    ["<NFSeCancelada></NFSeCancelada>", false],
    ["%PDF-1.7", false],
    ["", false],
  ])("XML de nota: %s", (xml, eh) => {
    expect(xmlEhDeNota(xml)).toBe(eh);
  });

  it("motor desligado: nem reserva", async () => {
    vi.stubEnv("MOTOR_FISCAL_URL", "");
    banco([await linha()]);
    await rodarNotasFiscais();
    expect(m.rpc.mock.calls.map(([n]) => n)).toEqual([
      "brizu_notas_presas",
      // o pedido de cancelamento vence mesmo com o motor desligado
      "brizu_cancelamentos_sem_definicao",
    ]);
  });

  it("nota presa: avisa a dona, acusa no retorno e só dá o aviso por feito se o e-mail saiu", async () => {
    const feitos = () => m.rpc.mock.calls.filter(([n]) => n === "brizu_nota_presa_avisada");
    motor({});
    banco([], { quantas: 2, avisar: [LOJA] });
    m.presa.mockResolvedValueOnce(false);
    expect((await rodarNotasFiscais()).presas).toBe(2);
    expect(m.presa).toHaveBeenCalledExactlyOnceWith(LOJA, "nota");
    expect(feitos()).toEqual([]);
    await rodarNotasFiscais();
    expect(feitos()).toEqual([["brizu_nota_presa_avisada", { _shop_id: LOJA }]]);
  });
});

describe("cancelar no motor", () => {
  const POST = `POST ${CONSULTA}/cancelamento`;
  const VALE = { corpo: { status: "authorized" } };
  const cancelar = (explicacao = "O cliente não veio no horário") =>
    cancelarNoMotor(MOTOR, CHAVE, {
      idNoEmissor: NO_EMISSOR,
      razao: "nao_prestado",
      explicacao,
    });
  it("a explicação em várias linhas vai numa só", async () => {
    motor({
      [`GET ${CONSULTA}`]: VALE,
      [`POST ${CONSULTA}/cancelamento`]: { corpo: { status: "cancelled" } },
    });
    await cancelar("Não veio.\nRemarcou\u0000 depois");
    expect(pedidos.at(-1)!.corpo).toMatchObject({ x_motivo: "Não veio. Remarcou depois" });
  });

  const orgao = (tipo: string, codigo: string | null, incerto = false) => ({
    status: 502,
    corpo: {
      detail: {
        tipo,
        resumo: "resumo",
        mensagens: codigo ? [{ codigo, descricao: "Texto para 529.982.247-25" }] : [],
        pode_ter_sido_processada: incerto,
      },
    },
  });

  it("pergunta antes e manda o motivo no código do órgão", async () => {
    motor({ [`GET ${CONSULTA}`]: VALE, [POST]: { corpo: { status: "cancelled" } } });
    expect((await cancelar()).resposta).toBe("cancelada");
    expect(pedidos.map((p) => p.metodo)).toEqual(["GET", "POST"]);
    expect(pedidos[1]!.corpo).toEqual({
      c_motivo: "2",
      x_motivo: "O cliente não veio no horário",
    });
  });

  it("já cancelada no emissor: não manda outro pedido", async () => {
    motor({ [`GET ${CONSULTA}`]: { corpo: { status: "cancelled" } } });
    expect((await cancelar()).resposta).toBe("cancelada");
    expect(pedidos.map((p) => p.metodo)).toEqual(["GET"]);
  });

  it.each<[string, Resposta, string]>([
    ["rede", new Error("rede"), "sem_resposta"],
    ["404", { status: 404 }, "sem_resposta"],
    ["chave recusada", { status: 401 }, "chave_recusada"],
    ["conta parada", { status: 403 }, "conta_parada"],
    ["estado desconhecido", { corpo: { status: "processing" } }, "resposta_estranha"],
  ])("sem saber da nota (%s), nem pede", async (_, resposta, motivo) => {
    motor({ [`GET ${CONSULTA}`]: resposta });
    expect(await cancelar()).toMatchObject({ resposta: "incerta", motivo });
    expect(pedidos.map((p) => p.metodo)).toEqual(["GET"]);
  });

  it.each<[string, Resposta, string, string | null]>([
    ["queda no meio", new Error("rede"), "incerta", "sem_resposta"],
    ["500", { status: 500 }, "incerta", "sem_resposta"],
    [
      "200 sem dizer cancelada",
      { corpo: { status: "authorized" } },
      "incerta",
      "resposta_estranha",
    ],
    ["outro pedido na rede", { status: 409, corpo: { detail: { codigo: "X" } } }, "incerta", null],
    ["409 com a nota valendo", { status: 409, corpo: { detail: "nao" } }, "recusada", "impedida"],
    ["403", { status: 403 }, "recusada", "conta_parada"],
    ["422", { status: 422, corpo: { detail: "x" } }, "recusada", "dado_recusado"],
    ["prazo", orgao("rejeicao", "E0822"), "fora_do_prazo", null],
    ["órgão recusou", orgao("rejeicao", "E0001"), "recusada", "orgao_recusou"],
    ["certificado", orgao("autenticacao", null), "recusada", "certificado"],
    ["prazo, mas pode ter ido", orgao("rejeicao", "E0822", true), "incerta", "sem_resposta"],
    ["órgão fora do ar", orgao("indisponivel", null), "incerta", "sem_resposta"],
    ["tipo desconhecido", orgao("novidade", null), "incerta", "sem_resposta"],
  ])("%s", async (_, resposta, esperado, motivo) => {
    motor({ [`GET ${CONSULTA}`]: VALE, [POST]: resposta });
    const d = await cancelar();
    expect(d).toMatchObject({ resposta: esperado, motivo });
    expect(d.detalhe ?? "").not.toMatch(/529\.982|E0/);
  });

  it("409 porque já estava cancelada: vale como cancelada", async () => {
    motor({
      [`GET ${CONSULTA}`]: [VALE, { corpo: { status: "cancelled" } }],
      [POST]: { status: 409, corpo: { detail: "ja cancelada" } },
    });
    expect((await cancelar()).resposta).toBe("cancelada");
  });

  it("a rotina grava com a reserva, põe só o código no registro e avisa quando ficou sem definição", async () => {
    const chave_cifrada = await fecharChave({ loja: LOJA, ...DO_BRIZU }, CHAVE);
    const c = {
      id: NOTA,
      reserva: RESERVA,
      shop_id: LOJA,
      ...DO_BRIZU,
      chave_cifrada,
      id_no_emissor: NO_EMISSOR,
      razao: "erro",
      explicacao: "Explicação que cita a Bia",
    };
    m.rpc.mockImplementation(async (nome: string) => ({
      data:
        nome === "brizu_cancelamentos_reservar"
          ? [c]
          : nome === "brizu_cancelamentos_sem_definicao"
            ? { quantas: 1, avisar: [LOJA] }
            : null,
      error: null,
    }));
    motor({ [`GET ${CONSULTA}`]: VALE, [POST]: orgao("rejeicao", "E0822") });
    expect(await rodarNotasFiscais()).toMatchObject({ falhas: 0, cancelamentosSemDefinicao: 1 });
    const chamada = (n: string) => m.rpc.mock.calls.find(([x]) => x === n)?.[1];
    expect(chamada("brizu_cancelamento_resultado")).toMatchObject({
      _id: NOTA,
      _reserva: RESERVA,
      _resposta: "fora_do_prazo",
    });
    expect(m.presa).toHaveBeenCalledExactlyOnceWith(LOJA, "cancelamento");
    expect(chamada("brizu_cancelamento_avisado")).toEqual({ _shop_id: LOJA });
    expect(JSON.stringify(m.registro)).toContain("E0822");
    // o banco respondeu que a reserva já não valia: fica no registro
    expect(JSON.stringify(m.registro)).toContain("chegou tarde");
    expect(JSON.stringify(m.registro)).not.toMatch(/Bia|onb_teste|529\.982/);
  });
});

describe("o aviso do emissor", () => {
  const CRU = "a1".repeat(32);
  const SEGREDO = `whsec_${Buffer.from(CRU).toString("base64")}`;
  const aviso = (o: { corpo?: string; quando?: number; assina?: string } = {}) => {
    const corpo = o.corpo ?? '{"evento":"nfse.autorizada"}';
    const quando = String(o.quando ?? Math.floor(Date.now() / 1000));
    const mac = createHmac("sha256", o.assina ?? CRU).update(`msg_1.${quando}.${corpo}`);
    return new Request("https://brizu.teste.invalid/x", {
      method: "POST",
      body: corpo,
      headers: {
        "webhook-id": "msg_1",
        "webhook-timestamp": quando,
        "webhook-signature": `v1,${mac.digest("base64")}`,
      },
    });
  };
  const comSegredo = async (loja = LOJA) => {
    const segredo_cifrado = await fecharChave(
      enderecoDoAviso(loja, DO_BRIZU.emissor, DO_BRIZU.ambiente),
      SEGREDO,
    );
    m.rpc.mockImplementation(async (nome: string) => ({
      data:
        nome === "brizu_emissor_aviso_segredo"
          ? [{ shop_id: LOJA, ...DO_BRIZU, segredo_cifrado }]
          : null,
      error: null,
    }));
  };
  const conferidas = () => m.rpc.mock.calls.filter(([n]) => n === "brizu_notas_conferir_ja");
  const receber = async (r: Request, ref = REFERENCIA) => (await receberAvisoDaNota(r, ref)).status;

  it("assinado: só adianta a conferência; repetido, faz o mesmo", async () => {
    await comSegredo();
    expect(await receber(aviso())).toBe(204);
    expect(await receber(aviso())).toBe(204);
    expect(conferidas()).toEqual([
      ["brizu_notas_conferir_ja", { _shop_id: LOJA }],
      ["brizu_notas_conferir_ja", { _shop_id: LOJA }],
    ]);
  });

  it("forjado, velho, de endereço desconhecido, com segredo alheio ou enorme: nada muda", async () => {
    await comSegredo();
    expect(await receber(aviso({ assina: "outro" }))).toBe(401);
    expect(await receber(aviso({ quando: Math.floor(Date.now() / 1000) - 3600 }))).toBe(401);
    expect(await receber(aviso(), "nao-e-uuid")).toBe(401);
    expect(await receber(aviso({ corpo: "x".repeat(70_000) }))).toBe(413);
    await comSegredo(NOTA);
    expect(await receber(aviso())).toBe(401);
    m.rpc.mockResolvedValue({ data: [], error: null });
    expect(await receber(aviso())).toBe(401);
    expect(conferidas()).toEqual([]);
  });

  const cadastrar = () =>
    cadastrarAvisoNoEmissor({
      origem: MOTOR,
      chave: CHAVE,
      loja: LOJA,
      quem: "dona",
      ...DO_BRIZU,
      versao: RESERVA,
    });

  it("cadastra o endereço, e o segredo guardado confere o que o motor assina", async () => {
    motor({
      "GET /v1/me/webhook": { corpo: { url: null } },
      "POST /v1/me/webhook": { corpo: { segredo: CRU } },
    });
    await cadastrar();
    const args = m.rpc.mock.calls[0]![1] as Record<string, string>;
    expect(pedidos[1]!.corpo).toEqual({
      url: `https://brizu.teste.invalid/api/public/nota-avisada/${args._referencia}`,
      rotacionar_segredo: true,
    });
    const endereco = enderecoDoAviso(LOJA, DO_BRIZU.emissor, DO_BRIZU.ambiente);
    expect(await abrirChave(endereco, args._segredo_cifrado!)).toBe(SEGREDO);
    expect(await abrirChave({ loja: LOJA, ...DO_BRIZU }, args._segredo_cifrado!)).toBeNull();
    expect(JSON.stringify(m.registro)).not.toContain(CRU);
  });

  it("não troca o endereço de outro sistema, e emissor fora do ar não atrapalha", async () => {
    motor({ "GET /v1/me/webhook": { corpo: { url: "https://erp.teste.invalid/x" } } });
    await cadastrar();
    motor({ "GET /v1/me/webhook": new Error("rede") });
    await cadastrar();
    expect(pedidos.every((p) => p.metodo === "GET")).toBe(true);
    expect(m.rpc).not.toHaveBeenCalled();
  });
});

describe("a tela", () => {
  it("CPF e CNPJ: só os que existem", () => {
    expect(cpfValido("52998224725")).toBe(true);
    expect(cpfValido("11111111111")).toBe(false);
    expect(documentoDaNota("529.982.247-25")).toBe("52998224725");
    expect(documentoDaNota("11.222.333/0001-81")).toBe("11222333000181");
    expect(documentoDaNota("529.982.247-26")).toBeNull();
    expect(documentoDaNota("")).toBeNull();
  });

  it("nota em dúvida, a caminho ou emitida não deixa pedir outra", () => {
    const com = (estado: Parameters<typeof nota>[0]) => podePedirNota(nota(estado));
    expect(["na_fila", "enviando", "conferindo", "emitida"].map((e) => com(e as never))).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(
      ["recusada", "cancelada", "falta_configurar", "emissor_fora"].map((e) => com(e as never)),
    ).toEqual([true, true, true, true]);
  });
});

function nota(estado: import("@/lib/fiscal/nota").EstadoDaNota) {
  return {
    usaEmissor: true,
    recusa: null,
    valorCentavos: 7205,
    dinheiroVoltou: false,
    podeCancelar: false,
    cancelamentoAberto: false,
    canceladas: [],
    nota: {
      estado,
      motivo: null,
      detalhe: null,
      deTeste: true,
      valorCentavos: 7205,
      mudouEm: "2026-12-26T10:00:00Z",
      id: "n1",
      numero: null,
      temXml: false,
      temPdf: false,
      cancelamento: null,
    },
  };
}
