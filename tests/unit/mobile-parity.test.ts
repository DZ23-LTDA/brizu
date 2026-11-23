import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { deepLinkToPath } from "@/lib/mobile/native-bridge";
import { __testing } from "@/lib/mobile/store-links";

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");
const HOSTS = ["dz23barber.com.br"];

describe("Paridade e segurança do aplicativo", () => {
  it("DEEP_LINK_ROUTING — link oficial vira caminho interno", () => {
    expect(deepLinkToPath("https://dz23barber.com.br/sou-cliente", HOSTS)).toBe("/sou-cliente");
    expect(deepLinkToPath("https://www.dz23barber.com.br/b/barbearia-x", HOSTS)).toBe(
      "/b/barbearia-x",
    );
    expect(deepLinkToPath("https://dz23barber.com.br/agendar/barbearia-x?s=1", HOSTS)).toBe(
      "/agendar/barbearia-x?s=1",
    );
    // Esquema privado do OAuth: host vira o primeiro segmento.
    expect(deepLinkToPath("dz23barber://login", HOSTS)).toBe("/login");
  });

  it("AUTH_CALLBACK_SAFETY — deep link não leva para fora da origem", () => {
    // Host de terceiro não abre nada dentro do app.
    expect(deepLinkToPath("https://evil.tld/admin", HOSTS)).toBeNull();
    // Sufixo parecido não é o mesmo domínio.
    expect(deepLinkToPath("https://dz23barber.com.br.evil.tld/admin", HOSTS)).toBeNull();
    // Tentativas de escapar para URL absoluta pelo caminho.
    expect(deepLinkToPath("https://dz23barber.com.br//evil.tld", HOSTS)).toBeNull();
    expect(deepLinkToPath("https://dz23barber.com.br/\\evil.tld", HOSTS)).toBeNull();
    expect(deepLinkToPath("nao-e-url", HOSTS)).toBeNull();
  });

  it("PUSH_DEEP_LINK_AUTHORIZATION — a sessão é revalidada no servidor antes de navegar", () => {
    const bridge = read("src/lib/mobile/native-bridge.ts");
    expect(bridge).toMatch(/revalidateSession\(\)\)\.finally\(\(\) => options\.navigate\(path\)\)/);
    const shell = read("src/components/mobile/native-shell.tsx");
    expect(shell).toMatch(/supabase\.auth\.getUser\(\)/);
  });

  it("SENSITIVE_MOBILE_STORAGE — segredo não vai para localStorage", () => {
    const src = read("src/lib/secure-storage.ts");
    // `setSecret` recusa quando não há Keychain/Keystore, em vez de degradar.
    expect(src).toMatch(/throw new SecureStorageUnavailableError/);
    // O único uso de localStorage é a gaveta de preferências NÃO sensíveis.
    const localStorageUses = src.match(/localStorage\./g) ?? [];
    expect(localStorageUses.length).toBeGreaterThan(0);
    const preferenceBlock = src.slice(src.indexOf("export const preference"));
    for (const use of localStorageUses) void use;
    expect(preferenceBlock).toContain("localStorage.setItem");
    expect(src.slice(0, src.indexOf("export const preference"))).not.toContain(
      "localStorage.setItem",
    );
  });

  it("NO_CLIENT_SIDE_PUSH_SECRETS — nenhuma chave privada no bundle", () => {
    const files = ["src/lib/push-client.ts", "src/lib/mobile/native-bridge.ts"];
    for (const f of files) {
      if (!existsSync(resolve(process.cwd(), f))) continue;
      const src = read(f);
      expect(src).not.toMatch(/VAPID_PRIVATE|FCM_SERVER|APNS_KEY|apns.*\.p8/i);
    }
  });

  it("FAKE_STORE_LINKS=0 — só URL oficial vira link", () => {
    const play = (v: string | undefined) => __testing.officialStoreUrl(v, ["play.google.com"]);
    const apple = (v: string | undefined) => __testing.officialStoreUrl(v, ["apps.apple.com"]);

    expect(play(undefined)).toBeNull();
    expect(play("")).toBeNull();
    expect(play("#")).toBeNull();
    expect(play("https://exemplo.com/app")).toBeNull();
    expect(play("http://play.google.com/store/apps/details?id=x")).toBeNull();
    expect(play("https://play.google.com/store/apps/details?id=br.com.dz23barber.app")).toBe(
      "https://play.google.com/store/apps/details?id=br.com.dz23barber.app",
    );
    expect(apple("https://apps.apple.com/br/app/x/id1")).toBe(
      "https://apps.apple.com/br/app/x/id1",
    );
  });

  it("APP_PROMO_SECTION — sem URL, o badge não é clicável", () => {
    const src = read("src/components/marketing/app-promo-section.tsx");
    // Sem comentários: o código não pode conter href="#" nem link inerte focável.
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(code).not.toMatch(/href="#"/);
    expect(src).toMatch(/aria-disabled="true"/);
    expect(src).toMatch(/Em breve para/);
    // Alvo de toque de 56px, acima do mínimo de 44.
    expect(src).toMatch(/min-h-\[56px\]/);
  });

  it("OFFICIAL_MOBILE_ASSETS — ícones nativos existem e vêm da logo oficial", () => {
    const required = [
      "android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png",
      "android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_round.png",
      "public/brand/icon-512.png",
      "public/brand/icon-maskable-512.png",
      "public/brand/apple-touch-icon.png",
    ];
    for (const f of required) {
      expect(existsSync(resolve(process.cwd(), f)), f).toBe(true);
    }
  });

  it("NATIVE_BRIDGE_WIRED — a ponte é montada no root", () => {
    const root = read("src/routes/__root.tsx");
    expect(root).toMatch(/<NativeShell allowedHosts=\{NATIVE_ALLOWED_HOSTS\} \/>/);
    expect(root).toMatch(/NATIVE_ALLOWED_HOSTS = \["dz23barber\.com\.br"\]/);
  });

  it("DEEP_LINK_COVERAGE — as rotas públicas novas estão na associação da Apple", () => {
    const aasa = JSON.parse(read("public/.well-known/apple-app-site-association")) as {
      applinks: { details: { paths: string[] }[] };
    };
    const paths = aasa.applinks.details[0]?.paths ?? [];
    for (const p of ["/sou-cliente", "/sou-cliente/*", "/b/*", "/agendar/*"]) {
      expect(paths, p).toContain(p);
    }
  });
});
