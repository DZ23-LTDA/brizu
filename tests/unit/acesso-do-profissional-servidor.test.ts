/**
 * Acesso do profissional e da equipe (servidor): só dono e administrador convidam, reenviam e revogam; o gerente só
 * lê o estado. Convidar NUNCA põe ninguém na equipe nem liga conta: grava um convite e manda o e-mail, igual para
 * endereço com e sem conta. As regras do aceite são do banco (tests/sql/convite-de-equipe.sql).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Linha = Record<string, unknown>;
const banco = vi.hoisted(() => ({
  tabelas: {} as Record<string, Linha[]>,
  escritas: [] as string[],
  contas: [] as Array<{ id: string; email: string; last_sign_in_at: string | null }>,
  convites: [] as string[],
  emails: [] as Array<{ to: string; subject: string; text: string }>,
  emailFalha: false,
  situacao: { situacao: "emitido", convite_id: "convite-1" } as Record<string, unknown>,
  dono: true,
  gere: false,
  donoPrimario: true,
  rpcs: [] as Array<{ nome: string; args: unknown }>,
  rpcDados: { soltou: true, removeu_membro: true } as unknown,
  rpcErro: false,
  rpcTexto: "boom",
  cancelou: true,
  anteriorVale: false,
  encerrado: false,
  rpcCodigo: "",
  updates: {} as Record<string, number>,
  limites: {} as Record<string, number>,
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => {
        validar = v;
        return b;
      },
      handler:
        (h: (a: { data: unknown; context: unknown }) => unknown) =>
        async (a: { data: unknown; context: unknown }) =>
          h({ data: validar(a.data), context: a.context }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/conta/confirmacao", () => ({ requireConfirmacao: {} }));
// o contador é por chave, como no banco
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async (chave: string, limite: number) => {
    const n = (banco.limites[chave] = (banco.limites[chave] ?? 0) + 1);
    return { allowed: n <= limite, count: n, retryAfter: 60 };
  },
}));

vi.mock("@/lib/email/send.server", () => ({
  sendEmail: async (e: { to: string; subject: string; text: string }) => {
    if (banco.emailFalha) return { ok: false, error: "recusado" };
    banco.emails.push(e);
    return { ok: true, id: "e1" };
  },
}));

function tabela(nome: string) {
  type Filtro = [string, unknown];
  const filtros: Filtro[] = [];
  const casa = (l: Linha) =>
    filtros.every(([c, v]) =>
      typeof v === "string" && v.startsWith("!")
        ? String(l[c]) !== v.slice(1)
        : (l[c] ?? null) === v,
    );
  const linhas = () => (banco.tabelas[nome] ??= []);
  // as funções do servidor só LEEM por aqui; convidar e revogar passam pelas funções do banco (rpc)
  const executar = () =>
    linhas()
      .filter(casa)
      .map((l) => ({ ...l })); // cópia, como o banco devolve
  const b: Record<string, unknown> = {};
  b.select = () => b;
  b.eq = (c: string, v: unknown) => (filtros.push([c, v]), b);
  b.is = (c: string, v: unknown) => (filtros.push([c, v]), b);
  b.neq = (c: string, v: unknown) => (filtros.push([c, `!${String(v)}`]), b);
  b.limit = () => b;
  b.order = () => b;
  // nada aqui grava em tabela: se gravar, o teste enxerga
  for (const escrita of ["insert", "update", "upsert", "delete"])
    b[escrita] = () => (banco.escritas.push(`${escrita}:${nome}`), b);
  b.maybeSingle = () => Promise.resolve({ data: executar()[0] ?? null, error: null });
  b.then = (ok: (r: unknown) => unknown, ko?: (e: unknown) => unknown) =>
    Promise.resolve({ data: executar(), error: null }).then(ok, ko);
  return b;
}

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (nome: string) => tabela(nome),
    rpc: (nome: string, args: unknown) => {
      banco.rpcs.push({ nome, args });
      if (nome === "brizu_emitir_convite_de_equipe" && !banco.rpcErro)
        return Promise.resolve({ data: banco.situacao, error: null });
      if (nome === "brizu_concluir_envio_do_convite")
        return Promise.resolve({
          data: !banco.encerrado && (!banco.emailFalha || banco.anteriorVale),
          error: null,
        });
      if (nome === "brizu_devolver_tentativa") {
        for (const chave of (args as { _chaves: string[] })._chaves) banco.limites[chave]!--;
        return Promise.resolve({ data: null, error: null });
      }
      if (nome === "brizu_cancelar_convite_de_equipe")
        return Promise.resolve({ data: banco.cancelou, error: null });
      return Promise.resolve(
        banco.rpcErro
          ? { data: null, error: { message: banco.rpcTexto, code: banco.rpcCodigo } }
          : { data: banco.rpcDados, error: null },
      );
    },
    auth: {
      admin: {
        getUserById: (id: string) =>
          Promise.resolve({
            data: { user: banco.contas.find((c) => c.id === id) ?? null },
            error: null,
          }),
        // o convite do Auth cria a conta: não pode mais ser usado aqui
        inviteUserByEmail: (email: string) => {
          banco.convites.push(email);
          return Promise.resolve({ data: { user: null }, error: null });
        },
      },
    },
  },
}));

import {
  convidarProfissional,
  reenviarConviteDoProfissional,
  revogarAcessoDoProfissional,
  situacaoDoAcessoDoProfissional,
} from "@/lib/loja/acesso-do-profissional.functions";
import {
  cancelarConvite,
  convitesDaEquipe,
  inviteShopMember,
} from "@/lib/loja/shop-access.functions";
import {
  AVISO_CONVITE_ANTERIOR_VALE,
  MENSAGENS_DO_ACESSO,
} from "@/lib/loja/acesso-do-profissional";
import { montarConviteDeEquipe } from "@/lib/loja/convite-de-equipe.server";
import { caminhoSemToken } from "@/lib/infra/lovable-error-reporting";

const LOJA = "11111111-1111-4111-8111-111111111111";
const OUTRA_LOJA = "22222222-2222-4222-8222-222222222222";
const PRO = "33333333-3333-4333-8333-333333333333";
const PRO2 = "44444444-4444-4444-8444-444444444444";
const EU = "55555555-5555-4555-8555-555555555555";

const contexto = () => ({
  userId: EU,
  supabase: {
    rpc: (nome: string) =>
      Promise.resolve({
        data:
          nome === "is_shop_owner"
            ? banco.dono
            : nome === "can_manage_inventory"
              ? banco.gere
              : nome === "is_shop_primary_owner"
                ? banco.donoPrimario
                : null,
        error: null,
      }),
  },
});
const chamar = <T>(fn: unknown, data: unknown): Promise<T> =>
  (fn as (a: unknown) => Promise<T>)({ data, context: contexto() });

beforeEach(() => {
  banco.tabelas = {
    professionals: [
      { id: PRO, shop_id: LOJA, name: "Ana", active: true, user_id: null },
      { id: PRO2, shop_id: LOJA, name: "Beto", active: true, user_id: null },
    ],
    shop_members: [],
    convites_de_equipe: [],
    shops: [{ id: LOJA, name: "Estúdio da Ana", owner_id: "dona-da-loja" }],
  };
  banco.escritas = [];
  banco.limites = {};
  banco.contas = [];
  banco.convites = [];
  banco.emails = [];
  banco.emailFalha = false;
  banco.situacao = { situacao: "emitido", convite_id: "convite-1" };
  banco.cancelou = true;
  banco.anteriorVale = false;
  banco.encerrado = false;
  banco.dono = true;
  banco.gere = false;
  banco.donoPrimario = true;
  banco.rpcs = [];
  banco.rpcDados = { soltou: true, removeu_membro: true };
  banco.rpcErro = false;
  banco.rpcTexto = "boom";
  banco.rpcCodigo = "";
});

const emissoes = () => banco.rpcs.filter((r) => r.nome === "brizu_emitir_convite_de_equipe");
const conclusao = (enviado: boolean) => ({
  nome: "brizu_concluir_envio_do_convite",
  args: { _convite_id: "convite-1", _enviado: enviado },
});
const convitePendente = (mais: Linha = {}) => ({
  id: "convite-1",
  shop_id: LOJA,
  professional_id: PRO,
  email: "ana@x.com",
  papel: "professional",
  criado_em: "2026-12-20T10:00:00Z",
  expira_em: "2099-01-01T00:00:00Z",
  ...mais,
});

describe("convidarProfissional", () => {
  const convidar = (email = "ana@x.com", professionalId = PRO, shopId = LOJA) =>
    chamar<{ ok: boolean; estado: string }>(convidarProfissional, {
      shopId,
      professionalId,
      email,
    });

  it("quem não é dono nem administrador recebe recusa: nada é gravado nem enviado", async () => {
    banco.dono = false;
    banco.gere = true;
    await expect(convidar()).rejects.toThrow(/forbidden/);
    expect(emissoes()).toEqual([]);
    expect(banco.emails).toEqual([]);
  });

  it("grava o convite só com o hash e manda o link; ninguém entra na equipe nem ganha conta", async () => {
    expect(await convidar("Ana@X.com")).toEqual({ ok: true, estado: "convite-enviado" });
    expect(emissoes()).toHaveLength(1);
    const args = emissoes()[0]!.args as Record<string, string>;
    expect(args).toMatchObject({
      _shop_id: LOJA,
      _professional_id: PRO,
      _email: "ana@x.com",
      _papel: "professional",
      _ator: EU,
    });
    const link = /\/empresa\/convite\/([0-9a-f]+)/.exec(banco.emails[0]!.text);
    expect(banco.emails[0]!.to).toBe("ana@x.com");
    expect(link).not.toBeNull();
    // o banco guarda o hash, nunca o código que está no link
    expect(args._token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(args)).not.toContain(link![1]);
    expect(banco.escritas).toEqual([]);
    expect(banco.convites).toEqual([]);
    expect(banco.rpcs.map((r) => r.nome)).not.toContain("ligar_conta_ao_profissional");
  });

  it("ataque: descobrir quem tem conta. A resposta, o e-mail e as consultas são iguais", async () => {
    const semConta = await convidar();
    const passosSemConta = banco.rpcs.map((r) => r.nome);
    banco.rpcs = [];
    banco.contas.push({ id: "conta-x", email: "ana@x.com", last_sign_in_at: null });
    expect(await convidar()).toEqual(semConta);
    expect(banco.rpcs.map((r) => r.nome)).toEqual(passosSemConta);
    expect(banco.emails).toHaveLength(2);
    expect(banco.emails[0]!.subject).toBe(banco.emails[1]!.subject);
  });

  it("profissional de OUTRA loja nunca é convidado", async () => {
    await expect(convidar("a@x.com", PRO, OUTRA_LOJA)).rejects.toThrow(/não encontrado/);
    expect(emissoes()).toEqual([]);
  });

  it("ficha que já tem acesso: pede revogar antes, sem convidar", async () => {
    banco.tabelas.professionals![0]!.user_id = "alguem";
    await expect(convidar()).rejects.toThrow(/já tem um acesso/);
    expect(emissoes()).toEqual([]);
  });

  it.each([
    ["propria_conta", /própria conta/],
    ["conta_em_outra_ficha", /outro profissional/],
    ["ficha_indisponivel", /já tem um acesso/],
    ["estabelecimento_suspenso", /suspenso pelo Brizu/],
  ])("o banco recusa (%s): a frase certa, sem e-mail", async (situacao, frase) => {
    banco.situacao = { situacao };
    await expect(convidar()).rejects.toThrow(frase);
    expect(banco.emails).toEqual([]);
  });

  it("erro do banco vira a frase genérica, sem vazar o texto técnico", async () => {
    banco.rpcErro = true;
    await expect(convidar()).rejects.toThrow("Não foi possível enviar o convite.");
  });

  it("plano vencido: a dona lê o motivo, e nenhum e-mail sai", async () => {
    banco.rpcErro = true;
    banco.rpcTexto = "shop_is_read_only";
    await expect(convidar()).rejects.toThrow("O plano precisa ser regularizado pela dona.");
    expect(banco.emails).toEqual([]);
  });

  it("e-mail que não saiu: só o convite novo é desfeito e a tela sabe que falhou", async () => {
    banco.emailFalha = true;
    await expect(convidar()).rejects.toThrow("Não foi possível enviar o convite.");
    expect(banco.rpcs.at(-2)).toEqual(conclusao(false));
    // só depois de desfazer o convite novo, a vez do endereço volta
    expect(banco.rpcs.at(-1)?.nome).toBe("brizu_devolver_tentativa");
    expect(banco.rpcs.map((r) => r.nome)).not.toContain("brizu_cancelar_convite_de_equipe");
  });
});

describe("reenviarConviteDoProfissional", () => {
  const reenviar = () =>
    chamar(reenviarConviteDoProfissional, { shopId: LOJA, professionalId: PRO });

  it("troca o convite por outro, para o mesmo e-mail", async () => {
    banco.tabelas.convites_de_equipe = [convitePendente()];
    expect(await reenviar()).toEqual({ ok: true });
    expect(emissoes()[0]!.args).toMatchObject({ _email: "ana@x.com", _professional_id: PRO });
    expect(banco.emails).toHaveLength(1);
    // só depois do e-mail aceito o novo passa a valer no lugar do anterior
    expect(banco.rpcs.at(-1)).toEqual(conclusao(true));
  });

  it("o e-mail não sai: a tela diz que o convite anterior continua valendo", async () => {
    banco.tabelas.convites_de_equipe = [convitePendente()];
    banco.anteriorVale = true;
    banco.emailFalha = true;
    await expect(reenviar()).rejects.toThrow(AVISO_CONVITE_ANTERIOR_VALE);
    expect(banco.rpcs.at(-2)).toEqual(conclusao(false));
    // só depois de desfazer o convite novo, a vez do endereço volta
    expect(banco.rpcs.at(-1)?.nome).toBe("brizu_devolver_tentativa");
    expect(MENSAGENS_DO_ACESSO).toContain(AVISO_CONVITE_ANTERIOR_VALE);
  });

  it("menos de um minuto depois: espera; sem convite ou já aceito: explica", async () => {
    banco.tabelas.convites_de_equipe = [convitePendente({ criado_em: new Date().toISOString() })];
    await expect(reenviar()).rejects.toThrow(/^rate_limited:\d+$/);
    banco.tabelas.convites_de_equipe = [];
    await expect(reenviar()).rejects.toThrow(/não tem convite/);
    banco.tabelas.professionals![0]!.user_id = "conta-1";
    await expect(reenviar()).rejects.toThrow(/já foi aceito/);
    expect(emissoes()).toEqual([]);
  });
});

describe("revogarAcessoDoProfissional", () => {
  it("quem não é dono nem administrador recebe recusa e o banco nem é chamado", async () => {
    banco.tabelas.professionals![0]!.user_id = "conta-1";
    banco.dono = false;
    await expect(
      chamar(revogarAcessoDoProfissional, { shopId: LOJA, professionalId: PRO }),
    ).rejects.toThrow(/forbidden/);
    expect(banco.rpcs).toEqual([]);
  });

  it("gerente também não revoga", async () => {
    banco.tabelas.professionals![0]!.user_id = "conta-1";
    banco.dono = false;
    banco.gere = true;
    await expect(
      chamar(revogarAcessoDoProfissional, { shopId: LOJA, professionalId: PRO }),
    ).rejects.toThrow(/forbidden/);
    expect(banco.rpcs).toEqual([]);
  });

  it("revoga pela função transacional do banco, com a loja e a ficha pedidas", async () => {
    banco.tabelas.professionals![0]!.user_id = "conta-1";
    const r = await chamar<{ removeuDaEmpresa: boolean }>(revogarAcessoDoProfissional, {
      shopId: LOJA,
      professionalId: PRO,
    });
    expect(banco.rpcs).toEqual([
      {
        nome: "revogar_acesso_do_profissional",
        args: { _shop_id: LOJA, _professional_id: PRO, _conta_esperada: "conta-1", _ator: EU },
      },
    ]);
    expect(r.removeuDaEmpresa).toBe(true);
  });

  it("quem também é admin: o banco só solta e a tela fica sabendo", async () => {
    banco.tabelas.professionals![0]!.user_id = "conta-1";
    banco.rpcDados = { soltou: true, removeu_membro: false };
    const r = await chamar<{ removeuDaEmpresa: boolean }>(revogarAcessoDoProfissional, {
      shopId: LOJA,
      professionalId: PRO,
    });
    expect(r.removeuDaEmpresa).toBe(false);
  });

  it("a ficha trocou de conta no meio (40001): a tela é avisada para atualizar", async () => {
    banco.tabelas.professionals![0]!.user_id = "conta-1";
    banco.rpcErro = true;
    banco.rpcCodigo = "40001";
    await expect(
      chamar(revogarAcessoDoProfissional, { shopId: LOJA, professionalId: PRO }),
    ).rejects.toThrow(/mudou enquanto você revogava/);
  });

  it("erro do banco: falha com a frase da tela, sem inventar sucesso", async () => {
    banco.tabelas.professionals![0]!.user_id = "conta-1";
    banco.rpcErro = true;
    await expect(
      chamar(revogarAcessoDoProfissional, { shopId: LOJA, professionalId: PRO }),
    ).rejects.toThrow(/^Não foi possível revogar o acesso\.$/);
    // com código, o banco respondeu e desfez tudo: aí se pode dizer que nada mudou
    banco.rpcCodigo = "P0001";
    await expect(
      chamar(revogarAcessoDoProfissional, { shopId: LOJA, professionalId: PRO }),
    ).rejects.toThrow("Não foi possível revogar o acesso. Nada mudou. Tente de novo.");
  });

  it("convite ainda não aceito: cancela o convite, e só ele", async () => {
    banco.tabelas.convites_de_equipe = [convitePendente()];
    const r = await chamar(revogarAcessoDoProfissional, { shopId: LOJA, professionalId: PRO });
    expect(r).toEqual({ ok: true, removeuDaEmpresa: false, eraConvite: true });
    expect(banco.rpcs).toEqual([
      {
        nome: "brizu_cancelar_convite_de_equipe",
        args: { _shop_id: LOJA, _convite_id: "convite-1", _ator: EU },
      },
    ]);
  });

  it("a pessoa aceitou enquanto a dona cancelava: não diz 'cancelado'", async () => {
    banco.tabelas.convites_de_equipe = [convitePendente()];
    banco.cancelou = false;
    await expect(
      chamar(revogarAcessoDoProfissional, { shopId: LOJA, professionalId: PRO }),
    ).rejects.toThrow(/mudou enquanto você revogava/);
  });

  it("ficha sem conta: nada a revogar e o banco nem é chamado", async () => {
    const r = await chamar<{ removeuDaEmpresa: boolean }>(revogarAcessoDoProfissional, {
      shopId: LOJA,
      professionalId: PRO,
    });
    expect(r.removeuDaEmpresa).toBe(false);
    expect(banco.rpcs).toEqual([]);
  });
});

describe("situacaoDoAcessoDoProfissional", () => {
  const ligarConta = (login: string | null) => {
    banco.contas.push({ id: "conta-1", email: "ana@x.com", last_sign_in_at: login });
    banco.tabelas.professionals![0]!.user_id = "conta-1";
    banco.tabelas.shop_members = [
      {
        id: "m1",
        shop_id: LOJA,
        user_id: "conta-1",
        role: "professional",
        created_at: "2026-12-10T10:00:00Z",
      },
    ];
  };

  it("dono vê o estado e o e-mail; gerente vê o estado SEM o e-mail e sem poder agir", async () => {
    ligarConta("2026-12-11T10:00:00Z");
    const dono = await chamar<{ estado: string; email: string | null; podeAgir: boolean }>(
      situacaoDoAcessoDoProfissional,
      { shopId: LOJA, professionalId: PRO },
    );
    expect(dono).toEqual({ estado: "com-acesso", email: "ana@x.com", podeAgir: true });
    banco.dono = false;
    banco.gere = true;
    const gerente = await chamar<{ estado: string; email: string | null; podeAgir: boolean }>(
      situacaoDoAcessoDoProfissional,
      { shopId: LOJA, professionalId: PRO },
    );
    expect(gerente).toEqual({ estado: "com-acesso", email: null, podeAgir: false });
  });

  it("recepção ou profissional não leem nada", async () => {
    ligarConta(null);
    banco.dono = false;
    banco.gere = false;
    await expect(
      chamar(situacaoDoAcessoDoProfissional, { shopId: LOJA, professionalId: PRO }),
    ).rejects.toThrow(/forbidden/);
  });

  it("convite pendente e vencido: a dona vê o e-mail digitado; o gerente, só o estado", async () => {
    banco.tabelas.convites_de_equipe = [convitePendente()];
    const ler = () => chamar(situacaoDoAcessoDoProfissional, { shopId: LOJA, professionalId: PRO });
    expect(await ler()).toEqual({ estado: "convite-enviado", email: "ana@x.com", podeAgir: true });
    banco.tabelas.convites_de_equipe = [convitePendente({ expira_em: "2026-01-01T00:00:00Z" })];
    banco.dono = false;
    banco.gere = true;
    expect(await ler()).toEqual({ estado: "convite-vencido", email: null, podeAgir: false });
  });

  it("sem conta ligada: sem acesso", async () => {
    const r = await chamar<{ estado: string }>(situacaoDoAcessoDoProfissional, {
      shopId: LOJA,
      professionalId: PRO,
    });
    expect(r.estado).toBe("sem-acesso");
  });
});

describe("tela Acessos: convidar, listar e cancelar", () => {
  const convidar = (mais: Linha = {}) =>
    chamar(inviteShopMember, { shopId: LOJA, email: " Novo@X.com ", role: "reception", ...mais });

  it("ataque: incluir alguém sem consentimento. O convite não grava membro, perfil nem conta", async () => {
    banco.contas.push({ id: "conta-x", email: "novo@x.com", last_sign_in_at: null });
    expect(await convidar({ fullName: "Nome Trocado" })).toEqual({ status: "invited" });
    expect(banco.escritas).toEqual([]);
    expect(banco.convites).toEqual([]);
    expect(emissoes()[0]!.args).toMatchObject({
      _email: "novo@x.com",
      _papel: "reception",
      _professional_id: null,
    });
    expect(JSON.stringify([banco.rpcs, banco.emails])).not.toContain("Nome Trocado");
  });

  it("quem já é da equipe não recebe convite, e o papel não muda", async () => {
    banco.situacao = { situacao: "ja_e_da_equipe", papel: "admin" };
    expect(await convidar()).toEqual({ status: "already_member" });
    expect(banco.emails).toEqual([]);
    expect(banco.escritas).toEqual([]);
  });

  it("estabelecimento suspenso: não convida nem manda e-mail", async () => {
    banco.situacao = { situacao: "estabelecimento_suspenso" };
    expect(await convidar()).toEqual({ status: "suspended" });
    expect(banco.emails).toEqual([]);
  });

  it("reenvio cujo e-mail não sai: a resposta diz que o convite anterior foi mantido", async () => {
    banco.anteriorVale = true;
    banco.emailFalha = true;
    expect(await convidar()).toEqual({ status: "previous_kept" });
    expect(banco.rpcs.at(-2)).toEqual(conclusao(false));
    // só depois de desfazer o convite novo, a vez do endereço volta
    expect(banco.rpcs.at(-1)?.nome).toBe("brizu_devolver_tentativa");
  });

  it("convite encerrado enquanto o e-mail saía: não diz que foi enviado", async () => {
    banco.encerrado = true;
    await expect(convidar()).rejects.toThrow("Não foi possível enviar o convite.");
  });

  it("durante um reenvio, a lista mostra a pessoa uma vez, com o convite já enviado", async () => {
    const daTela = { professional_id: null, papel: "manager" };
    banco.tabelas.convites_de_equipe = [
      convitePendente({ ...daTela, id: "novo", enviado_em: null }),
      convitePendente({ ...daTela, id: "enviado", enviado_em: "2026-12-20T10:00:00Z" }),
      convitePendente({ ...daTela, id: "primeiro", email: "bia@x.com", enviado_em: null }),
    ];
    const lista = await chamar<Linha[]>(convitesDaEquipe, { shopId: LOJA });
    expect(lista.map((c) => c.id)).toEqual(["enviado", "primeiro"]);
  });

  it("papel de proprietário é recusado na entrada", async () => {
    await expect(convidar({ role: "owner" })).rejects.toThrow();
    expect(emissoes()).toEqual([]);
  });

  it("a dona vê só o e-mail que digitou, a função e o prazo; os da ficha ficam na ficha", async () => {
    banco.tabelas.convites_de_equipe = [
      convitePendente({ id: "c2", professional_id: null, papel: "manager" }),
      convitePendente(),
    ];
    const lista = await chamar<Linha[]>(convitesDaEquipe, { shopId: LOJA });
    expect(lista.map((c) => c.id)).toEqual(["c2"]);
    banco.donoPrimario = false;
    expect(await chamar(convitesDaEquipe, { shopId: LOJA })).toEqual([]);
  });

  it("cancelar é só da dona principal", async () => {
    const pedido = { shopId: LOJA, conviteId: PRO2 };
    expect(await chamar(cancelarConvite, pedido)).toEqual({ cancelado: true });
    banco.rpcs = [];
    banco.donoPrimario = false;
    await expect(chamar(cancelarConvite, pedido)).rejects.toThrow(/forbidden/);
    expect(banco.rpcs).toEqual([]);
  });
});

describe("e-mail do convite", () => {
  it("o nome da empresa não injeta HTML nem quebra o assunto, e o texto não supõe um ramo", () => {
    const m = montarConviteDeEquipe('A\n<a href="https://x.tld">B</a>', "https://brizu.com.br/c/1");
    expect(m.html).not.toContain('https://x.tld">');
    expect(m.assunto).not.toContain("\n");
    expect(m.texto).toContain("https://brizu.com.br/c/1");
    expect(m.texto + m.html).not.toMatch(/salão|barbearia|corte|loja/i);
  });
});

it("o relato de erro que sai do Brizu não leva o código do convite", () => {
  const codigo = "0a1b2c3d".repeat(8);
  expect(caminhoSemToken(`/empresa/convite/${codigo}`)).toBe("/empresa/convite/[oculto]");
  expect(caminhoSemToken("/empresa/convite/continuar")).toBe("/empresa/convite/continuar");
});

describe("limite dos convites (R64-A)", () => {
  const convidar = (email: string, shopId = LOJA) =>
    chamar(inviteShopMember, { shopId, email, role: "reception" });
  const loja = (n: number) => `${n}${LOJA.slice(1)}`;
  const outrasLojas = (...ids: string[]) =>
    banco.tabelas.shops.push(
      ...ids.map((id) => ({ id, name: "Outro estabelecimento", owner_id: `dona-de-${id}` })),
    );

  it("ataque: o mesmo estabelecimento insiste. O 3º convite do dia é recusado, por qualquer das portas", async () => {
    for (let i = 0; i < 2; i++) await convidar("vitima@x.com");
    await expect(convidar("Vitima@X.com")).rejects.toThrow(/Muitos convites/);
    await expect(convidar("vitima+outro@x.com")).rejects.toThrow(/Muitos convites/);
    await expect(
      chamar(convidarProfissional, { shopId: LOJA, professionalId: PRO, email: "vitima@x.com" }),
    ).rejects.toThrow(/Muitos convites/);
    expect(banco.emails).toHaveLength(2);
  });

  it("ataque: o mesmo Gmail escrito de vários jeitos conta como uma caixa só", async () => {
    await convidar("vitima@gmail.com");
    await convidar("v.i.t.i.m.a@gmail.com");
    for (const outro of ["vi.tima+1@gmail.com", "vitima@googlemail.com"])
      await expect(convidar(outro)).rejects.toThrow(/Muitos convites/);
    // fora do Gmail o ponto faz parte do endereço: são duas pessoas
    await convidar("ana.b@x.com");
    await convidar("anab@x.com");
    await convidar("a.nab@x.com");
    expect(banco.emails).toHaveLength(5);
  });

  it("ataque: um estabelecimento sozinho não gasta a cota da pessoa, e outro ainda consegue convidar", async () => {
    for (let i = 0; i < 10; i++) await convidar("ana@x.com").catch(() => {});
    expect(banco.emails).toHaveLength(2);
    outrasLojas(OUTRA_LOJA);
    await convidar("ana@x.com", OUTRA_LOJA);
    expect(banco.emails).toHaveLength(3);
  });

  it("ataque: vários estabelecimentos na mesma pessoa. O 6º convite do dia é recusado", async () => {
    // a loja(1) é a própria LOJA, que já existe
    outrasLojas(...[2, 3, 4, 5, 6].map(loja));
    for (let i = 1; i <= 5; i++) await convidar("vitima@x.com", loja(i));
    await expect(convidar("vitima@x.com", loja(6))).rejects.toThrow(/Muitos convites/);
    expect(banco.emails).toHaveLength(5);
  });

  it("ataque: disparo em massa. O 21º da hora é recusado, antes de gravar qualquer convite", async () => {
    for (let i = 0; i < 20; i++) await convidar(`p${i}@x.com`);
    const leituras = banco.rpcs.length;
    await expect(convidar("p20@x.com")).rejects.toThrow(/Muitos convites/);
    expect(banco.emails).toHaveLength(20);
    expect(banco.rpcs).toHaveLength(leituras);
  });

  it("ataque: somar administradores para multiplicar a cota. Ela é da dona, não de quem convida", async () => {
    await chamar(convidarProfissional, { shopId: LOJA, professionalId: PRO, email: "ana@x.com" });
    expect(Object.keys(banco.limites)).toContain("convite:de:dona-da-loja");
    expect(JSON.stringify(banco.limites)).not.toContain(EU);
  });

  it("falha do provedor não gasta a vez do endereço, mas conta no limite por hora", async () => {
    banco.emailFalha = true;
    for (let i = 0; i < 19; i++) await convidar("ana@x.com").catch(() => {});
    banco.emailFalha = false;
    await convidar("ana@x.com");
    expect(banco.emails).toHaveLength(1);
    await expect(convidar("ana@x.com")).rejects.toThrow(/Muitos convites/);
    expect(banco.limites["convite:de:dona-da-loja"]).toBe(21);
  });

  it("o endereço convidado não aparece na chave do limite", async () => {
    await convidar("ana@x.com");
    expect(Object.keys(banco.limites)).toHaveLength(3);
    expect(JSON.stringify(banco.limites)).not.toContain("ana@x.com");
  });

  it("quem não é dona nem chega a gastar o limite", async () => {
    banco.donoPrimario = false;
    await expect(convidar("ana@x.com")).rejects.toThrow(/forbidden/);
    expect(banco.limites).toEqual({});
  });
});
