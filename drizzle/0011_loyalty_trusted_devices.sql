CREATE TABLE "loyalty_trusted_devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"phone" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "loyalty_trusted_devices" ADD CONSTRAINT "loyalty_trusted_devices_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "loyalty_trusted_devices_token_phone" ON "loyalty_trusted_devices" USING btree ("token_hash","organization_id","phone");--> statement-breakpoint
CREATE INDEX "loyalty_trusted_devices_phone_idx" ON "loyalty_trusted_devices" USING btree ("organization_id","phone");