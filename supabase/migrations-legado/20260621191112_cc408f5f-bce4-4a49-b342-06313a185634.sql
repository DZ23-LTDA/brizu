
CREATE OR REPLACE FUNCTION public.increment_blog_post_views(_slug text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.blog_posts
     SET views_count = views_count + 1
   WHERE slug = _slug AND status = 'published';
$$;

GRANT EXECUTE ON FUNCTION public.increment_blog_post_views(text) TO anon, authenticated;
