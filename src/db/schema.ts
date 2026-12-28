import { relations, sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

export const userRole = pgEnum("user_role", ["ADMIN", "MANAGER"]);
export const surveyStatus = pgEnum("survey_status", ["DRAFT", "ACTIVE", "ARCHIVED"]);
export const questionType = pgEnum("question_type", ["YES_NO", "RATING_5", "NPS_10", "SINGLE_CHOICE", "TEXT"]);
/** Indicador de negocio al que alimenta una pregunta (para el dashboard). */
export const questionMetric = pgEnum("question_metric", [
  "NONE",
  "FIRST_VISIT",
  "FOOD",
  "CAPTAIN_VISIT",
  "SERVICE",
  "RECOMMEND",
  "COMMENT",
]);
export const responseChannel = pgEnum("response_channel", ["KIOSK", "QR"]);
/** USER: cuenta dentro de una cadena que ya existe. NEW_ORG: da de alta una cadena nueva con su administrador. */
export const inviteKind = pgEnum("invite_kind", ["USER", "NEW_ORG"]);
/**
 * Cómo usa Cuéntanos instalado en PC un cliente (se elige en la Administración):
 * CLOUD: el .exe abre la web (una sola base, la de la nube). LOCAL: sus datos viven solo en su PC.
 * SYNC: la PC trabaja con su base y se sincroniza con la nube en los dos sentidos.
 */
export const pcMode = pgEnum("pc_mode", ["CLOUD", "LOCAL", "SYNC"]);
/** Cómo se pagó una mensualidad (los pagos se capturan a mano en el panel de Administración). */
export const paymentMethod = pgEnum("payment_method", ["TRANSFER", "CASH", "CARD", "OTHER"]);
/** Movimiento de puntos: EARN (por contestar una encuesta), REDEEM (canje de un premio), ADJUST (ajuste manual). */
export const loyaltyKind = pgEnum("loyalty_kind", ["EARN", "REDEEM", "ADJUST"]);
/** Para qué se pidió un código de WhatsApp: ganar puntos (encuesta) o canjear un premio (panel). */
export const loyaltyOtpPurpose = pgEnum("loyalty_otp_purpose", ["EARN", "REDEEM"]);
/**
 * Cómo gana puntos el comensal en una sucursal. FIXED: puntos fijos por encuesta. WAITER: según su
 * consumo, que el mesero captura en la tablet con la foto del ticket. POS: según su consumo en la
 * cuenta de la mesa en SoftRestaurant (vía Yo Controlo).
 */
export const loyaltyEarnMode = pgEnum("loyalty_earn_mode", ["FIXED", "WAITER", "POS"]);
/** Estado de una solicitud de demo que llegó desde la landing. */
export const demoRequestStatus = pgEnum("demo_request_status", ["NEW", "CONTACTED", "CONVERTED", "DISCARDED"]);

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
};

/**
 * Cadena (organización). Todo lo demás cuelga de una: usuarios, restaurantes e invitaciones
 * directamente; encuestas, preguntas, tablets y respuestas a través de su restaurante.
 */
export const organizations = pgTable("organizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  /** Desactivada: nadie de la cadena entra al panel y sus encuestas (QR y tablets) dejan de recibir respuestas. */
  active: boolean("active").notNull().default(true),
  /** Cadena del equipo que opera Cuéntanos (administradores de la plataforma). No aparece como cliente. */
  internal: boolean("internal").notNull().default(false),
  /** Día del mes (1–28) en que vence la mensualidad. */
  billingDay: integer("billing_day").notNull().default(5),
  /** Programa de puntos de la cadena. Apagado: la encuesta no pide celular y no se gana ni se canjea. */
  loyaltyEnabled: boolean("loyalty_enabled").notNull().default(true),
  /** Meses que duran los puntos desde que se ganan (los canjes gastan primero los más viejos). 0 = no vencen. */
  loyaltyExpiryMonths: integer("loyalty_expiry_months").notNull().default(3),
  /**
   * Confirmar el número con WhatsApp cada vez que gana puntos (true) o solo la primera vez (false,
   * de fábrica). Canjear siempre pide confirmar.
   */
  loyaltyVerifyEachEarn: boolean("loyalty_verify_each_earn").notNull().default(false),
  pcMode: pcMode("pc_mode").notNull().default("CLOUD"),
  /**
   * Solo en la PC: el cliente de la nube al que corresponde esta cadena. Una cadena sin cliente
   * de la nube no puede usarse en la PC (nadie entra, ni tablets ni QR).
   */
  cloudOrgId: uuid("cloud_org_id").unique(),
  contactName: text("contact_name"),
  contactEmail: text("contact_email"),
  contactPhone: text("contact_phone"),
  notes: text("notes"),
  ...timestamps,
});

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    /** Único en todo el sistema, no por cadena: el login no pregunta la cadena. */
    email: text("email").notNull().unique(),
    passwordHash: text("password_hash").notNull(),
    role: userRole("role").notNull().default("MANAGER"),
    active: boolean("active").notNull().default(true),
    notifyLowScores: boolean("notify_low_scores").notNull().default(false),
    /** Se incrementa al cambiar la contraseña para invalidar sesiones previas. */
    sessionVersion: integer("session_version").notNull().default(1),
    /** Puede entrar a la Administración de la plataforma (/plataforma) y ver a todos los clientes. */
    platformAdmin: boolean("platform_admin").notNull().default(false),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    ...timestamps,
    /** Lo mantiene un trigger; la sincronización PC ↔ nube lo usa para saber qué cambió. */
    syncUpdatedAt: timestamp("sync_updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** Orden de cambios de ESTA base (lo pone el trigger); la sincronización pide "lo que cambió después de N". */
    syncSeq: bigint("sync_seq", { mode: "number" }).notNull().default(0),
  },
  (t) => [index("users_organization_idx").on(t.organizationId)],
);

export const restaurants = pgTable(
  "restaurants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    /** Único en todo el sistema, no por cadena: /r/[slug] es público. */
    slug: text("slug").notNull().unique(),
    address: text("address"),
    active: boolean("active").notNull().default(true),
    primaryColor: text("primary_color").notNull().default("#2F6B4F"),
    kioskPinHash: text("kiosk_pin_hash").notNull(),
    /** Segundos que se muestra el mensaje de cierre antes de volver a la bienvenida. */
    kioskResetSeconds: integer("kiosk_reset_seconds").notNull().default(8),
    /** Segundos de inactividad para descartar una encuesta a medias. */
    kioskIdleSeconds: integer("kiosk_idle_seconds").notNull().default(60),
    logoData: bytea("logo_data"),
    logoMime: text("logo_mime"),
    logoUpdatedAt: timestamp("logo_updated_at", { withTimezone: true }),
    /** Puntos que gana el comensal por contestar la encuesta en esta sucursal. 0 = no se piden puntos. */
    loyaltyPoints: integer("loyalty_points").notNull().default(0),
    /** Cuántas veces al día puede ganar puntos un mismo celular en esta sucursal (lo elige el administrador). */
    loyaltyEarnsPerDay: integer("loyalty_earns_per_day").notNull().default(1),
    /** Cómo se ganan los puntos en esta sucursal (fijos o por consumo). Lo elige el equipo de Cuéntanos. */
    loyaltyEarnMode: loyaltyEarnMode("loyalty_earn_mode").notNull().default("FIXED"),
    /** Por consumo: cada `loyaltySpendPesos` pesos dan `loyaltySpendPoints` puntos (p. ej. 100 → 10). */
    loyaltySpendPesos: integer("loyalty_spend_pesos").notNull().default(100),
    loyaltySpendPoints: integer("loyalty_spend_points").notNull().default(10),
    /** Modo mesero: la tablet deja pagar la cuenta en partes (cada comensal registra lo que pagó). */
    loyaltySplitBills: boolean("loyalty_split_bills").notNull().default(false),
    /** Modo POS: los puntos salen del consumo (SPEND, la tasa de arriba) o de las personas de la mesa (PERSONS). */
    loyaltyPosBasis: text("loyalty_pos_basis").$type<PosBasis>().notNull().default("SPEND"),
    /** Por persona: puntos que da cada persona de la mesa. */
    loyaltyPersonPoints: integer("loyalty_person_points").notNull().default(1),
    /**
     * Por persona: texto del nombre del producto que cuenta una persona (p. ej. BUFFET). Cada uno
     * cobrado es una persona; uno en $0 (cortesía, cumpleañero) no cuenta. Vacío: los comensales.
     */
    loyaltyPersonProduct: text("loyalty_person_product"),
    /** Por persona: HOST = todos los puntos de la mesa al primer celular; EACH = cada celular gana lo de una persona. */
    loyaltyPersonShare: text("loyalty_person_share").$type<"HOST" | "EACH">().notNull().default("HOST"),
    /** Desde esta hora (local de la sucursal) rige el horario de noche. Vacío: no hay. */
    loyaltyNightFromHour: smallint("loyalty_night_from_hour"),
    /** De noche, cada persona da este % de sus puntos (50 = medio punto). */
    loyaltyNightEarnPercent: smallint("loyalty_night_earn_percent").notNull().default(100),
    /** De noche, al canjear, cada punto vale este % (50 = los premios cuestan el doble). */
    loyaltyNightRedeemPercent: smallint("loyalty_night_redeem_percent").notNull().default(100),
    /** Reglas propias de la sucursal para "Reglas del juego" (una por renglón). */
    loyaltyRules: text("loyalty_rules"),
    /** Modo POS: API de Yo Controlo y llave de solo lectura de la sucursal. */
    posApiUrl: text("pos_api_url"),
    posApiKey: text("pos_api_key"),
    /** Última vez que se consultó Yo Controlo y el error, si lo hubo (para mostrarlo en el panel). */
    posCheckedAt: timestamp("pos_checked_at", { withTimezone: true }),
    posLastError: text("pos_last_error"),
    /** Conector directo con SoftRestaurant (script en la PC del restaurante): hash de su llave. */
    posAgentTokenHash: text("pos_agent_token_hash"),
    /** Código de 6 dígitos para instalar el conector (hash) y hasta cuándo sirve. */
    posAgentPairCodeHash: text("pos_agent_pair_code_hash"),
    posAgentPairExpiresAt: timestamp("pos_agent_pair_expires_at", { withTimezone: true }),
    /** Última vez que el conector mandó datos y lo que reportó (versión, base, error). */
    posAgentSeenAt: timestamp("pos_agent_seen_at", { withTimezone: true }),
    posAgentInfo: jsonb("pos_agent_info").$type<Record<string, unknown>>(),
    ...timestamps,
    /** Lo mantiene un trigger; la sincronización PC ↔ nube lo usa para saber qué cambió. */
    syncUpdatedAt: timestamp("sync_updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** Orden de cambios de ESTA base (lo pone el trigger); la sincronización pide "lo que cambió después de N". */
    syncSeq: bigint("sync_seq", { mode: "number" }).notNull().default(0),
  },
  (t) => [
    index("restaurants_organization_idx").on(t.organizationId),
    check("restaurants_spend_rate_positive", sql`${t.loyaltySpendPesos} > 0 and ${t.loyaltySpendPoints} > 0`),
    check("restaurants_pos_basis_check", sql`${t.loyaltyPosBasis} in ('SPEND', 'PERSONS')`),
    check("restaurants_person_share_check", sql`${t.loyaltyPersonShare} in ('HOST', 'EACH')`),
    check("restaurants_person_points_check", sql`${t.loyaltyPersonPoints} between 1 and 1000`),
    check(
      "restaurants_night_check",
      sql`(${t.loyaltyNightFromHour} is null or ${t.loyaltyNightFromHour} between 0 and 23) and ${t.loyaltyNightEarnPercent} between 1 and 100 and ${t.loyaltyNightRedeemPercent} between 1 and 100`,
    ),
    uniqueIndex("restaurants_pos_agent_token_hash_key")
      .on(t.posAgentTokenHash)
      .where(sql`${t.posAgentTokenHash} is not null`),
    index("restaurants_pos_agent_pair_code_idx")
      .on(t.posAgentPairCodeHash)
      .where(sql`${t.posAgentPairCodeHash} is not null`),
  ],
);

export const userRestaurants = pgTable(
  "user_restaurants",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: uuid("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    syncUpdatedAt: timestamp("sync_updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** Orden de cambios de ESTA base (lo pone el trigger); la sincronización pide "lo que cambió después de N". */
    syncSeq: bigint("sync_seq", { mode: "number" }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.userId, t.restaurantId] })],
);

export type QuestionOptions = { choices?: string[] };

export const surveys = pgTable(
  "surveys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    restaurantId: uuid("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    welcomeText: text("welcome_text").notNull().default(""),
    closingText: text("closing_text").notNull().default("¡Vuelva pronto! 🙂"),
    status: surveyStatus("status").notNull().default("DRAFT"),
    version: integer("version").notNull().default(1),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    ...timestamps,
    /** Lo mantiene un trigger; la sincronización PC ↔ nube lo usa para saber qué cambió. */
    syncUpdatedAt: timestamp("sync_updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** Orden de cambios de ESTA base (lo pone el trigger); la sincronización pide "lo que cambió después de N". */
    syncSeq: bigint("sync_seq", { mode: "number" }).notNull().default(0),
  },
  (t) => [
    index("surveys_restaurant_idx").on(t.restaurantId),
    // Garantiza a nivel BD una sola encuesta ACTIVA por restaurante.
    uniqueIndex("surveys_one_active_per_restaurant")
      .on(t.restaurantId)
      .where(sql`${t.status} = 'ACTIVE'`),
  ],
);

export const questions = pgTable(
  "questions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    surveyId: uuid("survey_id")
      .notNull()
      .references(() => surveys.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    type: questionType("type").notNull(),
    text: text("text").notNull(),
    required: boolean("required").notNull().default(true),
    metric: questionMetric("metric").notNull().default("NONE"),
    options: jsonb("options").$type<QuestionOptions>(),
    /** Lo mantiene un trigger; la sincronización PC ↔ nube lo usa para saber qué cambió. */
    syncUpdatedAt: timestamp("sync_updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** Orden de cambios de ESTA base (lo pone el trigger); la sincronización pide "lo que cambió después de N". */
    syncSeq: bigint("sync_seq", { mode: "number" }).notNull().default(0),
  },
  (t) => [index("questions_survey_idx").on(t.surveyId)],
);

export const devices = pgTable(
  "devices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    restaurantId: uuid("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenHash: text("token_hash").unique(),
    pairingCode: text("pairing_code"),
    pairingExpiresAt: timestamp("pairing_expires_at", { withTimezone: true }),
    pairedAt: timestamp("paired_at", { withTimezone: true }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    active: boolean("active").notNull().default(true),
    ...timestamps,
    /** Lo mantiene un trigger; la sincronización PC ↔ nube lo usa para saber qué cambió. */
    syncUpdatedAt: timestamp("sync_updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** Orden de cambios de ESTA base (lo pone el trigger); la sincronización pide "lo que cambió después de N". */
    syncSeq: bigint("sync_seq", { mode: "number" }).notNull().default(0),
  },
  (t) => [index("devices_pairing_idx").on(t.pairingCode)],
);

export const responses = pgTable(
  "responses",
  {
    /** Generado en el cliente para que el envío sea idempotente (cola offline). */
    id: uuid("id").primaryKey(),
    surveyId: uuid("survey_id")
      .notNull()
      .references(() => surveys.id, { onDelete: "cascade" }),
    restaurantId: uuid("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    channel: responseChannel("channel").notNull(),
    deviceId: uuid("device_id").references(() => devices.id, { onDelete: "set null" }),
    tableRef: text("table_ref"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull().defaultNow(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    durationSec: integer("duration_sec"),
    lowScore: boolean("low_score").notNull().default(false),
    /** Lo mantiene un trigger; la sincronización PC ↔ nube lo usa para saber qué cambió. */
    syncUpdatedAt: timestamp("sync_updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** Orden de cambios de ESTA base (lo pone el trigger); la sincronización pide "lo que cambió después de N". */
    syncSeq: bigint("sync_seq", { mode: "number" }).notNull().default(0),
  },
  (t) => [
    index("responses_restaurant_submitted_idx").on(t.restaurantId, t.submittedAt),
    index("responses_survey_idx").on(t.surveyId),
  ],
);

export const answers = pgTable(
  "answers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    responseId: uuid("response_id")
      .notNull()
      .references(() => responses.id, { onDelete: "cascade" }),
    questionId: uuid("question_id")
      .notNull()
      .references(() => questions.id, { onDelete: "cascade" }),
    valueNumber: integer("value_number"),
    valueBool: boolean("value_bool"),
    valueText: text("value_text"),
    /** Lo mantiene un trigger; la sincronización PC ↔ nube lo usa para saber qué cambió. */
    syncUpdatedAt: timestamp("sync_updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** Orden de cambios de ESTA base (lo pone el trigger); la sincronización pide "lo que cambió después de N". */
    syncSeq: bigint("sync_seq", { mode: "number" }).notNull().default(0),
  },
  (t) => [index("answers_response_idx").on(t.responseId), index("answers_question_idx").on(t.questionId)],
);

/** Catálogo de premios de la cadena (se canjean con puntos en cualquier sucursal). Se desactivan, no se borran. */
export const loyaltyRewards = pgTable(
  "loyalty_rewards",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    pointsCost: integer("points_cost").notNull(),
    active: boolean("active").notNull().default(true),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    ...timestamps,
    /** Lo mantiene un trigger; la sincronización PC ↔ nube lo usa para saber qué cambió. */
    syncUpdatedAt: timestamp("sync_updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** Orden de cambios de ESTA base (lo pone el trigger); la sincronización pide "lo que cambió después de N". */
    syncSeq: bigint("sync_seq", { mode: "number" }).notNull().default(0),
  },
  (t) => [
    index("loyalty_rewards_organization_idx").on(t.organizationId),
    check("loyalty_rewards_cost_positive", sql`${t.pointsCost} > 0`),
  ],
);

/**
 * Libro de puntos: un renglón por movimiento, nunca se edita ni se borra. El saldo de un celular es
 * la suma de sus movimientos en los restaurantes de la cadena. El comensal se identifica solo con su
 * celular (10 dígitos), sin cuenta.
 */
export const loyaltyTransactions = pgTable(
  "loyalty_transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Sucursal donde ocurrió (por ella se sabe la cadena). */
    restaurantId: uuid("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    /** Celular normalizado a 10 dígitos. */
    phone: text("phone").notNull(),
    kind: loyaltyKind("kind").notNull(),
    /** Positivo al ganar, negativo al canjear; un ajuste puede ser de cualquier signo. */
    points: integer("points").notNull(),
    /** Solo EARN: día (`YYYY-MM-DD`, zona del negocio) en que contestó. */
    earnDay: text("earn_day"),
    /**
     * Solo EARN: número de ganada de ese día (1, 2, 3…) para ese celular y sucursal. El límite por
     * día es `restaurants.loyalty_earns_per_day`.
     */
    earnSlot: integer("earn_slot").default(1),
    /** Solo EARN: la encuesta que le dio los puntos (una respuesta da puntos una sola vez). */
    responseId: uuid("response_id")
      .unique()
      .references(() => responses.id, { onDelete: "set null" }),
    rewardId: uuid("reward_id").references(() => loyaltyRewards.id, { onDelete: "set null" }),
    /** Nombre del premio al momento del canje (el premio puede cambiar de nombre después). */
    rewardName: text("reward_name"),
    note: text("note"),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdByName: text("created_by_name"),
    /** Solo EARN por consumo: el consumo (centavos) que dio los puntos. */
    spendCents: integer("spend_cents"),
    ...timestamps,
    /** Lo mantiene un trigger; la sincronización PC ↔ nube lo usa para saber qué cambió. */
    syncUpdatedAt: timestamp("sync_updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** Orden de cambios de ESTA base (lo pone el trigger); la sincronización pide "lo que cambió después de N". */
    syncSeq: bigint("sync_seq", { mode: "number" }).notNull().default(0),
  },
  (t) => [
    index("loyalty_tx_phone_idx").on(t.phone, t.createdAt),
    index("loyalty_tx_restaurant_idx").on(t.restaurantId, t.createdAt),
    // Anti-abuso a nivel BD: cada ganada del día ocupa un lugar distinto (dos envíos al mismo
    // tiempo no pueden tomar el mismo); el código no da lugares arriba del límite de la sucursal.
    uniqueIndex("loyalty_tx_earn_slot_per_day")
      .on(t.restaurantId, t.phone, t.earnDay, t.earnSlot)
      .where(sql`${t.kind} = 'EARN'`),
    check(
      "loyalty_tx_points_sign",
      sql`(${t.kind} = 'EARN' and ${t.points} > 0 and ${t.earnDay} is not null) or (${t.kind} = 'REDEEM' and ${t.points} < 0) or (${t.kind} = 'ADJUST' and ${t.points} <> 0)`,
    ),
    check("loyalty_tx_phone_format", sql`${t.phone} ~ '^[0-9]{10}$'`),
  ],
);

/**
 * Comprobante del consumo de una encuesta que ganó (o pidió) puntos por consumo: el ticket que
 * fotografió el mesero (WAITER) o la cuenta de SoftRestaurant (POS). Solo vive en esta base.
 */
export const loyaltyReceipts = pgTable(
  "loyalty_receipts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    restaurantId: uuid("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    responseId: uuid("response_id")
      .unique()
      .references(() => responses.id, { onDelete: "set null" }),
    deviceId: uuid("device_id").references(() => devices.id, { onDelete: "set null" }),
    source: text("source").$type<"WAITER" | "POS">().notNull(),
    tableRef: text("table_ref"),
    amountCents: integer("amount_cents").notNull(),
    /** Puntos que dio (0 si no dejó celular o ya había llegado al límite del día). */
    points: integer("points").notNull().default(0),
    photoData: bytea("photo_data"),
    photoMime: text("photo_mime"),
    /** Cuándo tomó la foto el mesero (reloj de la tablet). */
    capturedAt: timestamp("captured_at", { withTimezone: true }),
    /**
     * Revisión automática del ticket en la tablet: MATCH (el monto aparece en la foto), MISMATCH (se
     * leyeron montos pero no ese), UNREADABLE (no se leyó ningún monto), SKIPPED (la tablet no pudo correr el OCR).
     */
    ocrStatus: text("ocr_status").$type<"MATCH" | "MISMATCH" | "UNREADABLE" | "SKIPPED">(),
    /** El total que leyó el OCR en el ticket (centavos). */
    ocrTotalCents: integer("ocr_total_cents"),
    ocrAmounts: jsonb("ocr_amounts").$type<number[]>(),
    /** Un encargado lo revisó a mano (los que el OCR no confirmó). */
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewedByName: text("reviewed_by_name"),
    /** POS: folio(s) de la cuenta en SoftRestaurant. */
    posRef: text("pos_ref"),
    posDetail: jsonb("pos_detail").$type<Record<string, unknown>>(),
    /**
     * Cuenta pagada en partes (modo mesero): todas las partes de la misma cuenta comparten bill_id (lo
     * genera la tablet). La foto viaja solo con la primera parte. Las partes nunca suman más que el total.
     */
    billId: uuid("bill_id"),
    billTotalCents: integer("bill_total_cents"),
    ...timestamps,
  },
  (t) => [
    index("loyalty_receipts_restaurant_idx").on(t.restaurantId, t.createdAt),
    index("loyalty_receipts_to_review_idx")
      .on(t.restaurantId, t.createdAt)
      .where(sql`${t.ocrStatus} <> 'MATCH' and ${t.reviewedAt} is null`),
    index("loyalty_receipts_bill_idx")
      .on(t.restaurantId, t.billId)
      .where(sql`${t.billId} is not null`),
    check(
      "loyalty_receipts_bill_total_check",
      sql`${t.billId} is null or (${t.billTotalCents} is not null and ${t.amountCents} <= ${t.billTotalCents})`,
    ),
  ],
);

/** Cuentas cobradas o canceladas que mandó el conector directo de SoftRestaurant. */
export const posChecks = pgTable(
  "pos_checks",
  {
    restaurantId: uuid("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    /** Folio del ticket (numcheque, con serie): no cambia con el corte. */
    checkKey: text("check_key").notNull(),
    folio: text("folio").notNull(),
    mesa: text("mesa"),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    guests: integer("guests"),
    totalCents: integer("total_cents").notNull(),
    tipCents: integer("tip_cents").notNull().default(0),
    cancelled: boolean("cancelled").notNull().default(false),
    payments: jsonb("payments").$type<{ forma: string; monto: string }[]>().notNull().default([]),
    /** Productos de la cuenta (conector 1.1+): para contar personas (buffets) y cortesías. */
    lines: jsonb("lines").$type<PosLine[]>(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.restaurantId, t.checkKey] }),
    index("pos_checks_restaurant_closed_idx").on(t.restaurantId, t.closedAt),
  ],
);

/**
 * Fracción de punto guardada por celular (p. ej. medio punto de noche): cuando junta uno entero se
 * suma como punto. Solo en esta base (los puntos POS se acreditan en la nube).
 */
export const loyaltyPointFractions = pgTable(
  "loyalty_point_fractions",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    phone: text("phone").notNull(),
    /** Décimas de punto que faltan para el siguiente punto (0-9). */
    tenths: integer("tenths").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "loyalty_point_fractions_pk", columns: [t.organizationId, t.phone] }),
    check("loyalty_point_fractions_tenths_check", sql`${t.tenths} between 0 and 9`),
  ],
);

/** La última foto de las mesas abiertas que mandó el conector. */
export const posOpenTables = pgTable("pos_open_tables", {
  restaurantId: uuid("restaurant_id")
    .primaryKey()
    .references(() => restaurants.id, { onDelete: "cascade" }),
  capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
  tables: jsonb("tables")
    .$type<{ mesa: string | null; folio: string | null; abiertoAt: string; total: string }[]>()
    .notNull()
    .default([]),
});

export type PosClaimStatus = "PENDING" | "AWARDED" | "NO_MATCH" | "LIMIT" | "EXPIRED";

/**
 * Modo POS: el comensal dejó su celular en la encuesta, pero la cuenta de su mesa puede no estar
 * cobrada todavía. Queda pendiente y se acredita cuando SoftRestaurant cierra la cuenta.
 */
export const loyaltyPosClaims = pgTable(
  "loyalty_pos_claims",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    restaurantId: uuid("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    responseId: uuid("response_id")
      .notNull()
      .unique()
      .references(() => responses.id, { onDelete: "cascade" }),
    phone: text("phone").notNull(),
    tableRef: text("table_ref").notNull(),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull(),
    status: text("status").$type<PosClaimStatus>().notNull().default("PENDING"),
    attempts: integer("attempts").notNull().default(0),
    nextCheckAt: timestamp("next_check_at", { withTimezone: true }).notNull().defaultNow(),
    /** Folios de la cuenta (o cuentas divididas) de la mesa que le dio los puntos. */
    groupRef: text("group_ref"),
    amountCents: integer("amount_cents"),
    points: integer("points"),
    detail: text("detail"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index("loyalty_pos_claims_pending_idx")
      .on(t.restaurantId, t.nextCheckAt)
      .where(sql`${t.status} = 'PENDING'`),
    uniqueIndex("loyalty_pos_claims_group_phone")
      .on(t.restaurantId, t.groupRef, t.phone)
      .where(sql`${t.status} = 'AWARDED'`),
  ],
);

/**
 * Códigos de verificación por WhatsApp del programa de puntos. Prueban que quien gana o canjea
 * tiene el celular en la mano. Solo existen en esta base (no se sincronizan con la PC).
 */
export const loyaltyOtps = pgTable(
  "loyalty_otps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    restaurantId: uuid("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    phone: text("phone").notNull(),
    purpose: loyaltyOtpPurpose("purpose").notNull(),
    /** HMAC del código (nunca se guarda el código). */
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    /** Solo REDEEM: el premio que se va a canjear con este código. */
    rewardId: uuid("reward_id").references(() => loyaltyRewards.id, { onDelete: "cascade" }),
    requestedById: uuid("requested_by_id").references(() => users.id, { onDelete: "set null" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    /** Id del mensaje en WhatsApp y su estado (sent, delivered, read, failed) según el webhook. */
    waMessageId: text("wa_message_id"),
    deliveryStatus: text("delivery_status"),
    ...timestamps,
  },
  (t) => [
    index("loyalty_otps_phone_idx").on(t.organizationId, t.phone, t.createdAt),
    index("loyalty_otps_wa_message_idx").on(t.waMessageId),
  ],
);

/**
 * Celulares de confianza del programa de puntos: después del primer código de WhatsApp verificado
 * desde el celular del comensal (QR), ese navegador guarda un token y por 90 días ya no se le manda
 * código a ese número para ganar puntos. Nunca se usa en la tablet del restaurante.
 * Un mismo navegador puede tener varios números (una fila por número y cadena).
 */
export const loyaltyTrustedDevices = pgTable(
  "loyalty_trusted_devices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    phone: text("phone").notNull(),
    /** SHA-256 del token; el token en claro solo vive en la cookie del navegador. */
    tokenHash: text("token_hash").notNull(),
    /** Se recorre cada vez que se usa (sesión larga mientras el comensal siga viniendo). */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("loyalty_trusted_devices_token_phone").on(t.tokenHash, t.organizationId, t.phone),
    index("loyalty_trusted_devices_phone_idx").on(t.organizationId, t.phone),
  ],
);

export const passwordResetTokens = pgTable("password_reset_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  ...timestamps,
});

/** Enlaces de registro de un solo uso. No hay registro público: sin invitación no se crea cuenta. */
export const signupInvites = pgTable(
  "signup_invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** SHA-256 del token; el token en claro solo existe en el enlace. */
    tokenHash: text("token_hash").notNull().unique(),
    kind: inviteKind("kind").notNull().default("USER"),
    /** Cadena a la que entra la cuenta. Solo es null en NEW_ORG: esa cadena se crea al registrarse. */
    organizationId: uuid("organization_id").references(() => organizations.id),
    role: userRole("role").notNull().default("ADMIN"),
    /** Restaurantes que verá si el rol es MANAGER. */
    restaurantIds: uuid("restaurant_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    usedByUserId: uuid("used_by_user_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    index("signup_invites_organization_idx").on(t.organizationId),
    check("signup_invites_org_matches_kind", sql`(${t.kind} = 'NEW_ORG') = (${t.organizationId} is null)`),
  ],
);

/** Mensualidades de cada cliente. Un pago anulado se conserva (con quién y por qué) y se puede restaurar. */
export const payments = pgTable(
  "payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** Mes que cubre, `YYYY-MM`. */
    period: text("period").notNull(),
    amountCents: integer("amount_cents").notNull(),
    method: paymentMethod("method").notNull(),
    /** Día en que se pagó, `YYYY-MM-DD`. */
    paidOn: text("paid_on").notNull(),
    notes: text("notes"),
    recordedById: uuid("recorded_by_id").references(() => users.id, { onDelete: "set null" }),
    recordedByName: text("recorded_by_name").notNull(),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidedByName: text("voided_by_name"),
    voidReason: text("void_reason"),
    ...timestamps,
  },
  (t) => [index("payments_org_period_idx").on(t.organizationId, t.period)],
);

export type InstallationStats = {
  orgNames: string[];
  restaurants: number;
  tablets: number;
  users: number;
  responses30: number;
  lastResponseAt: string | null;
};

/**
 * Instalaciones en PC (el .exe) de un cliente. Cada una se activa con la cuenta del negocio en la
 * nube y renueva su licencia periódicamente; si el cliente se desactiva o la instalación se revoca,
 * deja de renovarse y se bloquea. Solo existe en la nube.
 */
export const installations = pgTable(
  "installations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** Nombre de la PC, para reconocerla en la Administración. */
    name: text("name").notNull(),
    /** SHA-256 del secreto que guarda la PC; con él pide renovar su licencia. */
    secretHash: text("secret_hash").notNull().unique(),
    appVersion: text("app_version"),
    activatedByEmail: text("activated_by_email").notNull(),
    /** SHA-256 de la llave de la PC: la misma PC y el mismo cliente reusan su instalación. */
    deviceKeyHash: text("device_key_hash"),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedByName: text("revoked_by_name"),
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
    /** Resumen que manda la PC en cada revisión: sus datos viven en la PC, no en la nube. */
    stats: jsonb("stats").$type<InstallationStats>(),
    ...timestamps,
  },
  (t) => [index("installations_organization_idx").on(t.organizationId)],
);

/**
 * Solo en la PC: la licencia de cada cadena, firmada por la nube para su cliente.
 * Cada cadena tiene la suya; sin licencia vigente esa cadena no opera en la PC.
 */
export const orgLicenses = pgTable("org_licenses", {
  organizationId: uuid("organization_id")
    .primaryKey()
    .references(() => organizations.id, { onDelete: "cascade" }),
  installationId: uuid("installation_id").notNull(),
  secret: text("secret").notNull(),
  token: text("token"),
  /** "inactive" (cliente desactivado) o "revoked" (PC dada de baja): lo dijo la nube. */
  block: text("block"),
  lastCheckAt: timestamp("last_check_at", { withTimezone: true }),
  /** Modo que eligió la Administración para este cliente (llega con cada licencia). */
  mode: pcMode("mode").notNull().default("LOCAL"),
  /** Sincronización: hasta dónde ya bajó cambios de la nube y hasta dónde subió los suyos, por tabla. */
  syncPulled: jsonb("sync_pulled").$type<Record<string, string>>(),
  syncPushed: jsonb("sync_pushed").$type<Record<string, string>>(),
  lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
  lastSyncError: text("last_sync_error"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Borrados en las tablas que se sincronizan (los escribe un trigger), para repetirlos del otro lado. */
export const syncDeletions = pgTable(
  "sync_deletions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tableName: text("table_name").notNull(),
    /** Llave del renglón borrado (id, o "user_id:restaurant_id" en user_restaurants). */
    rowKey: text("row_key").notNull(),
    organizationId: uuid("organization_id"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }).notNull().defaultNow(),
    syncSeq: bigint("sync_seq", { mode: "number" }).notNull().default(0),
  },
  (t) => [index("sync_deletions_org_idx").on(t.organizationId, t.deletedAt)],
);

/** Entrada de un solo uso a la web desde el .exe (modo Nube): la PC valida y la web abre la sesión. */
export const loginTokens = pgTable("login_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  tokenHash: text("token_hash").notNull().unique(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  ...timestamps,
});

/** Personas interesadas que dejaron sus datos en la landing para pedir una demo. */
export const demoRequests = pgTable(
  "demo_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    business: text("business").notNull(),
    email: text("email").notNull(),
    phone: text("phone"),
    city: text("city"),
    branches: text("branches"),
    message: text("message"),
    status: demoRequestStatus("status").notNull().default("NEW"),
    notes: text("notes"),
    /** Cliente que se dio de alta a partir de esta solicitud, si ya se convirtió. */
    organizationId: uuid("organization_id").references(() => organizations.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    ...timestamps,
  },
  (t) => [index("demo_requests_status_idx").on(t.status, t.createdAt)],
);

/** Contadores de ventana fija para rate limiting (funciona en serverless). */
export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
});

// ---------- Relaciones ----------

export const organizationsRelations = relations(organizations, ({ many }) => ({
  users: many(users),
  restaurants: many(restaurants),
  payments: many(payments),
}));

export const installationsRelations = relations(installations, ({ one }) => ({
  organization: one(organizations, { fields: [installations.organizationId], references: [organizations.id] }),
}));

export const paymentsRelations = relations(payments, ({ one }) => ({
  organization: one(organizations, { fields: [payments.organizationId], references: [organizations.id] }),
}));

export const usersRelations = relations(users, ({ one, many }) => ({
  organization: one(organizations, { fields: [users.organizationId], references: [organizations.id] }),
  restaurants: many(userRestaurants),
}));

export const restaurantsRelations = relations(restaurants, ({ one, many }) => ({
  organization: one(organizations, { fields: [restaurants.organizationId], references: [organizations.id] }),
  surveys: many(surveys),
  devices: many(devices),
  users: many(userRestaurants),
}));

export const userRestaurantsRelations = relations(userRestaurants, ({ one }) => ({
  user: one(users, { fields: [userRestaurants.userId], references: [users.id] }),
  restaurant: one(restaurants, {
    fields: [userRestaurants.restaurantId],
    references: [restaurants.id],
  }),
}));

export const surveysRelations = relations(surveys, ({ one, many }) => ({
  restaurant: one(restaurants, { fields: [surveys.restaurantId], references: [restaurants.id] }),
  questions: many(questions),
  responses: many(responses),
}));

export const questionsRelations = relations(questions, ({ one }) => ({
  survey: one(surveys, { fields: [questions.surveyId], references: [surveys.id] }),
}));

export const devicesRelations = relations(devices, ({ one }) => ({
  restaurant: one(restaurants, { fields: [devices.restaurantId], references: [restaurants.id] }),
}));

export const responsesRelations = relations(responses, ({ one, many }) => ({
  survey: one(surveys, { fields: [responses.surveyId], references: [surveys.id] }),
  restaurant: one(restaurants, {
    fields: [responses.restaurantId],
    references: [restaurants.id],
  }),
  device: one(devices, { fields: [responses.deviceId], references: [devices.id] }),
  answers: many(answers),
}));

export const loyaltyRewardsRelations = relations(loyaltyRewards, ({ one }) => ({
  organization: one(organizations, { fields: [loyaltyRewards.organizationId], references: [organizations.id] }),
}));

export const loyaltyTransactionsRelations = relations(loyaltyTransactions, ({ one }) => ({
  restaurant: one(restaurants, { fields: [loyaltyTransactions.restaurantId], references: [restaurants.id] }),
  reward: one(loyaltyRewards, { fields: [loyaltyTransactions.rewardId], references: [loyaltyRewards.id] }),
}));

export const answersRelations = relations(answers, ({ one }) => ({
  response: one(responses, { fields: [answers.responseId], references: [responses.id] }),
  question: one(questions, { fields: [answers.questionId], references: [questions.id] }),
}));

/**
 * Valores de la instalación completa (no de una cadena). En la versión instalada en PC guarda,
 * por ejemplo, la dirección que el administrador ya confirmó tras un cambio de IP.
 */
export const appSettings = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type Organization = typeof organizations.$inferSelect;
export type User = typeof users.$inferSelect;
export type Restaurant = typeof restaurants.$inferSelect;
export type Survey = typeof surveys.$inferSelect;
export type Question = typeof questions.$inferSelect;
export type Device = typeof devices.$inferSelect;
export type Response = typeof responses.$inferSelect;
export type Answer = typeof answers.$inferSelect;
export type Payment = typeof payments.$inferSelect;
export type LoyaltyReward = typeof loyaltyRewards.$inferSelect;
export type LoyaltyTransaction = typeof loyaltyTransactions.$inferSelect;
export type LoyaltyKind = (typeof loyaltyKind.enumValues)[number];
export type LoyaltyOtp = typeof loyaltyOtps.$inferSelect;
export type PosBasis = "SPEND" | "PERSONS";
/** Un producto de una cuenta de SoftRestaurant: clave, nombre, cantidad e importe cobrado (centavos). */
export type PosLine = { clave: string | null; nombre: string; cantidad: number; importeCents: number };
export type LoyaltyEarnMode = (typeof loyaltyEarnMode.enumValues)[number];
export type LoyaltyReceipt = typeof loyaltyReceipts.$inferSelect;
export type DemoRequest = typeof demoRequests.$inferSelect;
export type Installation = typeof installations.$inferSelect;
export type OrgLicense = typeof orgLicenses.$inferSelect;
export type PcMode = (typeof pcMode.enumValues)[number];
export type PaymentMethod = (typeof paymentMethod.enumValues)[number];
export type DemoRequestStatus = (typeof demoRequestStatus.enumValues)[number];
export type SignupInvite = typeof signupInvites.$inferSelect;
export type QuestionType = (typeof questionType.enumValues)[number];
export type QuestionMetric = (typeof questionMetric.enumValues)[number];
export type SurveyStatus = (typeof surveyStatus.enumValues)[number];
export type ResponseChannel = (typeof responseChannel.enumValues)[number];
export type UserRole = (typeof userRole.enumValues)[number];
