CREATE TABLE `discover_checks` (
	`key` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`checked_at` integer NOT NULL,
	`result` text
);
