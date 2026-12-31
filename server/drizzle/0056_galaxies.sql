CREATE TABLE `galaxies` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `sessions` ADD `galaxy_id` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `ungrouped_at` integer;--> statement-breakpoint
CREATE INDEX `idx_sessions_galaxy` ON `sessions` (`galaxy_id`);