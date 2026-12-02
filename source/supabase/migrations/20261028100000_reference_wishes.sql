-- Text-only wishes reuse purpose-aware private intent discussion mechanics.
-- No paid prayer, guaranteed outcomes, external notifications or file uploads.
BEGIN;
UPDATE private.play_catalog SET engine='wishes',availability='ready',enabled=true,visible=true,revision=revision+1 WHERE key='wishes';
COMMIT;
