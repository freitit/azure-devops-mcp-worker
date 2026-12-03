-- Cloudflare D1 Migration: Dynamic MCP Skills & Supporting Files Tables
CREATE TABLE IF NOT EXISTS skills (
    slug TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    frontmatter_json TEXT NOT NULL,
    prompt_name TEXT,
    prompt_title TEXT,
    prompt_description TEXT,
    prompt_arguments_json TEXT NOT NULL DEFAULT '[]',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS skill_files (
    skill_slug TEXT NOT NULL,
    relative_path TEXT NOT NULL,
    content TEXT NOT NULL,
    mime_type TEXT NOT NULL DEFAULT 'text/markdown',
    size_bytes INTEGER NOT NULL,
    sha256_digest TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (skill_slug, relative_path),
    FOREIGN KEY (skill_slug) REFERENCES skills(slug) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_skills_enabled ON skills(enabled);
CREATE INDEX IF NOT EXISTS idx_skill_files_slug ON skill_files(skill_slug);
