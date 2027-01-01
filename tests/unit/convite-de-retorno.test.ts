/**
 * Convite de retorno (3484): só sai depois de o banco dizer que ainda pode; divide o limite por minuto com as campanhas; o que
 * pode ter saído nunca se repete; a recusa de uma pessoa não para as outras, e a queda da conexão para só aquele estabelecimento.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  fila: [] as unknown[],
  registros: [] as Array<Record<string, unknown>>,
  limites: [] as string[],
  aindaPode: true,
  temVez: true,
  falhasAoGravar: 0,
  enviar: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (nome: string, args: Record<string, unknown>) => {
      if (nome === "brizu_retornos_a_enviar") return { data: estado.fila, error: null };
      if (nome === "rate_limit_check") {
        estado.limites.push(String(args._key));
        return { data: [{ allowed: estado.temVez }], error: null };
      }
      estado.registros.push(args);
      if (args._resultado !== "tentando" && estado.falhasAoGravar-- > 0) {
        return { data: null, error: { message: "queda" } };
      }
      return { data: args._resultado !== "tentando" || estado.aindaPode, error: null };
    },
  },
}));
vi.mock("@/lib/atendimento/whatsapp-hub.server", () => ({
  sendText: (...a: unknown[]) => estado.enviar(...a),
}));
vi.mock("@/lib/config/publico", () => ({ origemDoSite: () => "https://brizu.example.com" }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

const { enviarConvitesDeRetorno } = await import("@/lib/atendimento/convite-de-retorno.server");
const { OutboxDeliveryUncertainError } = await import("@/lib/realtime/delivery-uncertain.server");
const { conviteDeRetorno } = await import("@/lib/atendimento/mensagens-whatsapp");
const { enderecoDoRetorno, lerRetornoDoLink } = await import("@/lib/link-de-agendamento");

const CODIGO = "0123456789abcdef0123456789abcdef";
const convite = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  shop_id: "loja-1",
  client_id: `cliente-${id}`,
  nome: "Ana Souza",
  telefone: "11987654321",
  loja: "Estúdio Bela",
  slug: "estudio-bela",
  codigo: CODIGO,
  ...extra,
});
const passos = () => estado.registros.map((r) => `${String(r._id)}:${String(r._resultado)}`);
const rodar = async () => {
  const rodada = enviarConvitesDeRetorno();
  await vi.runAllTimersAsync();
  return rodada;
};

beforeEach(() => {
  vi.useFakeTimers();
  estado.fila = [convite("r1")];
  estado.registros = [];
  estado.limites = [];
  estado.aindaPode = true;
  estado.temVez = true;
  estado.falhasAoGravar = 0;
  estado.enviar.mockReset().mockResolvedValue({ id: "recibo", status: "sent" });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("mensagem e endereço", () => {
  it("não dizem o serviço e ensinam a sair", () => {
    const link = enderecoDoRetorno("https://brizu.example.com/", "estudio-bela", CODIGO);
    expect(link).toBe(
      `https://brizu.example.com/agendar/estudio-bela?retorno=${CODIGO}&via=whatsapp`,
    );
    expect(lerRetornoDoLink(new URL(link).search)).toBe(CODIGO);
    expect(conviteDeRetorno({ nome: "Ana Souza", loja: "Estúdio Bela", link })).toBe(
      `Oi, Ana. Está na hora do seu retorno em Estúdio Bela. Escolha o melhor horário: ${link}\n\nPara não receber mais, responda SAIR.`,
    );
    expect(conviteDeRetorno({ nome: " ", loja: "Bela", link })).toMatch(/^Oi! Está na hora/);
  });

  it.each(["", "?retorno=", "?retorno=s1", `?retorno=${CODIGO.toUpperCase()}`])(
    "endereço %j não traz código",
    (busca) => expect(lerRetornoDoLink(busca)).toBeNull(),
  );
});

describe("rodada de envio", () => {
  it("confere no banco, envia como divulgação e registra", async () => {
    expect(await rodar()).toEqual({ enviados: 1, naoEnviados: 0, depois: 0, falhas: 0 });
    expect(passos()).toEqual(["r1:tentando", "r1:enviado"]);
    expect(estado.limites).toEqual(["whatsapp-campanha:loja-1"]);
    expect(estado.enviar).toHaveBeenCalledWith(
      expect.objectContaining({
        shopId: "loja-1",
        to: "5511987654321",
        externalId: "retorno:r1",
        deliveryRetries: 0,
        finalidade: { tipo: "marketing", clienteId: "cliente-r1" },
      }),
    );
  });

  it("o banco diz que não pode mais: nada sai, e a fila segue", async () => {
    estado.aindaPode = false;
    estado.fila = [convite("r1"), convite("r2")];
    // o banco não deixar mais (já atendeu, saiu da lista) não é falha
    expect(await rodar()).toEqual({ enviados: 0, naoEnviados: 2, depois: 0, falhas: 0 });
    expect(estado.enviar).not.toHaveBeenCalled();
  });

  it("limite por minuto esgotado: nem começa", async () => {
    estado.temVez = false;
    estado.fila = [convite("r1"), convite("r2")];
    expect(await rodar()).toEqual({ enviados: 0, naoEnviados: 0, depois: 2, falhas: 0 });
    expect(estado.registros).toEqual([]);
  });

  it("resposta incerta não volta à fila", async () => {
    estado.enviar.mockRejectedValue(new OutboxDeliveryUncertainError("incerto"));
    expect(await rodar()).toMatchObject({ falhas: 1 });
    expect(passos()).toEqual(["r1:tentando", "r1:incerto"]);
  });

  it.each([
    ["envio_bloqueado", "aceite"],
    ["whatsapp_evolution_recusou:numero", "whatsapp_evolution_recusou:numero"],
    ["whatsapp_meta_delivery_failed:janela", "whatsapp_meta_delivery_failed:janela"],
  ])("recusa da pessoa (%s): encerra o dela e atende a próxima", async (erro, motivo) => {
    estado.fila = [convite("r1"), convite("r2")];
    estado.enviar.mockRejectedValueOnce(new Error(erro));
    expect(await rodar()).toEqual({ enviados: 1, naoEnviados: 1, depois: 0, falhas: 0 });
    expect(estado.registros[1]).toMatchObject({ _resultado: "nao_enviado", _motivo: motivo });
  });

  it("WhatsApp desconectado: devolve, para aquele estabelecimento e não os outros", async () => {
    estado.fila = [convite("r1"), convite("r2"), convite("r3", { shop_id: "loja-2" })];
    estado.enviar.mockImplementation(async (e: { shopId: string }) => {
      if (e.shopId === "loja-1") {
        throw new Error("whatsapp_evolution_delivery_failed:not_connected");
      }
      return { id: "recibo", status: "sent" };
    });
    const resumo = await rodar();
    expect(passos().sort()).toEqual(["r1:devolver", "r1:tentando", "r3:enviado", "r3:tentando"]);
    expect(resumo).toEqual({ enviados: 1, naoEnviados: 0, depois: 2, falhas: 1 });
  });

  it("telefone que não dá para usar encerra sem enviar", async () => {
    estado.fila = [convite("r1", { telefone: "123" })];
    expect(await rodar()).toEqual({ enviados: 0, naoEnviados: 1, depois: 0, falhas: 1 });
    expect(passos()).toEqual(["r1:tentando", "r1:nao_enviado"]);
    expect(estado.enviar).not.toHaveBeenCalled();
  });

  it("queda ao gravar o envio: grava de novo, sem mandar de novo", async () => {
    estado.falhasAoGravar = 1;
    expect(await rodar()).toEqual({ enviados: 1, naoEnviados: 0, depois: 0, falhas: 0 });
    expect(passos()).toEqual(["r1:tentando", "r1:enviado", "r1:enviado"]);
    expect(estado.enviar).toHaveBeenCalledTimes(1);
  });
});
