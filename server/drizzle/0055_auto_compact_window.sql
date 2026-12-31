ALTER TABLE `sessions` ADD `compact_window` integer;--> statement-breakpoint
-- An install that knew Orbital before is told once that Claude Code now
-- compacts sooner and Orbital keeps the full window (spec
-- 2026-12-30-auto-compact-window-design). On a fresh database the settings
-- table is still empty here, and the boot seed then writes 'ended'.
INSERT OR IGNORE INTO `settings` (`key`, `value`) SELECT 'auto_compact_notice', 'pending' WHERE EXISTS (SELECT 1 FROM `settings`);
