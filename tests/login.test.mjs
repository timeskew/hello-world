import { describe, expect, it } from "vitest";
import { TestDriver } from "testdriverai/vitest/hooks";

// NOTE: The `timeskew/hello-world` repo currently contains only a README
// describing a future "small business management suite for restaurants" — there
// is no application code and no deployed production environment yet. Until the
// real app exists, these sample tests target the public Sauce Labs demo store
// (https://www.saucedemo.com), a stable e-commerce demo with documented example
// credentials (standard_user / secret_sauce). Retarget the URL/credentials at
// your real app when it ships.

describe("Sample login flow", () => {
  it("logs in with example credentials and lands on the products page", async (context) => {
    const testdriver = TestDriver(context);

    await testdriver.provision.chrome({ url: "https://www.saucedemo.com" });

    const username = await testdriver.find("Username input field");
    await username.click();
    await testdriver.type("standard_user");

    const password = await testdriver.find("Password input field");
    await password.click();
    await testdriver.type("secret_sauce");

    const loginButton = await testdriver.find("Login button");
    await loginButton.click();

    await testdriver.wait(2000);

    const result = await testdriver.assert(
      "the products / inventory page is visible with a list of items for sale"
    );
    expect(result).toBeTruthy();
  });
});
