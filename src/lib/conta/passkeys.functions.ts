/**
 * WebAuthn / Passkeys server functions.
 * Enables Face ID / Touch ID / Fingerprint / Windows Hello sign-in.
 *
 * Flow:
 *  - register: signed-in user → generateRegistrationOptions → browser create()
 *              → verifyRegistration → store credential.
 *  - authenticate: any visitor (passes email or discovers via residentKey)
 *              → generateAuthenticationOptions → browser get()
 *              → verifyAuthentication → sessão aberta AQUI, já marcada como confirmada
 *              pela chave (20261124003414); o navegador recebe só os tokens.
 */
import { ambienteDoProcesso } from "@/lib/config/ambiente.server";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import type {
  AuthenticatorTransportFuture,
  PublicKeyCredentialCreationOptionsJSON,
  WebAuthnCredential,
  verifyRegistrationResponse as VerifyRegistrationResponseFn,
  verifyAuthenticationResponse as VerifyAuthenticationResponseFn,
} from "@simplewebauthn/server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { logger } from "@/lib/infra/logger";
import { AVISO_RECUPERACAO } from "@/lib/conta/erro-de-autenticacao";
import { configuracaoPasskey } from "@/lib/conta/passkeys-config";

/**
 * Limite por chave. Falha do limitador fecha a porta, como no OTP. O IP vem do
 * getClientIp do limitador, que só confia no header que o NOSSO proxy escreve
 * (o `cf-connecting-ip` que se lia aqui era escrito pelo próprio cliente: sem
 * Cloudflare na frente, cada pedido trocava de balde).
 */
async function dentroDoLimite(
  chave: (ip: string) => string,
  limite: number,
  janelaSegundos: number,
): Promise<boolean> {
  try {
    const { checkRateLimit, getClientIp } = await import("@/lib/infra/rate-limit.server");
    let ip = "unknown";
    try {
      const req = getRequest();
      if (req) ip = getClientIp(req);
    } catch {
      /* sem request (chamada interna): balde "unknown" */
    }
    return (await checkRateLimit(chave(ip), limite, janelaSegundos)).allowed;
  } catch {
    return false;
  }
}

/**
 * Extrai o `challenge` que o autenticador realmente assinou.
 *
 * O `clientDataJSON` é parte do material assinado pela chave privada: o valor
 * lido aqui é o mesmo que `verifyAuthenticationResponse` vai conferir contra o
 * `expectedChallenge`. Usá-lo para LOCALIZAR o desafio no banco é o que amarra
 * uma cerimônia a um único registro — em vez de "o último desafio que alguém
 * criou".
 */
function challengeFromClientData(clientDataJSON: string): string | null {
  try {
    const json = JSON.parse(Buffer.from(clientDataJSON, "base64url").toString("utf8")) as {
      challenge?: unknown;
    };
    return typeof json.challenge === "string" ? json.challenge : null;
  } catch {
    return null;
  }
}

const registrationResponseSchema = z.object({
  id: z.string(),
  rawId: z.string(),
  type: z.literal("public-key"),
  clientExtensionResults: z.record(z.string(), z.unknown()).optional(),
  response: z
    .object({
      clientDataJSON: z.string(),
      attestationObject: z.string(),
      transports: z
        .array(z.enum(["ble", "cable", "hybrid", "internal", "nfc", "smart-card", "usb"]))
        .optional(),
    })
    .passthrough(),
  authenticatorAttachment: z.enum(["platform", "cross-platform"]).optional(),
});

const authenticationResponseSchema = z.object({
  id: z.string(),
  rawId: z.string(),
  type: z.literal("public-key"),
  clientExtensionResults: z.record(z.string(), z.unknown()).optional().default({}),
  response: z
    .object({
      clientDataJSON: z.string(),
      authenticatorData: z.string(),
      signature: z.string(),
      userHandle: z.string().optional(),
    })
    .passthrough(),
  authenticatorAttachment: z.enum(["platform", "cross-platform"]).optional(),
});

/**
 * Consome o desafio de uma vez: DELETE ... RETURNING com o valor assinado, o
 * tipo, a validade e (no cadastro) o dono. Só uma chamada recebe a linha; erro
 * do banco ou nenhuma linha = null (a cerimônia é recusada).
 */
async function consumirDesafio(
  challenge: string,
  kind: "register" | "authenticate",
  userId?: string,
): Promise<{ challenge: string; user_id: string | null; email: string | null } | null> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  let q = supabaseAdmin
    .from("passkey_challenges")
    .delete()
    .eq("challenge", challenge)
    .eq("kind", kind)
    .gt("expires_at", new Date().toISOString());
  if (userId) q = q.eq("user_id", userId);
  const { data, error } = await q.select("challenge, user_id, email");
  if (error || !data || data.length !== 1) return null;
  return data[0]!;
}

function getRpId(): string {
  return configuracaoPasskey(ambienteDoProcesso()).rpId;
}

function getOrigin(): string {
  return configuracaoPasskey(ambienteDoProcesso()).origem;
}

// ───────────────────────────── REGISTER (signed-in) ─────────────────────────────

/** Máximo de passkeys por conta (cada aparelho tem a sua; acima disso é abuso). */
export const MAX_PASSKEYS_POR_CONTA = 10;

/** Cadastros (início e fim contam juntos) por conta e por hora. */
const LIMITE_CADASTRO_POR_HORA = 10;
/** Quanto o fim do cadastro espera o aviso por e-mail antes de responder. */
export const PRAZO_DO_AVISO_MS = 3000;
/** Remoções por conta e por hora. */
const LIMITE_REMOCAO_POR_HORA = 20;

/** Nome do aparelho: sem controles nem marcas invisíveis, espaços juntos, até 60. */
export function limparNomeDoAparelho(nome: string | undefined): string | null {
  if (nome === undefined) return null;
  const limpo = nome
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  // corte por caractere (code point): um emoji na fronteira não vira metade solta
  return Array.from(limpo).slice(0, 60).join("").trim() || null;
}

const MSG_TENTE_DE_NOVO = "Não conseguimos criar a chave de acesso agora. Tente de novo.";

export type InicioCadastro =
  | { resultado: "ok"; options: PublicKeyCredentialCreationOptionsJSON }
  | { resultado: "reautenticar" }
  | { resultado: "confirmar" }
  | { resultado: "codigo_invalido"; mensagem: string }
  | { resultado: "erro"; mensagem: string };

export type FimCadastro =
  | { resultado: "ok" }
  | { resultado: "reautenticar" }
  | { resultado: "confirmar" }
  | { resultado: "erro"; mensagem: string };

/** Pedidos de código por conta e por hora. */
const LIMITE_CODIGO_POR_HORA = 5;
/** Conferências de código por conta a cada 15 min (o GoTrue também limita). */
const LIMITE_CONFERENCIA_POR_15MIN = 5;

type Barrado =
  | { resultado: "reautenticar" }
  /** Falta provar o segundo fator nesta sessão (20261124003575). */
  | { resultado: "confirmar" }
  | { resultado: "erro"; mensagem: string };

const sessaoDe = (claims: Record<string, unknown>) => String(claims.session_id ?? "");

/**
 * Regras comuns do cadastro (pedir código, início e fim). Cadastrar passkey
 * cria um meio de entrar na conta PARA SEMPRE: token antigo não basta (login
 * recente, 15 min), a conta precisa de e-mail CONFIRMADO (é para ele que vai o
 * código, e o login por passkey entra por ele) e há limite por conta. Conta
 * com segundo fator precisa dele nesta sessão: aqui, para pedir antes do
 * código; quem garante é o banco, ao gravar.
 * Devolve o e-mail da conta (do Auth, não do token) ou o motivo da recusa.
 */
async function podeCadastrar(
  userId: string,
  claims: Record<string, unknown>,
  balde: "cadastro" | "codigo",
): Promise<Barrado | { email: string }> {
  const { loginRecente } = await import("@/lib/conta/login-recente");
  if (!loginRecente(claims)) return { resultado: "reautenticar" };
  // o limite vem ANTES da consulta ao Auth: estourado, não chama o GoTrue
  const ok =
    balde === "codigo"
      ? await dentroDoLimite(() => `passkey:codigo:${userId}`, LIMITE_CODIGO_POR_HORA, 3600)
      : await dentroDoLimite(() => `passkey:cadastro:${userId}`, LIMITE_CADASTRO_POR_HORA, 3600);
  if (!ok) return { resultado: "erro", mensagem: "Muitas tentativas. Aguarde um pouco." };
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.auth.admin.getUserById(userId);
  if (error || !data?.user) return { resultado: "erro", mensagem: MSG_TENTE_DE_NOVO };
  const email = data.user.email;
  if (!email || !data.user.email_confirmed_at) {
    return {
      resultado: "erro",
      mensagem:
        "Para criar uma chave de acesso, sua conta precisa de um e-mail confirmado: é para ele que enviamos o código.",
    };
  }
  // conta que um aparelho a confirmar ainda divide com a pessoa: o banco recusaria a chave no fim (20261124003538)
  const recusa = await supabaseAdmin.rpc("brizu_recusa_do_segundo_fator", { _user_id: userId });
  if (recusa.error) return { resultado: "erro", mensagem: MSG_TENTE_DE_NOVO };
  if (recusa.data) {
    return {
      resultado: "erro",
      mensagem:
        "O e-mail desta conta entrou por um aparelho que ninguém confirmou. Para criar uma chave de acesso, fale com o Brizu.",
    };
  }
  const fator = await supabaseAdmin.rpc("brizu_chave_pede_fator", {
    _user_id: userId,
    _sessao: sessaoDe(claims),
  });
  if (fator.error) return { resultado: "erro", mensagem: MSG_TENTE_DE_NOVO };
  if (fator.data) return { resultado: "confirmar" };
  return { email };
}

type PedidoDeCodigo =
  | { resultado: "enviado" }
  | { resultado: "indisponivel"; mensagem: string }
  | Barrado;

/**
 * 1º passo do cadastro: o GoTrue manda o código ao e-mail confirmado da conta.
 * Sem envio de e-mail (SMTP fora), o cadastro fica INDISPONÍVEL: nunca segue
 * sem código. Lista e remoção não dependem disto.
 */
export const pedirCodigoDaPasskey = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<PedidoDeCodigo> => {
    const claims = (context.claims ?? {}) as Record<string, unknown>;
    const pode = await podeCadastrar(context.userId, claims, "codigo");
    if ("resultado" in pode) return pode;
    const { enviarCodigoDaPasskey } = await import("@/lib/conta/passkeys-codigo.server");
    const envio = await enviarCodigoDaPasskey(pode.email);
    if (envio === "limite") {
      return {
        resultado: "erro",
        mensagem: "Você pediu muitos códigos. Aguarde alguns minutos e peça de novo.",
      };
    }
    if (envio === "falha") {
      return {
        resultado: "indisponivel",
        mensagem:
          "Não conseguimos enviar o código agora, então não dá para criar uma chave de acesso. Tente mais tarde. Você continua vendo e removendo as suas.",
      };
    }
    return { resultado: "enviado" };
  });

export const beginPasskeyRegistration = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d) => z.object({ codigo: z.string().regex(/^\d{6,10}$/) }).parse(d))
  .handler(async ({ data, context }): Promise<InicioCadastro> => {
    const claims = (context.claims ?? {}) as Record<string, unknown>;
    const pode = await podeCadastrar(context.userId, claims, "cadastro");
    if ("resultado" in pode) return pode;

    // o código do e-mail, conferido aqui pelo GoTrue: o token sozinho não cadastra
    const podeConferir = await dentroDoLimite(
      () => `passkey:conferir:${context.userId}`,
      LIMITE_CONFERENCIA_POR_15MIN,
      900,
    );
    if (!podeConferir) {
      return {
        resultado: "erro",
        mensagem: "Muitas tentativas. Peça um código novo daqui a pouco.",
      };
    }
    const { conferirCodigoDaPasskey } = await import("@/lib/conta/passkeys-codigo.server");
    const conferencia = await conferirCodigoDaPasskey(pode.email, data.codigo, context.userId);
    if (conferencia === "limite") {
      return {
        resultado: "erro",
        mensagem: "Muitas tentativas. Aguarde alguns minutos e peça um código novo.",
      };
    }
    if (conferencia === "falha") {
      return {
        resultado: "erro",
        mensagem: "Não conseguimos conferir o código agora. Tente de novo em instantes.",
      };
    }
    if (conferencia !== "valido") {
      return {
        resultado: "codigo_invalido",
        mensagem: "Código errado ou vencido. Confira o e-mail ou peça um código novo.",
      };
    }

    const { generateRegistrationOptions } = await import("@simplewebauthn/server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: existing, error: erroLeitura } = await supabaseAdmin
      .from("user_passkeys")
      .select("credential_id, transports")
      .eq("user_id", context.userId);
    if (erroLeitura) return { resultado: "erro", mensagem: MSG_TENTE_DE_NOVO };
    if ((existing ?? []).length >= MAX_PASSKEYS_POR_CONTA) {
      return {
        resultado: "erro",
        mensagem: `Você já tem ${MAX_PASSKEYS_POR_CONTA} chaves de acesso. Remova uma para criar outra.`,
      };
    }

    const userEmail = pode.email;
    const options = await generateRegistrationOptions({
      rpName: "Brizu",
      rpID: getRpId(),
      userID: new TextEncoder().encode(context.userId),
      userName: userEmail,
      userDisplayName: userEmail,
      attestationType: "none",
      authenticatorSelection: {
        // descobrível: o login nunca manda a lista de credenciais (não revela a conta)
        residentKey: "required",
        userVerification: "preferred",
      },
      excludeCredentials: (existing ?? []).map((c) => ({
        id: c.credential_id,
        transports: (c.transports ?? undefined) as AuthenticatorTransportFuture[] | undefined,
      })),
    });

    // desafio guardado no servidor: uso único, vale 5 min (DEFAULT da tabela)
    const { error: erroDesafio } = await supabaseAdmin.from("passkey_challenges").insert({
      challenge: options.challenge,
      user_id: context.userId,
      kind: "register",
    });
    if (erroDesafio) return { resultado: "erro", mensagem: MSG_TENTE_DE_NOVO };

    return { resultado: "ok", options };
  });

export const finishPasskeyRegistration = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d) =>
    z
      .object({ response: registrationResponseSchema, deviceName: z.string().max(200).optional() })
      .parse(d),
  )
  .handler(async ({ data, context }): Promise<FimCadastro> => {
    const claims = (context.claims ?? {}) as Record<string, unknown>;
    const pode = await podeCadastrar(context.userId, claims, "cadastro");
    if ("resultado" in pode) return pode;

    const { verifyRegistrationResponse } = await import("@simplewebauthn/server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const expirado = {
      resultado: "erro" as const,
      mensagem: "O pedido de cadastro expirou. Tente de novo.",
    };
    const signedChallenge = challengeFromClientData(data.response.response.clientDataJSON);
    if (!signedChallenge) return expirado;

    // Uso único e ATÔMICO: um DELETE ... RETURNING só devolve a linha para UMA
    // chamada; outra concorrente (ou a resposta reapresentada) recebe zero
    // linhas. Erro do banco fecha a porta (nada é gravado).
    const ch = await consumirDesafio(signedChallenge, "register", context.userId);
    if (!ch) return expirado;

    let verification: Awaited<ReturnType<typeof VerifyRegistrationResponseFn>>;
    try {
      verification = await verifyRegistrationResponse({
        response: data.response as Parameters<typeof VerifyRegistrationResponseFn>[0]["response"],
        expectedChallenge: ch.challenge,
        expectedOrigin: getOrigin(),
        expectedRPID: getRpId(),
        requireUserVerification: true,
      });
    } catch {
      return {
        resultado: "erro",
        mensagem:
          "Este aparelho não confirmou que é você. Use digital, rosto ou PIN e tente de novo.",
      };
    }
    if (!verification.verified || !verification.registrationInfo) {
      return {
        resultado: "erro",
        mensagem:
          "Este aparelho não confirmou que é você. Use digital, rosto ou PIN e tente de novo.",
      };
    }

    const { credential } = verification.registrationInfo;
    const { data: gravacao, error } = await supabaseAdmin.rpc("brizu_cadastrar_chave", {
      _user_id: context.userId,
      _sessao: sessaoDe(claims),
      _credencial: credential.id,
      _chave_publica: Buffer.from(credential.publicKey).toString("base64url"),
      _contador: credential.counter,
      _transportes: data.response.response?.transports ?? null,
      _nome: limparNomeDoAparelho(data.deviceName),
    });
    if (error) {
      // 23514 = o gatilho private.brizu_passkeys_teto (20261124002500): o teto
      // vale no banco, com trava por conta (duas cerimônias juntas não passam)
      const teto = error.code === "23514" && /brizu_passkeys_teto/.test(error.message ?? "");
      return {
        resultado: "erro",
        mensagem: teto
          ? `Você já tem ${MAX_PASSKEYS_POR_CONTA} chaves de acesso. Remova uma para criar outra.`
          : error.code === "23505"
            ? "Esta chave de acesso já está cadastrada."
            : "Não conseguimos salvar a chave de acesso. Tente de novo.",
      };
    }
    // a conferência venceu entre o começo e o fim
    if (gravacao === "confirmar") return { resultado: "confirmar" };
    if (gravacao !== "cadastrada") return { resultado: "erro", mensagem: MSG_TENTE_DE_NOVO };
    // aviso ao dono da conta (não impede o ataque; avisa). Falha no envio não
    // desfaz o cadastro: fica no log.
    // com prazo: um provedor lento não pode fazer a tela achar que o cadastro falhou
    const { avisarPasskeyNova } = await import("@/lib/conta/passkeys-aviso.server");
    let prazo: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        avisarPasskeyNova(pode.email, limparNomeDoAparelho(data.deviceName)),
        new Promise((pronto) => {
          prazo = setTimeout(() => {
            // o envio segue em segundo plano, mas pode se perder: fica no log
            logger.warn("[passkey] aviso de passkey nova passou do prazo");
            pronto(undefined);
          }, PRAZO_DO_AVISO_MS);
        }),
      ]);
    } finally {
      clearTimeout(prazo);
    }
    return { resultado: "ok" };
  });

// ───────────────────────────── AUTHENTICATE (anonymous) ─────────────────────────

const MSG_LOGIN_INDISPONIVEL = "Não conseguimos iniciar o login agora. Tente de novo.";
const MSG_CHAVE_RECUSADA =
  "Este aparelho não confirmou que é você. Use digital, rosto ou PIN, ou entre com a senha.";
const MSG_CHAVE_DESCONHECIDA =
  "Esta chave de acesso não está em nenhuma conta. Entre com a senha e cadastre de novo.";
/** Folga contra relógio adiantado na limpeza dos desafios vencidos. */
const MARGEM_DA_LIMPEZA_MS = 60_000;

export const beginPasskeyAuthentication = createServerFn({ method: "POST" })
  .validator((d) => z.object({ email: z.string().email().optional() }).parse(d))
  .handler(async ({ data }) => {
    const { generateAuthenticationOptions } = await import("@simplewebauthn/server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    /*
     * Este endpoint é anônimo. Sem limite, ele servia como oráculo de
     * enumeração. Fecha em caso de falha do limitador, como no OTP.
     */
    const allowed = await dentroDoLimite((ip) => `passkey:begin:${ip}`, 10, 300);
    if (!allowed) throw new Error("Muitas tentativas. Aguarde um instante.");

    /*
     * Não revela se o e-mail tem conta ou passkey (pedido do orquestrador,
     * rodada 9): a resposta é sempre um desafio da mesma forma, SEM
     * `allowCredentials` (a lista denunciava quem usa passkey), e o trabalho é
     * o mesmo nos dois casos (uma leitura indexada e a gravação do desafio).
     * O navegador oferece as passkeys descobríveis do site (o cadastro exige
     * `residentKey: "required"`). A conta achada só prende o desafio no
     * servidor: a passkey de outra conta não fecha o login deste e-mail.
     * Antes a conta era achada varrendo o Auth com listUsers (achado ALTO do
     * Codex, rodadas 8 e 9): amplificava carga no GoTrue e tinha teto.
     */
    let userId: string | undefined;
    if (data.email) {
      const { data: conta, error } = await supabaseAdmin.rpc("brizu_passkey_conta_por_email", {
        p_email: data.email,
      });
      // erro da busca: não grava desafio (seria recusado no fim como se a
      // passkey fosse errada) e responde um erro que não depende do e-mail,
      // então não denuncia a conta; fica no log, sem o e-mail
      if (error) {
        logger.warn("[passkey] busca da conta por e-mail falhou", { codigo: error.code });
        throw new Error(MSG_LOGIN_INDISPONIVEL);
      }
      if (typeof conta === "string") userId = conta;
    }

    const options = await generateAuthenticationOptions({
      rpID: getRpId(),
      allowCredentials: [],
      userVerification: "preferred",
    });

    // tentativas abandonadas não acumulam: cada início apaga os desafios
    // vencidos (índice em expires_at) antes de gravar o seu; mesmo trabalho
    // para todos, então a limpeza também não denuncia a conta. Margem de 1 min:
    // o relógio do app adiantado não apaga desafio ainda válido de outra pessoa.
    // Falha da limpeza não impede o login (a próxima chamada tenta de novo), mas
    // fica no log.
    const { error: erroLimpeza } = await supabaseAdmin
      .from("passkey_challenges")
      .delete()
      .lt("expires_at", new Date(Date.now() - MARGEM_DA_LIMPEZA_MS).toISOString());
    if (erroLimpeza) {
      logger.warn("[passkey] limpeza dos desafios vencidos falhou", { codigo: erroLimpeza.code });
    }
    // sem o desafio gravado o fim recusaria o login como se a passkey fosse
    // errada (achado MÉDIO do Codex, rodada 14): devolve o mesmo erro genérico
    // da busca, sem opções, e deixa no log sem o e-mail
    const { error: erroDesafio } = await supabaseAdmin.from("passkey_challenges").insert({
      challenge: options.challenge,
      user_id: userId,
      email: data.email,
      kind: "authenticate",
    });
    if (erroDesafio) {
      logger.warn("[passkey] desafio do login não gravado", { codigo: erroDesafio.code });
      throw new Error(MSG_LOGIN_INDISPONIVEL);
    }

    return options;
  });

export const finishPasskeyAuthentication = createServerFn({ method: "POST" })
  .validator((d) => z.object({ response: authenticationResponseSchema }).parse(d))
  .handler(async ({ data }) => {
    // o dobro do início: cada desafio pode ter uma nova tentativa no aparelho
    if (!(await dentroDoLimite((ip) => `passkey:finish:${ip}`, 20, 300)))
      return { ok: false as const, error: "Muitas tentativas. Aguarde um instante." };
    const { verifyAuthenticationResponse } = await import("@simplewebauthn/server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const credentialId: string = data.response.id;

    const { data: passkey } = await supabaseAdmin
      .from("user_passkeys")
      .select("*")
      .eq("credential_id", credentialId)
      .maybeSingle();
    if (!passkey) return { ok: false as const, error: MSG_CHAVE_DESCONHECIDA };

    /*
     * P1-PASSKEY-CHALLENGE: esta busca pegava o desafio de autenticação MAIS
     * RECENTE da plataforma inteira — sem user_id, sem vínculo com a credencial
     * apresentada e sem checar `expires_at`. Como `beginPasskeyAuthentication` é
     * anônimo, qualquer pessoa podia inserir desafios em laço e passar a ser
     * sempre "o mais recente": o desafio que a vítima assinou nunca seria o
     * consultado, `expectedChallenge` divergiria e NENHUM login por passkey
     * funcionaria — negação de serviço remota e persistente. Também quebrava o
     * vínculo "um desafio = uma cerimônia = um usuário", que é a propriedade da
     * qual o WebAuthn depende.
     *
     * Agora o desafio é localizado pelo valor que o autenticador de fato
     * assinou, restrito ao dono da credencial e dentro da validade.
     */
    const signedChallenge = challengeFromClientData(data.response.response.clientDataJSON);
    if (!signedChallenge) return { ok: false as const, error: "Challenge expirado" };

    // Uso único e atômico (DELETE ... RETURNING): consumido antes de verificar,
    // uma resposta reapresentada ou concorrente não encontra mais o desafio.
    const ch = await consumirDesafio(signedChallenge, "authenticate");
    if (!ch) return { ok: false as const, error: "Challenge expirado" };

    const credential: WebAuthnCredential = {
      id: passkey.credential_id,
      publicKey: new Uint8Array(Buffer.from(passkey.public_key, "base64url")),
      counter: Number(passkey.counter),
      transports: (passkey.transports ?? undefined) as AuthenticatorTransportFuture[] | undefined,
    };
    let verification: Awaited<ReturnType<typeof VerifyAuthenticationResponseFn>>;
    try {
      verification = await verifyAuthenticationResponse({
        response: data.response as Parameters<typeof VerifyAuthenticationResponseFn>[0]["response"],
        expectedChallenge: ch.challenge,
        expectedOrigin: getOrigin(),
        expectedRPID: getRpId(),
        credential,
        // a chave vale por dois fatores: o aparelho tem de confirmar a pessoa (digital, rosto ou PIN)
        requireUserVerification: true,
      });
    } catch {
      return { ok: false as const, error: MSG_CHAVE_RECUSADA };
    }
    if (!verification.verified) return { ok: false as const, error: MSG_CHAVE_RECUSADA };

    /*
     * Login que começou com e-mail só fecha na conta desse e-mail. O desafio
     * de um e-mail sem conta (ou com a busca em erro) fica sem user_id e
     * aceitaria a passkey de QUALQUER conta (achado ALTO do Codex, rodada 10).
     * A conferência vem DEPOIS da assinatura e devolve a mesma resposta dela:
     * recusar antes, só quando a conta existe, era oráculo de enumeração
     * (achado do DeepSeek, rodada 10). Assim, conta de outra pessoa e e-mail
     * sem conta dão a mesma recusa. Sem e-mail (passkey descobrível), a
     * credencial é que diz a conta.
     */
    if (ch.email !== null && ch.user_id !== passkey.user_id) {
      return { ok: false as const, error: MSG_CHAVE_RECUSADA };
    }

    const { error: erroContador } = await supabaseAdmin
      .from("user_passkeys")
      .update({
        counter: verification.authenticationInfo.newCounter,
        last_used_at: new Date().toISOString(),
      })
      .eq("id", passkey.id);
    // O login segue (a assinatura já foi conferida), mas o contador parado
    // enfraquece a detecção de autenticador clonado: fica registrado.
    if (erroContador) logger.warn("[passkey] contador não gravado", { passkey: passkey.id });
    const { data: u } = await supabaseAdmin.auth.admin.getUserById(passkey.user_id);
    if (!u?.user?.email) return { ok: false as const, error: MSG_LOGIN_INDISPONIVEL };

    const { gerarLinkDoServidor } = await import("@/lib/conta/link-do-servidor.server");
    const link = await gerarLinkDoServidor(supabaseAdmin, u.user.email);
    if (!link) return { ok: false as const, error: MSG_LOGIN_INDISPONIVEL };
    if (link === "recuperando") return { ok: false as const, error: AVISO_RECUPERACAO };
    // a sessão nasce aqui, e não no navegador: só o servidor sabe que ela veio de uma chave confirmada
    const { abrirSessaoDaChave } = await import("@/lib/conta/passkeys-codigo.server");
    const sessao = await abrirSessaoDaChave(link.token, passkey.user_id);
    if (!sessao) return { ok: false as const, error: MSG_LOGIN_INDISPONIVEL };
    return { ok: true as const, email: u.user.email, ...sessao };
  });

// ───────────────────────────── MINHAS PASSKEYS (R111) ───────────────────────────

export type MinhaPasskey = {
  id: string;
  nome: string | null;
  /** Como o navegador fala com ela ("internal", "hybrid", "usb"…): diz se está neste tipo de aparelho ou numa chave física. */
  transportes: string[];
  criadaEm: string;
  ultimoUsoEm: string | null;
};

/** Só as passkeys de quem chama; erro do banco LANÇA (a tela mostra erro, não "vazio"). */
export const listMyPasskeys = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<MinhaPasskey[]> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin
      .from("user_passkeys")
      .select("id, device_name, transports, created_at, last_used_at")
      .eq("user_id", context.userId)
      .order("created_at", { ascending: false });
    if (error) throw new Error("Não conseguimos carregar suas chaves de acesso. Tente de novo.");
    return (data ?? []).map((p) => ({
      id: p.id,
      nome: p.device_name,
      transportes: p.transports ?? [],
      criadaEm: p.created_at,
      ultimoUsoEm: p.last_used_at,
    }));
  });

type ResultadoRemocao =
  | { resultado: "removida"; restantes: number | null }
  | { resultado: "ultimo_meio" }
  | { resultado: "nao_encontrada" }
  | { resultado: "reautenticar" }
  | { resultado: "confirmar" }
  | { resultado: "erro"; mensagem: string };

/**
 * Remove UMA passkey de quem chama. Id de outra conta e id inexistente dão a
 * mesma resposta ("não encontrada"): não revela se o id existe. A que é o único
 * meio de entrar na conta não sai: quem confere é o banco, com a conta presa.
 * Exige login recente, como o cadastro: um token roubado não apaga as passkeys
 * da vítima (achado do DeepSeek, rodada 2). Conta com segundo fator precisa
 * dele nesta sessão (20261124003575).
 */
export const deleteMyPasskey = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }): Promise<ResultadoRemocao> => {
    const { loginRecente } = await import("@/lib/conta/login-recente");
    const claims = (context.claims ?? {}) as Record<string, unknown>;
    if (!loginRecente(claims)) return { resultado: "reautenticar" };
    const ok = await dentroDoLimite(
      () => `passkey:remocao:${context.userId}`,
      LIMITE_REMOCAO_POR_HORA,
      3600,
    );
    if (!ok) return { resultado: "erro", mensagem: "Muitas tentativas. Aguarde um pouco." };

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: feito, error } = await supabaseAdmin.rpc("brizu_remover_chave", {
      _user_id: context.userId,
      _chave: data.id,
      _sessao: sessaoDe(claims),
    });
    if (error) {
      return { resultado: "erro", mensagem: "Não conseguimos remover agora. Tente de novo." };
    }
    if (feito === "ultimo_meio" || feito === "nao_encontrada" || feito === "confirmar") {
      return { resultado: feito };
    }

    const { count, error: erroContagem } = await supabaseAdmin
      .from("user_passkeys")
      .select("id", { count: "exact", head: true })
      .eq("user_id", context.userId);
    // a remoção já aconteceu; sem a contagem, a tela só não mostra o aviso
    return { resultado: "removida", restantes: erroContagem ? null : (count ?? 0) };
  });
