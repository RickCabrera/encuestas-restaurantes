import { expect, test } from "@playwright/test";
import { clearRateLimits, login } from "./helpers";

test.use({ viewport: { width: 384, height: 780 }, hasTouch: true, isMobile: true });

test.beforeEach(clearRateLimits);
test.afterAll(clearRateLimits);

test("celular: botones abajo, lo demás en Más y sin deslizar de lado", async ({ page }) => {
  await login(page);
  const tabs = page.getByRole("navigation", { name: "Secciones" });
  await expect(tabs.getByRole("link", { name: "Resumen" })).toHaveAttribute("aria-current", "page");

  await tabs.getByRole("link", { name: "Encuestas" }).click();
  await expect(page).toHaveURL(/\/admin\/surveys$/);
  await expect(tabs.getByRole("link", { name: "Encuestas" })).toHaveAttribute("aria-current", "page");

  // "Más" abre el resto del menú y se cierra al navegar.
  await tabs.getByRole("button", { name: "Más" }).click();
  const more = page.getByRole("dialog", { name: "Más opciones" });
  await expect(more.getByRole("button", { name: "Cerrar sesión" })).toBeVisible();
  await more.getByRole("link", { name: "Descargas" }).click();
  await expect(page).toHaveURL(/\/admin\/descargas$/);
  await expect(more).toBeHidden();
  await expect(page.getByRole("heading", { name: "Cuéntanos Admin" })).toBeVisible();

  for (const path of [
    "",
    "/responses",
    "/comments",
    "/points",
    "/points/config",
    "/surveys",
    "/restaurants",
    "/devices",
    "/users",
  ]) {
    await page.goto(`/admin${path}`);
    await expect(tabs).toBeVisible();
    const extra = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(extra, `/admin${path} se sale de la pantalla`).toBeLessThanOrEqual(0);
  }
});

test("celular: los filtros van plegados y siguen abiertos al usarlos", async ({ page }) => {
  await login(page);
  await page.goto("/admin/comments");
  await expect(page.getByLabel("Buscar texto")).toBeHidden();
  await page.getByText("Fechas y filtros").click();
  await page.getByLabel("Buscar texto").fill("sopa");
  // Mientras se escribe, la barra de abajo se quita para no quedar encima del teclado.
  await expect(page.getByRole("navigation", { name: "Secciones" })).toBeHidden();
  await page.getByRole("button", { name: "Aplicar" }).click();
  await expect(page).toHaveURL(/q=sopa/);
  await expect(page.getByLabel("Buscar texto")).toHaveValue("sopa");
  await expect(page.getByLabel("Buscar texto")).toBeVisible();
});
