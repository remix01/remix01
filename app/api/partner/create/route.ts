import { fail } from "@/lib/api/response";

/**
 * Retired. The route created a craftsman profile for any user id in the body, without a
 * login, and returned that user's profile and onboarding state. Nothing in the app used it.
 * /api/registracija-mojster creates the account, the profile and the onboarding state.
 * The request is not read, so the answer is the same for everyone.
 */
export async function POST() {
  return fail("ROUTE_GONE", "Ta pot ni več v uporabi.", 410, {
    replacement: "/api/registracija-mojster",
  });
}
