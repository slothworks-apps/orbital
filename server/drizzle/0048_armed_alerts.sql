CREATE TABLE `alert_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`session_id` text NOT NULL,
	`at` integer NOT NULL,
	`kind` text NOT NULL,
	`text` text NOT NULL,
	`moments` text NOT NULL,
	`detail` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_alert_log_session` ON `alert_log` (`session_id`,`at`);--> statement-breakpoint
CREATE TABLE `alert_proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`moment_key` text NOT NULL,
	`reason` text NOT NULL,
	`state` text NOT NULL,
	`created_at` integer NOT NULL,
	`answered_at` integer,
	`outcome` text,
	`outcome_at` integer
);
--> statement-breakpoint
CREATE INDEX `idx_alert_proposals_session` ON `alert_proposals` (`session_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `armed_alerts` (
	`session_id` text NOT NULL,
	`moment_key` text NOT NULL,
	`armed_at` integer NOT NULL,
	PRIMARY KEY(`session_id`, `moment_key`)
);
--> statement-breakpoint
ALTER TABLE `harness_templates` ADD `ring_steps` text DEFAULT '[]' NOT NULL;