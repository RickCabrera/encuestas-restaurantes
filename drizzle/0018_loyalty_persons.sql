-- Puntos por persona desde SoftRestaurant (modo POS): cada persona de la mesa da puntos a quien deja
-- su celular. Las personas son los productos cobrados cuyo nombre contiene `loyalty_person_product`
-- (p. ej. BUFFET; uno en $0 —el del cumpleañero— no cuenta) o, sin ese dato, los comensales que
-- capturó el mesero. Desde `loyalty_night_from_hour` (hora local de la sucursal) cada persona vale
-- `loyalty_night_earn_percent` % de los puntos. Las fracciones (medio punto) se guardan por celular.
ALTER TABLE "restaurants" ADD COLUMN "loyalty_pos_basis" text DEFAULT 'SPEND' NOT NULL;--> statement-breakpoint
ALTER TABLE "restaurants" ADD COLUMN "loyalty_person_points" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "restaurants" ADD COLUMN "loyalty_person_product" text;--> statement-breakpoint
ALTER TABLE "restaurants" ADD COLUMN "loyalty_person_share" text DEFAULT 'HOST' NOT NULL;--> statement-breakpoint
ALTER TABLE "restaurants" ADD CONSTRAINT "restaurants_person_share_check" CHECK ("loyalty_person_share" in ('HOST', 'EACH'));--> statement-breakpoint
ALTER TABLE "restaurants" ADD COLUMN "loyalty_night_from_hour" smallint;--> statement-breakpoint
ALTER TABLE "restaurants" ADD COLUMN "loyalty_night_earn_percent" smallint DEFAULT 100 NOT NULL;--> statement-breakpoint
ALTER TABLE "restaurants" ADD COLUMN "loyalty_night_redeem_percent" smallint DEFAULT 100 NOT NULL;--> statement-breakpoint
ALTER TABLE "restaurants" ADD COLUMN "loyalty_rules" text;--> statement-breakpoint
ALTER TABLE "restaurants" ADD CONSTRAINT "restaurants_pos_basis_check" CHECK ("loyalty_pos_basis" in ('SPEND', 'PERSONS'));--> statement-breakpoint
ALTER TABLE "restaurants" ADD CONSTRAINT "restaurants_person_points_check" CHECK ("loyalty_person_points" between 1 and 1000);--> statement-breakpoint
ALTER TABLE "restaurants" ADD CONSTRAINT "restaurants_night_check" CHECK (("loyalty_night_from_hour" is null or "loyalty_night_from_hour" between 0 and 23) and "loyalty_night_earn_percent" between 1 and 100 and "loyalty_night_redeem_percent" between 1 and 100);--> statement-breakpoint
ALTER TABLE "pos_checks" ADD COLUMN "lines" jsonb;--> statement-breakpoint
CREATE TABLE "loyalty_point_fractions" (
	"organization_id" uuid NOT NULL,
	"phone" text NOT NULL,
	"tenths" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loyalty_point_fractions_pk" PRIMARY KEY("organization_id","phone"),
	CONSTRAINT "loyalty_point_fractions_tenths_check" CHECK ("tenths" between 0 and 9)
);--> statement-breakpoint
ALTER TABLE "loyalty_point_fractions" ADD CONSTRAINT "loyalty_point_fractions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;
