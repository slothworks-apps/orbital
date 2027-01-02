ALTER TABLE `crew_templates` ADD `member_window` text DEFAULT '200000' NOT NULL;--> statement-breakpoint
ALTER TABLE `crews` ADD `member_window` text DEFAULT '200000' NOT NULL;