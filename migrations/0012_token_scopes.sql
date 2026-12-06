-- Agent tokens get scopes. Tokens created before this migration keep the access they always had.
ALTER TABLE api_tokens ADD COLUMN scopes TEXT NOT NULL DEFAULT 'mail:read mail:write tasks:read tasks:write';
