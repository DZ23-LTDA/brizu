/**
 * WebAuthn / Passkeys server functions.
 * Enables Face ID / Touch ID / Fingerprint / Windows Hello sign-in.
 *
 * Flow:
 *  - register: signed-in user → generateRegistrationOptions → browser create()
 *              → verifyRegistration → store credential.
 *  - authenticate: any visitor (passes email or discovers via residentKey)
 *              → generateAuthenticationOptions → browser get()
 *              → verifyAuthentication → mint a Supabase magic-link session.
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import type {
  AuthenticatorTransportFuture,
  WebAuthnCredential,
  verifyRegistrationResponse as VerifyRegistrationResponseFn,
  verifyAuthenticationResponse as VerifyAuthenticationResponseFn,
} from "@simplewebauthn/server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** IP do cliente, preferindo o header do edge (não falsificável pelo cliente). */
function getClientIp(): string {
  try {
    const h = getRequest()?.headers;
    if (!h) return "unknown";
    return (
      h.get("cf-connecting-ip") ??
      h.get("x-real-ip") ??
      h.get("x-forwarded-for")?.split(",").pop()?.trim() ??
      "unknown"
    );
  } catch {
    return "unknown";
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

function getRpId(): string {
  // Prefer explicit env; fall back to the request host (server only).
  const envRp = process.env.WEBAUTHN_RP_ID;
  if (envRp) return envRp;
  // Sem variável: o RP ID tem de bater com a origem (senão o navegador recusa a
  // passkey). Antes caía em "localhost" mesmo com origem de produção.
  return new URL(getOrigin()).hostname;
}

function getOrigin(): string {
  return process.env.WEBAUTHN_ORIGIN || process.env.PUBLIC_SITE_URL || "https://brizu.com.br";
}

// ───────────────────────────── REGISTER (signed-in) ─────────────────────────────

export const beginPasskeyRegistration = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { generateRegistrationOptions } = await import("@simplewebauthn/server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: existing } = await supabaseAdmin
      .from("user_passkeys")
      .select("credential_id, transports")
      .eq("user_id", context.userId);

    const userEmail = (context.claims?.email as string | undefined) ?? "user";

    const options = await generateRegistrationOptions({
      rpName: "Brizu",
      rpID: getRpId(),
      userID: new TextEncoder().encode(context.userId),
      userName: userEmail,
      userDisplayName: userEmail,
      attestationType: "none",
      authenticatorSelection: {
        residentKey: "preferred",
        userVerification: "preferred",
      },
      excludeCredentials: (existing ?? []).map((c) => ({
        id: c.credential_id,
        transports: (c.transports ?? undefined) as AuthenticatorTransportFuture[] | undefined,
      })),
    });

    await supabaseAdmin.from("passkey_challenges").insert({
      challenge: options.challenge,
      user_id: context.userId,
      kind: "register",
    });

    return options;
  });

export const finishPasskeyRegistration = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ response: registrationResponseSchema, deviceName: z.string().optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { verifyRegistrationResponse } = await import("@simplewebauthn/server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const signedChallenge = challengeFromClientData(data.response.response.clientDataJSON);
    if (!signedChallenge) return { ok: false as const, error: "Challenge not found" };

    const { data: ch } = await supabaseAdmin
      .from("passkey_challenges")
      .select("*")
      .eq("challenge", signedChallenge)
      .eq("kind", "register")
      .eq("user_id", context.userId)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();
    if (!ch) return { ok: false as const, error: "Challenge not found" };

    // Uso único: consumido antes da verificação, de modo que uma resposta
    // reapresentada não encontre mais o desafio.
    await supabaseAdmin.from("passkey_challenges").delete().eq("id", ch.id);

    const verification = await verifyRegistrationResponse({
      response: data.response as Parameters<typeof VerifyRegistrationResponseFn>[0]["response"],
      expectedChallenge: ch.challenge,
      expectedOrigin: getOrigin(),
      expectedRPID: getRpId(),
    });
    if (!verification.verified || !verification.registrationInfo) {
      return { ok: false as const, error: "Verification failed" };
    }

    const info = verification.registrationInfo as unknown as {
      credential?: { id: string; publicKey: Uint8Array; counter: number };
      credentialID?: Uint8Array | string;
      credentialPublicKey?: Uint8Array;
      counter?: number;
    };
    const cred = info.credential ?? info;
    const rawId =
      (cred as { id?: string | Uint8Array; credentialID?: Uint8Array | string }).id ??
      (cred as { credentialID?: Uint8Array | string }).credentialID;
    const credentialID: string =
      typeof rawId === "string"
        ? rawId
        : Buffer.from(rawId ?? new Uint8Array()).toString("base64url");
    const pkRaw =
      (cred as { publicKey?: Uint8Array; credentialPublicKey?: Uint8Array }).publicKey ??
      (cred as { credentialPublicKey?: Uint8Array }).credentialPublicKey ??
      new Uint8Array();
    const publicKey: string = Buffer.from(pkRaw).toString("base64url");
    const counter: number = (cred as { counter?: number }).counter ?? 0;

    const { error } = await supabaseAdmin.from("user_passkeys").insert({
      user_id: context.userId,
      credential_id: credentialID,
      public_key: publicKey,
      counter,
      transports: data.response.response?.transports ?? null,
      device_name: data.deviceName ?? null,
    });
    if (error) return { ok: false as const, error: error.message };

    await supabaseAdmin.from("passkey_challenges").delete().eq("id", ch.id);
    return { ok: true as const };
  });

// ───────────────────────────── AUTHENTICATE (anonymous) ─────────────────────────

export const beginPasskeyAuthentication = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ email: z.string().email().optional() }).parse(d))
  .handler(async ({ data }) => {
    const { generateAuthenticationOptions } = await import("@simplewebauthn/server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    /*
     * Este endpoint é anônimo. Sem limite, ele servia como oráculo de
     * enumeração: bastava iterar e-mails e olhar o tamanho de `allowCredentials`
     * para saber quais contas existem e usam passkey. Cada chamada ainda
     * disparava um `listUsers` de até 1000 registros no GoTrue — amplificador de
     * carga de graça. Fecha em caso de falha do limitador, como no OTP.
     */
    const ip = getClientIp();
    const allowed = await (async () => {
      try {
        const { checkRateLimit } = await import("@/lib/rate-limit.server");
        return (await checkRateLimit(`passkey:begin:${ip}`, 10, 300)).allowed;
      } catch {
        // Falha do limitador fecha a porta, como já se faz no OTP.
        return false;
      }
    })();
    if (!allowed) throw new Error("Muitas tentativas. Aguarde um instante.");

    let allowCredentials: { id: string; transports?: AuthenticatorTransportFuture[] }[] = [];
    let userId: string | undefined;
    if (data.email) {
      const { data: u } = await supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 });
      const found = u?.users.find((x) => x.email?.toLowerCase() === data.email!.toLowerCase());
      if (found) {
        userId = found.id;
        const { data: keys } = await supabaseAdmin
          .from("user_passkeys")
          .select("credential_id, transports")
          .eq("user_id", found.id);
        allowCredentials = (keys ?? []).map((k) => ({
          id: k.credential_id,
          transports: (k.transports ?? undefined) as AuthenticatorTransportFuture[] | undefined,
        }));
      }
    }

    const options = await generateAuthenticationOptions({
      rpID: getRpId(),
      allowCredentials,
      userVerification: "preferred",
    });

    await supabaseAdmin.from("passkey_challenges").insert({
      challenge: options.challenge,
      user_id: userId,
      email: data.email,
      kind: "authenticate",
    });

    return options;
  });

export const finishPasskeyAuthentication = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ response: authenticationResponseSchema }).parse(d))
  .handler(async ({ data }) => {
    const { verifyAuthenticationResponse } = await import("@simplewebauthn/server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const credentialId: string = data.response.id;

    const { data: passkey } = await supabaseAdmin
      .from("user_passkeys")
      .select("*")
      .eq("credential_id", credentialId)
      .maybeSingle();
    if (!passkey) return { ok: false as const, error: "Passkey desconhecido" };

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

    const { data: ch } = await supabaseAdmin
      .from("passkey_challenges")
      .select("*")
      .eq("challenge", signedChallenge)
      .eq("kind", "authenticate")
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();
    if (!ch) return { ok: false as const, error: "Challenge expirado" };
    if (ch.user_id !== null && ch.user_id !== passkey.user_id) {
      return { ok: false as const, error: "Challenge expirado" };
    }

    // Uso único: consumir antes de verificar impede replay da mesma resposta.
    await supabaseAdmin.from("passkey_challenges").delete().eq("id", ch.id);

    const credential: WebAuthnCredential = {
      id: passkey.credential_id,
      publicKey: new Uint8Array(Buffer.from(passkey.public_key, "base64url")),
      counter: Number(passkey.counter),
      transports: (passkey.transports ?? undefined) as AuthenticatorTransportFuture[] | undefined,
    };
    const verification = await verifyAuthenticationResponse({
      response: data.response as Parameters<typeof VerifyAuthenticationResponseFn>[0]["response"],
      expectedChallenge: ch.challenge,
      expectedOrigin: getOrigin(),
      expectedRPID: getRpId(),
      credential,
    });
    if (!verification.verified) return { ok: false as const, error: "Verificação falhou" };

    await supabaseAdmin
      .from("user_passkeys")
      .update({
        counter: verification.authenticationInfo.newCounter,
        last_used_at: new Date().toISOString(),
      })
      .eq("id", passkey.id);
    await supabaseAdmin.from("passkey_challenges").delete().eq("id", ch.id);

    // Mint a magic-link session for the user.
    const { data: u } = await supabaseAdmin.auth.admin.getUserById(passkey.user_id);
    if (!u?.user?.email) return { ok: false as const, error: "Usuário sem email" };

    const { data: link, error } = await supabaseAdmin.auth.admin.generateLink({
      type: "magiclink",
      email: u.user.email,
    });
    if (error || !link?.properties)
      return { ok: false as const, error: error?.message ?? "Falha ao gerar sessão" };

    return {
      ok: true as const,
      email: u.user.email,
      token_hash: link.properties.hashed_token,
    };
  });

export const listMyPasskeys = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data } = await supabaseAdmin
      .from("user_passkeys")
      .select("id, device_name, created_at, last_used_at")
      .eq("user_id", context.userId)
      .order("created_at", { ascending: false });
    return data ?? [];
  });

export const deleteMyPasskey = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin
      .from("user_passkeys")
      .delete()
      .eq("id", data.id)
      .eq("user_id", context.userId);
    return { ok: !error, error: error?.message };
  });
