CREATE TYPE "public"."loyalty_otp_purpose" AS ENUM('EARN', 'REDEEM');--> statement-breakpoint
CREATE TABLE "loyalty_otps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"phone" text NOT NULL,
	"purpose" "loyalty_otp_purpose" NOT NULL,
	"code_hash" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"reward_id" uuid,
	"requested_by_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"verified_at" timestamp with time zone,
	"consumed_at" timestamp with time zone,
	"wa_message_id" text,
	"delivery_status" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "loyalty_otps" ADD CONSTRAINT "loyalty_otps_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_otps" ADD CONSTRAINT "loyalty_otps_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_otps" ADD CONSTRAINT "loyalty_otps_reward_id_loyalty_rewards_id_fk" FOREIGN KEY ("reward_id") REFERENCES "public"."loyalty_rewards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_otps" ADD CONSTRAINT "loyalty_otps_requested_by_id_users_id_fk" FOREIGN KEY ("requested_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "loyalty_otps_phone_idx" ON "loyalty_otps" USING btree ("organization_id","phone","created_at");--> statement-breakpoint
CREATE INDEX "loyalty_otps_wa_message_idx" ON "loyalty_otps" USING btree ("wa_message_id");