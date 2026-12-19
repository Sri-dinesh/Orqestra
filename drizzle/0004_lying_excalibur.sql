CREATE TABLE "elective_group_sections" (
	"group_id" text NOT NULL,
	"section_id" text NOT NULL,
	CONSTRAINT "elective_group_sections_group_id_section_id_pk" PRIMARY KEY("group_id","section_id")
);
--> statement-breakpoint
CREATE TABLE "elective_groups" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"term_id" text NOT NULL,
	"department_id" text NOT NULL,
	"name" text NOT NULL,
	"year" integer NOT NULL,
	"semester" integer NOT NULL,
	"slot_positions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "elective_options" (
	"id" text PRIMARY KEY NOT NULL,
	"group_id" text NOT NULL,
	"subject_id" text NOT NULL,
	"faculty_id" text NOT NULL,
	"room_id" text,
	"capacity" integer DEFAULT 60 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fixed_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"term_id" text NOT NULL,
	"department_id" text NOT NULL,
	"section_id" text NOT NULL,
	"subject_id" text NOT NULL,
	"faculty_id" text NOT NULL,
	"room_id" text,
	"day_index" integer NOT NULL,
	"start_period" integer NOT NULL,
	"duration_periods" integer DEFAULT 1 NOT NULL,
	"kind" text DEFAULT 'CDC' NOT NULL,
	"batch_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "teaching_allotments" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"term_id" text NOT NULL,
	"department_id" text NOT NULL,
	"section_id" text NOT NULL,
	"subject_id" text NOT NULL,
	"faculty_id" text NOT NULL,
	"weekly_hours" integer DEFAULT 0 NOT NULL,
	"is_primary" boolean DEFAULT true NOT NULL,
	"locked" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "timetable_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"term_id" text NOT NULL,
	"scope" text DEFAULT 'DEPARTMENT' NOT NULL,
	"seed" integer,
	"status" text DEFAULT 'COMPLETED' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "faculty" ADD COLUMN "rank" text;--> statement-breakpoint
ALTER TABLE "faculty" ADD COLUMN "staff_kind" text DEFAULT 'TEACHING' NOT NULL;--> statement-breakpoint
ALTER TABLE "faculty" ADD COLUMN "department_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "faculty" ADD COLUMN "is_hod" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "faculty" ADD COLUMN "is_principal" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "faculty" ADD COLUMN "min_periods_per_week" integer;--> statement-breakpoint
ALTER TABLE "faculty" ADD COLUMN "availability_mode" text DEFAULT 'WINDOWS' NOT NULL;--> statement-breakpoint
ALTER TABLE "faculty" ADD COLUMN "block_first_period" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sections" ADD COLUMN "room_id" text;--> statement-breakpoint
ALTER TABLE "sections" ADD COLUMN "room_binding_mode" text DEFAULT 'AUTO' NOT NULL;--> statement-breakpoint
ALTER TABLE "sections" ADD COLUMN "class_advisor_faculty_id" text;--> statement-breakpoint
ALTER TABLE "sections" ADD COLUMN "lab_batches" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "sections" ADD COLUMN "is_final_year" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "subjects" ADD COLUMN "batch_mode" text;--> statement-breakpoint
ALTER TABLE "subjects" ADD COLUMN "lab_batches_per_section" integer;--> statement-breakpoint
ALTER TABLE "subjects" ADD COLUMN "lab_instructor_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "subjects" ADD COLUMN "is_elective" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "subjects" ADD COLUMN "elective_group_id" text;--> statement-breakpoint
ALTER TABLE "subjects" ADD COLUMN "preferred_room_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "timetables" ADD COLUMN "run_id" text;--> statement-breakpoint
ALTER TABLE "timetables" ADD COLUMN "generation_scope" text DEFAULT 'DEPARTMENT' NOT NULL;--> statement-breakpoint
ALTER TABLE "elective_group_sections" ADD CONSTRAINT "elective_group_sections_group_id_elective_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."elective_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "elective_group_sections" ADD CONSTRAINT "elective_group_sections_section_id_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."sections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "elective_groups" ADD CONSTRAINT "elective_groups_user_id_user_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "elective_groups" ADD CONSTRAINT "elective_groups_term_id_academic_terms_id_fk" FOREIGN KEY ("term_id") REFERENCES "public"."academic_terms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "elective_groups" ADD CONSTRAINT "elective_groups_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "elective_options" ADD CONSTRAINT "elective_options_group_id_elective_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."elective_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "elective_options" ADD CONSTRAINT "elective_options_subject_id_subjects_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."subjects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "elective_options" ADD CONSTRAINT "elective_options_faculty_id_faculty_id_fk" FOREIGN KEY ("faculty_id") REFERENCES "public"."faculty"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "elective_options" ADD CONSTRAINT "elective_options_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_sessions" ADD CONSTRAINT "fixed_sessions_user_id_user_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_sessions" ADD CONSTRAINT "fixed_sessions_term_id_academic_terms_id_fk" FOREIGN KEY ("term_id") REFERENCES "public"."academic_terms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_sessions" ADD CONSTRAINT "fixed_sessions_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_sessions" ADD CONSTRAINT "fixed_sessions_section_id_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."sections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_sessions" ADD CONSTRAINT "fixed_sessions_subject_id_subjects_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."subjects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_sessions" ADD CONSTRAINT "fixed_sessions_faculty_id_faculty_id_fk" FOREIGN KEY ("faculty_id") REFERENCES "public"."faculty"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_sessions" ADD CONSTRAINT "fixed_sessions_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teaching_allotments" ADD CONSTRAINT "teaching_allotments_user_id_user_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teaching_allotments" ADD CONSTRAINT "teaching_allotments_term_id_academic_terms_id_fk" FOREIGN KEY ("term_id") REFERENCES "public"."academic_terms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teaching_allotments" ADD CONSTRAINT "teaching_allotments_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teaching_allotments" ADD CONSTRAINT "teaching_allotments_section_id_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."sections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teaching_allotments" ADD CONSTRAINT "teaching_allotments_subject_id_subjects_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."subjects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teaching_allotments" ADD CONSTRAINT "teaching_allotments_faculty_id_faculty_id_fk" FOREIGN KEY ("faculty_id") REFERENCES "public"."faculty"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timetable_runs" ADD CONSTRAINT "timetable_runs_user_id_user_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timetable_runs" ADD CONSTRAINT "timetable_runs_term_id_academic_terms_id_fk" FOREIGN KEY ("term_id") REFERENCES "public"."academic_terms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "elective_groups_department_id_idx" ON "elective_groups" USING btree ("department_id");--> statement-breakpoint
CREATE UNIQUE INDEX "elective_groups_name_idx" ON "elective_groups" USING btree ("term_id","department_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "elective_options_group_subject_idx" ON "elective_options" USING btree ("group_id","subject_id");--> statement-breakpoint
CREATE UNIQUE INDEX "elective_options_group_room_idx" ON "elective_options" USING btree ("group_id","room_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fixed_sessions_slot_idx" ON "fixed_sessions" USING btree ("term_id","section_id","day_index","start_period");--> statement-breakpoint
CREATE INDEX "fixed_sessions_department_id_idx" ON "fixed_sessions" USING btree ("department_id");--> statement-breakpoint
CREATE UNIQUE INDEX "allotments_section_subject_faculty_idx" ON "teaching_allotments" USING btree ("term_id","section_id","subject_id","faculty_id");--> statement-breakpoint
CREATE INDEX "allotments_department_id_idx" ON "teaching_allotments" USING btree ("department_id");--> statement-breakpoint
CREATE INDEX "allotments_faculty_id_idx" ON "teaching_allotments" USING btree ("faculty_id");--> statement-breakpoint
CREATE INDEX "timetable_runs_user_term_idx" ON "timetable_runs" USING btree ("user_id","term_id");