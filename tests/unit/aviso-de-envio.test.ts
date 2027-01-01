import { describe, expect, it } from "vitest";
import {
  AVISO_DE_ENVIO_INCERTO,
  AVISOS_DE_ENVIO,
  NINGUEM_RESPONDEU,
  avisoDeEnvio,
} from "@/lib/atendimento/aviso-de-envio";
import { idDoReenvio } from "@/lib/atendimento/id-do-reenvio";
import {
  AVISO_DE_ENVIO_PERMANENTE,
  MOTIVOS_PERMANENTES,
  motivoPermanente,
} from "@/lib/realtime/erro-permanente";

const A = AVISOS_DE_ENVIO;
const NAO_SAIU: string[] = [...Object.values(A), AVISO_DE_ENVIO_PERMANENTE, NINGUEM_RESPONDEU];
const FRASES = [...NAO_SAIU, AVISO_DE_ENVIO_INCERTO];

describe("a equipe lê o que fazer, nunca o código", () => {
  it.each([
    ["whatsapp_evolution_delivery_failed:not_connected", A.desconectado],
    ["whatsapp_evolution_delivery_failed:no_instance", A.desconectado],
    ["whatsapp_evolution_recusou:instancia", A.desconectado],
    ["Meta Cloud API não configurada ou desativada", A.desconectado],
    ["whatsapp_evolution_delivery_failed:provider_unreachable", A.indisponivel],
    ["whatsapp_evolution_delivery_failed:passageiro", A.indisponivel],
    ["whatsapp_evolution_recusou:acesso", A.indisponivel],
    ["whatsapp_meta_limite", A.indisponivel],
    ["whatsapp_meta_delivery_failed:token", A.conexaoVencida],
    ["O token da Meta salvo não pôde ser lido. A dona precisa salvar.", A.conexaoVencida],
    ["whatsapp_evolution_recusou:numero", A.numero],
    ["whatsapp_meta_delivery_failed:numero", A.numero],
    ["whatsapp_evolution_recusou:arquivo", A.arquivo],
    ["whatsapp_meta_delivery_failed:janela", A.janela],
    ["whatsapp_evolution_recusou:formato", A.padrao],
    ["whatsapp_meta_delivery_failed:pedido", A.padrao],
    ["whatsapp_meta_delivery_failed:outra", A.padrao],
    ["whatsapp_evolution_delivery_failed:status_superseded:generation_changed", A.padrao],
    ["whatsapp_reply_text_mismatch", AVISO_DE_ENVIO_PERMANENTE],
    // linhas antigas, com o código cru
    ["not_connected", A.desconectado],
    ["numero", A.numero],
    // o banco falhou antes do envio
    ["whatsapp_envio_reserva_falhou", A.padrao],
    ["whatsapp_reply_read_failed", A.padrao],
  ])("%s", (erro, frase) => {
    expect(avisoDeEnvio(erro)).toBe(frase);
  });

  it.each([
    null,
    "",
    "send_error",
    "send_error:Evolution /message/sendText/x 503: x",
    "provider_did_not_confirm_send",
    "TypeError: fetch failed",
    'new row violates row-level security policy for table "x"',
    // até este conserto, os dois contavam também o 400 que não prova a recusa
    "envio_recusado",
    "whatsapp_evolution_delivery_failed",
    "codigo_que_ainda_nao_existe",
  ])("ATAQUE: diz que não saiu sem prova (%s)", (erro) => {
    expect(avisoDeEnvio(erro)).toBe(AVISO_DE_ENVIO_INCERTO);
  });

  it.each(MOTIVOS_PERMANENTES.map((m) => m.codigo))("%s vira uma das frases", (erro) => {
    expect(NAO_SAIU).toContain(avisoDeEnvio(erro));
  });

  it("a frase já gravada passa como está", () => {
    for (const frase of FRASES) expect(avisoDeEnvio(frase)).toBe(frase);
  });

  it("nenhuma frase tem código nem manda usar modelo da Meta", () => {
    for (const frase of FRASES) expect(frase).not.toMatch(/\w_\w|modelo|template|loja|provedor/i);
  });
});

it("só a recusa definitiva termina na primeira tentativa", () => {
  for (const volta of [
    "whatsapp_evolution_delivery_failed:passageiro",
    "whatsapp_evolution_delivery_failed:not_connected",
    "whatsapp_meta_limite",
    "whatsapp_meta_delivery_failed:outra",
  ])
    expect(motivoPermanente(volta), volta).toBeNull();
});

describe("o id do reenvio", () => {
  const id = "0b8a6f7e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
  it("é sempre o mesmo para a mesma mensagem, e outro para o reenvio dela", () => {
    expect(idDoReenvio(id)).toBe("0b8a6f7e-1c2d-4e5f-8a9b-0c1d2e3f4a5c");
    expect(idDoReenvio(idDoReenvio(id))).toBe("0b8a6f7e-1c2d-4e5f-8a9b-0c1d2e3f4a5d");
  });
  it("no fim da contagem continua um uuid", () => {
    expect(idDoReenvio("0b8a6f7e-1c2d-4e5f-8a9b-ffffffffffff")).toBe(
      "0b8a6f7e-1c2d-4e5f-8a9b-000000000000",
    );
  });
});
