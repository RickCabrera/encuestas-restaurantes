-- Puntos por consumo. Cada sucursal elige cómo gana puntos el comensal:
--   FIXED  = puntos fijos por encuesta (como hasta ahora, restaurants.loyalty_points).
--   WAITER = el mesero captura en la tablet cuánto consumió el comensal y la foto del ticket.
--   POS    = el consumo sale de la cuenta de la mesa en SoftRestaurant (vía Yo Controlo).
-- En WAITER y POS: puntos = floor(consumo × loyalty_spend_points / loyalty_spend_pesos).
CREATE TYPE "public"."loyalty_earn_mode" AS ENUM('FIXED', 'WAITER', 'POS');--> statement-breakpoint
ALTER TABLE "restaurants" ADD COLUMN "loyalty_earn_mode" "loyalty_earn_mode" DEFAULT 'FIXED' NOT NULL;--> statement-breakpoint
ALTER TABLE "restaurants" ADD COLUMN "loyalty_spend_pesos" integer DEFAULT 100 NOT NULL;--> statement-breakpoint
ALTER TABLE "restaurants" ADD COLUMN "loyalty_spend_points" integer DEFAULT 10 NOT NULL;--> statement-breakpoint
-- Conexión con Yo Controlo (modo POS): dirección de su API y la llave de solo lectura de la sucursal.
ALTER TABLE "restaurants" ADD COLUMN "pos_api_url" text;--> statement-breakpoint
ALTER TABLE "restaurants" ADD COLUMN "pos_api_key" text;--> statement-breakpoint
ALTER TABLE "restaurants" ADD COLUMN "pos_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "restaurants" ADD COLUMN "pos_last_error" text;--> statement-breakpoint
ALTER TABLE "restaurants" ADD CONSTRAINT "restaurants_spend_rate_positive" CHECK ("restaurants"."loyalty_spend_pesos" > 0 and "restaurants"."loyalty_spend_points" > 0);--> statement-breakpoint
-- Consumo que respaldó una ganada de puntos (centavos).
ALTER TABLE "loyalty_transactions" ADD COLUMN "spend_cents" integer;--> statement-breakpoint
-- Comprobante de consumo de una encuesta: el ticket que fotografió el mesero (WAITER) o la cuenta
-- de SoftRestaurant (POS). Solo vive en esta base: no se sincroniza con la PC (las fotos pesan).
CREATE TABLE "loyalty_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"response_id" uuid,
	"device_id" uuid,
	"source" text NOT NULL,
	"table_ref" text,
	"amount_cents" integer NOT NULL,
	"points" integer DEFAULT 0 NOT NULL,
	"photo_data" "bytea",
	"photo_mime" text,
	"captured_at" timestamp with time zone,
	"ocr_status" text,
	"ocr_total_cents" integer,
	"ocr_amounts" jsonb,
	"reviewed_at" timestamp with time zone,
	"reviewed_by_name" text,
	"pos_ref" text,
	"pos_detail" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loyalty_receipts_response_id_unique" UNIQUE("response_id"),
	CONSTRAINT "loyalty_receipts_source" CHECK ("loyalty_receipts"."source" in ('WAITER', 'POS')),
	CONSTRAINT "loyalty_receipts_ocr_status" CHECK ("loyalty_receipts"."ocr_status" is null or "loyalty_receipts"."ocr_status" in ('MATCH', 'MISMATCH', 'UNREADABLE', 'SKIPPED')),
	CONSTRAINT "loyalty_receipts_amount_positive" CHECK ("loyalty_receipts"."amount_cents" > 0)
);
--> statement-breakpoint
ALTER TABLE "loyalty_receipts" ADD CONSTRAINT "loyalty_receipts_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_receipts" ADD CONSTRAINT "loyalty_receipts_response_id_responses_id_fk" FOREIGN KEY ("response_id") REFERENCES "public"."responses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_receipts" ADD CONSTRAINT "loyalty_receipts_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "loyalty_receipts_restaurant_idx" ON "loyalty_receipts" USING btree ("restaurant_id","created_at");--> statement-breakpoint
-- Los que el OCR no pudo confirmar y nadie ha revisado: lo único que el encargado tiene que ver.
CREATE INDEX "loyalty_receipts_to_review_idx" ON "loyalty_receipts" USING btree ("restaurant_id","created_at") WHERE "loyalty_receipts"."ocr_status" <> 'MATCH' and "loyalty_receipts"."reviewed_at" is null;--> statement-breakpoint
-- Modo POS: el comensal deja su celular antes de que la cuenta se cobre. Queda aquí "pendiente" y
-- se acredita cuando SoftRestaurant cierra la cuenta de su mesa (ver src/lib/loyalty-pos.ts).
CREATE TABLE "loyalty_pos_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"response_id" uuid NOT NULL,
	"phone" text NOT NULL,
	"table_ref" text NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_check_at" timestamp with time zone DEFAULT now() NOT NULL,
	"group_ref" text,
	"amount_cents" integer,
	"points" integer,
	"detail" text,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loyalty_pos_claims_response_id_unique" UNIQUE("response_id"),
	CONSTRAINT "loyalty_pos_claims_status" CHECK ("loyalty_pos_claims"."status" in ('PENDING', 'AWARDED', 'NO_MATCH', 'LIMIT', 'EXPIRED')),
	CONSTRAINT "loyalty_pos_claims_phone_format" CHECK ("loyalty_pos_claims"."phone" ~ '^[0-9]{10}$')
);
--> statement-breakpoint
ALTER TABLE "loyalty_pos_claims" ADD CONSTRAINT "loyalty_pos_claims_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_pos_claims" ADD CONSTRAINT "loyalty_pos_claims_response_id_responses_id_fk" FOREIGN KEY ("response_id") REFERENCES "public"."responses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "loyalty_pos_claims_pending_idx" ON "loyalty_pos_claims" USING btree ("restaurant_id","next_check_at") WHERE "loyalty_pos_claims"."status" = 'PENDING';--> statement-breakpoint
-- Una cuenta (o grupo de cuentas divididas de la misma mesa) le da puntos a un celular una sola vez.
CREATE UNIQUE INDEX "loyalty_pos_claims_group_phone" ON "loyalty_pos_claims" USING btree ("restaurant_id","group_ref","phone") WHERE "loyalty_pos_claims"."status" = 'AWARDED';
