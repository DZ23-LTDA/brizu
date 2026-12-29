/**
 * O que o cliente mandou volta para a tela só para a equipe do estabelecimento da conversa, só da
 * mensagem dela, sem localização e sem chamar IA. O provedor é o fetch falso; o resto é o código de verdade.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ascii,
  contem,
  jpeg,
  juntar,
  riff,
  SEGREDOS,
  VP8L,
} from "../fixtures/fotos-com-localizacao";
import { LUGAR, video } from "../fixtures/video-com-localizacao";
import { makeSupabaseMock } from "../setup/supabase-mock";

const LOJA = "11111111-1111-4111-8111-111111111111";
const OUTRA = "22222222-2222-4222-8222-222222222222";
const CONV = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONV_DA_OUTRA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const AUDIO = "00000000-0000-4000-8000-000000000001";
const ENVIADO = "00000000-0000-4000-8000-000000000002";
const FOTO = "00000000-0000-4000-8000-000000000003";
const AUDIO_DA_OUTRA = "00000000-0000-4000-8000-000000000004";
const VIDEO = "00000000-0000-4000-8000-000000000005";
const DOCUMENTO = "00000000-0000-4000-8000-000000000006";
const FIGURINHA = "00000000-0000-4000-8000-000000000007";
const ENVIADO_DO_CELULAR = "00000000-0000-4000-8000-000000000009";
const TEXTO = "00000000-0000-4000-8000-000000000008";

const estado = vi.hoisted(() => ({
  // o que o servidor lê e o que o banco deixa a pessoa ler (RLS)
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  sessao: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  /** papel da pessoa neste estabelecimento; null = nenhum */
  papel: "owner" as string | null,
  cabe: true,
  contas: [] as string[],
  provedor: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validar: (d: unknown) => unknown = (d) => d;
    const b = {
      middleware: () => b,
      validator: (v: (d: unknown) => unknown) => ((validar = v), b),
      handler: (h: (a: unknown) => unknown) => async (data: unknown) =>
        h({ data: validar(data), context: { supabase: estado.sessao, userId: "pessoa-1" } }),
    };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async (conta: string) => (estado.contas.push(conta), { allowed: estado.cabe }),
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import {
  buscarMidiaRecebida,
  MIDIA_INDISPONIVEL,
} from "@/lib/atendimento/midia-recebida.functions";
import { logger } from "@/lib/infra/logger";
import { instanceNameForShop } from "@/lib/atendimento/instancia-da-loja.server";
import { createWhatsAppStorageReference } from "@/lib/atendimento/whatsapp-media-reference";
import { RECUSA_OUTRA_LOJA, RECUSA_SEM_EQUIPE } from "@/lib/atendimento/whatsapp-conversa-da-loja";

const referencia = (shopId: string, conversa: string) =>
  createWhatsAppStorageReference({ shopId, path: `${shopId}/${conversa}/arquivo` });
const EQUIPE = ["owner", "admin", "manager", "receptionist"];
const pedir = (muda: Record<string, string> = {}) =>
  (buscarMidiaRecebida as unknown as (d: unknown) => Promise<unknown>)({
    conversationId: CONV,
    shopId: LOJA,
    messageId: AUDIO,
    ...muda,
  });
const responde = (corpo: unknown) =>
  estado.provedor.mockImplementation(async () => Response.json(corpo));
const chega = (bytes: Uint8Array, mimetype: string) =>
  responde({ base64: Buffer.from(bytes).toString("base64"), mimetype });
const abrir = async (messageId: string) =>
  (await pedir({ messageId })) as { tipo: string; mimeType: string; base64: string };

beforeEach(() => {
  vi.stubEnv("EVOLUTION_API_KEY", "chave-de-teste");
  vi.stubEnv("EVOLUTION_API_URL", "https://evolution.invalid");
  vi.stubGlobal("fetch", estado.provedor);
  estado.provedor.mockReset();
  responde({ base64: "T2dnUw==", mimetype: "audio/ogg; codecs=opus" });
  estado.papel = "owner";
  estado.cabe = true;
  estado.contas = [];
  const msg = (
    id: string,
    conv: string,
    loja: string,
    direction: string,
    media_type: string | null,
  ) => ({
    id,
    conversation_id: conv,
    shop_id: loja,
    direction,
    media_type,
    external_id: `wa-${id.at(-1)}`,
  });
  const tabelas = {
    whatsapp_conversations: [
      { id: CONV, shop_id: LOJA, phone: "5511900000001" },
      { id: CONV_DA_OUTRA, shop_id: OUTRA, phone: "5511900000002" },
    ],
    whatsapp_messages: [
      msg(AUDIO, CONV, LOJA, "inbound", "audio"),
      {
        ...msg(ENVIADO, CONV, LOJA, "outbound", "image"),
        media_url: referencia(LOJA, CONV),
      },
      msg(ENVIADO_DO_CELULAR, CONV, LOJA, "outbound", "image"),
      msg(FOTO, CONV, LOJA, "inbound", "image"),
      msg(VIDEO, CONV, LOJA, "inbound", "video"),
      msg(DOCUMENTO, CONV, LOJA, "inbound", "document"),
      msg(FIGURINHA, CONV, LOJA, "inbound", "sticker"),
      msg(TEXTO, CONV, LOJA, "inbound", null),
      msg(AUDIO_DA_OUTRA, CONV_DA_OUTRA, OUTRA, "inbound", "audio"),
    ],
    shops: [
      { id: LOJA, whatsapp_instance_name: instanceNameForShop(LOJA) },
      { id: OUTRA, whatsapp_instance_name: instanceNameForShop(OUTRA) },
    ],
  };
  // a régua do banco (is_shop_staff): o profissional não atende conversas
  const rpc = {
    is_shop_staff: () => EQUIPE.includes(estado.papel ?? ""),
  };
  estado.sb = makeSupabaseMock(tabelas, { rpc });
  // a coluna da conexão é fechada à sessão
  estado.sessao = makeSupabaseMock({ ...tabelas, shops: [] }, { rpc });
});

describe("ouvir o áudio recebido", () => {
  it("a equipe ouve: uma ida ao provedor, com a chave do banco, e nenhuma à IA", async () => {
    await expect(pedir()).resolves.toEqual({
      situacao: "aberta",
      tipo: "audio",
      base64: "T2dnUw==",
      mimeType: "audio/ogg; codecs=opus",
    });
    expect(estado.provedor).toHaveBeenCalledTimes(1);
    const [url, init] = estado.provedor.mock.calls[0]!;
    expect(url).toBe(
      `https://evolution.invalid/chat/getBase64FromMediaMessage/${instanceNameForShop(LOJA)}`,
    );
    expect(JSON.parse(init.body).message.key).toEqual({
      id: "wa-1",
      remoteJid: "5511900000001@s.whatsapp.net",
      fromMe: false,
    });
  });

  it("a etiqueta do MP3 sai, e não serve de capa para um MP4", async () => {
    const etiqueta = Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 2, 0x41, 0x42]);
    const mp3 = Buffer.from([0xff, 0xfb, 0x90, 0x00]);
    responde({ base64: Buffer.concat([etiqueta, mp3]).toString("base64"), mimetype: "audio/mpeg" });
    await expect(pedir({ messageId: AUDIO })).resolves.toMatchObject({
      base64: mp3.toString("base64"),
    });
    const mp4 = Buffer.from([0, 0, 0, 12, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
    responde({ base64: Buffer.concat([etiqueta, mp4]).toString("base64"), mimetype: "audio/mpeg" });
    await expect(pedir({ messageId: AUDIO })).resolves.toEqual({ situacao: "nao_mostramos" });
  });

  it("áudio em MP4 que não dá para limpar com certeza não chega à tela", async () => {
    // uma caixa "ftyp" solta: sem filme dentro, o limpador recusa
    const mp4 = Buffer.from([0, 0, 0, 12, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
    responde({ base64: mp4.toString("base64"), mimetype: "audio/mp4" });
    await expect(pedir({ messageId: AUDIO })).resolves.toEqual({ situacao: "nao_mostramos" });
    // nem com outra caixa na frente do "ftyp"
    const comSobra = Buffer.concat([Buffer.from([0, 0, 0, 8, 0x66, 0x72, 0x65, 0x65]), mp4]);
    responde({ base64: comSobra.toString("base64"), mimetype: "audio/mp4" });
    await expect(pedir({ messageId: AUDIO })).resolves.toEqual({ situacao: "nao_mostramos" });
  });

  it("com o nome da conexão de outro estabelecimento gravado no seu, não ouve", async () => {
    estado.sb!.tabelas.shops![0]!.whatsapp_instance_name = instanceNameForShop(OUTRA);
    await expect(pedir()).rejects.toThrow(MIDIA_INDISPONIVEL);
    expect(estado.provedor).not.toHaveBeenCalled();
  });

  it.each(EQUIPE)("%s abre a foto", async (papel) => {
    estado.papel = papel;
    chega(jpeg(6), "image/jpeg");
    await expect(pedir({ messageId: FOTO })).resolves.toMatchObject({ situacao: "aberta" });
  });

  // null: cliente, estranho, ex-membro e equipe de outro estabelecimento, sem papel neste
  it.each(
    ["professional", null].flatMap((p) => [AUDIO, FOTO, VIDEO, DOCUMENTO].map((m) => [p, m])),
  )("%s é recusado antes de ir ao WhatsApp (%s)", async (papel, messageId) => {
    estado.papel = papel;
    await expect(pedir({ messageId: messageId! })).rejects.toThrow(RECUSA_SEM_EQUIPE);
    expect(estado.provedor).not.toHaveBeenCalled();
  });

  it.each(["whatsapp_conversations", "whatsapp_messages"])(
    "quem o banco não deixa ler %s não ouve, mesmo sendo da equipe",
    async (fechada) => {
      const { whatsapp_conversations, whatsapp_messages } = estado.sb!.tabelas;
      estado.sessao = makeSupabaseMock(
        { whatsapp_conversations, whatsapp_messages, [fechada]: [] } as never,
        { rpc: { is_shop_staff: () => true } },
      );
      await expect(pedir()).rejects.toThrow();
      expect(estado.provedor).not.toHaveBeenCalled();
    },
  );

  it("a conversa de outro estabelecimento não é encontrada", async () => {
    await expect(pedir({ conversationId: CONV_DA_OUTRA })).rejects.toThrow(RECUSA_OUTRA_LOJA);
    expect(estado.provedor).not.toHaveBeenCalled();
  });

  it.each([
    ["mensagem de outra conversa", AUDIO_DA_OUTRA],
    ["mensagem de texto", TEXTO],
  ])("%s: nada é buscado", async (_caso, messageId) => {
    await expect(pedir({ messageId })).rejects.toThrow(MIDIA_INDISPONIVEL);
    expect(estado.provedor).not.toHaveBeenCalled();
  });

  it("sem lugar no limite por pessoa, nada é buscado", async () => {
    estado.cabe = false;
    await expect(pedir()).rejects.toThrow("Aguarde um instante");
    expect(estado.provedor).not.toHaveBeenCalled();
  });

  it("página no lugar do áudio: não volta para a tela", async () => {
    responde({ base64: "PGh0bWw+", mimetype: "text/html" });
    await expect(pedir()).resolves.toEqual({ situacao: "nao_mostramos" });
  });

  it.each([
    ["o provedor recusa", 400],
    ["o provedor responde sem o arquivo", 200],
  ])("%s: a tela sabe que o WhatsApp não entregou", async (_caso, status) => {
    estado.provedor.mockImplementation(async () => Response.json({}, { status }));
    await expect(pedir()).resolves.toEqual({ situacao: "nao_entregue" });
  });

  it("o provedor está fora do ar: falha, para tentar de novo", async () => {
    estado.provedor.mockImplementation(async () => Response.json({}, { status: 503 }));
    await expect(pedir()).rejects.toThrow(MIDIA_INDISPONIVEL);
  });

  it("arquivo grande demais: a leitura para no teto, com prazo para o provedor", async () => {
    let lidos = 0;
    estado.provedor.mockImplementation(
      async () =>
        new Response(
          new ReadableStream({
            pull(c) {
              lidos += 1024 * 1024;
              c.enqueue(new Uint8Array(1024 * 1024));
            },
          }),
        ),
    );
    await expect(pedir()).rejects.toThrow(MIDIA_INDISPONIVEL);
    expect(lidos).toBeLessThan(13 * 1024 * 1024);
    expect(estado.provedor.mock.calls[0]![1].signal).toBeInstanceOf(AbortSignal);
  });
});

/** GIF de um quadro, com o tamanho dito no cabeçalho. */
const gif = (lado: number) => {
  const l = [lado & 0xff, lado >> 8];
  const quadro = [0x2c, 0, 0, 0, 0, 2, 0, 2, 0, 0, 2, 2, 0x4c, 0x01, 0];
  return juntar(ascii("GIF89a"), l, l, [0, 0, 0], quadro, [0x3b]);
};

describe("o que o estabelecimento enviou", () => {
  const baixar = vi.fn();
  beforeEach(() => {
    baixar.mockReset().mockResolvedValue({ data: new Blob(["x"], { type: "image/jpeg" }) });
    Object.assign(estado.sb!, { storage: { from: () => ({ download: baixar }) } });
  });
  const enviada = () =>
    estado.sb!.tabelas.whatsapp_messages!.find((m) => m.id === ENVIADO) as Record<string, unknown>;

  it("pelo painel: sai do nosso arquivo privado, sem ir ao WhatsApp nem mostrar o endereço", async () => {
    const r = await pedir({ messageId: ENVIADO });
    expect(r).toEqual({
      situacao: "aberta",
      tipo: "foto",
      base64: "eA==",
      mimeType: "image/jpeg",
    });
    expect(baixar).toHaveBeenCalledExactlyOnceWith(`${LOJA}/${CONV}/arquivo`);
    expect(estado.provedor).not.toHaveBeenCalled();
  });

  it("pelo celular do estabelecimento: vem do WhatsApp, como enviada", async () => {
    chega(jpeg(6), "image/jpeg");
    await expect(pedir({ messageId: ENVIADO_DO_CELULAR })).resolves.toMatchObject({ tipo: "foto" });
    const corpo = JSON.parse(estado.provedor.mock.calls[0]![1].body);
    expect(corpo.message.key.fromMe).toBe(true);
    expect(baixar).not.toHaveBeenCalled();
  });

  it.each(["professional", null])("%s não abre", async (papel) => {
    estado.papel = papel;
    await expect(pedir({ messageId: ENVIADO })).rejects.toThrow(RECUSA_SEM_EQUIPE);
    expect(baixar).not.toHaveBeenCalled();
  });

  it.each([
    ["de outro estabelecimento", () => referencia(OUTRA, CONV_DA_OUTRA)],
    ["de outra conversa", () => referencia(LOJA, CONV_DA_OUTRA)],
  ])("arquivo %s gravado na mensagem não é lido", async (_caso, outra) => {
    enviada().media_url = outra();
    chega(jpeg(6), "image/jpeg");
    await pedir({ messageId: ENVIADO });
    expect(baixar).not.toHaveBeenCalled();
  });

  it("apagado pelo prazo de guarda: não está mais disponível; outra falha deixa tentar de novo", async () => {
    baixar.mockResolvedValue({ data: null, error: { message: "Object not found" } });
    await expect(pedir({ messageId: ENVIADO })).resolves.toEqual({ situacao: "nao_entregue" });
    baixar.mockResolvedValue({ data: null, error: { message: "fetch failed" } });
    await expect(pedir({ messageId: ENVIADO })).rejects.toThrow(MIDIA_INDISPONIVEL);
  });
});

describe("foto, figurinha, vídeo e documento", () => {
  it("visualização única não é reaberta", async () => {
    const m = estado.sb!.tabelas.whatsapp_messages!.find((x) => x.id === FOTO)!;
    Object.assign(m, { body: "[visualização única]" });
    await expect(pedir({ messageId: FOTO })).resolves.toEqual({ situacao: "nao_mostramos" });
    expect(estado.provedor).not.toHaveBeenCalled();
  });

  it("a foto e o vídeo chegam à tela sem localização nem aparelho", async () => {
    chega(jpeg(6), "image/jpeg");
    const foto = await abrir(FOTO);
    expect(foto).toMatchObject({ tipo: "foto", mimeType: "image/jpeg" });
    for (const s of SEGREDOS) expect(contem(Buffer.from(foto.base64, "base64"), s)).toBe(false);

    chega(video(), "video/mp4");
    const filme = await abrir(VIDEO);
    expect(filme).toMatchObject({ tipo: "video", mimeType: "video/mp4" });
    expect(contem(Buffer.from(filme.base64, "base64"), LUGAR)).toBe(false);
  });

  it("figurinha e PDF abrem, e foto mandada como documento é tratada como foto", async () => {
    chega(riff(VP8L), "image/webp");
    expect(await abrir(FIGURINHA)).toMatchObject({ tipo: "foto", mimeType: "image/webp" });
    chega(gif(2), "image/gif");
    expect(await abrir(DOCUMENTO)).toMatchObject({ tipo: "foto", mimeType: "image/gif" });
    chega(ascii("%PDF-1.7 comprovante"), "application/pdf");
    expect(await abrir(DOCUMENTO)).toMatchObject({ tipo: "pdf", mimeType: "application/pdf" });
    chega(jpeg(6), "application/octet-stream");
    expect(await abrir(DOCUMENTO)).toMatchObject({ tipo: "foto", mimeType: "image/jpeg" });
  });

  const svg = ascii('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');
  it.each([
    ["SVG dito foto", FOTO, svg, "image/jpeg"],
    ["página dita foto", FOTO, ascii("<!doctype html><script>1</script>"), "image/png"],
    ["página dita PDF", DOCUMENTO, ascii("<html>%PDF-1.7</html>"), "application/pdf"],
    ["página dita vídeo", VIDEO, ascii("<html><body>ftyp</body>"), "video/mp4"],
    ["HEIC", FOTO, juntar([0, 0, 0, 16], ascii("ftypheic"), [0, 0, 0, 0]), "image/heic"],
    ["Word", DOCUMENTO, ascii("PK\u0003\u0004word/document.xml"), "application/pdf"],
    ["foto cortada", FOTO, jpeg(6).slice(0, 40), "image/jpeg"],
    ["GIF de pontos demais", FOTO, gif(0xffff), "image/gif"],
    ["vazio", DOCUMENTO, ascii(" "), "application/pdf"],
  ])("%s: não sai do servidor", async (_caso, messageId, bytes, mimetype) => {
    chega(bytes, mimetype);
    await expect(pedir({ messageId })).resolves.toEqual({ situacao: "nao_mostramos" });
  });

  it("apagada a mensagem (12 meses) ou a conversa, o arquivo não abre mais, mesmo que o WhatsApp ainda o tenha", async () => {
    chega(jpeg(6), "image/jpeg");
    await abrir(FOTO);
    const { whatsapp_conversations, whatsapp_messages, shops } = estado.sb!.tabelas;
    const comSessao = (muda: object) =>
      (estado.sessao = makeSupabaseMock(
        { whatsapp_conversations, whatsapp_messages, shops, ...muda } as never,
        { rpc: { is_shop_staff: () => true } },
      ));
    comSessao({ whatsapp_messages: whatsapp_messages!.filter((m) => m.id !== FOTO) });
    await expect(pedir({ messageId: FOTO })).rejects.toThrow(MIDIA_INDISPONIVEL);
    // apagar a conversa leva as mensagens junto (ON DELETE CASCADE)
    comSessao({ whatsapp_conversations: [], whatsapp_messages: [] });
    await expect(pedir({ messageId: FOTO })).rejects.toThrow(RECUSA_OUTRA_LOJA);
    expect(estado.provedor).toHaveBeenCalledTimes(1);
  });

  it("de mensagem apagada para todos não se busca o arquivo no provedor", async () => {
    for (const banco of [estado.sb!, estado.sessao!])
      banco.tabelas.whatsapp_messages![0]!.apagada_em = "2031-01-01T00:00:00Z";
    await expect(pedir()).rejects.toThrow(MIDIA_INDISPONIVEL);
    expect(estado.provedor).not.toHaveBeenCalled();
  });

  it("enviada pelo painel e apagada: o arquivo guardado não é servido", async () => {
    for (const banco of [estado.sb!, estado.sessao!])
      banco.tabelas.whatsapp_messages!.find((m) => m.id === ENVIADO)!.apagada_em =
        "2031-01-01T00:00:00Z";
    await expect(pedir({ messageId: ENVIADO })).rejects.toThrow(MIDIA_INDISPONIVEL);
    expect(baixar).not.toHaveBeenCalled();
    expect(estado.provedor).not.toHaveBeenCalled();
  });

  it("com dois abrindo, o terceiro da mesma pessoa é recusado sem ir ao WhatsApp", async () => {
    let soltar = () => {};
    const espera = new Promise<void>((r) => (soltar = r));
    const base64 = Buffer.from(jpeg(6)).toString("base64");
    const resposta = (corpo: string) => async () => {
      await espera;
      return Response.json({ base64: corpo, mimetype: "audio/ogg" });
    };
    estado.provedor.mockImplementation(resposta(base64));
    estado.provedor.mockImplementationOnce(resposta("T2dnUw=="));
    // um de cada vez até o WhatsApp: juntos, o vitest perde os módulos simulados
    const audio = pedir({ messageId: AUDIO });
    await vi.waitFor(() => expect(estado.provedor).toHaveBeenCalledTimes(1));
    const foto = pedir({ messageId: FOTO });
    await vi.waitFor(() => expect(estado.provedor).toHaveBeenCalledTimes(2));
    for (const messageId of [AUDIO, VIDEO]) {
      await expect(pedir({ messageId })).rejects.toThrow("Aguarde um instante");
    }
    expect(estado.provedor).toHaveBeenCalledTimes(2);
    soltar();
    await expect(audio).resolves.toMatchObject({ tipo: "audio" });
    await expect(foto).resolves.toMatchObject({ tipo: "foto" });
    // a vaga volta depois
    await expect(pedir({ messageId: FOTO })).resolves.toMatchObject({ situacao: "aberta" });
  });

  it("erro do banco não vira 'arquivo não existe' calado", async () => {
    estado.sb = makeSupabaseMock(estado.sb!.tabelas as never, {
      erros: { "shops.select": { message: "fora do ar", code: "57P01" } },
    });
    await expect(pedir({ messageId: FOTO })).rejects.toThrow(MIDIA_INDISPONIVEL);
    expect(logger.error).toHaveBeenCalledWith(
      "[midia-recebida] leitura falhou",
      expect.objectContaining({ conexao: "57P01" }),
    );
  });

  it("ver fotos não gasta a vez de ouvir áudio", async () => {
    await pedir();
    chega(jpeg(6), "image/jpeg");
    await abrir(FOTO);
    expect(estado.contas).toEqual(["wa:ouvir:user:pessoa-1", "wa:ver:user:pessoa-1"]);
  });
});
