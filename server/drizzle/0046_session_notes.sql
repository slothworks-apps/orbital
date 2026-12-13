CREATE TABLE `session_notes` (
	`id` text NOT NULL,
	`session_id` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`asked` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	PRIMARY KEY(`session_id`, `id`)
);
--> statement-breakpoint
CREATE INDEX `idx_session_notes_session` ON `session_notes` (`session_id`,`created_at`);