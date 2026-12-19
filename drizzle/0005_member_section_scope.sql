ALTER TABLE "institution_members" ADD COLUMN "section_id" text;--> statement-breakpoint
ALTER TABLE "institution_members" ADD CONSTRAINT "institution_members_section_id_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."sections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "members_section_id_idx" ON "institution_members" USING btree ("section_id");--> statement-breakpoint
ALTER TABLE "member_invitations" ADD COLUMN "section_id" text;--> statement-breakpoint
ALTER TABLE "member_invitations" ADD CONSTRAINT "member_invitations_section_id_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."sections"("id") ON DELETE cascade ON UPDATE no action;
