/**
 * ensure_shop_defaults — teste de integração contra DB real.
 *
 * Gated: só roda se SUPABASE_TEST_URL + SUPABASE_TEST_SERVICE_ROLE_KEY estiverem
 * setados. Em CI/local sem esses envs, a suite fica explicitamente marcada
 * como dependente de banco real para não acoplar a pipeline a um Supabase.
 *
 * O que valida:
 *  - A função cria default service "Corte" e profissional "Profissional da casa"
 *    quando a loja está sem nada ativo.
 *  - É idempotente: rodar 2x não duplica.
 *  - Marca needs_owner_review = true ao criar defaults.
 *  - Não mexe na loja se já existe serviço/profissional ativo.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const URL = process.env.SUPABASE_TEST_URL;
const KEY = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;
const shouldRun = !!(URL && KEY);

const d = shouldRun ? describe : describe.skip;

d("ensure_shop_defaults (DB real)", () => {
  let admin: SupabaseClient;
  let shopId: string;

  beforeAll(async () => {
    admin = createClient(URL!, KEY!, { auth: { persistSession: false } });
    const slug = `test-defaults-${Date.now()}`;
    const { data, error } = await admin
      .from("shops")
      .insert({
        name: "Teste Defaults",
        slug,
        business_type: "barbearia",
        marketplace_visible: false,
        plan_status: "trial",
      })
      .select("id")
      .single();
    if (error || !data) throw error ?? new Error("shop insert failed");
    shopId = (data as { id: string }).id;
  });

  afterAll(async () => {
    if (!shopId) return;
    await admin.from("services").delete().eq("shop_id", shopId);
    await admin.from("professionals").delete().eq("shop_id", shopId);
    await admin.from("shops").delete().eq("id", shopId);
  });

  it("cria service + professional default quando loja está vazia", async () => {
    const { data: result, error } = await admin.rpc("ensure_shop_defaults", {
      _shop_id: shopId,
    });
    expect(error).toBeNull();
    expect(result).toMatchObject({
      ok: true,
      created_services: 2,
      created_professionals: 1,
      needs_owner_review: true,
    });

    const [{ data: services }, { data: pros }, { data: shop }] = await Promise.all([
      admin
        .from("services")
        .select("name, duration_minutes")
        .eq("shop_id", shopId)
        .eq("active", true),
      admin.from("professionals").select("name").eq("shop_id", shopId).eq("active", true),
      admin.from("shops").select("needs_owner_review").eq("id", shopId).single(),
    ]);

    expect((services ?? []).length).toBeGreaterThanOrEqual(1);
    expect((pros ?? []).length).toBeGreaterThanOrEqual(1);
    expect((shop as { needs_owner_review?: boolean } | null)?.needs_owner_review).toBe(true);
  });

  it("é idempotente — segunda chamada não duplica", async () => {
    const { data: result, error } = await admin.rpc("ensure_shop_defaults", {
      _shop_id: shopId,
    });
    expect(error).toBeNull();
    expect(result).toMatchObject({
      ok: true,
      created_services: 0,
      created_professionals: 0,
      needs_owner_review: false,
    });

    const { data: services } = await admin
      .from("services")
      .select("id")
      .eq("shop_id", shopId)
      .eq("active", true);
    const { data: pros } = await admin
      .from("professionals")
      .select("id")
      .eq("shop_id", shopId)
      .eq("active", true);

    expect(services).toHaveLength(2);
    expect(pros).toHaveLength(1);
  });
});
