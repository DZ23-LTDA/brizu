import { describe, it, expect } from "vitest";
import {
  signupSchema,
  loginSchema,
  cadastroNoLoginSchema,
  bookingClientSchema,
  criarBookingClientSchema,
  atendidoDoEnvio,
  declaracaoDoEnvio,
  MENSAGEM_ATENDIDO_VAZIO,
  MENSAGEM_ATENDIDO_INVALIDO,
  MENSAGEM_DECLARACAO,
  professionalSchema,
  serviceSchema,
} from "@/lib/comum/validation";
import {
  DECLARACAO_DO_RESPONSAVEL,
  textoDaDeclaracao,
} from "@/lib/atendimento/declaracao-do-responsavel";

describe("validation schemas (Zod)", () => {
  it("signupSchema aceita payload válido e rejeita inválidos", () => {
    expect(
      signupSchema.safeParse({
        shopName: "DZ23 Centro",
        contactName: "Ana",
        phone: "11999999999",
        email: "ana@dz.com",
        password: "secret12",
      }).success,
    ).toBe(true);

    expect(signupSchema.safeParse({ shopName: "x" }).success).toBe(false);
    expect(
      signupSchema.safeParse({
        shopName: "ok ok",
        contactName: "Ana",
        phone: "119",
        email: "ana@dz.com",
        password: "secret12",
      }).success,
    ).toBe(false);
  });

  it("loginSchema rejeita email inválido e senha curta", () => {
    expect(loginSchema.safeParse({ email: "x", password: "abcdef" }).success).toBe(false);
    expect(loginSchema.safeParse({ email: "x@y.com", password: "1" }).success).toBe(false);
    expect(loginSchema.safeParse({ email: "x@y.com", password: "abcdef" }).success).toBe(true);
  });

  it("bookingClientSchema exige email+senha quando createAccount=true", () => {
    // TEST-001: os fixtures omitiam `paymentMethod`, que é obrigatório — todo
    // agendamento tem forma de pagamento. O caso "createAccount=false deve passar"
    // falhava por esse motivo, e não pela regra em teste: a asserção sobre
    // createAccount estava mascarada por uma falha de fixture.
    expect(
      bookingClientSchema.safeParse({
        name: "Cliente",
        phone: "11988887777",
        paymentMethod: "LOCAL",
        createAccount: false,
      }).success,
    ).toBe(true);

    expect(
      bookingClientSchema.safeParse({
        name: "Cliente",
        phone: "11988887777",
        paymentMethod: "LOCAL",
        createAccount: true,
      }).success,
    ).toBe(false);

    // E a ausência do método de pagamento continua sendo rejeitada.
    expect(
      bookingClientSchema.safeParse({
        name: "Cliente",
        phone: "11988887777",
        createAccount: false,
      }).success,
    ).toBe(false);

    expect(
      bookingClientSchema.safeParse({
        name: "Cliente",
        phone: "11988887777",
        paymentMethod: "LOCAL",
        createAccount: true,
        email: "c@x.com",
        password: "abcdefgh",
      }).success,
    ).toBe(true);
  });

  it("senha nova pede 8; quem já tem de 6 ou 7 continua entrando", () => {
    const entrada = (password: string) => ({ email: "x@y.com", password });
    expect(cadastroNoLoginSchema.safeParse(entrada("1234567")).success).toBe(false);
    expect(cadastroNoLoginSchema.safeParse(entrada("12345678")).success).toBe(true);
    expect(loginSchema.safeParse(entrada("123456")).success).toBe(true);
    expect(loginSchema.safeParse(entrada("1234567")).success).toBe(true);
  });

  it("bookingClientSchema rejeita ausência e valor inválido de paymentMethod", () => {
    // Contrato atual exige paymentMethod: ausência continua falhando.
    expect(
      bookingClientSchema.safeParse({
        name: "Cliente",
        phone: "11988887777",
        createAccount: false,
      }).success,
    ).toBe(false);

    expect(
      bookingClientSchema.safeParse({
        name: "Cliente",
        phone: "11988887777",
        paymentMethod: "BOLETO",
      }).success,
    ).toBe(false);

    expect(
      bookingClientSchema.safeParse({
        name: "Cliente",
        phone: "11988887777",
        paymentMethod: "LOCAL",
      }).success,
    ).toBe(true);
  });

  it("professionalSchema valida commission_pct 0-100", () => {
    expect(
      professionalSchema.safeParse({ name: "Ana", commission_pct: 50, active: true }).success,
    ).toBe(true);
    expect(
      professionalSchema.safeParse({ name: "Ana", commission_pct: 150, active: true }).success,
    ).toBe(false);
    expect(
      professionalSchema.safeParse({ name: "Ana", commission_pct: -1, active: true }).success,
    ).toBe(false);
  });

  it("serviceSchema: retorno sugerido vazio, ou de 1 a 365 dias inteiros", () => {
    const servico = {
      name: "Corte",
      price: 50,
      preco_tipo: "fixo",
      duration_minutes: 30,
      active: true,
      public_visible: true,
    };
    const aceita = (dias: number | null) =>
      serviceSchema.safeParse({ ...servico, return_after_days: dias }).success;
    expect([null, 1, 365].map(aceita)).toEqual([true, true, true]);
    expect([0, 366, 1.5, Number.NaN].map(aceita)).toEqual([false, false, false, false]);
  });

  it("serviceSchema valida duração 5–480 min", () => {
    expect(
      serviceSchema.safeParse({
        name: "Corte",
        price: 50,
        preco_tipo: "fixo",
        duration_minutes: 30,
        active: true,
        public_visible: true,
      }).success,
    ).toBe(true);
    expect(
      serviceSchema.safeParse({
        name: "Corte",
        price: 50,
        preco_tipo: "fixo",
        duration_minutes: 4,
        active: true,
        public_visible: true,
      }).success,
    ).toBe(false);
    expect(
      serviceSchema.safeParse({
        name: "Corte",
        price: 50,
        preco_tipo: "fixo",
        duration_minutes: 600,
        active: true,
        public_visible: true,
      }).success,
    ).toBe(false);
  });
});

describe("bookingClientSchema: para outra pessoa (R61)", () => {
  const base = { name: "João", phone: "11988887777", paymentMethod: "LOCAL" as const };
  function erroDo(r: ReturnType<typeof bookingClientSchema.safeParse>, campo: string) {
    return r.success ? undefined : r.error.issues.find((i) => i.path[0] === campo)?.message;
  }

  it("para mim: o nome de quem seria atendido é ignorado", () => {
    expect(bookingClientSchema.safeParse({ ...base, atendidoNome: "Pedro 2" }).success).toBe(true);
    expect(atendidoDoEnvio({ paraOutraPessoa: false, atendidoNome: "Pedro" })).toBeNull();
  });

  it("para outra pessoa: exige o nome, na regra do banco", () => {
    const vazio = bookingClientSchema.safeParse({
      ...base,
      paraOutraPessoa: true,
      atendidoNome: "  ",
    });
    expect(erroDo(vazio, "atendidoNome")).toBe(MENSAGEM_ATENDIDO_VAZIO);
    const comNumero = bookingClientSchema.safeParse({
      ...base,
      paraOutraPessoa: true,
      atendidoNome: "Pedro 2",
    });
    expect(erroDo(comNumero, "atendidoNome")).toBe(MENSAGEM_ATENDIDO_INVALIDO);
    expect(
      bookingClientSchema.safeParse({
        ...base,
        paraOutraPessoa: true,
        atendidoNome: " Ana   Maria ",
        declaracaoAceita: true,
      }).success,
    ).toBe(true);
  });

  it("o envio leva o nome normalizado (o mesmo que o banco grava)", () => {
    expect(atendidoDoEnvio({ paraOutraPessoa: true, atendidoNome: " D’Ávila " })).toBe("D'Ávila");
  });

  it("a caixa decidida vale no formulário público: sem marcar, não envia", () => {
    const r = bookingClientSchema.safeParse({
      ...base,
      paraOutraPessoa: true,
      atendidoNome: "Pedro",
    });
    expect(erroDo(r, "declaracaoAceita")).toBe(MENSAGEM_DECLARACAO);
    expect(MENSAGEM_DECLARACAO).toBe("Marque a confirmação para agendar para outra pessoa.");
  });

  it("sem nome, o erro é o do nome (a caixa ainda não apareceu)", () => {
    const r = bookingClientSchema.safeParse({ ...base, paraOutraPessoa: true, atendidoNome: " " });
    expect(erroDo(r, "atendidoNome")).toBe(MENSAGEM_ATENDIDO_VAZIO);
    expect(erroDo(r, "declaracaoAceita")).toBeUndefined();
  });

  it("a versão que vai é a do texto que a página mostra", () => {
    const marcado = { paraOutraPessoa: true, atendidoNome: "Pedro", declaracaoAceita: true };
    expect(declaracaoDoEnvio(marcado, { versao: "r61-v2", exigeConfirmacao: true })).toBe("r61-v2");
    // só com o aviso (sem caixa), a versão do aviso vai mesmo sem marcar
    const semMarca = { ...marcado, declaracaoAceita: false };
    expect(declaracaoDoEnvio(semMarca, { versao: "r61-v2", exigeConfirmacao: false })).toBe(
      "r61-v2",
    );
    expect(declaracaoDoEnvio(semMarca, { versao: "r61-v2", exigeConfirmacao: true })).toBeNull();
  });

  it("o texto vigente que o servidor devolve só é aceito inteiro", () => {
    expect(textoDaDeclaracao({ declaracao: { texto: "Novo", versao: "r61-v2" } })).toEqual({
      texto: "Novo",
      versao: "r61-v2",
      exigeConfirmacao: true,
    });
    for (const ruim of [
      null,
      {},
      { texto: "Novo" },
      { texto: " ", versao: "v" },
      { texto: 1, versao: "v" },
    ]) {
      expect(textoDaDeclaracao({ declaracao: ruim })).toBeNull();
    }
    expect(textoDaDeclaracao(null)).toBeNull();
  });

  it("a versão do texto só vai com o horário para outra pessoa e a caixa marcada", () => {
    const marcado = { paraOutraPessoa: true, atendidoNome: "Pedro", declaracaoAceita: true };
    expect(declaracaoDoEnvio(marcado)).toBe(DECLARACAO_DO_RESPONSAVEL.versao);
    expect(declaracaoDoEnvio({ ...marcado, declaracaoAceita: false })).toBeNull();
    expect(declaracaoDoEnvio({ ...marcado, paraOutraPessoa: false })).toBeNull();
    expect(declaracaoDoEnvio({ ...marcado, atendidoNome: "  " })).toBeNull();
  });

  it("com a caixa decidida, só envia com ela marcada (e só para outra pessoa)", () => {
    const comCaixa = criarBookingClientSchema({ exigeDeclaracao: true });
    const semMarca = comCaixa.safeParse({ ...base, paraOutraPessoa: true, atendidoNome: "Pedro" });
    expect(erroDo(semMarca, "declaracaoAceita")).toBe(MENSAGEM_DECLARACAO);
    expect(
      comCaixa.safeParse({
        ...base,
        paraOutraPessoa: true,
        atendidoNome: "Pedro",
        declaracaoAceita: true,
      }).success,
    ).toBe(true);
    expect(comCaixa.safeParse(base).success).toBe(true);
  });
});
