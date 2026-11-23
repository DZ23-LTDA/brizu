-- Correct the audited DZ23 Beauty demo tenant product classification.
-- The row was created as `barbearia`, which made it visible in DZ23 Barber.
-- Scope all immutable identifiers so this migration cannot affect another shop.
UPDATE public.shops
SET business_type = 'salao',
    updated_at = now()
WHERE id = '2da4c4aa-2b18-4807-8ad5-e34575d782e9'::uuid
  AND slug = 'dz23-beauty-d40b913e'
  AND name = 'DZ23 Beauty'
  AND business_type = 'barbearia';
