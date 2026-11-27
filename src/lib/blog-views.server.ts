import { PUBLIC_BLOG_BRAND } from "@/lib/contracts/blog.contract";
import { supabase } from "@/integrations/supabase/client";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit.server";

/** Count a public Barber article at most once per IP/slug/30 minutes.
 * Privileged RPCs stay server-side. Missing credentials/dependency errors skip
 * analytics, while the public reading path remains available.
 */
export async function recordPublicBlogView(request: Request, slug: string): Promise<void> {
  if (!/^[a-z0-9-]{1,120}$/.test(slug)) return;
  if (
    !process.env.SUPABASE_URL ||
    !(process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SB_SERVICE_ROLE_KEY)
  )
    return;

  try {
    const { data, error } = await supabase
      .from("blog_public_posts" as never)
      .select("id")
      .eq("slug", slug)
      .eq("brand", PUBLIC_BLOG_BRAND)
      .maybeSingle();
    if (error || !data) return;

    const rate = await checkRateLimit(`blog-view:${slug}:${getClientIp(request)}`, 1, 1800);
    if (!rate.allowed) return;
    await supabaseAdmin.rpc("increment_blog_view", { _post_id: (data as { id: string }).id });
  } catch {
    // Do not log request identifiers, Supabase responses or private credentials.
  }
}
