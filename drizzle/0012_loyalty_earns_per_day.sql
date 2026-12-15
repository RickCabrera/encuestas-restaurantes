DROP INDEX "loyalty_tx_one_earn_per_day";--> statement-breakpoint
ALTER TABLE "loyalty_transactions" ADD COLUMN "earn_slot" integer DEFAULT 1;--> statement-breakpoint
ALTER TABLE "restaurants" ADD COLUMN "loyalty_earns_per_day" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "loyalty_tx_earn_slot_per_day" ON "loyalty_transactions" USING btree ("restaurant_id","phone","earn_day","earn_slot") WHERE "loyalty_transactions"."kind" = 'EARN';