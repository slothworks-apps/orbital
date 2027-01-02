ALTER TABLE `harness_templates` ADD `agent_start` text DEFAULT 'offer' NOT NULL;--> statement-breakpoint
ALTER TABLE `harness_templates` ADD `by_agent` integer DEFAULT 0 NOT NULL;