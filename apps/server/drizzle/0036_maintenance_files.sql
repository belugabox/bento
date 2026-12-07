CREATE TABLE `maintenance_files` (
	`library_id` integer NOT NULL,
	`path` text NOT NULL,
	`mtime_ms` real NOT NULL,
	`size` integer NOT NULL,
	`compression` text,
	`options` text,
	`error` text,
	`verified_at` integer,
	`read_error` text,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`library_id`, `path`),
	FOREIGN KEY (`library_id`) REFERENCES `libraries`(`id`) ON UPDATE no action ON DELETE cascade
);
