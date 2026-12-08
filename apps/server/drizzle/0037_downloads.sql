CREATE TABLE `downloads` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`hash` text NOT NULL,
	`guid` text NOT NULL,
	`name` text NOT NULL,
	`indexer` text,
	`size` integer NOT NULL,
	`library_id` integer NOT NULL,
	`sources` text,
	`files` text,
	`added_by` integer,
	`added_at` integer NOT NULL,
	`arrived_at` integer,
	`draft_folder` text,
	`filled_at` integer,
	FOREIGN KEY (`library_id`) REFERENCES `libraries`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `downloads_hash_unique` ON `downloads` (`hash`);