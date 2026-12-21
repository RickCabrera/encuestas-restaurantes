-- Modo mesero: la cuenta de una mesa puede pagarse en partes. El mesero captura el total y la foto
-- una vez; cada comensal registra lo que pagó y gana puntos por su parte. Las partes comparten
-- bill_id (lo genera la tablet) y nunca suman más que bill_total_cents.
ALTER TABLE "restaurants" ADD COLUMN "loyalty_split_bills" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "loyalty_receipts" ADD COLUMN "bill_id" uuid;--> statement-breakpoint
ALTER TABLE "loyalty_receipts" ADD COLUMN "bill_total_cents" integer;--> statement-breakpoint
ALTER TABLE "loyalty_receipts" ADD CONSTRAINT "loyalty_receipts_bill_total_check" CHECK ("bill_id" is null or ("bill_total_cents" is not null and "amount_cents" <= "bill_total_cents"));--> statement-breakpoint
CREATE INDEX "loyalty_receipts_bill_idx" ON "loyalty_receipts" USING btree ("restaurant_id","bill_id") WHERE "loyalty_receipts"."bill_id" is not null;
