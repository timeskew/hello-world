import { describe, expect, it } from "vitest";
import { TestDriver } from "testdriverai/vitest/hooks";

// NOTE: The `timeskew/hello-world` repo currently contains only a README
// describing a future "small business management suite for restaurants" — there
// is no application code and no deployed production environment yet. Until the
// real app exists, these sample tests target the public Sauce Labs demo store
// (https://www.saucedemo.com), a stable e-commerce demo with documented example
// credentials. Retarget the URL/credentials at your real app when it ships.

describe("Sample smoke test", () => {
  it("loads the app and shows the login page", async (context) => {
    const testdriver = TestDriver(context);

    await testdriver.provision.chrome({
      url: "https://www.saucedemo.com",
    });

    const result = await testdriver.assert(
      "the login page is visible with a username field, a password field, and a Login button"
    );
    expect(result).toBeTruthy();
  });
});
