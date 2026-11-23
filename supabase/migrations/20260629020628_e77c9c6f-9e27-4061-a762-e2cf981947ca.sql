create policy "blog-covers public read" on storage.objects for select using (bucket_id = 'blog-covers');
create policy "blog-covers service insert" on storage.objects for insert to service_role with check (bucket_id = 'blog-covers');
create policy "blog-covers service update" on storage.objects for update to service_role using (bucket_id = 'blog-covers');