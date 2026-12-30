CREATE TABLE `message_senders` (
	`session_id` text NOT NULL,
	`uuid` text NOT NULL,
	`sender` text NOT NULL,
	`at` integer NOT NULL,
	PRIMARY KEY(`session_id`, `uuid`)
);
