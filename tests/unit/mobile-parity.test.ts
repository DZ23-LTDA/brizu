import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { deepLinkToPath } from "@/lib/mobile/native-bridge";
import { __testing } from "@/lib/mobile/store-links";

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");
const HOSTS = ["brizu.com.br"];

describe("Paridade e segurança do aplicativo", () => {
  it("DEEP_LINK_ROUTING — link oficial vira caminho interno", () => {
    expect(deepLinkToPath("https://brizu.com.br/sou-cliente", HOSTS)).toBe("/sou-cliente");
    expect(deepLinkToPath("https://brizu.com.br/b/barbearia-x", HOSTS)).toBe("/b/barbearia-x");
    expect(deepLinkToPath("https://brizu.com.br/agendar/barbearia-x?s=1", HOSTS)).toBe(
      "/agendar/barbearia-x?s=1",
    );
    // Esquema privado do OAuth: host vira o primeiro segmento.
    expect(deepLinkToPath("brizu://login", HOSTS)).toBe("/login");
  });

  it("ANDROID_APP_LINKS — abre os mesmos caminhos do iPhone, e nunca os de contratar plano", () => {
    const manifesto = read("android/app/src/main/AndroidManifest.xml");
    const filtro = /<intent-filter android:autoVerify="true">([\s\S]*?)<\/intent-filter>/.exec(
      manifesto,
    )![1]!;
    const android = [...filtro.matchAll(/android:(path|pathPrefix)="([^"]+)"/g)].map((m) =>
      m[1] === "path" ? m[2]! : `${m[2]}*`,
    );
    const { applinks } = JSON.parse(read("public/.well-known/apple-app-site-association")) as {
      applinks: { details: Array<{ paths: string[] }> };
    };
    expect(android.sort()).toEqual([...applinks.details[0]!.paths].sort());
    const abre = (caminho: string) =>
      android.some((p) => (p.endsWith("*") ? caminho.startsWith(p.slice(0, -1)) : caminho === p));
    for (const c of ["/planos", "/checkout", "/checkout/pro", "/", "/precos"]) {
      expect(abre(c), c).toBe(false);
    }
    for (const c of ["/login", "/admin/assinaturas", "/app/agenda", "/b/salao-da-ana"]) {
      expect(abre(c), c).toBe(true);
    }
  });

  it("AUTH_CALLBACK_SAFETY — deep link não leva para fora da origem", () => {
    // Host de terceiro não abre nada dentro do app.
    expect(deepLinkToPath("https://evil.tld/admin", HOSTS)).toBeNull();
    // Sufixo parecido não é o mesmo domínio.
    expect(deepLinkToPath("https://brizu.com.br.evil.tld/admin", HOSTS)).toBeNull();
    // Tentativas de escapar para URL absoluta pelo caminho.
    expect(deepLinkToPath("https://brizu.com.br//evil.tld", HOSTS)).toBeNull();
    expect(deepLinkToPath("https://brizu.com.br/\\evil.tld", HOSTS)).toBeNull();
    expect(deepLinkToPath("nao-e-url", HOSTS)).toBeNull();
  });

  it("PUSH_DEEP_LINK_AUTHORIZATION — a sessão é revalidada no servidor antes de navegar", () => {
    const bridge = read("src/lib/mobile/native-bridge.ts");
    expect(bridge).toMatch(/options\.revalidateSession\(\)/);
    expect(bridge).not.toMatch(/\.finally\(/);
    const shell = read("src/components/mobile/native-shell.tsx");
    expect(shell).toMatch(/confirmarSessaoComPrazo/);
    expect(shell).toMatch(/\.auth\.getUser\(\)/);
  });

  it("ANDROID_FILE_PROVIDER — outro app só alcança a foto que a pessoa acabou de tirar", () => {
    const xml = read("android/app/src/main/res/xml/file_paths.xml");
    const caminhos = [...xml.matchAll(/<([\w-]+)[^>]*\spath="([^"]*)"/g)].map((m) => [m[1], m[2]]);
    expect(caminhos).toEqual([["external-files-path", "Pictures/"]]);
  });

  it("NO_CLIENT_SIDE_PUSH_SECRETS — nenhuma chave privada no bundle", () => {
    const files = ["src/lib/infra/push-client.ts", "src/lib/mobile/native-bridge.ts"];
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
    expect(play("https://play.google.com/store/apps/details?id=br.com.brizu.app")).toBe(
      "https://play.google.com/store/apps/details?id=br.com.brizu.app",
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
    expect(root).toMatch(/NATIVE_ALLOWED_HOSTS = \["brizu.com.br"\]/);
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
