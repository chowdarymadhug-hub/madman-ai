ALTER TABLE workspace_preferences ADD COLUMN bio TEXT NOT NULL DEFAULT '';
ALTER TABLE workspace_preferences ADD COLUMN expertise_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(expertise_json));
