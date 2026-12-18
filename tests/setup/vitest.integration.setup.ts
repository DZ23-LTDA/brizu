/**
 * Integration project setup.
 * - Garante env mínimo previsível (sem vazar segredos reais).
 * - Testes que precisam de Supabase real só rodam se SUPABASE_TEST_URL estiver setado.
 */
process.env.SUPABASE_URL ??= "http://localhost:54321";
process.env.SUPABASE_PUBLISHABLE_KEY ??= "test-publishable-key";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "test-service-role-key";
process.env.AI_ALLOW_LOVABLE_FALLBACK ??= "false";
process.env.AI_ENABLE_FALLBACKS ??= "true";
process.env.AI_PRIMARY_PROVIDER ??= "openai";
