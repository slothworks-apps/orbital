CREATE TABLE `standing_agents` (
	`id` text PRIMARY KEY NOT NULL,
	`draft` text NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`paused_at` integer,
	`opened_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `standing_proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`said` text NOT NULL,
	`draft` text NOT NULL,
	`agent_id` text,
	`was` text,
	`state` text NOT NULL,
	`at` integer NOT NULL,
	`answered_at` integer
);
--> statement-breakpoint
CREATE INDEX `idx_standing_proposals_session` ON `standing_proposals` (`session_id`);--> statement-breakpoint
CREATE TABLE `standing_results` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`round_id` text NOT NULL,
	`at` integer NOT NULL,
	`title` text NOT NULL,
	`text` text NOT NULL,
	`url` text,
	`seen_at` integer
);
--> statement-breakpoint
CREATE INDEX `idx_standing_results_agent` ON `standing_results` (`agent_id`,`at`);--> statement-breakpoint
CREATE TABLE `standing_rounds` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`session_id` text NOT NULL,
	`place` text NOT NULL,
	`branch` text,
	`tree` text,
	`started_at` integer NOT NULL,
	`ended_at` integer,
	`end` text,
	`words` text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_standing_rounds_agent` ON `standing_rounds` (`agent_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `idx_standing_rounds_session` ON `standing_rounds` (`session_id`);