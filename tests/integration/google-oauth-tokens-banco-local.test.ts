import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/*
 * Retorno do OAuth do Google gravando os tokens DE VERDADE no Supabase local:
 * rota real (src/routes/auth/callback/google-calendar.ts), tentativa real
 * (iniciarOAuthGoogle), storeGoogleTokens real, cifra real (AES-256-GCM com a
 * chave mestra QUEST_TOKEN_ENCRYPTION_KEY lida do Vault, como em produção) e a
 * função real do banco (brizu_gravar_conexao_google). Só são simulados: a troca
 * do código no Google (fetch para oauth2.googleapis.com), os cookies do
 * navegador e a sincronização da agenda (que iria ao Google).
 *
 * Confere que os tokens NUNCA ficam em claro: nem na linha gravada (só o
 * envelope enc1:, que abre de volta com a chave), nem nos logs, nem na resposta.
 *
 * Só roda com o banco local de pé e a chave no Vault (o roteiro prepara e
 * desfaz tudo):
 *   sh scripts/test-oauth-tokens-local.sh
 */
// ligado pelo roteiro com o número desta execução (conferido no Vault abaixo)
const LIGADO = /^[0-9a-f]{32}$/.test(process.env.BRIZU_TESTE_BANCO_LOCAL ?? "");

const g = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("@tanstack/react-start/server", () => ({
  getCookie: (nome: string) => g.cookies.get(nome),
  deleteCookie: (nome: string) => g.cookies.delete(nome),
}));
vi.mock("@/lib/google/google-calendar.server", () => ({
  watchProfessionalCalendar: async () => ({ ok: false, reason: "teste" }),
  reconcileCalendarEvents: async () => ({ ok: false }),
}));

// tokens sintéticos, distintos e fáceis de achar em qualquer texto
const ACESSO = `ya29.acesso-sintetico-${crypto.randomUUID()}`;
const REFRESH = `1//refresh-sintetico-${crypto.randomUUID()}`;
const ID_TOKEN = `cab.${Buffer.from(JSON.stringify({ email: "dona-oauth@teste.invalid" })).toString("base64")}.ass`;
const EMAIL_DONA = `oauth-tokens-${crypto.randomUUID()}@teste.invalid`;
const SLUG = `oauth-tokens-${crypto.randomUUID().slice(0, 8)}`;
/** true se o texto não traz nenhum dos tokens (sem nunca imprimir o valor) */
const semToken = (texto: string) => ![ACESSO, REFRESH, ID_TOKEN].some((t) => texto.includes(t));

type Admin = typeof import("@/integrations/supabase/client.server").supabaseAdmin;
let admin: Admin;
let dona = "";
let loja = "";
let prof = "";

describe.runIf(LIGADO)("retorno do OAuth grava os tokens cifrados no banco local", () => {
  const registrado: string[] = [];
  const espioes: Array<{ mockRestore: () => void }> = [];

  beforeAll(async () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", "id-sintetico");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "segredo-sintetico");
    vi.stubEnv("GOOGLE_REDIRECT_URI", "");
    admin = (await import("@/integrations/supabase/client.server")).supabaseAdmin;
    // Guarda DENTRO do teste, antes de tocar em qualquer dado: o Supabase que
    // este cliente alcança tem de ser o banco local em que o roteiro gravou o
    // segredo de prova desta execução (outro banco não o tem). A variável
    // sozinha não liga o teste.
    const { getVaultSecret } = await import("@/lib/infra/secrets.server");
    const numero = process.env.BRIZU_TESTE_BANCO_LOCAL ?? "";
    const prova = await getVaultSecret(`brizu_teste_oauth_local_${numero}`).catch(() => null);
    if (!prova || prova !== numero) {
      throw new Error("RECUSADO: o Supabase alcançado não é o banco local preparado pelo roteiro");
    }
    const u = await admin.auth.admin.createUser({ email: EMAIL_DONA, email_confirm: true });
    if (u.error || !u.data.user) throw new Error(`não criei a dona: ${u.error?.message}`);
    dona = u.data.user.id;
    const s = await admin
      .from("shops")
      .insert({ owner_id: dona, name: "OAuth tokens", slug: SLUG } as never)
      .select("id")
      .single();
    if (s.error) throw new Error(`não criei a loja: ${s.error.message}`);
    loja = (s.data as { id: string }).id;
    const p = await admin
      .from("professionals")
      .insert({ shop_id: loja, name: "Dona", user_id: dona } as never)
      .select("id")
      .single();
    if (p.error) throw new Error(`não criei o profissional: ${p.error.message}`);
    prof = (p.data as { id: string }).id;

    // tudo que vai para log e console fica guardado para a conferência
    const { logger } = await import("@/lib/infra/logger");
    type Alvo = Record<string, (...a: unknown[]) => unknown>;
    for (const alvo of [logger, console] as unknown as Alvo[]) {
      for (const m of ["debug", "info", "warn", "error", "log"]) {
        if (typeof alvo[m] !== "function") continue;
        espioes.push(
          vi.spyOn(alvo, m).mockImplementation((...a: unknown[]) => {
            registrado.push(
              a
                .map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : JSON.stringify(x)))
                .join(" "),
            );
          }),
        );
      }
    }

    // a troca do código no Google é simulada; o Supabase local é chamado de verdade
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).startsWith("https://oauth2.googleapis.com/token"))
        return Response.json({
          access_token: ACESSO,
          refresh_token: REFRESH,
          expires_in: 3600,
          scope:
            "openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/contacts",
          id_token: ID_TOKEN,
        });
      if (String(url).startsWith("https://"))
        throw new Error(`teste: rede externa proibida ${url}`);
      return real(url, init);
    });
  });

  afterAll(async () => {
    for (const e of espioes) e.mockRestore();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    if (!admin) return;
    // toda limpeza é conferida: sobra de token cifrado ou de dado da prova é falha
    type Resposta = { data?: unknown; error: { message: string } | null };
    type Tabela = {
      delete: () => { eq: (c: string, v: string) => PromiseLike<Resposta> };
      select: (c: string) => { eq: (c: string, v: string) => PromiseLike<Resposta> };
    };
    const tabela = (n: string) => (admin as unknown as { from: (n: string) => Tabela }).from(n);
    const erros: string[] = [];
    const apagar = async (t: string, coluna: string, valor: string) => {
      const r = await tabela(t).delete().eq(coluna, valor);
      if (r.error) erros.push(`${t}: ${r.error.message}`);
    };
    if (loja) {
      await apagar("outbox_events", "tenant_id", loja);
      await apagar("domain_events", "tenant_id", loja);
    }
    if (prof) {
      await apagar("professional_calendar_tokens", "professional_id", prof);
      await apagar("google_oauth_tentativas", "professional_id", prof);
      await apagar("professionals", "id", prof);
    }
    if (loja) await apagar("shops", "id", loja);
    if (dona) {
      const r = await admin.auth.admin.deleteUser(dona);
      if (r.error) erros.push(`dona: ${r.error.message}`);
    }
    if (prof) {
      const sobra = await tabela("professional_calendar_tokens")
        .select("professional_id")
        .eq("professional_id", prof);
      if (sobra.error || (sobra.data as unknown[] | null)?.length)
        erros.push("tokens da prova ficaram no banco");
    }
    if (erros.length) throw new Error(`limpeza falhou: ${erros.join("; ")}`);
  });

  it("grava só o envelope cifrado, que abre com a chave; nada em claro na linha, no log ou na resposta", async () => {
    const gcal = await import("@/lib/quest/google-calendar-api.server");
    // a dona da agenda inicia (o retorno reconfere que ela ainda pode conectar)
    const state = await gcal.iniciarOAuthGoogle("pro", prof, dona);
    g.cookies.set(gcal.nomeCookieOAuth(state), state.split(".")[3]!);
    const { Route } = await import("@/routes/auth/callback/google-calendar");
    const GET = (
      Route.options.server as {
        handlers: { GET: (c: { request: Request }) => Promise<Response> };
      }
    ).handlers.GET;

    const r = await GET({
      request: new Request(
        `https://brizu.com.br/auth/callback/google-calendar?code=codigo-sintetico&state=${state}`,
      ),
    });

    // a resposta: só o redirecionamento de sucesso, sem token
    expect(r.status).toBe(302);
    const destino = r.headers.get("location") ?? "";
    expect(new URL(destino).searchParams.get("gcal")).toBe("ok");
    const resposta = `${destino} ${JSON.stringify([...r.headers])} ${await r.text()}`;
    // (as conferências de token nunca imprimem o valor, nem em falha)
    expect(semToken(resposta), "token na resposta").toBe(true);

    // a linha gravada: envelopes enc1:, nenhum token em claro em coluna nenhuma
    const { data: linha, error } = await admin
      .from("professional_calendar_tokens")
      .select("*")
      .eq("professional_id", prof)
      .eq("provider", "google")
      .single();
    expect(error).toBeNull();
    const l = linha as Record<string, unknown>;
    expect(l.state).toBe("CONNECTED");
    const envelope = /^enc1:[^:]+:[^:]+:[^:]+$/;
    expect(envelope.test(String(l.access_token_enc)), "acesso fora do envelope enc1").toBe(true);
    expect(envelope.test(String(l.refresh_token_enc)), "refresh fora do envelope enc1").toBe(true);
    expect((l.access_token ?? null) === null, "coluna access_token em claro preenchida").toBe(true);
    const textoDaLinha = JSON.stringify(l);
    expect(semToken(textoDaLinha), "token em claro na linha gravada").toBe(true);
    expect(String(l.scope)).toContain("https://www.googleapis.com/auth/contacts");

    // o envelope é o de produção: abre de volta com a chave do Vault
    const { decryptSecret } = await import("@/lib/infra/secrets.server");
    expect((await decryptSecret(String(l.access_token_enc))) === ACESSO, "o acesso não abre").toBe(
      true,
    );
    expect(
      (await decryptSecret(String(l.refresh_token_enc))) === REFRESH,
      "o refresh não abre",
    ).toBe(true);

    // nada em claro no que foi para log e console
    const log = registrado.join("\n");
    expect(semToken(log), "token no log ou no console").toBe(true);

    // a mesma tentativa não grava de novo (state de uso único)
    g.cookies.set(gcal.nomeCookieOAuth(state), state.split(".")[3]!);
    const r2 = await GET({
      request: new Request(
        `https://brizu.com.br/auth/callback/google-calendar?code=codigo-sintetico&state=${state}`,
      ),
    });
    expect(new URL(r2.headers.get("location")!).searchParams.get("gcal")).toBe("error");
  });
});

describe.skipIf(LIGADO)("retorno do OAuth com banco local", () => {
  it("só roda pelo roteiro scripts/test-oauth-tokens-local.sh (banco local e chave no Vault)", () => {
    expect(LIGADO).toBe(false);
  });
});
