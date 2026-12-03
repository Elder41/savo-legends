-- Add the profile fields used by the authenticated player profile API.
ALTER TABLE players ADD COLUMN display_name TEXT;
ALTER TABLE players ADD COLUMN selected_hero TEXT;
ALTER TABLE players ADD COLUMN level INTEGER NOT NULL DEFAULT 1;
ALTER TABLE players ADD COLUMN xp INTEGER NOT NULL DEFAULT 0;
ALTER TABLE players ADD COLUMN wins INTEGER NOT NULL DEFAULT 0;
