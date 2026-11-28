-- ==============================================================================
-- Nexus ERP — 0026_pdf_catalogue_tier3.sql
-- PDF Catalogue Export is included from Tier 3. The live website stays Tier 4.
-- ==============================================================================

UPDATE public.tier_definitions
SET features = ARRAY(
  SELECT DISTINCT unnest(features || ARRAY['pdf_catalogue_export'])
)
WHERE tier_key IN ('tier_3', 'tier_4');

UPDATE public.feature_definitions
SET min_tier = 'tier_3'
WHERE feature_key = 'pdf_catalogue_export';

UPDATE public.tier_definitions
SET name = 'Tier 4 — Complete + Online Store'
WHERE tier_key = 'tier_4';
