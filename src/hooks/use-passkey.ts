import { useCallback, useEffect, useState } from "react";
import {
  browserSupportsWebAuthn,
  platformAuthenticatorIsAvailable,
  startRegistration,
  startAuthentication,
} from "@simplewebauthn/browser";
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import { useServerFn } from "@tanstack/react-start";

import {
  beginPasskeyRegistration,
  finishPasskeyRegistration,
  beginPasskeyAuthentication,
  finishPasskeyAuthentication,
} from "@/lib/passkeys.functions";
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

  const register = useCallback(
    async (deviceName?: string) => {
      const options = await begin({});
      const att = await startRegistration({
        optionsJSON: options as PublicKeyCredentialCreationOptionsJSON,
      });
      const res = await finish({ data: { response: att, deviceName } });
      if (!res.ok) throw new Error(res.error ?? "Falha ao cadastrar passkey");
      return res;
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
      const { error } = await supabase.auth.verifyOtp({
        email: res.email,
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
