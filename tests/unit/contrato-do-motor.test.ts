import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import erros from "../fixtures/motor-fiscal/erros.json";
import {
  cena,
  DIA_DA_FITA,
  guardarFita,
  ORIGEM,
  preparar,
  VERSAO_DO_MOTOR,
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

const { cancelarNoMotor, emitirNoMotor } = await import("@/lib/fiscal/motor-brizu-nota.server");
const { conferirChaveNoMotor } = await import("@/lib/fiscal/motor-brizu.server");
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
    });
    expect(d).toMatchObject({ resposta, motivo });
    if (caso === "rejeicao")
      expect(d.detalhe).toBe("a SEFIN respondeu: [E0207] recusa sobre o CPF [CPF]");
    expect(d.detalhe ?? "").not.toContain("111.444.777-35");
  });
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

describe("o Brizu conversando com o motor", () => {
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
  const nota = (n: number, mudancas: object = {}) => ({
    id: `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`,
    valorCentavos: 7205,
    descricao: "Corte",
    dia: DIA_DA_FITA,
    documento: null,
    nome: null,
    idNoEmissor: null,
    ...mudancas,
  });

  beforeAll(async () => {
    for (const conta of [nova, pronta]) {
      const criada = await preparar<{ id: string; api_key: string }>("/v1/tenants", {
        metodo: "POST",
        corpo: { slug: `contrato-${Date.now()}-${conta.chave.slice(3, 6)}`, nome: "Estúdio Teste" },
      });
      if (criada) Object.assign(conta, { chave: criada.api_key, id: criada.id });
    }
    await preparar("/v1/me/config-fiscal", {
      metodo: "PUT",
      chave: pronta.chave,
      corpo: CADASTRO,
    });
  });
  afterAll(guardarFita);

  it("a fita diz de que versão do motor ela é, e os erros são da mesma", () => {
    expect(VERSAO_DO_MOTOR).toMatch(/^[0-9a-f]{40}$/);
    expect(erros.motor).toBe(VERSAO_DO_MOTOR);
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
