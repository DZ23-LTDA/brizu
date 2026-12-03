/**
 * Armazenamento seguro do DZ23 Barber.
 *
 * REGRA: segredo nativo NUNCA vai para `localStorage`.
 *  - no app nativo, `@capacitor/preferences` grava em
 *    Android Keystore-backed EncryptedSharedPreferences / iOS Keychain;
 *  - no navegador, NÃO existe equivalente seguro. Em vez de fingir que existe
 *    (gravando em localStorage e chamando de "seguro"), esta camada RECUSA
 *    guardar segredo na web e diz isso explicitamente a quem chamou.
 *
 * A sessão do usuário na web continua sendo responsabilidade do SDK do Supabase
 * (cookie/localStorage gerenciado por ele) — não duplicamos token por fora.
 */

export type SecureStorageAvailability =
  | { available: true; backend: "ios-keychain" | "android-keystore" }
  | { available: false; reason: "web-no-secure-storage" | "plugin-unavailable" };

type PreferencesPlugin = {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
  clear(): Promise<void>;
};

let cachedPreferences: PreferencesPlugin | null | undefined;

async function loadPreferences(): Promise<PreferencesPlugin | null> {
  if (cachedPreferences !== undefined) return cachedPreferences;
  try {
    const mod = await import("@capacitor/preferences");
    cachedPreferences = mod.Preferences as unknown as PreferencesPlugin;
  } catch {
    cachedPreferences = null;
  }
  return cachedPreferences;
}

/** Plataforma atual, sem depender de user agent. */
export async function platform(): Promise<"ios" | "android" | "web"> {
  try {
    const { Capacitor } = await import("@capacitor/core");
    const p = Capacitor.getPlatform();
    return p === "ios" || p === "android" ? p : "web";
  } catch {
    return "web";
  }
}

export async function availability(): Promise<SecureStorageAvailability> {
  const p = await platform();
  if (p === "web") return { available: false, reason: "web-no-secure-storage" };
  const prefs = await loadPreferences();
  if (!prefs) return { available: false, reason: "plugin-unavailable" };
  return { available: true, backend: p === "ios" ? "ios-keychain" : "android-keystore" };
}

export class SecureStorageUnavailableError extends Error {
  constructor(reason: string) {
    super(
      `Armazenamento seguro indisponível (${reason}). ` +
        "Nenhum segredo é gravado fora do Keychain/Keystore.",
    );
    this.name = "SecureStorageUnavailableError";
  }
}

/**
 * Grava um segredo. Lança se não houver armazenamento seguro de verdade —
 * chamar isto na web é um erro de programação, não um caso a ser degradado.
 */
export async function setSecret(key: string, value: string): Promise<void> {
  const status = await availability();
  if (!status.available) throw new SecureStorageUnavailableError(status.reason);
  const prefs = await loadPreferences();
  await prefs!.set({ key, value });
}

export async function getSecret(key: string): Promise<string | null> {
  const status = await availability();
  if (!status.available) return null;
  const prefs = await loadPreferences();
  const { value } = await prefs!.get({ key });
  return value;
}

export async function removeSecret(key: string): Promise<void> {
  const status = await availability();
  if (!status.available) return;
  const prefs = await loadPreferences();
  await prefs!.remove({ key });
}

/** Limpa tudo — usar no logout do app nativo. */
export async function clearSecrets(): Promise<void> {
  const status = await availability();
  if (!status.available) return;
  const prefs = await loadPreferences();
  await prefs!.clear();
}

/**
 * Preferência NÃO sensível (tema, último tenant escolhido, dispensa de banner).
 * Aqui `localStorage` é aceitável na web — e é onde essas coisas devem ficar,
 * justamente para não haver tentação de usar o mesmo canal para segredo.
 */
export const preference = {
  get(key: string): string | null {
    if (typeof window === "undefined") return null;
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string): void {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(key, value);
    } catch {
      /* modo privado / storage cheio: preferência é best-effort */
    }
  },
  remove(key: string): void {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.removeItem(key);
    } catch {
      /* idem */
    }
  },
};
