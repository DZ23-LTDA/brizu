import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import erros from "../fixtures/motor-fiscal/erros.json";
import {
  cena,
  COMO_FOI,
  DIA_DA_FITA,
  GRAVANDO,
  guardarFita,
  ORIGEM,
  preparar,
  versaoDoMotor,
} from "../support/fita-do-motor";

/*
 * O contrato com o motor fiscal (LMPrado-DZ23/open_notas_br), com os corpos que ELE produz; a versão está em `motor`, no JSON.
 * conversa.json: o Brizu de verdade falando com o motor ligado, com o dublê da SEFIN (tests/support/fita-do-motor.ts).
 * erros.json: montado pelas funções de erro do motor (scripts/fiscal/erros-do-motor.py). Motor mudou: rode o roteiro de novo.
 * Os casos inventados à mão, com rede caída e resposta ilegível, ficam em nota-da-comanda.test.ts.
 */
vi.mock("@/lib/infra/logger", () => ({ logger: { info() {}, warn() {}, error() {}, debug() {} } }));

const gravados = vi.hoisted(() => [] as Array<{ nome: string; args: Record<string, string> }>);
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (nome: string, args: Record<string, string>) => {
      if (nome === "get_vault_secret") return { data: "chave-mestra-de-teste", error: null };
      gravados.push({ nome, args });
      return { data: null, error: null };
    },
  },
}));
vi.mock("@/lib/config/publico", () => ({ origemDoSite: () => "https://brizu.teste.invalid" }));
// a referência do aviso é sorteada; na fita ela é sempre a mesma
vi.mock("node:crypto", async (original) => ({
  ...(await original<typeof import("node:crypto")>()),
  randomUUID: () => "55555555-5555-4555-8555-555555555555",
}));

const { baixarPdfDoMotor, baixarXmlDoMotor, cancelarNoMotor, emitirNoMotor, numeroDaNota } =
  await import("@/lib/fiscal/motor-brizu-nota.server");
const { conferirChaveNoMotor, jsonDoMotor, pedirAoMotor } =
  await import("@/lib/fiscal/motor-brizu.server");
const { cadastrarAvisoNoEmissor, enderecoDoAviso } =
  await import("@/lib/fiscal/aviso-do-emissor.server");
const { abrirChave } = await import("@/lib/fiscal/cofre-do-emissor.server");

type Corpo = { status: number; corpo: unknown };
const MOTOR = "https://motor.teste.invalid";
const CHAVE = "nb_chave_de_teste_0000";
const NO_EMISSOR = "44444444-4444-4444-8444-444444444444";
const AUTORIZADA = { status: 200, corpo: { id: NO_EMISSOR, status: "authorized" } };

/** responde na ordem; a última se repete */
function motor(...respostas: Corpo[]) {
  vi.stubGlobal("fetch", async () => {
    const r = respostas.length > 1 ? respostas.shift()! : respostas[0]!;
    return new Response(JSON.stringify(r.corpo), {
      status: r.status,
      headers: { "content-type": "application/problem+json" },
    });
  });
}
afterEach(() => void vi.unstubAllGlobals());

it("todo erro gravado tem um desfecho esperado aqui: caso novo do motor reprova até ser decidido", () => {
  expect(Object.keys(erros.emissao).sort()).toEqual(EMISSAO.map(([caso]) => caso).sort());
  expect(Object.keys(erros.cancelamento).sort()).toEqual(CANCELAMENTO.map(([caso]) => caso).sort());
});

const EMISSAO: Array<[keyof typeof erros.emissao, string, string]> = [
  ["tenant_sem_pre_requisito", "falta_configurar", "falta_cadastro"],
  ["CERTIFICADO_AUSENTE", "falta_configurar", "certificado"],
  ["CERTIFICADO_VENCIDO", "falta_configurar", "certificado"],
  ["CERTIFICADO_CADEIA_INVALIDA", "falta_configurar", "certificado"],
  ["CERTIFICADO_REVOGADO", "falta_configurar", "certificado"],
  ["certificado_invalido", "falta_configurar", "certificado"],
  ["autenticacao", "falta_configurar", "certificado"],
  ["pedido_recusado", "recusada", "dado_recusado"],
  ["validacao_local", "recusada", "dado_recusado"],
  ["rejeicao", "recusada", "orgao_recusou"],
  ["indisponivel", "repetir", "sem_resposta"],
  // pode ter saído: nunca libera outra nota
  ["ambiguo", "incerta", "resposta_estranha"],
  ["resposta_invalida", "incerta", "resposta_estranha"],
  ["IDEMPOTENCIA_CONFLITO", "incerta", "resposta_estranha"],
  ["IDEMPOTENCIA_EM_ANDAMENTO", "incerta", "resposta_estranha"],
];
const CANCELAMENTO: Array<[keyof typeof erros.cancelamento, string, string | null]> = [
  ["rejeicao", "recusada", "orgao_recusou"],
  ["prazo", "fora_do_prazo", null],
  ["validacao_local", "recusada", "dado_recusado"],
  ["autenticacao", "recusada", "certificado"],
  ["em_texto", "recusada", "impedida"],
  // o pedido pode estar no órgão agora: dizer "recusada" faria a dona pedir de novo ou achar que a nota vale
  ["na_rede", "incerta", null],
  ["concluido_por_outra", "incerta", null],
  ["ambiguo", "incerta", "sem_resposta"],
  ["indisponivel", "incerta", "sem_resposta"],
  ["resposta_invalida", "incerta", "sem_resposta"],
];

describe("os erros do motor na emissão", () => {
  it.each(EMISSAO)("%s vira %s (%s)", async (caso, resposta, motivo) => {
    motor(erros.emissao[caso]);
    const d = await emitirNoMotor(MOTOR, CHAVE, {
      id: "22222222-2222-4222-8222-222222222222",
      valorCentavos: 7205,
      descricao: "Corte",
      dia: "2026-12-26",
      documento: null,
      nome: null,
      idNoEmissor: null,
      emDuvida: false,
    });
    expect(d).toMatchObject({ resposta, motivo });
    if (caso === "rejeicao")
      expect(d.detalhe).toBe("a SEFIN respondeu: [E0207] recusa sobre o CPF [CPF]");
    expect(d.detalhe ?? "").not.toContain("111.444.777-35");
  });
});

it("nota que pode ter saído: o motor não conseguir retomar não é recusa, que liberaria outra", async () => {
  // ele usa o mesmo motivo para "este pedido não serve" e para "não sei o que houve com o que enviei"
  motor(erros.emissao.pedido_recusado);
  const d = await emitirNoMotor(MOTOR, CHAVE, {
    id: "22222222-2222-4222-8222-222222222222",
    valorCentavos: 7205,
    descricao: "Corte",
    dia: "2026-12-26",
    documento: null,
    nome: null,
    idNoEmissor: null,
    emDuvida: true,
  });
  expect(d).toMatchObject({ resposta: "incerta", motivo: "resposta_estranha" });
});

describe("os erros do motor no cancelamento", () => {
  it.each(CANCELAMENTO)("%s vira %s (%s)", async (caso, resposta, motivo) => {
    motor(AUTORIZADA, erros.cancelamento[caso], AUTORIZADA);
    const d = await cancelarNoMotor(MOTOR, CHAVE, {
      idNoEmissor: NO_EMISSOR,
      razao: "erro",
      explicacao: "Valor lançado errado na comanda",
    });
    expect(d).toMatchObject({ resposta, motivo });
    if (caso === "prazo") {
      expect(d.codigos).toEqual(["E0822"]);
      expect(d.detalhe).toBe("recusa sobre o CPF [CPF]");
    }
  });
});

describe(`o Brizu conversando com o motor (${COMO_FOI})`, () => {
  const CNPJ = "11222333000181";
  const CADASTRO = {
    municipio_ibge: "3550308",
    uf: "SP",
    ambiente: "homologacao",
    cnpj_prestador: CNPJ,
    codigo_tributacao_nacional: "060101",
    regime_inicio: "2020-01-01",
    regime_tributario: 1,
    simples_nacional: true,
    serie_dps: "1",
    aliquota_iss: 0.05,
  };
  const nova = { chave: "nb_sem_cadastro_0000", id: "" };
  const pronta = { chave: "nb_com_cadastro_0000", id: "" };
  const completa = { chave: "nb_com_certificado_0000", id: "" };
  const nota = (n: number, mudancas: object = {}) => ({
    id: `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`,
    valorCentavos: 7205,
    descricao: "Corte",
    dia: DIA_DA_FITA,
    documento: null,
    nome: null,
    idNoEmissor: null,
    emDuvida: false,
    ...mudancas,
  });

  beforeAll(async () => {
    for (const conta of [nova, pronta, completa]) {
      const criada = await preparar<{ id: string; api_key: string }>("/v1/tenants", {
        metodo: "POST",
        corpo: { slug: `contrato-${Date.now()}-${conta.chave.slice(3, 6)}`, nome: "Estúdio Teste" },
      });
      if (criada) Object.assign(conta, { chave: criada.api_key, id: criada.id });
    }
    for (const { chave } of [pronta, completa])
      await preparar("/v1/me/config-fiscal", { metodo: "PUT", chave, corpo: CADASTRO });
    const posto = await preparar<{ status: number; corpo: string }>("/_teste/certificado", {
      metodo: "POST",
      chave: completa.chave,
      corpo: {},
    });
    if (posto && posto.status !== 201) throw new Error(`certificado fictício: ${posto.corpo}`);
  });
  afterAll(guardarFita);

  it("a fita diz de que versão do motor ela é, e os erros são da mesma", async () => {
    const versao = await versaoDoMotor();
    expect(versao).toMatch(/^[0-9a-f]{40}$/);
    expect(erros.motor).toBe(versao);
  });

  it("chave certa, chave que não existe, conta sem cadastro e CNPJ de outra empresa", async () => {
    expect(
      await cena("chave certa", () => conferirChaveNoMotor(ORIGEM, pronta.chave, CNPJ)),
    ).toEqual({ ok: true, cnpj: CNPJ, codigo: "060101", conta: expect.any(String) });
    expect(
      await cena("chave que não existe", () =>
        conferirChaveNoMotor(ORIGEM, "nb_esta_chave_nao_existe_0000", CNPJ),
      ),
    ).toEqual({ ok: false, motivo: "chave_recusada" });
    expect(
      await cena("conta sem cadastro", () => conferirChaveNoMotor(ORIGEM, nova.chave, CNPJ)),
    ).toEqual({ ok: false, motivo: "falta_cadastro" });
    expect(
      await cena("CNPJ de outra empresa", () =>
        conferirChaveNoMotor(ORIGEM, pronta.chave, "11444777000161"),
      ),
    ).toEqual({ ok: false, motivo: "cnpj_diferente" });
  });

  it("pedir nota sem cadastro ou sem certificado: falta configurar, e não fica em dúvida", async () => {
    expect(
      await cena("nota sem cadastro", () => emitirNoMotor(ORIGEM, nova.chave, nota(1))),
    ).toMatchObject({ resposta: "falta_configurar", motivo: "falta_cadastro", idNoEmissor: null });
    expect(
      await cena("nota sem certificado", () => emitirNoMotor(ORIGEM, pronta.chave, nota(2))),
    ).toMatchObject({ resposta: "falta_configurar", motivo: "certificado", idNoEmissor: null });
  });

  it("nota que o motor não conhece: pergunta antes, não emite outra nem cancela", async () => {
    expect(
      await cena("nota desconhecida", () =>
        emitirNoMotor(ORIGEM, pronta.chave, nota(3, { idNoEmissor: NO_EMISSOR })),
      ),
    ).toMatchObject({ resposta: "repetir", motivo: "sem_resposta" });
    expect(
      await cena("cancelar nota desconhecida", () =>
        cancelarNoMotor(ORIGEM, pronta.chave, {
          idNoEmissor: NO_EMISSOR,
          razao: "erro",
          explicacao: "Valor lançado errado na comanda",
        }),
      ),
    ).toMatchObject({ resposta: "incerta" });
  });

  const emitir = (nome: string, n: number, mudancas: object = {}) =>
    cena(nome, () => emitirNoMotor(ORIGEM, completa.chave, nota(n, mudancas)));
  const cancelar = (nome: string, idNoEmissor: string | null, explicacao: string) =>
    cena(nome, () =>
      cancelarNoMotor(ORIGEM, completa.chave, {
        idNoEmissor: idNoEmissor ?? "",
        razao: "erro",
        explicacao,
      }),
    );
  const xmlDaNota = (nome: string, id: string | null) =>
    cena(nome, () => baixarXmlDoMotor(ORIGEM, completa.chave, id ?? ""));
  /** quantas notas a SEFIN de mentira fez a mais; só ao gravar */
  const notasFeitas = async (fazer: () => Promise<void>, esperadas: number) => {
    const contar = () =>
      preparar<{ total: number }>("/_teste/notas-na-sefin", { metodo: "POST", corpo: {} });
    const antes = await contar();
    await fazer();
    const depois = await contar();
    if (antes && depois) expect(depois.total - antes.total).toBe(esperadas);
  };

  it("emite sem cliente, repete o mesmo pedido e continua sendo uma nota só", () =>
    notasFeitas(async () => {
      const primeira = await emitir("emitir sem cliente", 10);
      expect(primeira).toMatchObject({
        resposta: "emitida",
        idNoEmissor: expect.stringMatching(/^[0-9a-f-]{36}$/),
      });
      // a resposta se perdeu e o Brizu manda de novo, sem saber o id
      expect(await emitir("repetir o pedido", 10)).toEqual(primeira);
      expect(
        await emitir("perguntar pela nota emitida", 10, { idNoEmissor: primeira.idNoEmissor }),
      ).toEqual(primeira);
      // a mesma referência com outro valor: nunca vira recusa, que liberaria outra nota
      expect(
        await emitir("mesma referência, outro valor", 10, { valorCentavos: 9900 }),
      ).toMatchObject({ resposta: "incerta" });
    }, 1));

  it("o XML leva valor, dia do serviço e o texto do jeito que a dona escreveu", async () => {
    const mesAnterior = new Date(`${DIA_DA_FITA.slice(0, 7)}-01T12:00:00Z`);
    mesAnterior.setUTCDate(0);
    const dia = mesAnterior.toISOString().slice(0, 10);
    const d = await emitir("mês anterior, com cliente", 11, {
      dia,
      descricao: 'Corte & barba <especial> "do João" > 40 min',
      documento: "11144477735",
      nome: "Ana & Filhos <ME>",
    });
    expect(d).toMatchObject({ resposta: "emitida" });
    const xml = (await xmlDaNota("baixar o XML", d.idNoEmissor)) ?? "";
    expect(xml).toContain(`<dCompet>${dia}</dCompet>`);
    expect(xml).toContain("<vServ>72.05</vServ>");
    expect(xml).toContain("<CPF>11144477735</CPF>");
    expect(xml).toMatch(
      /Corte &amp; barba &lt;especial&gt; (?:"|&quot;)do João(?:"|&quot;) &gt; 40 min</,
    );
    expect(xml).toContain("Ana &amp; Filhos &lt;ME&gt;");
    expect(numeroDaNota(xml)).toMatch(/^\d+$/);

    const pdf = await cena("baixar o PDF", () =>
      baixarPdfDoMotor(ORIGEM, completa.chave, d.idNoEmissor ?? ""),
    );
    const bytes = Buffer.from(pdf ?? "", "base64");
    expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    if (GRAVANDO) expect(bytes.length).toBeGreaterThan(5000);
  });

  it("recusa do órgão diz o motivo sem o CPF; órgão fora do ar tenta de novo", () =>
    notasFeitas(async () => {
      const recusada = await emitir("o órgão recusa", 12, { descricao: "Corte [recusa]" });
      expect(recusada).toMatchObject({
        resposta: "recusada",
        motivo: "orgao_recusou",
        detalhe: expect.stringContaining("E0207"),
      });
      expect(
        await emitir("órgão fora do ar", 13, { descricao: "Corte [fora do ar]" }),
      ).toMatchObject({ resposta: "repetir", motivo: "sem_resposta" });
    }, 0));

  it("a conexão cai com a nota já feita: fica em dúvida, e depois o motor descobre, sem fazer outra", () =>
    notasFeitas(async () => {
      const queda = { descricao: "Corte [queda]" };
      const caiu = await emitir("a conexão cai", 14, queda);
      expect(caiu.resposta).toBe("incerta");
      expect(await emitir("repetir cedo demais", 14, queda)).toMatchObject({ resposta: "incerta" });
      const outra = await emitir("a conexão cai em outra nota", 15, queda);
      expect(outra.resposta).toBe("incerta");
      await preparar("/_teste/voltar", { metodo: "POST", corpo: {} });
      // sem o id, o mesmo pedido faz o motor consultar o órgão
      const achada = await emitir("repetir depois da espera", 14, queda);
      expect(achada).toMatchObject({ resposta: "emitida", idNoEmissor: expect.any(String) });
      // com o id, que o motor não mandou na queda, o Brizu pede para reconciliar
      const doMotor = await cena("achar o id da que caiu", async () =>
        jsonDoMotor((await pedirAoMotor(ORIGEM, completa.chave, "/v1/emissoes?limite=1"))!),
      );
      const idNoEmissor = (doMotor as Array<{ invoice_id: string }>)[0]!.invoice_id;
      expect(await emitir("reconciliar", 15, { ...queda, idNoEmissor })).toMatchObject({
        resposta: "emitida",
        idNoEmissor,
      });
    }, 2));

  it("cancela, cancela de novo, e a nota passa a dizer que está cancelada", async () => {
    const { idNoEmissor } = await emitir("nota para cancelar", 16);
    expect(
      await cancelar("cancelar fora do prazo", idNoEmissor, "Valor errado na comanda [prazo]"),
    ).toMatchObject({ resposta: "fora_do_prazo", codigos: ["E0822"] });
    expect(
      await cancelar("cancelar", idNoEmissor, "Valor errado & cliente <trocado>"),
    ).toMatchObject({ resposta: "cancelada" });
    expect(
      await cancelar("cancelar de novo", idNoEmissor, "Valor errado & cliente <trocado>"),
    ).toMatchObject({ resposta: "cancelada" });
    expect(await emitir("perguntar pela cancelada", 16, { idNoEmissor })).toMatchObject({
      resposta: "cancelada",
      idNoEmissor,
    });
  });

  it("a conexão cai no cancelamento: dúvida, e a repetição descobre que já cancelou", async () => {
    const { idNoEmissor } = await emitir("outra nota para cancelar", 17);
    const texto = "Valor errado na comanda [queda]";
    expect(await cancelar("a conexão cai no cancelamento", idNoEmissor, texto)).toMatchObject({
      resposta: "incerta",
    });
    await preparar("/_teste/voltar", { metodo: "POST", corpo: {} });
    expect(await cancelar("repetir o cancelamento", idNoEmissor, texto)).toMatchObject({
      resposta: "cancelada",
    });
  });

  it("cadastra o aviso e guarda o segredo que o motor devolveu", async () => {
    const LOJA = "11111111-1111-4111-8111-111111111111";
    await cena("cadastrar o aviso", () =>
      cadastrarAvisoNoEmissor({
        origem: ORIGEM,
        chave: pronta.chave,
        loja: LOJA,
        quem: LOJA,
        emissor: "motor_brizu",
        ambiente: "homologacao",
        versao: LOJA,
      }),
    );
    const g = gravados.find((x) => x.nome === "brizu_emissor_aviso_gravar");
    expect(
      await abrirChave(
        enderecoDoAviso(LOJA, "motor_brizu", "homologacao"),
        g?.args._segredo_cifrado ?? "",
      ),
    ).toMatch(/^whsec_.{20,}/);
  });
});
