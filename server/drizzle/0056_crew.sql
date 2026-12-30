CREATE TABLE `crew_assignments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`lead_id` text NOT NULL,
	`member_id` text,
	`role` text NOT NULL,
	`parent_id` text NOT NULL,
	`title` text NOT NULL,
	`text` text NOT NULL,
	`place` text NOT NULL,
	`territory` text DEFAULT '[]' NOT NULL,
	`after_ids` text DEFAULT '[]' NOT NULL,
	`state` text NOT NULL,
	`report` text,
	`unreported` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`opened_at` integer,
	`closed_at` integer
);
--> statement-breakpoint
CREATE INDEX `idx_crew_assignments_lead` ON `crew_assignments` (`lead_id`);--> statement-breakpoint
CREATE TABLE `crew_members` (
	`session_id` text PRIMARY KEY NOT NULL,
	`lead_id` text NOT NULL,
	`parent_id` text NOT NULL,
	`role` text NOT NULL,
	`label` text NOT NULL,
	`place` text NOT NULL,
	`held` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_crew_members_lead` ON `crew_members` (`lead_id`);--> statement-breakpoint
CREATE TABLE `crew_messages` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`lead_id` text NOT NULL,
	`from_id` text NOT NULL,
	`to_id` text NOT NULL,
	`part` text NOT NULL,
	`assignment_id` integer,
	`quiet` integer DEFAULT 0 NOT NULL,
	`at` integer NOT NULL,
	`delivered_at` integer
);
--> statement-breakpoint
CREATE INDEX `idx_crew_messages_to` ON `crew_messages` (`to_id`,`delivered_at`);--> statement-breakpoint
CREATE TABLE `crew_proposals` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`lead_id` text NOT NULL,
	`kind` text NOT NULL,
	`said` text NOT NULL,
	`roles` text NOT NULL,
	`member_limit` integer NOT NULL,
	`template_name` text,
	`for_role` text,
	`state` text NOT NULL,
	`saved_as` text,
	`at` integer NOT NULL,
	`answered_at` integer
);
--> statement-breakpoint
CREATE INDEX `idx_crew_proposals_lead` ON `crew_proposals` (`lead_id`);--> statement-breakpoint
CREATE TABLE `crew_templates` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`lead_instructions` text DEFAULT '' NOT NULL,
	`member_limit` integer NOT NULL,
	`roles` text DEFAULT '[]' NOT NULL,
	`scope_root` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `crews` (
	`lead_id` text PRIMARY KEY NOT NULL,
	`template_name` text,
	`lead_instructions` text DEFAULT '' NOT NULL,
	`roles` text DEFAULT '[]' NOT NULL,
	`member_limit` integer NOT NULL,
	`paused` text,
	`paused_working` text DEFAULT '[]' NOT NULL,
	`rounds` integer DEFAULT 0 NOT NULL,
	`held` integer DEFAULT 0 NOT NULL,
	`ended_with` text,
	`created_at` integer NOT NULL
);
