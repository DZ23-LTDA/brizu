import { describe, expect, it, vi } from "vitest";

// o hook só é importado para conferir as frases; nada de banco aqui
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));

import {
  AVISO_CONFLITO,
  AVISO_SEM_CONFERIR,
  AVISO_TROCADO,
  AVISO_VINCULO_A_CONFIRMAR,
  AVISO_VINCULO_NENHUM,
  AVISO_VINCULO_SEM_CONFERIR,
  MENSAGEM_NUMERO_NAO_PODE,
  avisoDepoisDaTroca,
  avisoDepoisDeVincular,
  codigoDigitado,
  conferirNumeroNovo,
  ESPERA_PARA_REENVIAR_S,
  MENSAGEM_CODIGO_INVALIDO,
  MENSAGEM_MESMO_TELEFONE,
  MENSAGEM_NAO_CONFIRMOU,
  mensagemAoConfirmar,
  mensagemAoPedirCodigo,
  segundosParaReenviar,
  semRede,
  telefoneLegivel,
} from "@/lib/conta/trocar-telefone";
import {
  MENSAGEM_SMS_FORA_DO_BRASIL,
  MENSAGEM_SMS_INDISPONIVEL,
  MENSAGEM_SMS_JA_PEDIDO,
  MENSAGEM_SMS_MUITAS_TENTATIVAS,
  MENSAGEM_SMS_TENTE_DE_NOVO,
  mensagemDeEspera,
} from "@/lib/sms/mensagens";
import * as hook from "@/lib/sms/hook-sms.server";

/*
 * F23 passo 2, fatia 3 (R101, R102, R109): regras da tela "Trocar telefone".
 * Nenhuma frase crua do Auth (inglês) chega ao cliente.
 */
describe("conferirNumeroNovo (R109)", () => {
  it("aceita celular e fixo do Brasil com DDD e manda 55 + número ao Auth", () => {
    expect(conferirNumeroNovo("(61) 98765-4321", [])).toEqual({
      ok: true,
      nacional: "61987654321",
      paraOAuth: "5561987654321",
    });
    expect(conferirNumeroNovo("+55 61 3333-4444", [])).toEqual({
      ok: true,
      nacional: "6133334444",
      paraOAuth: "556133334444",
    });
  });

  it("recusa fora do padrão do Brasil antes de gastar SMS", () => {
    for (const ruim of ["", "123", "98765-4321", "+1 202 555 0100", "(01) 98765-4321"]) {
      expect(conferirNumeroNovo(ruim, [])).toEqual({
        ok: false,
        mensagem: MENSAGEM_SMS_FORA_DO_BRASIL,
      });
    }
  });

  it("recusa o número que a pessoa já tem, na ficha ou na conta, em qualquer forma", () => {
    expect(conferirNumeroNovo("61 98765 4321", ["61987654321"])).toEqual({
      ok: false,
      mensagem: MENSAGEM_MESMO_TELEFONE,
    });
    // a conta guarda 55 + número; ficha sem telefone não atrapalha
    expect(conferirNumeroNovo("61987654321", [null, "5561987654321"])).toEqual({
      ok: false,
      mensagem: MENSAGEM_MESMO_TELEFONE,
    });
    expect(conferirNumeroNovo("61987654321", ["61911112222", undefined]).ok).toBe(true);
  });
});

describe("mensagemAoPedirCodigo", () => {
  it("repassa as frases do hook de SMS como vieram", () => {
    for (const frase of [
      MENSAGEM_SMS_INDISPONIVEL,
      MENSAGEM_SMS_TENTE_DE_NOVO,
      MENSAGEM_SMS_JA_PEDIDO,
      mensagemDeEspera(480),
      mensagemDeEspera(80_000),
      MENSAGEM_SMS_FORA_DO_BRASIL,
    ]) {
      expect(mensagemAoPedirCodigo({ message: frase, status: 503 })).toBe(frase);
    }
  });

  it("as frases do hook e as da tela são as mesmas (um lugar só)", () => {
    expect(hook.MENSAGEM_SMS_INDISPONIVEL).toBe(MENSAGEM_SMS_INDISPONIVEL);
    expect(hook.MENSAGEM_SMS_FORA_DO_BRASIL).toBe(MENSAGEM_SMS_FORA_DO_BRASIL);
  });

  it("traduz os códigos do Auth", () => {
    expect(
      mensagemAoPedirCodigo({
        code: "phone_exists",
        status: 422,
        message: "A user with this phone number has already been registered",
      }),
    ).toBe(MENSAGEM_NUMERO_NAO_PODE);
    expect(mensagemAoPedirCodigo({ code: "validation_failed", status: 400 })).toBe(
      MENSAGEM_SMS_FORA_DO_BRASIL,
    );
    expect(
      mensagemAoPedirCodigo({
        code: "over_sms_send_rate_limit",
        status: 429,
        message: "For security purposes, you can only request this after 42 seconds.",
      }),
    ).toBe(MENSAGEM_SMS_MUITAS_TENTATIVAS);
    expect(mensagemAoPedirCodigo({ status: 429 })).toBe(MENSAGEM_SMS_MUITAS_TENTATIVAS);
  });

  it("qualquer outro erro vira a frase de indisponível, nunca o texto cru", () => {
    for (const erro of [
      // telefone sem código recusado pelo banco (20261124003588): a resposta do Auth de verdade
      { code: "unexpected_failure", status: 500, message: "Error confirming user" },
      { code: "sms_send_failed", status: 500, message: "Error sending phone change OTP" },
      { code: "unexpected_failure", status: 500, message: "Unexpected failure" },
      { code: "phone_provider_disabled", status: 400, message: "Phone logins are disabled" },
      { message: "Failed to fetch" },
      null,
      undefined,
    ]) {
      expect(mensagemAoPedirCodigo(erro)).toBe(MENSAGEM_SMS_INDISPONIVEL);
    }
  });
});

describe("mensagemAoConfirmar (R102)", () => {
  it("código errado ou vencido", () => {
    expect(
      mensagemAoConfirmar({
        code: "otp_expired",
        status: 403,
        message: "Token has expired or is invalid",
      }),
    ).toBe(MENSAGEM_CODIGO_INVALIDO);
    expect(mensagemAoConfirmar({ status: 403 })).toBe(MENSAGEM_CODIGO_INVALIDO);
  });

  it("número tomado por outra conta entre o pedido e o código", () => {
    expect(mensagemAoConfirmar({ code: "phone_exists", status: 422 })).toBe(
      MENSAGEM_NUMERO_NAO_PODE,
    );
  });

  it("limite e falha genérica, sem texto cru", () => {
    expect(mensagemAoConfirmar({ code: "over_request_rate_limit", status: 429 })).toBe(
      MENSAGEM_SMS_MUITAS_TENTATIVAS,
    );
    expect(mensagemAoConfirmar({ status: 500, message: "boom" })).toBe(MENSAGEM_NAO_CONFIRMOU);
    expect(mensagemAoConfirmar(null)).toBe(MENSAGEM_NAO_CONFIRMOU);
  });
});

describe("segundosParaReenviar", () => {
  it("usa os segundos que o Auth pede, dentro de 1 s a 10 min", () => {
    expect(
      segundosParaReenviar({
        message: "For security purposes, you can only request this after 42 seconds.",
      }),
    ).toBe(42);
    expect(segundosParaReenviar({ message: "only request this after 0 seconds." })).toBe(1);
    expect(segundosParaReenviar({ message: "only request this after 120 seconds." })).toBe(120);
    // nunca mais de 10 minutos (a janela do limite do hook)
    expect(segundosParaReenviar({ message: "only request this after 9999 seconds." })).toBe(600);
  });

  it("sem número na frase, a espera padrão", () => {
    expect(segundosParaReenviar({ message: MENSAGEM_SMS_MUITAS_TENTATIVAS })).toBe(
      ESPERA_PARA_REENVIAR_S,
    );
    expect(segundosParaReenviar(null)).toBe(ESPERA_PARA_REENVIAR_S);
  });
});

describe("avisoDepoisDaTroca (R104, R111)", () => {
  it("todas as fichas com o número novo: trocado", () => {
    expect(
      avisoDepoisDaTroca([{ phone: "61987654321" }, { phone: "5561987654321" }], "61987654321"),
    ).toBe(AVISO_TROCADO);
  });

  it("uma loja ficou com o número antigo (conflito): diz isso, mesmo que outra tenha mudado", () => {
    expect(
      avisoDepoisDaTroca([{ phone: "61987654321" }, { phone: "61999990000" }], "61987654321"),
    ).toBe(AVISO_CONFLITO);
    expect(avisoDepoisDaTroca([{ phone: null }], "61987654321")).toBe(AVISO_CONFLITO);
  });

  it("sem conseguir ler as fichas, ou sem ficha nenhuma: não afirma nada sobre a loja", () => {
    expect(avisoDepoisDaTroca(null, "61987654321")).toBe(AVISO_SEM_CONFERIR);
    // lista vazia não é "todas trocadas"
    expect(avisoDepoisDaTroca([], "61987654321")).toBe(AVISO_SEM_CONFERIR);
  });
});

describe("telefoneLegivel e codigoDigitado", () => {
  it("formata celular e fixo para a pessoa conferir", () => {
    expect(telefoneLegivel("61987654321")).toBe("(61) 98765-4321");
    expect(telefoneLegivel("6133334444")).toBe("(61) 3333-4444");
  });

  it("o código fica só com os dígitos", () => {
    expect(codigoDigitado(" 123 456 ")).toBe("123456");
    expect(codigoDigitado("12-34-56")).toBe("123456");
    expect(codigoDigitado("abc")).toBe("");
  });
});

describe("vincular os cadastros pelo telefone (R031)", () => {
  it("conta as fichas da conta com o número confirmado, em qualquer escrita", () => {
    const fichas = [{ phone: "61987654321" }, { phone: "(61) 98765-4321" }, { phone: null }];
    expect(avisoDepoisDeVincular(fichas, "61987654321")).toBe(
      "Pronto: 2 cadastros com este número estão na sua conta.",
    );
    expect(avisoDepoisDeVincular([{ phone: "61987654321" }], "61987654321")).toBe(
      "Pronto: 1 cadastro com este número está na sua conta.",
    );
  });

  it("nenhuma ficha com o número (só de outro número, ou nenhuma): manda falar com a loja", () => {
    expect(avisoDepoisDeVincular([], "61987654321")).toBe(AVISO_VINCULO_NENHUM);
    // ligado e ainda sem confirmação do estabelecimento: não diz que nada foi ligado
    expect(avisoDepoisDeVincular([], "61987654321", true)).toBe(AVISO_VINCULO_A_CONFIRMAR);
    expect(avisoDepoisDeVincular([{ phone: "61911112222" }], "61987654321")).toBe(
      AVISO_VINCULO_NENHUM,
    );
  });

  it("sem conseguir ler as fichas: não afirma nada sobre a ligação", () => {
    expect(avisoDepoisDeVincular(null, "61987654321")).toBe(AVISO_VINCULO_SEM_CONFERIR);
  });

  it("no modo vincular só o telefone da conta é 'o mesmo de hoje'; conta sem telefone aceita o da ficha", () => {
    expect(conferirNumeroNovo("61999990000", [""])).toEqual({
      ok: true,
      nacional: "61999990000",
      paraOAuth: "5561999990000",
    });
    expect(conferirNumeroNovo("61999990000", ["5561999990000"])).toEqual({
      ok: false,
      mensagem: MENSAGEM_MESMO_TELEFONE,
    });
  });

  it("número de outra conta: a mesma frase neutra na troca e na vinculação, ao pedir e ao confirmar", () => {
    const erro = { code: "phone_exists", status: 422, message: "A user with this phone..." };
    expect(mensagemAoPedirCodigo(erro)).toBe(MENSAGEM_NUMERO_NAO_PODE);
    expect(mensagemAoConfirmar(erro)).toBe(MENSAGEM_NUMERO_NAO_PODE);
    expect(MENSAGEM_NUMERO_NAO_PODE).not.toMatch(/outra conta|já está|cadastrad/i);
  });

  it("sem rede só quando o navegador diz que está fora do ar", () => {
    vi.stubGlobal("navigator", { onLine: false });
    expect(semRede()).toBe(true);
    vi.stubGlobal("navigator", { onLine: true });
    expect(semRede()).toBe(false);
    // sem a informação (servidor, navegador antigo): não trava o pedido
    vi.stubGlobal("navigator", {});
    expect(semRede()).toBe(false);
    vi.unstubAllGlobals();
  });
});
