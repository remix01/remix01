import { createClient } from "@/lib/supabase/server";
import Anthropic from "@anthropic-ai/sdk";
import { ok, fail } from "@/lib/api/response";
import { canAccessFeature } from "@/lib/access-policy";
import { aiLimitResponse } from "@/lib/rate-limit/ai-quota";
import { checkAIRateLimit, withinDailyAILimit } from "@/lib/rate-limit/limiters";
import { DATA_NOTICE, asData, withData } from "@/lib/ai/untrusted";

export async function POST(req: Request) {
  try {
    // Check authentication
    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (!user || authError) {
      return fail("UNAUTHORIZED", "Neoverjeni", 401);
    }

    // Get obrtnik profile — canonical: id = auth.uid()
    let obrtnikProfile: {
      id: string;
      subscription_tier: string | null;
    } | null = null;

    const { data: canonicalProfile } = await supabase
      .from("obrtnik_profiles")
      .select("id, subscription_tier")
      .eq("id", user.id)
      .maybeSingle();

    if (canonicalProfile) {
      obrtnikProfile = canonicalProfile;
    } else {
      // Fallback: legacy user_id column
      const { data: legacyProfile } = await (supabase as any)
        .from("obrtnik_profiles")
        .select("id, subscription_tier")
        .eq("user_id", user.id)
        .maybeSingle();

      if (legacyProfile) {
        console.warn(
          JSON.stringify({
            level: "warn",
            code: "PARTNER_ID_MAPPING_FALLBACK",
            path: "obrtnik_profiles.user_id",
            userId: user.id,
            endpoint: "/api/partner/generate-offer",
            message:
              "Resolved via legacy user_id — migrate row to canonical id path",
          }),
        );
        obrtnikProfile = legacyProfile;
      }
    }

    if (!obrtnikProfile) {
      return fail("PROFILE_NOT_FOUND", "Profil obrtnika ni najden", 403);
    }

    // AI offer generation requires offerGenerator feature (PRO/ELITE)
    const featureAccess = canAccessFeature(
      obrtnikProfile.subscription_tier,
      "offerGenerator",
    );
    if (!featureAccess.allowed) {
      return fail(
        "TIER_REQUIRED",
        "PRO ali ELITE paket je obvezen za AI generiranje ponudb",
        403,
      );
    }

    const body = await req.json();

    // Validate required fields
    if (
      !body.serviceType ||
      !body.location ||
      !body.description ||
      !body.estimatedHours ||
      !body.hourlyRate
    ) {
      return fail("MISSING_REQUIRED_FIELDS", "Manjkajo obvezna polja", 400);
    }

    if (body.description.length < 50) {
      return fail(
        "DESCRIPTION_TOO_SHORT",
        "Opis mora imeti najmanj 50 znakov",
        400,
      );
    }

    const tooFast = await checkAIRateLimit(req, user.id);
    if (tooFast) return tooFast;
    if (!(await withinDailyAILimit(user.id, "generate-offer"))) {
      return fail(
        "LIMIT_REACHED",
        "Dnevna omejitev AI ponudb je dosežena. Poskusite jutri.",
        429,
      );
    }

    const client = new Anthropic();

    const prompt = `Ustvari profesionalno ponudbo v slovenščini za delo iz zgornjih podatkov.

Ustvari profesionalno strukturirano ponudbo s sledečimi odseki:

1. **GLAVA PODJETJA** - Ime podjetja in osnovni podatki
2. **PREDMET DELA** - Detaljan opis dela in nalog
3. **RAZČLEN CENE** - Jasna razdelitev:
   - Delo (ocenjene ure × urna postavka)
   - Materiali (če applicable)
   - Skupna cena
4. **ČASOVNICA** - Ocenjeni časovni razpored
5. **POGOJI PLAČILA** - Plačilo preko depozitnega računa LiftGO
6. **VELJAVNOST** - Ponudba je veljavna 7 dni
7. **KONTAKTNI PODATKI** - Podatki za stik

Nauči se biti profesionalen, jasen in prepričljiv. Ponudba naj bo napisana tako, da navdaja zaupanja.`;
    const jobData = asData("delo", {
      vrsta_storitve: body.serviceType,
      lokacija: body.location,
      opis_dela: body.description,
      ocenjene_ure: body.estimatedHours,
      urna_postavka_eur: body.hourlyRate,
      ocena_materialov_eur: body.materialsEstimate || "ni navedena",
      ime_podjetja: body.partnerName || "Partner",
    }, 12000);

    const message = await client.messages.create({
      model: "claude-sonnet-4-6",
      max_tokens: 1024,
      system: DATA_NOTICE,
      messages: [{ role: "user", content: withData(prompt, jobData) }],
    });

    const offerText =
      message.content[0].type === "text" ? message.content[0].text : "";

    if (!offerText) {
      throw new Error("Napaka pri generiranju ponudbe");
    }

    return ok({ offerText });
  } catch (error) {
    const refused = aiLimitResponse(error);
    if (refused) return refused;
    console.error("[generate-offer] error:", error);
    return fail(
      "GENERATE_OFFER_FAILED",
      error instanceof Error ? error.message : "Napaka pri generiranju ponudbe",
      500,
    );
  }
}
