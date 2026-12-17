import { describe, expect, it, vi } from "vitest";

// o hook só é importado para conferir as frases; nada de banco aqui
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));

import {
  AVISO_CONFLITO,
  AVISO_SEM_CONFERIR,
  AVISO_TROCADO,
  avisoDepoisDaTroca,
  codigoDigitado,
  conferirNumeroNovo,
  ESPERA_PARA_REENVIAR_S,
  MENSAGEM_CODIGO_INVALIDO,
  MENSAGEM_MESMO_TELEFONE,
  MENSAGEM_NAO_CONFIRMOU,
  MENSAGEM_TELEFONE_DE_OUTRA_CONTA,
  mensagemAoConfirmar,
  mensagemAoPedirCodigo,
  segundosParaReenviar,
  telefoneLegivel,
} from "@/lib/conta/trocar-telefone";
import {
  MENSAGEM_SMS_FORA_DO_BRASIL,
  MENSAGEM_SMS_INDISPONIVEL,
  MENSAGEM_SMS_MUITAS_TENTATIVAS,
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
      MENSAGEM_SMS_MUITAS_TENTATIVAS,
      MENSAGEM_SMS_FORA_DO_BRASIL,
    ]) {
      expect(mensagemAoPedirCodigo({ message: frase, status: 503 })).toBe(frase);
    }
  });

  it("as frases do hook e as da tela são as mesmas (um lugar só)", () => {
    expect(hook.MENSAGEM_SMS_INDISPONIVEL).toBe(MENSAGEM_SMS_INDISPONIVEL);
    expect(hook.MENSAGEM_SMS_MUITAS_TENTATIVAS).toBe(MENSAGEM_SMS_MUITAS_TENTATIVAS);
    expect(hook.MENSAGEM_SMS_FORA_DO_BRASIL).toBe(MENSAGEM_SMS_FORA_DO_BRASIL);
  });

  it("traduz os códigos do Auth", () => {
    expect(
      mensagemAoPedirCodigo({
        code: "phone_exists",
        status: 422,
        message: "A user with this phone number has already been registered",
      }),
    ).toBe(MENSAGEM_TELEFONE_DE_OUTRA_CONTA);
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
      MENSAGEM_TELEFONE_DE_OUTRA_CONTA,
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
