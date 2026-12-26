import { useCallback, useEffect, useState } from "react";
import {
  browserSupportsWebAuthn,
  platformAuthenticatorIsAvailable,
  startRegistration,
  startAuthentication,
} from "@simplewebauthn/browser";
import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { useServerFn } from "@tanstack/react-start";

import {
  beginPasskeyRegistration,
  finishPasskeyRegistration,
  beginPasskeyAuthentication,
  finishPasskeyAuthentication,
  type FimCadastro,
  type InicioCadastro,
} from "@/lib/conta/passkeys.functions";

type InicioSemOpcoes = Exclude<InicioCadastro, { resultado: "ok" }>;
import { supabase } from "@/integrations/supabase/client";

export function usePasskeySupport() {
  const [supported, setSupported] = useState(false);
  const [platform, setPlatform] = useState(false);
  useEffect(() => {
    let active = true;
    // Skip in cross-origin iframes (e.g. Lovable preview): WebAuthn needs the
    // `publickey-credentials-get` Permissions-Policy, which the parent frame
    // doesn't delegate — querying it just logs a console warning.
    if (typeof window !== "undefined" && window.top !== window.self) return;
    const ok = browserSupportsWebAuthn();
    setSupported(ok);
    if (ok)
      platformAuthenticatorIsAvailable()
        .then((available) => {
          if (active) setPlatform(available);
        })
        .catch(() => {
          if (active) setPlatform(false);
        });
    return () => {
      active = false;
    };
  }, []);
  return { supported, platform };
}

export function usePasskey() {
  const begin = useServerFn(beginPasskeyRegistration);
  const finish = useServerFn(finishPasskeyRegistration);
  const beginAuth = useServerFn(beginPasskeyAuthentication);
  const finishAuth = useServerFn(finishPasskeyAuthentication);

  /**
   * Cadastra uma passkey neste aparelho com o código que chegou no e-mail
   * (pedido antes por pedirCodigoDaPasskey). Devolve o resultado do servidor:
   * "reautenticar" (login antigo), "codigo_invalido" ou erro. Cancelar o
   * diálogo do navegador lança o erro do WebAuthn (NotAllowedError).
   */
  const register = useCallback(
    async (deviceName: string, codigo: string): Promise<FimCadastro | InicioSemOpcoes> => {
      const inicio = await begin({ data: { codigo } });
      if (inicio.resultado !== "ok") return inicio;
      const att = await startRegistration({ optionsJSON: inicio.options });
      return finish({ data: { response: att, deviceName } });
    },
    [begin, finish],
  );

  const signIn = useCallback(
    async (email?: string) => {
      const options = await beginAuth({ data: { email } });
      const assertion = await startAuthentication({
        optionsJSON: options as PublicKeyCredentialRequestOptionsJSON,
      });
      const res = await finishAuth({ data: { response: assertion } });
      if (!res.ok || !res.token_hash || !res.email)
        throw new Error(res.error ?? "Falha na autenticação");
      // O GoTrue recusa token_hash junto com email ("Only the token_hash and
      // type should be provided"): o token_hash já identifica a conta.
      const { error } = await supabase.auth.verifyOtp({
        token_hash: res.token_hash,
        type: "magiclink",
      });
      if (error) throw new Error(error.message);
      return { email: res.email };
    },
    [beginAuth, finishAuth],
  );

  return { register, signIn };
}
