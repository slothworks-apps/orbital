ALTER TABLE `harness_templates` ADD `agent_start` text DEFAULT 'offer' NOT NULL;--> statement-breakpoint
ALTER TABLE `harness_templates` ADD `by_agent` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- An update turns nothing on: the templates somebody already has are offered
-- once they say so in the template. Only new ones start at 'offer'.
UPDATE `harness_templates` SET `agent_start` = 'never';