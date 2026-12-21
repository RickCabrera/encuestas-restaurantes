-- Conector directo con SoftRestaurant (sin Yo Controlo): un script en la PC del restaurante lee
-- SoftRestaurant (solo lectura) y manda aquí las cuentas cobradas y las mesas abiertas.
ALTER TABLE "restaurants" ADD COLUMN "pos_agent_token_hash" text;--> statement-breakpoint
ALTER TABLE "restaurants" ADD COLUMN "pos_agent_pair_code_hash" text;--> statement-breakpoint
ALTER TABLE "restaurants" ADD COLUMN "pos_agent_pair_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "restaurants" ADD COLUMN "pos_agent_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "restaurants" ADD COLUMN "pos_agent_info" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "restaurants_pos_agent_token_hash_key" ON "restaurants" USING btree ("pos_agent_token_hash") WHERE "restaurants"."pos_agent_token_hash" is not null;--> statement-breakpoint
CREATE INDEX "restaurants_pos_agent_pair_code_idx" ON "restaurants" USING btree ("pos_agent_pair_code_hash") WHERE "restaurants"."pos_agent_pair_code_hash" is not null;--> statement-breakpoint
-- Cuentas cobradas o canceladas que mandó el conector. Llave: el folio del ticket (numcheque), que
-- no cambia cuando el corte pasa la cuenta de tempcheques a cheques.
CREATE TABLE "pos_checks" (
	"restaurant_id" uuid NOT NULL,
	"check_key" text NOT NULL,
	"folio" text NOT NULL,
	"mesa" text,
	"opened_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"guests" integer,
	"total_cents" integer NOT NULL,
	"tip_cents" integer DEFAULT 0 NOT NULL,
	"cancelled" boolean DEFAULT false NOT NULL,
	"payments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_checks_restaurant_id_check_key_pk" PRIMARY KEY("restaurant_id","check_key")
);
--> statement-breakpoint
ALTER TABLE "pos_checks" ADD CONSTRAINT "pos_checks_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pos_checks_restaurant_closed_idx" ON "pos_checks" USING btree ("restaurant_id","closed_at");--> statement-breakpoint
-- La última foto de las mesas abiertas (una fila por sucursal).
CREATE TABLE "pos_open_tables" (
	"restaurant_id" uuid PRIMARY KEY NOT NULL,
	"captured_at" timestamp with time zone NOT NULL,
	"tables" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pos_open_tables" ADD CONSTRAINT "pos_open_tables_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE cascade ON UPDATE no action;
